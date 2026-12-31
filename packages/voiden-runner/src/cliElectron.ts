/**
 * cliElectron
 *
 * Mirrors the shape of window.electron that sendRequestHybrid expects, but
 * runs entirely in Node.js — no IPC, no Electron main process involved.
 *
 * Electron side:   sendRequestHybrid(..., window.electron)
 * CLI side:        sendRequestHybrid(..., createCliElectron(env, runtimeVars, projectRoot, network, cookieJar, cookies, data))
 *
 * request.sendSecure  → delegates to executeSecureRequest from @voiden/executors
 *                        (same variable replacement + body building + HTTP execution)
 * env.replaceVariables → {{data.<column>}} from the current data row (run --data),
 *                        then replaceEnvVars() from the --env file
 * state.get           → returns a stub (no active project in CLI)
 * runtime.*           → stubs for UI-only hooks (preSend vars, linked blocks, etc.)
 */

import {
  replaceEnvVars,
  executeSecureRequest,
  executeScriptRequest,
  resolveClientCertificate,
  type CookieJarAdapter,
  type SecureRequestAdapter,
  type ScriptSendRequestOptions,
  type ScriptResponse,
  describeRequestError,
} from '@voiden/executors'
import type { RestApiRequestState } from '@voiden/sdk'
import { access, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { applyProcessVarsToState, resolveProcessVarValue } from './runtimeVars.js'
import { createCliDispatcher, ensureUndiciAgent, resolveCliGrpcTransport, type CliNetworkOptions } from './dispatcher.js'
import { resolveDataVariables } from '@voiden/executors'

/**
 * Replace {{data.<column>}} placeholders from the current data row, when the
 * run has one, leaving every other placeholder for the env and runtime
 * variables. The row is never merged into the env, so an env variable can't
 * be hidden by a column with the same name.
 */
function replaceDataVars(text: string, data: Record<string, string> | undefined): string {
  return data ? resolveDataVariables(text, data) : text
}

/**
 * Resolves a binary/multipart file field's stored path the same way
 * apps/electron/src/main/ipc/request.ts's own readFile adapter does (see
 * its own doc comment for the platform-specific "genuinely absolute" logic
 * this mirrors) — this CLI adapter used to just pass the raw path straight
 * to fs.readFile with no project-relative resolution and no fallback at
 * all, which broke any .void file's binary/multipart-table file field
 * whose stored path used the app's own legacy "/subfolder/file.png"
 * project-relative convention (a leading slash that isn't actually
 * filesystem-root — .void files created by the app can and do use this).
 * Kept in sync manually since this package has no runtime dependency on
 * Electron to import the original from.
 */
async function readProjectFile(filePath: string, projectRoot: string | undefined): Promise<Buffer> {
  const isGenuinelyAbsolute = process.platform === 'win32'
    ? /^([A-Za-z]:[/\\]|[/\\]{2})/.test(filePath)
    : isAbsolute(filePath)

  if (projectRoot && !isGenuinelyAbsolute) {
    return readFile(join(projectRoot, filePath))
  }

  try {
    return await readFile(filePath)
  } catch (err: any) {
    if (err?.code === 'ENOENT' && projectRoot) {
      return readFile(join(projectRoot, filePath))
    }
    throw err
  }
}

/** The absolute path of a project file, by the same rules as readProjectFile. */
async function resolveProjectFile(filePath: string, projectRoot: string = process.cwd()): Promise<string> {
  const isGenuinelyAbsolute = process.platform === 'win32'
    ? /^([A-Za-z]:[/\\]|[/\\]{2})/.test(filePath)
    : isAbsolute(filePath)
  const inProject = join(projectRoot, filePath)
  if (!isGenuinelyAbsolute) return inProject

  const exists = (path: string) => access(path).then(() => true, () => false)
  return !(await exists(filePath)) && await exists(inProject) ? inProject : filePath
}

/** A row of the request's cookies table. */
export interface CookieRow {
  key: string
  value: string
  enabled: boolean
  omitIfUnresolved: boolean
}

/**
 * Resolve both `{{process.VAR}}` (from runtime variables + in-flight script overlay)
 * and plain `{{ENV_VAR}}` placeholders in a single pass.
 *
 * @param text Input template string.
 * @param env Active CLI environment variables.
 * @param runtimeVars Merged runtime process variables.
 * @returns Substituted string (leaving unresolved `{{...}}` intact for validation).
 * @example
 * replaceCliVariables('Bearer {{process.token}} @ {{HOST}}', { HOST: 'api.local' }, { token: 'abc' })
 */
export function replaceCliVariables(
  text: string,
  env: Record<string, string>,
  runtimeVars: Record<string, any> = {},
): string {
  return text.replace(/\{\{([^}]+)\}\}/g, (match, rawKey) => {
    const key = rawKey.trim()
    if (key.startsWith('$faker.')) return match

    if (key.startsWith('?')) {
      const askKey = key.slice(1).trim()
      return askKey && Object.prototype.hasOwnProperty.call(env, askKey) ? env[askKey] : match
    }

    if (key.startsWith('process.')) {
      const value = resolveProcessVarValue(runtimeVars, key.slice('process.'.length))
      if (value !== undefined && value !== null) {
        return typeof value === 'object' ? JSON.stringify(value) : String(value)
      }
      return match
    }

    return Object.prototype.hasOwnProperty.call(env, key) ? env[key] : match
  })
}

