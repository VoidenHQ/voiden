/**
 * voiden-runner — core runner
 *
 * Flow for each section in a .void file:
 *   1. loadEnabledPlugins() — derives the list from core-plugins-registry.json
 *      a. Parser plugins (graphql, sockets, rest-api) load their runner.ts and
 *         call context.onBuildRequest() to register block→request builders with
 *         the shared RequestOrchestrator from @voiden/executors
 *      b. Hook plugins (scripting, faker, auth, assertions) load their plugin.ts and
 *         call context.pipeline.registerHook() to wire into the shared pipeline
 *   2. For each section:
 *      a. normalizeBlocks() fills in default attr values from registered schemas
 *      b. Build a headless editor shim ({ getJSON() }) that returns the blocks
 *      c. requestOrchestrator.executeRequest(editor, cliElectron) runs the full
 *         chain — identical to how the Electron app uses requestOrchestrator
 *   3. Map PipelineResponse → RunResult
 */

import { readFileSync, existsSync } from 'fs'
import { join } from 'path'
import {
  requestOrchestrator,
  classifyBlockVersion,
  blockVersionMismatchKind,
  parseVoidFile,
  groupBlocksIntoSections,
  resolveLinkedBlocks,
  resolveLinkedFiles,
  injectInheritedBlocks,
  prioritizeEffectiveAuth,
  resolveInheritedChain,
} from '@voiden/executors'
import type { PipelineResponse, LinkedBlockResolver } from '@voiden/executors'
import { MemoryJar, type FileJar } from '@voiden/executors'
import { createCliElectron, createCliScriptSendRequest, resolveCliVariables, type CookieRow } from './cliElectron.js'
import type { CliNetworkOptions } from './dispatcher.js'
import { loadEnabledPlugins } from './plugins/loader.js'
import { getInstalledPluginInfo } from './plugins/versionInfo.js'
import { normalizeBlocks } from './blockSchemaRegistry.js'
import { findRequestBlock as findRegisteredRequestBlock, getRequestContainerDef } from './requestContainerRegistry.js'
import { extractRuntimeVarRows, captureRuntimeVars } from './runtimeVars.js'
import type { CaptureRequest, CaptureResponse } from './runtimeVars.js'
import type { RunResult } from './types.js'

// ─── linkedBlock / linkedFile resolution ───────────────────────────────────
//
// `originalFile` on a linkedBlock/linkedFile is project-root-relative, but
// unlike the Tool block's requestFilePath (which forbids a leading slash —
// see toolCapability.ts's resolvePath), the app's own linkedBlock/linkedFile
// UI (BlockLink.tsx, LinkedFile.tsx) always resolves it via
// `window.electron.utils.pathJoin(activeProject, originalFile)`, which is
// literally Node's `path.join` (apps/electron/src/main/utils.ts) — and
// `path.join` does NOT treat a leading slash on a later segment as anchoring
// to filesystem root, it just joins+normalises. The skill's own examples
// (e.g. `/shared/base-headers.void`) rely on exactly this. Match that exact
// behaviour here instead of the Tool block's stricter isAbsolute() rule, so
// files already authored (by the app or the skill) resolve the same way.
function resolveProjectPath(filePath: string, projectRoot: string | undefined): string {
  if (!projectRoot) return filePath
  return join(projectRoot, filePath)
}

export function createLinkedBlockResolver(projectRoot: string | undefined): LinkedBlockResolver {
  return {
    readFile: async (relPath: string) => {
      try {
        const absPath = resolveProjectPath(relPath, projectRoot)
        if (!existsSync(absPath)) return null
        return readFileSync(absPath, 'utf-8')
      } catch {
        return null
      }
    },
  }
}

// ─── Declared plugin+version check (tagged blocks only — legacy files with no
// pluginId attr are skipped entirely, unchanged behaviour) ────────────────────
//
// Runs before a section is executed. Any non-"ok" status — missing, disabled,
// or a different version than what saved the block — stops execution with a
// specific, actionable error instead of the generic "no plugin could build a
// request" fallback in the shared orchestrator. This is what makes execution
// deterministic: a file always runs against the exact plugin version it was
// authored with, never silently against whatever happens to be installed.
function checkBlockVersions(blocks: any[]): void {
  for (const block of blocks) {
    const pluginId = block?.attrs?.pluginId
    const pluginVersion = block?.attrs?.pluginVersion
    if (!pluginId || !pluginVersion) continue

    const installed = getInstalledPluginInfo(pluginId)
    const status = classifyBlockVersion({ pluginId, pluginVersion, blockType: block.type }, installed)
    if (status === 'ok') continue

    throw new Error(formatVersionError(block.type, pluginId, pluginVersion, status, installed))
  }
}