/**
 * Every variable source a request's own fields are resolved from. Plugins get it too, for values
 * they encode before the executor sees them (Basic auth).
 */
export function resolveCliVariables(
  text: string,
  env: Record<string, string>,
  runtimeVars: Record<string, any> = {},
  data?: Record<string, string>,
): string {
  return replaceCliVariables(replaceDataVars(text, data), env, runtimeVars)
}

function buildCliSecureAdapter(params: {
  env: Record<string, string>
  runtimeVars: Record<string, any>
  /** The current data row (run --data), for {{data.<column>}}. Script sub-requests leave it out. */
  data?: Record<string, string>
  projectRoot?: string
  network?: CliNetworkOptions
  followRedirects?: boolean
  timeoutMs?: number
  signal?: AbortSignal
  cookieJar?: CookieJarAdapter
}): SecureRequestAdapter {
  const { env, runtimeVars, data, projectRoot, network, followRedirects, timeoutMs, signal, cookieJar } = params
  const replaceVar = (text: string) =>
    Promise.resolve(resolveCliVariables(text, env, runtimeVars, data))

  return {
    replaceVar,
    readFile: (filePath: string) => readProjectFile(filePath, projectRoot),
    resolveFilePath: (filePath: string) => resolveProjectFile(filePath, projectRoot),
    getGrpcTransport: (url, options) => resolveCliGrpcTransport(url, network, env, options),
    getDispatcher: (url, clientCertificate, options) =>
      createCliDispatcher(url, network, env, clientCertificate, options),
    resolveClientCertificate: (url, choice) =>
      resolveClientCertificate({ url, choice, projectRoot, replaceVar }),
    followRedirects,
    timeoutMs,
    signal,
    cookieJar,
    isElectron: false, // CLI: make the WS/gRPC connection inline and return the outcome as the response
  }
}

// ─── Core sendSecure — delegates to the shared executor ───────────────────────