function formatVersionError(
  blockType: string,
  pluginId: string,
  pluginVersion: string,
  status: 'not-installed' | 'disabled' | 'version-mismatch',
  installed: { version?: string; enabled?: boolean } | undefined,
): string {
  switch (status) {
    case 'not-installed':
      return (
        `Block "${blockType}" requires plugin "${pluginId}" v${pluginVersion}, which is not installed.\n` +
        `  Run: voiden-runner plugin install ${pluginId}@${pluginVersion}`
      )
    case 'disabled':
      return (
        `Plugin "${pluginId}" is installed but disabled.\n` +
        `  Run: voiden-runner plugin enable ${pluginId}`
      )
    case 'version-mismatch':
      // Only an older plugin, or a newer one outside the block's
      // compatibility range, gets here — a newer compatible one runs it.
      if (blockVersionMismatchKind(installed?.version ?? '', pluginVersion) === 'incompatible-newer') {
        return (
          `Block "${blockType}" was saved with ${pluginId} v${pluginVersion}; the installed v${installed?.version} is a newer, incompatible version.\n` +
          `  Re-save the file in the Voiden app with v${installed?.version}, or run: voiden-runner plugin install ${pluginId}@${pluginVersion}`
        )
      }
      return (
        `Block "${blockType}" requires ${pluginId} v${pluginVersion} or newer, but v${installed?.version} is installed.\n` +
        `  Run: voiden-runner plugin install ${pluginId}@${pluginVersion}`
      )
  }
}

// ─── Raw request extraction from blocks (used for error reporting) ────────────
//
// Extracts the unresolved URL, method, headers and body directly from the
// normalised block tree — before env/process-var substitution happens.
// This lets us show the user what was attempted even when the request threw
// before requestMeta was populated (e.g. invalid URL after unresolved {{KEY}}).

export interface RawRequestInfo {
  url:     string
  method:  string
  headers: Record<string, string>
  body?:   string
}

/** Public alias — lets callers (e.g. the MCP server's list_requests tool) preview
 *  a section's method/url without executing anything. */
export function getRequestPreview(blocks: any[]): RawRequestInfo {
  return extractRawRequest(blocks)
}

/**
 * Finds the block that represents "the request" in a section, whichever
 * protocol it belongs to. Backed by requestContainerRegistry.ts, populated
 * by each protocol plugin's own context.registerRequestContainer() call —
 * exported so callers that only need the block's `uid` (e.g. the MCP
 * server's list_requests tool) share this same registry instead of
 * hardcoding their own list of protocol block types.
 */
export function findRequestBlock(blocks: any[]): any | undefined {
  return findRegisteredRequestBlock(blocks)
}

function extractRawRequest(blocks: any[]): RawRequestInfo {
  let url    = ''
  let method = 'GET'

  const req = findRequestBlock(blocks)
  if (req) {
    const cfg = getRequestContainerDef(req.type)
    if (cfg && Array.isArray(req.content)) {
      for (const node of req.content) {
        if (cfg.methodType && node.type === cfg.methodType && typeof node.content === 'string') method = node.content.trim()
        if (node.type === cfg.urlType && typeof node.content === 'string') url = node.content.trim()
      }
      if (cfg.defaultMethod) method = cfg.defaultMethod
    }
  }

  const headers: Record<string, string> = {}
  const ht = blocks.find((b: any) => b.type === 'headers-table')
  if (ht && Array.isArray(ht.content)) {
    for (const child of ht.content) {
      if (child.type === 'table' && Array.isArray(child.rows)) {
        for (const r of child.rows) {
          if (Array.isArray(r.row) && r.row.length >= 2) {
            const k = String(r.row[0] ?? '').trim()
            const v = String(r.row[1] ?? '').trim()
            if (k) headers[k] = v
          }
        }
      }
    }
  }

  const jb  = blocks.find((b: any) => b.type === 'json_body')
  const body = jb?.attrs?.body ? String(jb.attrs.body) : undefined

  return { url, method, headers, body }
}