async function sendSecure(
  requestState: RestApiRequestState,
  _signalState?: { aborted?: boolean },
): Promise<any> {
  const env: Record<string, string> = (requestState as any).__cliEnv ?? {}
  const runtimeVars: Record<string, any> = (requestState as any).__cliRuntimeVars ?? {}
  const data: Record<string, string> | undefined = (requestState as any).__cliData
  const projectRoot: string | undefined = (requestState as any).__cliProjectRoot
  const network: CliNetworkOptions | undefined = (requestState as any).__cliNetwork

  await ensureUndiciAgent()

  const followRedirects = typeof requestState.metadata?.follow_redirects === 'boolean'
    ? requestState.metadata.follow_redirects
    : true

  const adapter = buildCliSecureAdapter({
    env,
    runtimeVars,
    data,
    projectRoot,
    network,
    followRedirects,
    cookieJar: (requestState as any).__cliCookies,
  })

  try {
    const result = await executeSecureRequest(requestState, adapter)

    // WS / gRPC / GraphQL-subscription: executeSecureRequest returns a handoff
    // (same as in the Electron app). The socket plugin's onProcessResponse hook
    // handles the actual connection and updates the response.
    if (result.kind === 'handoff') {
      return {
        // PipelineResponse shape (executor casts adapterResponse as PipelineResponse
        // for isSpecialProtocol requests)
        statusCode:    0,
        statusMessage: 'Handoff',
        headers:       [],
        contentType:   null,
        body:          null,
        url:           result.resolvedUrl,
        elapsedTime:   0,
        bytesContent:  0,
        protocol:      result.protocol,
        requestMeta: {
          method:      requestState.method,
          url:         result.resolvedUrl,
          headers:     Object.entries(result.resolvedHeaders).map(([key, value]) => ({ key, value })),
          httpVersion: result.protocol.toUpperCase(),
        },
        // Plugin reads handoff data from here in its onProcessResponse handler
        metadata: {
          handoff: {
            protocol: result.protocol,
            url:      result.resolvedUrl,
            headers:  result.resolvedHeaders,
            grpc:     result.requestState?.grpc,
            body:     result.resolvedBody,
          },
        },
      }
    }

    return {
      status:        result.status,
      statusText:    result.statusText,
      statusCode:    result.status,
      statusMessage: result.statusText,
      headers:       result.headers,
      body:          result.body,
      error:         result.error,
      protocol:      result.protocol,
      operationType: result.operationType,
      requestMeta:   result.requestMeta,
      ...(result.grpcStatus ? { grpcStatus: result.grpcStatus } : {}),
      // Carried to the printed result: without a method to call, gRPC only checks the channel,
      // and a run that says nothing else is read as a passing call (#727).
      ...(result.connectionCheckOnly ? { connectionCheckOnly: result.connectionCheckOnly } : {}),
    }

  } catch (error: any) {
    return {
      statusText: describeRequestError(error),
      error:      describeRequestError(error),
    }
  }
}

/**
 * Create a headless HTTP sub-request executor for pre/post scripts (`voiden.sendRequest()`)
 * running inside `@voiden/runner`, honoring CLI env vars, live/in-flight runtime variables,
 * CLI/env proxy & TLS config, and `.voiden/certificates.yaml` mTLS profiles.
 *
 * @param env Merged CLI environment map.
 * @param runtimeVars Shared runtime variable store for the current CLI run.
 * @param projectRoot Project directory for resolving `.voiden/certificates.yaml` paths.
 * @param network Optional CLI proxy/TLS/timeout configuration.
 * @param cookieJar Cookies to send and store for the sub-requests; omit to send and store none.
 * @returns Function executing one script sub-request and returning a `ScriptResponse`.
 * @example
 * const send = createCliScriptSendRequest(env, runtimeVars, process.cwd(), { insecure: false })
 * const res = await send('{{BASE_URL}}/health')
 */
export function createCliScriptSendRequest(
  env: Record<string, string>,
  runtimeVars: Record<string, any> = {},
  projectRoot?: string,
  network?: CliNetworkOptions,
  cookieJar?: CookieJarAdapter,
): (
  input: string | ScriptSendRequestOptions,
  variablesOverlay?: Record<string, any>,
  signal?: AbortSignal,
) => Promise<ScriptResponse> {
  return async (input, variablesOverlay, signal) => {
    await ensureUndiciAgent()

    const mergedRuntimeVars = variablesOverlay ? { ...runtimeVars, ...variablesOverlay } : runtimeVars
    const reqObj = typeof input === 'object' && input !== null ? input : undefined
    const followRedirects = typeof reqObj?.followRedirects === 'boolean' ? reqObj.followRedirects : true
    const defaultTimeoutMs = typeof network?.timeoutMs === 'number' ? network.timeoutMs : 300_000
    const timeoutMs = typeof reqObj?.timeout === 'number'
      ? (reqObj.timeout > 0 ? reqObj.timeout : 0)
      : defaultTimeoutMs

    const adapter = buildCliSecureAdapter({
      env,
      runtimeVars: mergedRuntimeVars,
      projectRoot,
      network,
      followRedirects,
      timeoutMs,
      signal,
      cookieJar,
    })

    return executeScriptRequest(input, adapter)
  }
}

// ─── Public factory ───────────────────────────────────────────────────────────

/**
 * Create the CLI adapter matching `window.electron`'s request/env/runtime contract.
 *
 * @param env Merged CLI environment variables.
 * @param runtimeVars Shared in-memory runtime variables map (`{{process.xxx}}`).
 * @param projectRoot Optional project directory for resolving relative files and `.voiden/certificates.yaml`.
 * @param network Optional CLI proxy, TLS, and timeout configuration.
 * @param cookieJar Cookies to send and store; omit to send and store none.
 * @param cookies Enabled rows of the section's cookies table.
 * @param data The current data row's values (run --data), resolved as `{{data.<column>}}`; leave it out when the run has no data file.
 * @returns CLI Electron-compatible adapter instance.
 * @example
 * const cliElectron = createCliElectron(env, runtimeVars, process.cwd(), { proxy: 'http://localhost:8080' })
 */
export function createCliElectron(
  env: Record<string, string>,
  runtimeVars: Record<string, any> = {},
  projectRoot?: string,
  network?: CliNetworkOptions,
  cookieJar?: CookieJarAdapter,
  cookies: CookieRow[] = [],
  data?: Record<string, string>,
) {
  return {
    isApp: false,

    request: {
      /**
       * Drop-in replacement for window.electron.request.sendSecure.
       * Injects __cliEnv/__cliRuntimeVars/__cliData/__cliProjectRoot/__cliNetwork so
       * sendSecure can access them without changing the RestApiRequestState interface.
       */
      sendSecure: (requestState: RestApiRequestState, signalState?: any) =>
        sendSecure({
          ...requestState,
          // The cookies table is read by the runner, for every protocol. {{process.xxx}} is filled
          // in here because preSendProcess has already run; the executor does the env variables.
          cookies: (applyProcessVarsToState({ headers: cookies } as any, runtimeVars) as any).headers,
          __cliCookies: cookieJar,
          __cliEnv: env,
          __cliRuntimeVars: runtimeVars,
          __cliData: data,
          __cliProjectRoot: projectRoot,
          __cliNetwork: network,
        } as any, signalState),
    },

    env: {
      /** Drop-in for window.electron.env.replaceVariables (used in auth header building) */
      replaceVariables: (text: string) => Promise.resolve(replaceEnvVars(replaceDataVars(text, data), env)),
    },

    state: {
      /** No active project in headless mode — callers guard with optional chaining */
      get: () => Promise.resolve({ activeDirectory: undefined }),
    },

    runtime: {
      /**
       * preSendProcessHook equivalent — in UI this replaces {{process.xxx}} from
       * .voiden/.process.env.json.  In CLI we have no project dir, so just return
       * the state as-is.  Pass --env to cover the same variables.
       */
      preSendProcess: (state: RestApiRequestState) =>
        Promise.resolve(applyProcessVarsToState(state, runtimeVars) as RestApiRequestState),

      /** replaceProcessVariablesInText equivalent — identity in CLI */
      replaceVar: (text: string) => Promise.resolve(text),

      /** expandLinkedBlocksInDoc equivalent — no linked blocks in CLI */
      expandLinkedBlocks: (json: any) => Promise.resolve(json),

      /** getRuntimeVariablesMap equivalent — no capture config in CLI */
      getRuntimeVariables: (_json: any) => Promise.resolve([]),

      /** saveRuntimeVariables equivalent — no project dir to save to in CLI */
      saveRuntimeVariables: () => Promise.resolve(),
    },
  }
}

export type CliElectron = ReturnType<typeof createCliElectron>