// ─── Block → document JSON (headless editor shim) ─────────────────────────────
//
// Converts the flat array of blocks for a section into a TipTap-like JSON
// document so that pipeline hooks (e.g. voiden-scripting's preProcessingHook)
// can call editor.getJSON() and find script blocks by traversing .content.

function blocksToDoc(blocks: any[]): any {
  return { type: 'doc', content: blocks }
}

/** The header or query name of an API key auth block. It is user-chosen (`X-Acme`), so output masking cannot guess it. */
export function apiKeyNames(blocks: any[], env: Record<string, string>, runtimeVars: Record<string, any>): string[] | undefined {
  const auth = blocks.filter((b: any) => b.type === 'auth' && b.attrs?.authType === 'apiKey')
  const names = tableRows(auth, 'auth')
    .filter((row) => row.key === 'key' && row.value)
    .map((row) => fillVarsForDisplay(row.value, env, runtimeVars))
  return names.length ? names : undefined
}

// ─── PipelineResponse → RunResult ────────────────────────────────────────────

/**
 * Fill {{KEY}} / {{process.KEY}} in a raw block value for display only, so a
 * request that failed before the pipeline resolved it (e.g. connection refused)
 * shows the URL it actually tried. Unknown keys stay as {{KEY}}, which still
 * points at a missing variable.
 */
function fillVarsForDisplay(text: string, env: Record<string, string>, runtimeVars: Record<string, any>): string {
  return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (match, key: string) => {
    if (key.startsWith('process.')) {
      const v = runtimeVars[key.slice('process.'.length)]
      return v === undefined ? match : String(v)
    }
    if (key.startsWith('?')) {
      const askKey = key.slice(1).trim()
      return askKey && Object.prototype.hasOwnProperty.call(env, askKey) ? env[askKey] : match
    }
    return env[key] ?? match
  })
}

function toRunResult(response: PipelineResponse, url: string, startMs: number): RunResult {
  const durationMs = response.elapsedTime ?? (Date.now() - startMs)

  let body: string | undefined
  if (response.body) {
    body = typeof response.body === 'string'
      ? response.body
      : JSON.stringify(response.body)
  }

  // Flatten header arrays → plain objects for CSV / mail report consumers
  const requestHeaders: Record<string, string> | undefined =
    response.requestHeaders?.length
      ? Object.fromEntries(response.requestHeaders.map(h => [h.key, h.value]))
      : response.requestMeta?.headers?.length
        ? Object.fromEntries((response.requestMeta.headers as { key: string; value: string }[]).map(h => [h.key, h.value]))
        : undefined

  const responseHeaders: Record<string, string> | undefined =
    response.headers?.length
      ? Object.fromEntries(response.headers.map(h => [h.key, h.value]))
      : undefined

  // A completed HTTP exchange (any status code, including 4xx/5xx) used to
  // count as "success" here — a 401/404/500 showed the same green checkmark
  // as a real 200, since this only ever checked "did we get a status code
  // back with no transport-level error", never what that status actually
  // meant. Only tightened for plain HTTP-like protocols (same 3-value check
  // plugin.ts's onProcessResponse already uses to distinguish these from
  // WebSocket/gRPC/GraphQL-subscription) — those report a legitimate
  // success as statusCode: 0 on a completed handoff (see cliElectron.ts's
  // handoff branch), so the original "> 0" check must stay for them.
  const protocol = response.protocol ?? 'rest'
  const isHttpLike = protocol === 'rest' || protocol === 'http' || protocol === 'https'
  const statusCode = response.statusCode ?? 0
  // When the request has assertions (from simple-assertions or script
  // voiden.assert), they decide: an expected 404 with passing assertions
  // passes, and a 200 with a failing assertion fails. Without assertions,
  // fall back to the status code. A transport error always fails.
  const entries: any[] = Array.isArray(response.metadata?.reportEntries) ? response.metadata.reportEntries : []
  const checks: Array<{ passed?: unknown }> = entries.filter(e => typeof e?.passed === 'boolean')
  const scriptCrashed = entries.some(e =>
    e?.type === 'log' && e?.level === 'error' && /^Script error:/.test(String(e?.message ?? '')))
  const success = !response.error && !scriptCrashed && (
    checks.length > 0
      ? checks.every(e => e.passed === true)
      : response.grpcStatus ? response.grpcStatus.code === 0
      : isHttpLike ? (statusCode >= 200 && statusCode < 400) : statusCode > 0
  )
  // A gRPC error status is an answer, so assertions may expect it. When there are none to say
  // what is wrong, the server's own message does.
  const grpcError = !success && !checks.length && response.grpcStatus?.code
    ? [response.grpcStatus.name, response.grpcStatus.message].filter(Boolean).join(': ')
    : undefined

  const result: RunResult = {
    protocol:       response.protocol  ?? 'rest',
    method:         response.requestMeta?.method,
    url:            response.requestMeta?.url ?? response.url ?? url,
    success,
    status:         response.grpcStatus ? response.grpcStatus.code : response.statusCode || undefined,
    statusText:     response.statusMessage || undefined,
    durationMs,
    size:           response.bytesContent || undefined,
    body,
    error:          response.error ?? grpcError,
    requestHeaders,
    requestBody:    response.requestBody,
    responseHeaders,
  }

  if (response.connectionCheckOnly) {
    result.connectionCheckOnly = response.connectionCheckOnly
  }

  if (response.metadata?.reportEntries) {
    result.reportEntries = response.metadata.reportEntries
  }

  return result
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** The place of a data row in its run, for scripts (`voiden.iteration`). */
export interface IterationInfo {
  /** The row's position, counting from 1. */
  index: number
  /** How many rows the run has. */
  total: number
  /** The row's label (its `name` or `__name__` column). */
  name?: string
}

/**
 * What a script reads as `voiden.iteration` in a data-driven run: the row's position and label
 * plus a copy of its values. `undefined` when the run has no data row.
 */
export function scriptIteration(
  iteration: IterationInfo | undefined,
  data: Record<string, string> | undefined,
): { index: number; total: number; name?: string; data: Record<string, string> } | undefined {
  if (!iteration) return undefined
  return {
    index: iteration.index,
    total: iteration.total,
    ...(iteration.name ? { name: iteration.name } : {}),
    data: { ...(data ?? {}) },
  }
}

export interface RunOptions {
  env?:         Record<string, string>
  /**
   * The current data row's values (run --data), resolved as {{data.<column>}}.
   * Kept apart from `env`: they don't override env variables, and scripts'
   * voiden.env.get() doesn't see them.
   */
  data?:        Record<string, string>
  /** Where the current data row sits in its run: scripts read it, with `data`, as `voiden.iteration`. */
  iteration?:   IterationInfo
  verbose?:     boolean
  skipPlugins?: ReadonlySet<string>
  /** Shared in-memory runtime variables map ({{process.xxx}}). Mutated in place after each section. */
  runtimeVars?: Record<string, any>
  /**
   * Already-loaded plugin list from a prior loadEnabledPlugins() call.
   * When provided, plugin loading is skipped — use this to load once per session
   * when running multiple files.
   */
  activePlugins?: string[]
  /** Run only the section whose request-separator label matches exactly, instead of every section in the file. */
  sectionLabel?: string
  /**
   * Project root that linkedBlock/linkedFile `originalFile` paths resolve
   * against (same convention as the Tool block's requestFilePath). Defaults
   * to process.cwd() when not provided — matches how --env file paths are
   * already resolved for this same command.
   */
  projectRoot?: string
  /** Optional CLI proxy, TLS verification, and timeout configuration. */
  network?: CliNetworkOptions
  /**
   * Cookies to send and store. Omit for a jar in memory that lives as long as `runtimeVars`
   * does; pass false to send and store none.
   */
  cookieJar?: FileJar | MemoryJar | false
}

/** One in-memory jar per runtime-variables map, so cookies travel where variables do. */
const memoryJars = new WeakMap<object, MemoryJar>()

function memoryJarFor(runtimeVars: object): MemoryJar {
  let jar = memoryJars.get(runtimeVars)
  if (!jar) memoryJars.set(runtimeVars, jar = new MemoryJar())
  return jar
}

/** The rows of a section's two-column table block (cookies-table, options-table). */
function tableRows(blocks: any[], type: string): CookieRow[] {
  const text = (node: any): string => node?.text ?? (node?.content ?? []).map(text).join('')
  return blocks
    .filter((block) => block.type === type)
    .flatMap((block) => block.content ?? [])
    .flatMap((table: any) => table.content ?? [])
    .map((row: any) => {
      const [key = '', value = ''] = (row.content ?? []).map((cell: any) => text(cell).trim())
      return {
        key,
        value,
        enabled: row.attrs?.disabled !== true,
        omitIfUnresolved: row.attrs?.omitIfUnresolved === true,
      }
    })
    .filter((row) => row.key && row.enabled)
}

/** `cookie_jar: false` in a section's options table. */
function cookieJarTurnedOff(blocks: any[]): boolean {
  return tableRows(blocks, 'options-table')
    .some((row) => row.key === 'cookie_jar' && row.value.toLowerCase() === 'false')
}

export interface SectionResult {
  label?: string
  result: RunResult
}

export interface RunFileResult {
  results:       SectionResult[]
  activePlugins: string[]
}

export async function runVoidFile(
  filePath: string,
  options: RunOptions = {},
): Promise<RunFileResult> {
  const env         = options.env ?? {}
  const verbose     = options.verbose ?? false
  const skipPlugins = options.skipPlugins ?? new Set<string>()
  const runtimeVars = options.runtimeVars ?? {}

  // Use pre-loaded plugins if provided (multi-file session), otherwise load fresh.
  const activePlugins = options.activePlugins ?? await loadEnabledPlugins(verbose, skipPlugins)

  const projectRoot = options.projectRoot ?? process.cwd()
  const content  = readFileSync(filePath, 'utf-8')
  const resolver = createLinkedBlockResolver(projectRoot)

  // Resolve linkedFile first (it can carry its own request-separators, which
  // must be visible before section-splitting), then linkedBlock, then group
  // into sections — same ordering the app's own expandLinkedBlocks.ts uses.
  let rawBlocks = parseVoidFile(content)
  rawBlocks = await resolveLinkedFiles(rawBlocks, resolver)
  rawBlocks = await resolveLinkedBlocks(rawBlocks, resolver)
  const allSections = groupBlocksIntoSections(rawBlocks)

  // Ancestor .voiden-inherited.void files, applied to each section with the
  // same replacement rules the app uses (see @voiden/executors/inheritedConfig).
  const inheritedChain = resolveInheritedChain(filePath, projectRoot)
  // A file with no request-separators has no real "sections" to disambiguate
  // between — it's just one request. Only apply the label filter when
  // there's more than one section to choose from; a single-section file
  // always means "run the one request present", regardless of what
  // sectionLabel was asked for (including none, or a stale/mismatched one).
  const sections    = (options.sectionLabel && allSections.length > 1)
    ? allSections.filter(s => s.label === options.sectionLabel)
    : allSections

  if (options.sectionLabel && allSections.length > 1 && sections.length === 0) {
    return {
      results: [{
        result: {
          protocol:  'unknown',
          url:       '',
          success:   false,
          durationMs: 0,
          error:     `No section labelled "${options.sectionLabel}" found in ${filePath}`,
        },
      }],
      activePlugins,
    }
  }

  if (sections.length === 0) {
    return {
      results: [{
        result: {
          protocol:  'unknown',
          url:       '',
          success:   false,
          durationMs: 0,
          error:     `No void blocks found in ${filePath}`,
        },
      }],
      activePlugins,
    }
  }

  // CLI IPC adapter — pass runtimeVars so preSendProcess can substitute
  // {{process.xxx}}, and projectRoot so a binary/multipart file field's
  // stored path (which can use the app's own legacy leading-slash
  // project-relative convention) resolves the same way the app itself does.
  const cookieJar = options.cookieJar === false ? undefined : options.cookieJar ?? memoryJarFor(runtimeVars)

  const results: SectionResult[] = []

  for (const section of sections) {
    const startMs    = Date.now()

    // 1. Normalise blocks against registered schemas (headless equivalent of
    //    TipTap schema normalisation — fills missing attrs with declared defaults).
    //    Inherited blocks are appended before normalising, matching the app.
    const sectionDoc = await injectInheritedBlocks(
      { content: section.blocks },
      {
        chain: inheritedChain,
        readFile: (inheritedPath) => {
          try {
            return readFileSync(inheritedPath, 'utf-8')
          } catch {
            return null
          }
        },
        parse: (markdown) => parseVoidFile(markdown),
      },
    )
    const blocks = prioritizeEffectiveAuth(sectionDoc.content)
    const normalizedBlocks = normalizeBlocks(blocks)

    // 2. Headless editor shim so parser plugins and pipeline hooks can call
    //    editor.getJSON() and traverse the document like the Electron app does.
    const doc    = blocksToDoc(normalizedBlocks)
    const editor = { getJSON: () => doc }

    // 3. Inject CLI env + runtime vars + script sub-request helper so scripting hooks
    //    can access them via editor.__cliEnv, editor.__cliVars, and editor.__cliSendRequest.
    //    editor.__cliReplaceVariables substitutes {{...}} the way the request's headers are.
    ;(editor as any).__cliEnv         = env
    ;(editor as any).__cliVars        = runtimeVars   // shared reference — mutations propagate
    ;(editor as any).__cliReplaceVariables = (text: string) => resolveCliVariables(text, env, runtimeVars, options.data)
    ;(editor as any).__cliCookies     = cookieJar     // → voiden.cookies in scripts
    ;(editor as any).__cliIteration   = scriptIteration(options.iteration, options.data) // → voiden.iteration in scripts
    const requestJar = cookieJarTurnedOff(normalizedBlocks) ? undefined : cookieJar
    // Script sub-requests share the section's jar, so a login made with voiden.sendRequest()
    // reaches the request itself, and `cookie_jar: false` turns both off.
    ;(editor as any).__cliSendRequest = createCliScriptSendRequest(env, runtimeVars, options.projectRoot, options.network, requestJar)
    // The data row goes to the request so {{data.xxx}} resolves wherever {{KEY}} does. Script
    // sub-requests (voiden.sendRequest) don't get it: scripts read it through voiden.iteration.
    const ipcAdapter = createCliElectron(env, runtimeVars, options.projectRoot, options.network, requestJar, tableRows(normalizedBlocks, 'cookies-table'), options.data)

    // Extract raw request info before executing — used to populate failure
    // results when the pipeline catches the error internally (e.g. unresolved
    // {{KEY}} → invalid URL → fetch fails before requestMeta is populated).
    const raw = extractRawRequest(normalizedBlocks)
    const secretNames = apiKeyNames(normalizedBlocks, env, runtimeVars)

    // 4. Run the full pipeline via the shared orchestrator.
    //    The pipeline executor catches network errors internally and returns a
    //    failed PipelineResponse rather than throwing, so we handle both paths.
    let response: PipelineResponse
    try {
      checkBlockVersions(normalizedBlocks)
      response = await requestOrchestrator.executeRequest(editor, ipcAdapter)
    } catch (err: any) {
      results.push({
        label: section.label,
        result: {
          protocol:       'rest',
          secretNames,
          method:         raw.method,
          url:            fillVarsForDisplay(raw.url, env, runtimeVars),
          success:        false,
          durationMs:     Date.now() - startMs,
          error:          err?.message ?? String(err),
          requestHeaders: Object.keys(raw.headers).length ? raw.headers : undefined,
          requestBody:    raw.body,
        },
      })
      continue
    }

    const runResult = toRunResult(response, response.url ?? '', startMs)
    if (secretNames) runResult.secretNames = secretNames

    // If the request failed before it was sent (empty URL / no requestMeta),
    // fill in the raw block values so the CLI can show what was attempted.
    if (!runResult.success && !runResult.url && raw.url) {
      runResult.url    = fillVarsForDisplay(raw.url, env, runtimeVars)
      runResult.method = runResult.method ?? raw.method
      if (!runResult.requestHeaders && Object.keys(raw.headers).length) {
        runResult.requestHeaders = raw.headers
      }
      if (!runResult.requestBody && raw.body) {
        runResult.requestBody = raw.body
      }
    }
    results.push({ label: section.label, result: runResult })

    // 5. Capture runtime variables from this section's blocks.
    //    Extracts {{$res.body.xxx}} / {{$req.headers.xxx}} expressions from
    //    runtime-variables blocks and writes the captured values into runtimeVars.
    //    These are immediately available to the next section via {{process.xxx}}.
    const captureRows = extractRuntimeVarRows(normalizedBlocks)
    if (captureRows.length > 0) {
      // Pass req and res as separate objects; include the raw header list on the
      // response side so duplicate set-cookie headers are not collapsed.
      const captureReq: CaptureRequest = {
        url:             runResult.url,
        method:          runResult.method,
        requestHeaders:  runResult.requestHeaders,
        requestBody:     runResult.requestBody,
      }
      const captureRes: CaptureResponse = {
        status:             runResult.status,
        statusText:         runResult.statusText,
        responseHeaders:    runResult.responseHeaders,
        responseHeaderList: response.headers,
        body:               runResult.body,
        durationMs:         runResult.durationMs,
        size:               runResult.size,
      }
      captureRuntimeVars(captureRows, captureReq, captureRes, runtimeVars)
    }
  }

  return { results, activePlugins }
}
