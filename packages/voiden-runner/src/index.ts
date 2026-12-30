#!/usr/bin/env node
import { program, Option } from 'commander'
import { readFileSync, existsSync, statSync, writeFileSync, mkdirSync, unlinkSync } from 'fs'
import { resolve, relative, basename, join, dirname } from 'path'
import { fileURLToPath } from 'url'
import chalk from 'chalk'
import { runVoidFile } from './runner.js'
import { resolveFiles } from './discovery.js'
import { exportOpenApiFromPath, openApiFormatFor } from './openapiExport.js'
import { discoverTools, verifyTools, validateTools, upsertToolStatus, registerToolsFromDecisions, planServedTools, getCommitSha } from './mcpToolCapability.js'
import type { ToolDef } from './toolRegistry.js'
import { registerFixedTools } from './mcpServing.js'
import { createMcpHttpServing, serveMcpStdio, type McpServerDefinition } from './mcpServer.js'
import { createServer as createHttpServer } from 'node:http'
import { loadEnabledPlugins } from './plugins/loader.js'
import { exportToCsv } from './report/csv.js'
import { exportToJunit } from './report/junit.js'
import { exportToHtml } from './report/html.js'
import { sendMailReport } from './report/mail.js'
import { maskSecrets } from './report/maskSecrets.js'
import { getCorePlugins, findPlugin, hasCoreRunner } from './plugins/registry.js'
import { downloadCoreRunner } from './plugins/loader.js'
import {
  fetchCommunityPlugins,
  findCommunityPlugin,
  hasCommunityRunner,
  installCommunityRunner,
} from './plugins/community.js'
import {
  installPlugin,
  uninstallPlugin,
  setPluginEnabled,
  setPluginVersion,
  getAllInstalledPlugins,
  readStore,
  STORE_DIR,
} from './plugins/store.js'
import { checkForPluginUpdates, type PluginUpdateInfo } from './plugins/updateCheck.js'
import { getInstalledPluginInfo } from './plugins/versionInfo.js'
import {
  classifyBlockVersion,
  parseVoidFile,
  installMcpIntegration,
  uninstallMcpIntegration,
  getMcpStatus,
  MCP_SKILL_MARKDOWN,
} from '@voiden/executors'
import { loadEnvFile, parseEnvVarPair } from './envFile.js'
import { resolveCliEnv } from './envProfiles.js'
import { FileJar, cookieEnvironmentKey, readCookieFile } from '@voiden/executors'
import {
  appendSessionResults,
  loadSessionResults,
  clearSession,
} from './session.js'
import { shouldSaveRuntimeVars, saveRuntimeVars } from './savedVariables.js'
import type { RunResult, CliReportEntry } from './types.js'
import { printRequestResult, printRunSummary, printIterationHeader } from './cliPrint.js'
import type { IterationRow } from '@voiden/executors'
import { loadIterationData, planRunSteps, summarizeIterations, type IterationSummary } from './iterationRun.js'
import type { RunEntry } from './types.js'
import { CONTRACT_PLUGIN, loadContractSpec, summarizeContract, type ContractSpec, type ContractSummary } from './contract.js'

// ─────────────────────────────────────────────────────────────────────────────
// Exit codes — a stable, documented contract CI pipelines can branch on.
//
//   0  success — all requests passed
//   1  one or more requests failed (assertions/errors), or --bail /
//      --fail-on-error triggered — unchanged from prior releases
//   2  the runner could not execute the run at all: bad CLI args/flags,
//      missing files, missing plugins, invalid env — a pipeline/config
//      problem, not an API failure
//
// See CHANGELOG.md and docs.voiden.md/docs/developer-tools/voiden-runner/ci-cd
// ─────────────────────────────────────────────────────────────────────────────
const EXIT_SUCCESS = 0
const EXIT_RUN_FAILURE = 1
const EXIT_USAGE_ERROR = 2

/** JSON output schema version — bump whenever a field is renamed, removed, or
 *  reinterpreted (adding a field is not a breaking change and does not need a bump). */
const JSON_SCHEMA_VERSION = '1'

// ─────────────────────────────────────────────────────────────────────────────
// Spinner
// ─────────────────────────────────────────────────────────────────────────────

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

function startSpinner(label: string): () => void {
  if (!process.stdout.isTTY) return () => {}
  let frame = 0
  const interval = setInterval(() => {
    const spin = chalk.cyan(SPINNER_FRAMES[frame % SPINNER_FRAMES.length])
    process.stdout.write(`\r  ${spin}  ${chalk.gray(label)}   `)
    frame++
  }, 80)
  return () => {
    clearInterval(interval)
    process.stdout.write('\r' + ' '.repeat(label.length + 10) + '\r')
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Run output formatters
// ─────────────────────────────────────────────────────────────────────────────

const DIVIDER = chalk.gray('─'.repeat(64))

function printRunHeader(fileCount: number, pluginCount: number, iterationCount?: number): void {
  console.log()
  console.log(
    chalk.bold.white('  voiden-runner') +
    chalk.gray(` · ${fileCount} file${fileCount !== 1 ? 's' : ''}`) +
    (iterationCount !== undefined ? chalk.gray(` · ${iterationCount} iteration${iterationCount !== 1 ? 's' : ''}`) : '') +
    chalk.gray(` · ${pluginCount} plugin${pluginCount !== 1 ? 's' : ''} active`)
  )
  console.log(DIVIDER)
}

/**
 * Builds the `--json` / `--output-json` payload shape shared by `run` and
 * `report generate`. `schemaVersion` is the stable contract external tooling
 * codes against — see the exit-codes comment above for the versioning rule.
 */
function buildJsonReport(
  results: RunEntry[],
  extra: { totalDurationMs?: number; activePlugins?: string[]; iterations?: IterationSummary } = {},
  showSecrets = false,
  contract?: ContractSummary,
) {
  const passed = results.filter(r => r.result.success).length
  return {
    schemaVersion: JSON_SCHEMA_VERSION,
    summary: {
      total: results.length,
      passed,
      failed: results.length - passed,
      ...extra,
    },
    // Left out of the JSON when undefined (no request was checked against a spec).
    contract,
    // `iteration` is left out of the JSON when undefined (no --data file).
    requests: (showSecrets ? results : maskSecrets(results)).map(({ file, iteration, result }) => ({ file, iteration, ...result })),
  }
}

function printRunSummaryJson(
  results: RunEntry[],
  totalMs: number,
  activePlugins: string[],
  iterations?: IterationSummary,
  showSecrets = false,
  contract?: ContractSummary,
): void {
  const output = buildJsonReport(results, { totalDurationMs: totalMs, activePlugins, iterations }, showSecrets, contract)
  console.log(JSON.stringify(output, null, 2))
}

// ─────────────────────────────────────────────────────────────────────────────
// Changelog — voiden-runner ships its own CHANGELOG.md, versioned and released
// independently of the desktop app's in-app changelog.
// ─────────────────────────────────────────────────────────────────────────────

interface ChangelogEntry {
  version: string
  date?: string
  body: string[]
}

/** Split CHANGELOG.md into per-version entries on "## " headers (newest first, matching file order). */
function parseChangelog(content: string): ChangelogEntry[] {
  const lines = content.split('\n')
  const entries: ChangelogEntry[] = []
  let current: ChangelogEntry | null = null

  for (const line of lines) {
    const headerMatch = line.match(/^##\s+(\S+)(?:\s+-\s+(.+))?$/)
    if (headerMatch) {
      if (current) entries.push(current)
      current = { version: headerMatch[1], date: headerMatch[2]?.trim(), body: [] }
      continue
    }
    if (current) current.body.push(line)
  }
  if (current) entries.push(current)
  return entries
}

function renderChangelogEntry(entry: ChangelogEntry): void {
  const header = entry.date ? `${entry.version}  ${chalk.gray(entry.date)}` : entry.version
  console.log(chalk.bold.white(`  ${header}`))
  console.log(DIVIDER)
  for (const line of entry.body) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const sectionMatch = trimmed.match(/^###\s+(.+)$/)
    if (sectionMatch) {
      console.log()
      console.log(chalk.bold.cyan(`  ${sectionMatch[1]}`))
      continue
    }
    const bulletMatch = trimmed.match(/^-\s+(.+)$/)
    if (bulletMatch) {
      console.log(chalk.gray(`    ·  `) + bulletMatch[1])
      continue
    }
    console.log(`  ${trimmed}`)
  }
  console.log()
}

// ─────────────────────────────────────────────────────────────────────────────
// Plugin update notices — surfaced after `run` and `plugin` commands so users
// learn about newer registry versions without having to run `plugin list`.
// ─────────────────────────────────────────────────────────────────────────────

function printUpdateNotice(updates: PluginUpdateInfo[]): void {
  if (updates.length === 0) return
  console.log()
  console.log(chalk.yellow(`  ⬆  ${updates.length} plugin update${updates.length !== 1 ? 's' : ''} available`))
  for (const u of updates) {
    console.log(
      chalk.gray(`     ${chalk.bold(u.id.padEnd(24))} ${u.installedVersion} → ${chalk.green(u.latestVersion)}`)
    )
  }
  console.log(chalk.gray(`     Run: voiden-runner plugin update --all`))
}

/** Best-effort update check — never throws, never blocks command output on failure. */
async function notifyPluginUpdates(): Promise<void> {
  try {
    printUpdateNotice(await checkForPluginUpdates())
  } catch {
    // Informational only — ignore failures (e.g. offline)
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Project requirements status — scans the files a `run` just processed for
// plugin+version tagged blocks and compares against what's installed, in the
// same style as the update notice above, but against what THIS project
// declares rather than the latest registry release. No lockfile involved —
// re-scans the files live each time, so it's always accurate and never goes
// stale, at the cost of re-parsing on every run (files are already small
// text, so this is cheap). Individual mismatched requests already fail on
// their own (see checkBlockVersions in runner.ts); this is the consolidated,
// deduped-by-plugin view across the whole run, surfaced proactively even for
// files where every other block happened to succeed.
// ─────────────────────────────────────────────────────────────────────────────

interface ProjectRequirementIssue {
  pluginId: string
  requiredVersion: string
  installedVersion?: string
  status: 'not-installed' | 'disabled' | 'version-mismatch'
  files: string[]
}

function scanProjectRequirements(files: string[], cwd: string): ProjectRequirementIssue[] {
  // pluginId → version → files that declared it
  const usages = new Map<string, Map<string, Set<string>>>()
  for (const file of files) {
    let content: string
    try {
      content = readFileSync(file, 'utf-8')
    } catch {
      continue
    }
    for (const block of parseVoidFile(content)) {
      const pluginId = block.attrs?.pluginId
      const pluginVersion = block.attrs?.pluginVersion
      if (!pluginId || !pluginVersion) continue
      if (!usages.has(pluginId)) usages.set(pluginId, new Map())
      const versions = usages.get(pluginId)!
      if (!versions.has(pluginVersion)) versions.set(pluginVersion, new Set())
      versions.get(pluginVersion)!.add(relative(cwd, file))
    }
  }

  const issues: ProjectRequirementIssue[] = []
  for (const [pluginId, versions] of usages) {
    for (const [version, fileSet] of versions) {
      const installed = getInstalledPluginInfo(pluginId)
      const status = classifyBlockVersion({ pluginId, pluginVersion: version, blockType: '' }, installed)
      if (status === 'ok') continue
      issues.push({ pluginId, requiredVersion: version, installedVersion: installed?.version, status, files: [...fileSet] })
    }
  }
  return issues
}

function printProjectStatus(issues: ProjectRequirementIssue[]): void {
  if (issues.length === 0) return
  console.log()
  console.log(chalk.yellow(`  ⚠  ${issues.length} plugin${issues.length !== 1 ? 's' : ''} ${issues.length !== 1 ? "don't" : "doesn't"} match what this project needs`))
  for (const issue of issues) {
    const have =
      issue.status === 'not-installed' ? 'not installed'
      : issue.status === 'disabled' ? 'installed but disabled'
      : `v${issue.installedVersion} installed`
    console.log(chalk.gray(`     ${chalk.bold(issue.pluginId.padEnd(24))} requires v${issue.requiredVersion} or a newer compatible version — ${have}`))
    console.log(chalk.gray(`       used in: ${issue.files.join(', ')}`))
  }
  console.log(chalk.gray(`     Run: voiden-runner plugin install <name>@<version>`))
}

/** Best-effort — never throws, never blocks command output on failure. */
function notifyProjectStatus(files: string[], cwd: string): void {
  try {
    printProjectStatus(scanProjectRequirements(files, cwd))
  } catch {
    // Informational only
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CLI
// ─────────────────────────────────────────────────────────────────────────────

const pkgPath = resolve(join(dirname(fileURLToPath(import.meta.url)), '../package.json'))
const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))

program
  .name('voiden-runner')
  .description('Run .void files headlessly — REST, WebSocket, and gRPC')
  .version(pkg.version)

// ── voiden-runner changelog ───────────────────────────────────────────────────

program
  .command('changelog [version]')
  .description(
    'Show release notes for voiden-runner — versioned independently of the desktop app\n\n' +
    '  Examples:\n' +
    '    voiden-runner changelog            # full history\n' +
    '    voiden-runner changelog --latest   # most recent release only\n' +
    '    voiden-runner changelog 2.1.0       # a specific version\n'
  )
  .option('--latest', 'Show only the most recent release')
  .action((version: string | undefined, opts: { latest?: boolean }) => {
    const changelogPath = resolve(join(dirname(fileURLToPath(import.meta.url)), '../CHANGELOG.md'))
    if (!existsSync(changelogPath)) {
      console.error(chalk.red('  ✗  No CHANGELOG.md found for this install.'))
      process.exit(EXIT_USAGE_ERROR)
    }

    const entries = parseChangelog(readFileSync(changelogPath, 'utf-8'))
    if (entries.length === 0) {
      console.log(chalk.gray('  Changelog is empty.'))
      return
    }

    let toShow = entries
    if (version) {
      const normalized = version.replace(/^v/, '')
      const match = entries.find(e => e.version.replace(/^v/, '') === normalized)
      if (!match) {
        console.error(chalk.red(`  ✗  No changelog entry found for version "${version}".`))
        console.log(chalk.gray(`     Available: ${entries.map(e => e.version).join(', ')}`))
        process.exit(EXIT_USAGE_ERROR)
      }
      toShow = [match!]
    } else if (opts.latest) {
      toShow = [entries[0]]
    }

    console.log()
    console.log(chalk.bold.white('  voiden-runner changelog'))
    console.log()
    for (const entry of toShow) {
      renderChangelogEntry(entry)
    }
  })

/** The saved-cookie list that matches the environment chosen on the command line. */
function cliCookieKey(opts: { env?: string; profile?: string | boolean; environment?: string }, projectRoot: string): string {
  const profile = typeof opts.profile === 'string' ? opts.profile : undefined
  return cookieEnvironmentKey(projectRoot, profile, opts.env ? resolve(projectRoot, opts.env) : opts.environment)
}

// ── voiden-runner run ─────────────────────────────────────────────────────────

program
  .command('run <paths...>')
  .description(
    'Run .void files — accepts files, directories (recursive), or glob patterns\n\n' +
    '  Examples:\n' +
    '    voiden-runner run auth.void\n' +
    '    voiden-runner run ./requests/\n' +
    '    voiden-runner run auth.void users.void ./smoke/\n' +
    '    voiden-runner run ./ --env .env.staging --bail\n' +
    '    voiden-runner run ./ --profile staging --environment staging.eu\n' +
    '    voiden-runner run ./ --data users.csv\n' +
    '    voiden-runner run ./ --contract openapi.yaml --fail-on-contract\n'
  )
  .option('-e, --env <path>', 'Path to one plain .env file for variable substitution — for a file outside the project\'s profile convention (e.g. a CI-provided secrets path). Mutually exclusive with --profile.')
  .option('--profile [name]', 'Use a project env profile (.voiden/env-<profile>-{public,private}.yaml, or that profile\'s legacy .env* fallback) — the same profile system the MCP select_environment tool exposes to an agent, now reachable from the command line too. Bare --profile (no name) means "default". Mutually exclusive with --env.')
  .option('--environment <name>', 'Scope --profile to one named environment within it (e.g. "dev", or a dotted child like "staging.eu") instead of merging every environment together — only valid with --profile; a plain .env file (--env) has no named-environment concept to scope to')
  .option('--env-var <key=value>', 'Individual environment variable override (can be used multiple times)', (val, memo: string[]) => {
    memo.push(val)
    return memo
  }, [])
  .option('--data <file>', 'Run every file once per row of a .csv, .json or .yaml data file, with that row\'s columns available as {{data.<column>}} variables, in place of the files\' own data blocks')
  .option('--show-req', 'Print sent request headers and body for each request')
  .option('--show-res', 'Print response headers and body for each request')
  .option('--bail', 'Stop immediately on first failure and exit 1 (CI fast-fail)')
  .option('--stop-on-failure', 'Alias for --bail: stop on first failure, exit 1 (shell set -e friendly)')
  .option('--fail-on-error', 'Exit with code 1 if any request fails (runs all files first)')
  .option('--contract <spec>', 'Check every HTTP request and response against this OpenAPI 3 spec (a file or URL), and list its endpoints that no request tested. Without it, requests are checked against the spec they link to.')
  .option('--fail-on-contract', 'Fail requests that break their OpenAPI contract, and exit 1 if any did (runs all files first)')
  .option('--verbose', 'Print plugin and script logs')
  .option('--mask <name>', 'Also hide the value of this header, query parameter or body field in all output (can be used multiple times). Authorization, Cookie, api_key, password and similar names are hidden already.', (val: string, memo: string[]) => {
    memo.push(val)
    return memo
  }, [])
  .option('--show-secrets', 'Do not hide tokens, API keys, cookies and passwords in the terminal, --json or --output-json. CSV, HTML, JUnit and email reports stay masked.')
  .option('--json', 'Output results as JSON (suppresses normal output — useful for CI pipelines)')
  .option('--no-session', 'Completely stateless run — no variables are loaded from disk, shared between files, or saved')
  .option('--no-cookies', 'Do not store cookies from responses or send stored ones')
  .option('--output-json <file>', 'Write the full result object to a JSON file — pass to the next CLI, script, or tool')
  .option('--csv <path>', 'Export full report (request + response headers, bodies, assertions) to a CSV file')
  .option('--junit <path>', 'Export a JUnit XML report (one suite per file; no headers or bodies) for CI test dashboards')
  .option('--html <path>', 'Export a standalone HTML report (same layout as the email report, includes headers and bodies) to a file')
  .option('--mail', 'Send HTML report to address specified in VOIDEN_MAIL_TO env')
  .option('--mail-to <address>', 'Send HTML report to this email address')
  .option('--mail-from <address>', 'Sender address for the report email')
  .option('--mail-subject <subject>', 'Email subject line (default: auto-generated summary)')
  .option('--smtp-host <host>', 'SMTP server host')
  .option('--smtp-port <port>', 'SMTP server port')
  .option('--smtp-secure', 'Use TLS for SMTP (true/false)')
  .option('--smtp-user <user>', 'SMTP username')
  .option('--smtp-pass <pass>', 'SMTP password')
  .option('-k, --insecure', 'Disable TLS certificate verification for HTTPS requests')
  .option('--proxy <url>', 'Route HTTP/HTTPS requests through this proxy URL (overrides HTTP_PROXY/HTTPS_PROXY)')
  .addOption((() => {
    // Prevent Commander from treating --no-proxy <hosts> as a boolean negation of --proxy.
    const opt = new Option('--no-proxy <hosts>', 'Comma-separated host/domain patterns to bypass proxy (overrides NO_PROXY)')
    opt.negate = false
    opt.attributeName = () => 'noProxy'
    return opt
  })())
  .action(async (paths: string[], opts) => {
    // Priority order (lowest → highest):
    //   system env (process.env) → --env file → --env-var overrides
    //
    // System env is the base so GitHub Actions secrets, GitLab CI variables,
    // and any CI/CD platform vars are automatically available as {{KEY}}
    // without needing an --env file.
    const env: Record<string, string> = Object.fromEntries(
      Object.entries(process.env).filter(([, v]) => v !== undefined) as [string, string][]
    )

    // 1. Load --env file or --profile (overrides system)
    try {
      Object.assign(env, resolveCliEnv(opts, process.cwd(), env))
    } catch (err: any) {
      console.error(chalk.red(`  ✗  ${err.message}`))
      process.exit(EXIT_USAGE_ERROR)
    }

    // 2. Individual --env-var overrides
    if (opts.envVar && Array.isArray(opts.envVar)) {
      for (const pair of opts.envVar) {
        const parsed = parseEnvVarPair(pair)
        if (!parsed) {
          console.error(chalk.red(`  ✗  Invalid --env-var format: "${pair}" (expected key=value)`))
          process.exit(EXIT_USAGE_ERROR)
        }
        if (!parsed.key) {
          console.error(chalk.red(`  ✗  Invalid --env-var format: "${pair}" (key cannot be empty)`))
          process.exit(EXIT_USAGE_ERROR)
        }
        env[parsed.key] = parsed.value
      }
    }

    const resolvedFiles = await resolveFiles(paths)

    if (resolvedFiles.length === 0) {
      console.error(chalk.red('No .void files found at the given path(s)'))
      process.exit(EXIT_USAGE_ERROR)
    }

    // --data: every file runs once per row of the data file, in place of any
    // `data` block the files have of their own.
    let iterationRows: IterationRow[] | undefined
    if (opts.data) {
      try {
        iterationRows = loadIterationData(resolve(opts.data))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  ${err.message}`))
        process.exit(EXIT_USAGE_ERROR)
      }
    }
    const iterationCount = iterationRows?.length ?? 1

    let contract: ContractSpec | undefined
    if (opts.contract) {
      try {
        contract = await loadContractSpec(opts.contract)
      } catch (err: any) {
        console.error(chalk.red(`  ✗  ${err.message}`))
        process.exit(EXIT_USAGE_ERROR)
      }
    }
    // Without --data, a file with a `data` block runs once per row of its own data file.
    const steps = await planRunSteps(resolvedFiles, iterationRows, process.cwd())
    const perFileIterations = !iterationRows && steps.some(step => step.iteration !== undefined)

    // --stop-on-failure is a CI-friendly alias for --bail
    const stopOnFailure: boolean = opts.bail || opts.stopOnFailure

    // Mail settings — read from CLI options or merged env
    const mailTo = opts.mailTo || (opts.mail ? env.VOIDEN_MAIL_TO : undefined)
    const mailFrom = opts.mailFrom || env.VOIDEN_MAIL_FROM
    const mailSubject = opts.mailSubject || env.VOIDEN_MAIL_SUBJECT

    // SMTP settings — read from CLI options or merged env
    const smtpHost = opts.smtpHost || env.VOIDEN_SMTP_HOST || process.env.VOIDEN_SMTP_HOST
    const smtpPort = parseInt(opts.smtpPort || env.VOIDEN_SMTP_PORT || process.env.VOIDEN_SMTP_PORT || '0') || undefined
    const smtpSecure = opts.smtpSecure || (env.VOIDEN_SMTP_SECURE || process.env.VOIDEN_SMTP_SECURE) === 'true'
    const smtpUser = opts.smtpUser || env.VOIDEN_SMTP_USER || process.env.VOIDEN_SMTP_USER
    const smtpPass = opts.smtpPass || env.VOIDEN_SMTP_PASS || process.env.VOIDEN_SMTP_PASS

    // Validate mail options up-front so we fail fast before running requests
    if (opts.mail || opts.mailTo) {
      if (!mailTo) {
        console.error(chalk.red('  ✗  Mail error: no recipient found. Please provide --mail-to or set VOIDEN_MAIL_TO.'))
        process.exit(EXIT_USAGE_ERROR)
      }
      if (!smtpHost) {
        console.error(chalk.red('  ✗  Mail keys are missing. Please provide SMTP configuration (VOIDEN_SMTP_HOST).'))
        process.exit(EXIT_USAGE_ERROR)
      }
    }

    if (opts.showSecrets && opts.outputJson && mailTo) {
      console.error(chalk.red('  ✗  --show-secrets cannot be used when --output-json is attached to an email.'))
      process.exit(EXIT_USAGE_ERROR)
    }

    const runStart = Date.now()
    let anyFailed = false
    const allResults: RunEntry[] = []

    // In-memory runtime variables — shared across all files in this run.
    // Captured from {{$res.xxx}} runtime-variable blocks after each request.
    // Available as {{process.KEY}} in subsequent requests and via voiden.variables.get().
    const runtimeVars: Record<string, any> = {}

    // Load persisted runtime variables if not disabled
    const VARS_PATH = join(STORE_DIR, '.process.env.json')
    // True once the saved file was read, so a run that removes every variable still rewrites it.
    let loadedSavedVars = false
    if (opts.session && existsSync(VARS_PATH)) {
      try {
        const data = JSON.parse(readFileSync(VARS_PATH, 'utf-8'))
        loadedSavedVars = true
        Object.assign(runtimeVars, data)
        if (opts.verbose) console.log(chalk.gray(`  [vars] Loaded ${Object.keys(data).length} persisted variables from ${VARS_PATH}`))
      } catch {
        // Ignore if file is malformed
      }
    }

    // Load plugins once for the entire session — not once per file.
    const activePlugins = await loadEnabledPlugins(opts.verbose ?? false)

    // Without the plugin nothing would be checked, and the run would pass.
    if ((opts.contract || opts.failOnContract) && !activePlugins.includes(CONTRACT_PLUGIN)) {
      console.error(chalk.red(`  ✗  Contract checks need the "${CONTRACT_PLUGIN}" plugin, which is not installed or is disabled.`))
      console.error(chalk.gray(`     Run: voiden-runner plugin install ${CONTRACT_PLUGIN}`))
      process.exit(EXIT_USAGE_ERROR)
    }

    // Session mode uses the project's saved cookies (.voiden/cookies.json, shared with the app).
    // With --no-session each file gets its own jar in memory.
    const cookieJar = !opts.cookies || (opts.session && !readCookieFile(process.cwd()).enabled)
      ? false as const
      : opts.session
        ? new FileJar(process.cwd(), cliCookieKey(opts, process.cwd()))
        : undefined

    // Collect results — every file once, or once per data row (--data, or the
    // file's own `data` block). The row's values resolve as {{data.<column>}}
    // and leave env untouched. Runtime variables carry over from one
    // iteration to the next, as they do from file to file.
    for (let k = 0; k < steps.length; k++) {
      const step = steps[k]
      const { file, row, iteration } = step
      const progress = `[${step.fileIndex + 1}/${resolvedFiles.length}]  ${basename(file)}`
      const stopSpinner = opts.json ? () => {} : startSpinner(iteration ? `iteration ${iteration}/${step.iterationTotal}  ${progress}` : progress)

      try {
        if (step.error) throw new Error(step.error)
        // --no-session: each file is fully isolated — no vars flow from one file to another.
        // Session mode: all files share runtimeVars so captured vars chain across files.
        const fileVars = opts.session ? runtimeVars : {}
        const { results } = await runVoidFile(file, {
          env,
          data: row?.values,
          iteration: row && iteration && step.iterationTotal ? { index: iteration, total: step.iterationTotal, name: row.name } : undefined,
          verbose: opts.verbose,
          runtimeVars: fileVars,
          activePlugins,
          projectRoot: process.cwd(),
          network: {
            insecure: opts.insecure,
            proxy: opts.proxy,
            noProxy: opts.noProxy,
          },
          cookieJar,
          contract,
          failOnContract: opts.failOnContract,
        })
        stopSpinner()
        for (const { label, result } of results) {
          if (!result.success) anyFailed = true
          allResults.push({ file, label, iteration, iterationTotal: step.iterationTotal, iterationName: row?.name, result })
        }
      } catch (err: any) {
        stopSpinner()
        anyFailed = true
        allResults.push({
          file,
          iteration,
          iterationTotal: step.iterationTotal,
          iterationName: row?.name,
          result: {
            protocol: 'unknown',
            url: '',
            success: false,
            durationMs: 0,
            error: err?.message || String(err),
          },
        })
      }

      // --bail / --stop-on-failure: halt immediately, let shell set -e propagate
      if (stopOnFailure && anyFailed) {
        const skipped = steps.length - k - 1
        console.log()
        console.log(chalk.red(`  ✗  Stopped on first failure — ${skipped} remaining run(s) skipped`))
        console.log(chalk.gray('     (exit code 1 — shell set -e will abort the parent script)'))
        break
      }
    }

    for (const { result } of allResults) {
      if (opts.mask.length) result.secretNames = [...(result.secretNames ?? []), ...opts.mask]
    }

    // Save session results if not disabled
    if (opts.session) {
      appendSessionResults(allResults)
    }

    const totalMs = Date.now() - runStart

    // Save runtime variables if not disabled (see shouldSaveRuntimeVars for the empty case).
    if (opts.session && shouldSaveRuntimeVars(runtimeVars, loadedSavedVars)) {
      try {
        saveRuntimeVars(VARS_PATH, runtimeVars)
        if (!opts.json) console.log(chalk.gray(`  [vars] Saved ${Object.keys(runtimeVars).length} runtime variables to ${VARS_PATH}`))
      } catch (err: any) {
        if (opts.verbose) console.error(chalk.red(`  [vars] Failed to save runtime variables: ${err?.message}`))
      }
    }

    const iterationSummary = iterationRows || perFileIterations
      ? summarizeIterations(allResults, perFileIterations)
      : undefined
    const contractSummary = summarizeContract(allResults, contract)

    if (opts.json) {
      printRunSummaryJson(allResults, totalMs, activePlugins, iterationSummary, opts.showSecrets, contractSummary)
    } else {
      // Masked as one set, so a token from one request is also hidden where a later one repeats it.
      const printable = opts.showSecrets ? allResults : maskSecrets(allResults)
      printRunHeader(resolvedFiles.length, activePlugins.length, iterationRows?.length)
      for (let i = 0; i < allResults.length; i++) {
        const { file, iteration, result } = printable[i]
        const previous = allResults[i - 1]
        if (iteration !== undefined && (iteration !== previous?.iteration || file !== previous?.file && perFileIterations)) {
          printIterationHeader(iteration, allResults[i].iterationTotal ?? iterationCount, allResults[i].iterationName)
        }
        printRequestResult(result, file, i + 1, allResults.length, opts.showReq ?? false, opts.showRes ?? false, opts.verbose ?? false, opts.showSecrets)
      }
      printRunSummary(allResults, totalMs, iterationSummary, contractSummary)
    }

    // ── CSV export ────────────────────────────────────────────────────────────
    let savedCsvPath: string | undefined
    if (opts.csv) {
      try {
        savedCsvPath = exportToCsv(allResults, opts.csv)
        console.log(chalk.green(`  ✓  CSV report saved to ${savedCsvPath}`))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  Failed to write CSV: ${err?.message ?? String(err)}`))
      }
    }

    // ── JUnit XML export ──────────────────────────────────────────────────────
    // Success lines are suppressed under --json so stdout stays machine-readable.
    if (opts.junit) {
      try {
        const junitPath = exportToJunit(allResults, opts.junit)
        if (!opts.json) console.log(chalk.green(`  ✓  JUnit report saved to ${junitPath}`))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  Failed to write JUnit XML: ${err?.message ?? String(err)}`))
      }
    }

    // ── HTML export ───────────────────────────────────────────────────────────
    if (opts.html) {
      try {
        const htmlPath = exportToHtml(allResults, totalMs, opts.html, contractSummary)
        if (!opts.json) console.log(chalk.green(`  ✓  HTML report saved to ${htmlPath}`))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  Failed to write HTML: ${err?.message ?? String(err)}`))
      }
    }

    // ── Output JSON to file (before mail so it can be attached) ──────────────
    let savedJsonPath: string | undefined
    if (opts.outputJson) {
      const jsonData = buildJsonReport(allResults, { totalDurationMs: totalMs, activePlugins, iterations: iterationSummary }, opts.showSecrets, contractSummary)
      try {
        mkdirSync(dirname(opts.outputJson), { recursive: true })
        writeFileSync(opts.outputJson, JSON.stringify(jsonData, null, 2) + '\n', 'utf-8')
        savedJsonPath = opts.outputJson
        if (!opts.json) console.log(chalk.gray(`  ↳ Results written to ${opts.outputJson}`))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  Failed to write JSON: ${err?.message ?? String(err)}`))
      }
    }

    // ── Email report ──────────────────────────────────────────────────────────
    if (mailTo) {
      console.log(chalk.gray(`  ↑  Sending report to ${mailTo} …`))
      try {
        await sendMailReport(allResults, totalMs, {
          to:          mailTo,
          from:        mailFrom,
          subject:     mailSubject,
          smtpHost:    smtpHost!,
          smtpPort:    smtpPort,
          smtpSecure:  smtpSecure,
          smtpUser:    smtpUser,
          smtpPass:    smtpPass,
          csvPath:     savedCsvPath,
          jsonPath:    savedJsonPath,
          contract:    contractSummary,
        })
        console.log(chalk.green(`  ✓  Report sent to ${mailTo}`))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  Failed to send email: ${err?.message ?? String(err)}`))
      }
    }

    const nothingChecked = (opts.contract || opts.failOnContract) && !contractSummary?.checked
    if (nothingChecked) console.error(chalk.yellow('  ⚠  No request was checked against an OpenAPI spec.'))
    // A run that checked nothing has not shown that the contract holds.
    const contractBroken = opts.failOnContract && (nothingChecked || contractSummary?.failed || contractSummary?.notChecked)
    const shouldFail = ((opts.failOnError || stopOnFailure) && anyFailed) || contractBroken
    if (shouldFail && !opts.json) {
      const failedCount = allResults.filter(r => !r.result.success).length
      const reason = failedCount === 0 ? 'the contract was not checked' : `${failedCount} request${failedCount !== 1 ? 's' : ''} failed`
      console.log(chalk.red(`  ✗  Run failed — ${reason}. Exiting with code 1.`))
      console.log(chalk.gray('     (use this exit code in your shell script to abort on failure)'))
      console.log()
    }

    // Surface plugin update / project-requirements notices — skipped in --json mode so output stays machine-readable
    if (!opts.json) {
      await notifyPluginUpdates()
      notifyProjectStatus(resolvedFiles, process.cwd())
    }

    process.exit(shouldFail ? EXIT_RUN_FAILURE : EXIT_SUCCESS)
  })

// ── voiden-runner session ─────────────────────────────────────────────────────

const sessionCmd = program
  .command('session')
  .description('Manage the current run session')

sessionCmd
  .command('clear')
  .description('Clear all session data (results and runtime variables)')
  .action(() => {
    clearSession()
    console.log(chalk.yellow('  ✓  Full session cleared (results and runtime variables wiped)'))
  })

sessionCmd
  .command('vars')
  .description('List all persisted runtime variables')
  .action(() => {
    const VARS_PATH = join(STORE_DIR, '.process.env.json')
    if (!existsSync(VARS_PATH)) {
      console.log(chalk.gray('  No persisted runtime variables.'))
      return
    }
    try {
      const vars = JSON.parse(readFileSync(VARS_PATH, 'utf-8'))
      const keys = Object.keys(vars)
      if (keys.length === 0) {
        console.log(chalk.gray('  No persisted runtime variables.'))
        return
      }
      console.log()
      console.log(chalk.bold('  Persisted Runtime Variables'))
      console.log(DIVIDER)
      for (const key of keys) {
        const val = typeof vars[key] === 'object' ? JSON.stringify(vars[key]) : String(vars[key])
        console.log(`  ${chalk.bold(key.padEnd(24))} ${chalk.gray(val)}`)
      }
      console.log(DIVIDER)
      console.log()
    } catch {
      console.error(chalk.red('  ✗  Failed to read runtime variables file.'))
    }
  })

sessionCmd
  .command('status')
  .description('Show summary of current session')
  .action(() => {
    const results = loadSessionResults()
    const VARS_PATH = join(STORE_DIR, '.process.env.json')
    const varsCount = existsSync(VARS_PATH) ? Object.keys(JSON.parse(readFileSync(VARS_PATH, 'utf-8'))).length : 0

    console.log()
    console.log(chalk.bold('  Session Status'))
    console.log(DIVIDER)
    console.log(`  Accumulated results:    ${results.length} requests`)
    console.log(`  Runtime variables:      ${varsCount}`)
    console.log(DIVIDER)
    console.log()
  })

// ── voiden-runner report ──────────────────────────────────────────────────────

const reportCmd = program
  .command('report')
  .description('Show and generate reports from accumulated session results')
  .option('--show-req', 'Print sent request headers and body for each request')
  .option('--show-res', 'Print response headers and body for each request')
  .option('--verbose', 'Print plugin and script logs')
  .action((opts) => {
    const results = maskSecrets(loadSessionResults())
    if (results.length === 0) {
      console.error(chalk.red('  ✗  No results found in session. Run some .void files first.'))
      return
    }

    console.log()
    console.log(chalk.bold('  Session History'))
    console.log(DIVIDER)
    
    let totalDurationMs = 0
    for (let i = 0; i < results.length; i++) {
      const { file, result } = results[i]
      totalDurationMs += result.durationMs
      printRequestResult(result, file, i + 1, results.length, opts.showReq ?? false, opts.showRes ?? false, opts.verbose ?? false)
    }
    printRunSummary(results, totalDurationMs)
  })

reportCmd
  .command('clear')
  .description('Clear accumulated session results (history) only')
  .action(() => {
    const RESULTS_PATH = join(STORE_DIR, 'results.json')
    if (existsSync(RESULTS_PATH)) {
      unlinkSync(RESULTS_PATH)
      console.log(chalk.yellow('  ✓  Session results cleared (runtime variables preserved)'))
    } else {
      console.log(chalk.gray('  No session results to clear.'))
    }
  })

reportCmd
  .command('generate')
  .description('Generate reports from accumulated session results')
  .alias('gen')
  .option('-e, --env <path>', 'Path to .env or .yaml file for SMTP configuration')
  .option('--csv <path>', 'Export session results to a CSV file')
  .option('--junit <path>', 'Export session results as a JUnit XML report (one suite per file; no headers or bodies)')
  .option('--html <path>', 'Export session results as a standalone HTML report (includes headers and bodies)')
  .option('--output-json <file>', 'Write full result object to a JSON file (also attached to email if --mail is used)')
  .option('--mail', 'Send HTML report to VOIDEN_MAIL_TO (attaches --csv and/or --output-json if provided)')
  .option('--mail-to <address>', 'Send HTML report to this email address (attaches --csv and/or --output-json if provided)')
  .option('--mail-from <address>', 'Sender address for the report email')
  .option('--mail-subject <subject>', 'Email subject line')
  .option('--smtp-host <host>', 'SMTP server host')
  .option('--smtp-port <port>', 'SMTP server port')
  .option('--smtp-secure', 'Use TLS for SMTP (true/false)')
  .option('--smtp-user <user>', 'SMTP username')
  .option('--smtp-pass <pass>', 'SMTP password')
  .action(async (opts) => {
    const results = loadSessionResults()
    if (results.length === 0) {
      console.error(chalk.red('  ✗  No results found in session. Run some .void files first.'))
      process.exit(EXIT_USAGE_ERROR)
    }

    // Load optional .env for report SMTP settings
    const env: Record<string, string> = { ...process.env } as any
    if (opts.env) {
      const envPath = resolve(opts.env)
      if (existsSync(envPath)) {
        try {
          Object.assign(env, loadEnvFile(envPath))
        } catch {}
      }
    }

    const mailTo = opts.mailTo || (opts.mail ? env.VOIDEN_MAIL_TO : undefined)
    const mailFrom = opts.mailFrom || env.VOIDEN_MAIL_FROM
    const mailSubject = opts.mailSubject || env.VOIDEN_MAIL_SUBJECT

    if (opts.mail || opts.mailTo) {
      if (!mailTo) {
        console.error(chalk.red('  ✗  Mail error: no recipient found. Please provide --mail-to or set VOIDEN_MAIL_TO.'))
        process.exit(EXIT_USAGE_ERROR)
      }
      const smtpHost = opts.smtpHost || env.VOIDEN_SMTP_HOST
      if (!smtpHost) {
        console.error(chalk.red('  ✗  Mail keys are missing. Please provide SMTP configuration (VOIDEN_SMTP_HOST).'))
        process.exit(EXIT_USAGE_ERROR)
      }
    }

    if (!opts.csv && !opts.junit && !opts.html && !opts.outputJson && !mailTo) {
      console.log(chalk.gray(`  Session has ${results.length} accumulated results. Specify --csv, --junit, --html or --output-json to generate a report.`))
      return
    }

    let savedCsvPath: string | undefined
    if (opts.csv) {
      try {
        savedCsvPath = exportToCsv(results, opts.csv)
        console.log(chalk.green(`  ✓  CSV report saved to ${savedCsvPath}`))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  Failed to write CSV: ${err?.message ?? String(err)}`))
      }
    }

    if (opts.junit) {
      try {
        const junitPath = exportToJunit(results, opts.junit)
        console.log(chalk.green(`  ✓  JUnit report saved to ${junitPath}`))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  Failed to write JUnit XML: ${err?.message ?? String(err)}`))
      }
    }

    if (opts.html) {
      try {
        // Session results have no wall-clock run time; sum the per-request durations.
        const sessionMs = results.reduce((sum, r) => sum + r.result.durationMs, 0)
        const htmlPath = exportToHtml(results, sessionMs, opts.html)
        console.log(chalk.green(`  ✓  HTML report saved to ${htmlPath}`))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  Failed to write HTML: ${err?.message ?? String(err)}`))
      }
    }

    let savedJsonPath: string | undefined
    if (opts.outputJson) {
      const jsonData = buildJsonReport(results)
      try {
        mkdirSync(dirname(opts.outputJson), { recursive: true })
        writeFileSync(opts.outputJson, JSON.stringify(jsonData, null, 2) + '\n', 'utf-8')
        savedJsonPath = opts.outputJson
        console.log(chalk.gray(`  ↳ Results written to ${opts.outputJson}`))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  Failed to write JSON: ${err?.message ?? String(err)}`))
      }
    }

    if (mailTo) {
      // SMTP settings — read from CLI options or environment
      const smtpHost = opts.smtpHost || env.VOIDEN_SMTP_HOST || process.env.VOIDEN_SMTP_HOST
      const smtpPort = parseInt(opts.smtpPort || env.VOIDEN_SMTP_PORT || process.env.VOIDEN_SMTP_PORT || '0') || undefined
      const smtpSecure = opts.smtpSecure || (env.VOIDEN_SMTP_SECURE || process.env.VOIDEN_SMTP_SECURE) === 'true'
      const smtpUser = opts.smtpUser || env.VOIDEN_SMTP_USER || process.env.VOIDEN_SMTP_USER
      const smtpPass = opts.smtpPass || env.VOIDEN_SMTP_PASS || process.env.VOIDEN_SMTP_PASS

      if (!smtpHost) {
        console.error(chalk.red('  ✗  SMTP configuration required for email reports.'))
        console.log(chalk.gray('     Set VOIDEN_SMTP_HOST in your environment or use --smtp-host.'))
        process.exit(EXIT_USAGE_ERROR)
      }

      console.log(chalk.gray(`  ↑  Sending session report to ${mailTo} …`))
      try {
        await sendMailReport(results, 0, {
          to:          mailTo,
          from:        mailFrom,
          subject:     mailSubject || `Voiden Session Report (${results.length} requests)`,
          smtpHost:    smtpHost!,
          smtpPort:    smtpPort,
          smtpSecure:  smtpSecure,
          smtpUser:    smtpUser,
          smtpPass:    smtpPass,
          csvPath:     savedCsvPath,
          jsonPath:    savedJsonPath,
        })
        console.log(chalk.green(`  ✓  Report sent to ${mailTo}`))
      } catch (err: any) {
        console.error(chalk.red(`  ✗  Failed to send email: ${err?.message ?? String(err)}`))
      }
    }
  })

// Splits a `name` or `name@version` CLI arg. Plugin ids are plain slugs (no
// leading `@`), so splitting on the first `@` is unambiguous.
function parsePluginTarget(raw: string): { name: string; pinVersion?: string } {
  const at = raw.indexOf('@')
  if (at <= 0) return { name: raw }
  return { name: raw.slice(0, at), pinVersion: raw.slice(at + 1) }
}

// ── voiden-runner plugin ──────────────────────────────────────────────────────

const pluginCmd = program
  .command('plugin')
  .description('Manage plugins for .void file execution')

// voiden-runner plugin install [names...] --all
pluginCmd
  .command('install [names...]')
  .description(
    'Install one or more plugins, or all core plugins\n\n' +
    '  --all installs all core plugins only. Community plugins must be installed by name.\n' +
    '  Pin an exact version with name@version (e.g. after `voiden-runner lock`, or to\n' +
    '  match a "Block ... requires plugin X vY" error).\n\n' +
    '  Examples:\n' +
    '    voiden-runner plugin install --all\n' +
    '    voiden-runner plugin install voiden-scripting\n' +
    '    voiden-runner plugin install voiden-rest-api@1.4.7\n'
  )
  .option('--all', 'Install all core plugins (community plugins must be installed by name)')
  .action(async (rawNames: string[], opts) => {
    const corePlugins = await getCorePlugins()
    const communityPlugins = await fetchCommunityPlugins()

    const targets: { name: string; pinVersion?: string }[] = opts.all
      ? corePlugins.map(p => ({ name: p.name }))
      : rawNames.map(parsePluginTarget)

    if (targets.length === 0) {
      console.error(chalk.red('Specify plugin name(s) or use --all'))
      console.log(chalk.gray('  Core: ' + corePlugins.map(p => p.name).join(', ')))
      if (communityPlugins.length > 0) {
        console.log(chalk.gray('  Community (install by name): ' + communityPlugins.map(p => p.id).join(', ')))
      }
      process.exit(EXIT_USAGE_ERROR)
    }

    let installedCount = 0
    for (const { name, pinVersion } of targets) {
      const foundCoreDef = await findPlugin(name)
      const foundCommDef = !foundCoreDef ? findCommunityPlugin(name, communityPlugins) : undefined
      if (!foundCoreDef && !foundCommDef) {
        console.log(chalk.yellow(`  ⚠  Unknown plugin "${name}" — skipped`))
        continue
      }
      // A pinned version overrides the registry's "latest" default — this is what
      // makes the fix-it command in version-mismatch errors ("plugin install x@y")
      // actually able to install the exact version a file declares.
      const coreDef = foundCoreDef && pinVersion ? { ...foundCoreDef, version: pinVersion } : foundCoreDef
      const commDef = foundCommDef && pinVersion ? { ...foundCommDef, version: pinVersion } : foundCommDef

      // Core plugins: only download if not already bundled/cached — unless a
      // specific version was pinned, in which case always fetch that version.
      if (coreDef && (pinVersion || !hasCoreRunner(name))) {
        process.stdout.write(`  ↓  Downloading runner for ${chalk.bold(name)} …`)
        try {
          const ok = await downloadCoreRunner(coreDef.name, coreDef.repo, coreDef.runnerAsset, coreDef.version, false)
          process.stdout.write('\r' + ' '.repeat(60) + '\r')
          if (!ok) {
            console.log(chalk.red(`  ✗  No "${coreDef.runnerAsset}" asset in release v${coreDef.version} for "${name}"`))
            continue
          }
        } catch (err: any) {
          process.stdout.write('\r' + chalk.red(`  ✗  Failed to download runner for "${name}": ${err?.message ?? String(err)}\n`))
          continue
        }
      }

      // Community plugins: download runner.js from the GitHub release first
      if (commDef) {
        process.stdout.write(`  ↓  Downloading runner for ${chalk.bold(name)} …`)
        try {
          const result = await installCommunityRunner(commDef)
          if (result === 'no-runner') {
            process.stdout.write('\r' + chalk.yellow(`  ⚠  No runner.js in release for "${name}" — skipped\n`))
            continue
          }
          setPluginVersion(name, commDef.version)
          process.stdout.write('\r' + ' '.repeat(60) + '\r') // clear the line
        } catch (err: any) {
          process.stdout.write('\r' + chalk.red(`  ✗  Failed to download runner for "${name}": ${err?.message ?? String(err)}\n`))
          continue
        }
      }

      const description = coreDef ? coreDef.description : commDef!.description
      const fresh = installPlugin(name, coreDef?.version ?? commDef?.version)
      if (fresh) {
        console.log(chalk.green(`  ✓  Installed`) + chalk.bold(` ${name}`) + chalk.gray(`  —  ${description}`))
        installedCount++
      } else if (pinVersion) {
        // Re-running install with an explicit pin (e.g. to fix a version-mismatch)
        // should still record the newly-downloaded version even if already "installed".
        setPluginVersion(name, coreDef?.version ?? commDef?.version ?? pinVersion)
        console.log(chalk.green(`  ✓  Installed`) + chalk.bold(` ${name}@${pinVersion}`))
        installedCount++
      } else {
        console.log(chalk.gray(`  ·  Already installed`) + ` ${name}`)
      }
    }

    if (installedCount > 0) {
      console.log()
      console.log(chalk.gray(`  ${installedCount} plugin(s) installed. State saved to ~/.voiden/plugins.json`))
    }

    await notifyPluginUpdates()
  })

// voiden-runner plugin update [names...] --all
pluginCmd
  .command('update [names...]')
  .description(
    'Update installed plugins to the latest registry version\n\n' +
    '  --all updates every installed plugin that has a newer version available.\n\n' +
    '  Examples:\n' +
    '    voiden-runner plugin update --all\n' +
    '    voiden-runner plugin update voiden-scripting\n' +
    '    voiden-runner plugin update apyhub-explorer voiden-scripting\n'
  )
  .option('--all', 'Update every installed plugin that has a newer version available')
  .action(async (names: string[], opts) => {
    const updates = await checkForPluginUpdates()
    if (updates.length === 0) {
      console.log(chalk.gray('  All installed plugins are up to date.'))
      return
    }

    const targets: string[] = opts.all ? updates.map(u => u.id) : names
    if (targets.length === 0) {
      console.log(chalk.yellow(`  ${updates.length} update${updates.length !== 1 ? 's' : ''} available — specify plugin name(s) or use --all:`))
      printUpdateNotice(updates)
      return
    }

    const corePlugins = await getCorePlugins()
    const communityPlugins = await fetchCommunityPlugins()

    let updatedCount = 0
    for (const name of targets) {
      const update = updates.find(u => u.id === name)
      if (!update) {
        const known = readStore().installedPlugins[name]
        console.log(known
          ? chalk.gray(`  ·  ${name} is already up to date — skipped`)
          : chalk.yellow(`  ⚠  Plugin "${name}" is not installed — skipped`));
        continue
      }

      process.stdout.write(`  ↓  Updating ${chalk.bold(name)} to v${update.latestVersion} …`)
      try {
        if (update.type === 'core') {
          const def = corePlugins.find(p => p.name === name)
          if (!def) throw new Error('plugin no longer in core registry')
          const ok = await downloadCoreRunner(def.name, def.repo, def.runnerAsset, def.version, false)
          process.stdout.write('\r' + ' '.repeat(60) + '\r')
          if (!ok) {
            console.log(chalk.red(`  ✗  No "${def.runnerAsset}" asset in release v${update.latestVersion} for "${name}"`))
            continue
          }
        } else {
          const def = communityPlugins.find(p => p.id === name)
          if (!def) throw new Error('plugin no longer in community registry')
          const result = await installCommunityRunner(def)
          process.stdout.write('\r' + ' '.repeat(60) + '\r')
          if (result === 'no-runner') {
            console.log(chalk.red(`  ✗  No runner.js in release v${update.latestVersion} for "${name}"`))
            continue
          }
          setPluginVersion(name, update.latestVersion)
        }
        console.log(
          chalk.green(`  ✓  Updated`) + chalk.bold(` ${name}`) +
          chalk.gray(`  ${update.installedVersion} → ${update.latestVersion}`)
        )
        updatedCount++
      } catch (err: any) {
        process.stdout.write('\r' + ' '.repeat(60) + '\r')
        console.log(chalk.red(`  ✗  Failed to update "${name}": ${err?.message ?? String(err)}`))
      }
    }

    if (updatedCount > 0) {
      console.log()
      console.log(chalk.gray(`  ${updatedCount} plugin(s) updated.`))
    }
  })

// voiden-runner plugin uninstall [names...] --all
pluginCmd
  .command('uninstall [names...]')
  .description(
    'Remove one or more installed plugins, or all installed plugins\n\n' +
    '  Examples:\n' +
    '    voiden-runner plugin uninstall voiden-scripting\n' +
    '    voiden-runner plugin uninstall apyhub-explorer voiden-scripting\n' +
    '    voiden-runner plugin uninstall --all\n'
  )
  .option('--all', 'Uninstall all installed plugins (core and community)')
  .action(async (names: string[], opts: { all?: boolean }) => {
    // Core plugins are bundled and enabled by default — they may never have
    // an explicit store record even though they're clearly active, so --all
    // (and named uninstalls of a bundled plugin) must include the full core
    // registry, not just names that already happen to have a store record.
    const corePlugins = await getCorePlugins()
    const coreNames = new Set(corePlugins.map(p => p.name))

    const targets: string[] = opts.all
      ? [...new Set([...coreNames, ...getAllInstalledPlugins().map(p => p.name)])]
      : names

    if (targets.length === 0) {
      console.error(chalk.red('  Specify plugin name(s) or use --all'))
      process.exit(EXIT_USAGE_ERROR)
      return
    }

    let removedCount = 0
    for (const name of targets) {
      const removed = uninstallPlugin(name, coreNames.has(name))
      if (removed) {
        console.log(chalk.green(`  ✓  Uninstalled`) + ` ${name}`)
        removedCount++
      } else {
        console.log(chalk.yellow(`  ⚠  Plugin "${name}" is not installed`))
      }
    }

    if (removedCount > 1) {
      console.log()
      console.log(chalk.gray(`  ${removedCount} plugin(s) uninstalled.`))
    }
  })

// voiden-runner plugin enable [name] --all
pluginCmd
  .command('enable [name]')
  .description(
    'Enable a previously disabled plugin\n\n' +
    '  Examples:\n' +
    '    voiden-runner plugin enable voiden-scripting\n' +
    '    voiden-runner plugin enable --all\n'
  )
  .option('--all', 'Enable all disabled plugins (core and community)')
  .action(async (name: string | undefined, opts: { all?: boolean }) => {
    if (opts.all) {
      const store = readStore()
      // Re-enable all explicitly disabled plugins (core + community) — but not
      // uninstalled ones; bringing those back requires an explicit `plugin
      // install`, not a blanket --all enable.
      const disabled = Object.entries(store.installedPlugins)
        .filter(([, r]) => !r.enabled && !r.uninstalled)
        .map(([n]) => n)
      // Also ensure all core plugins that were never in the store are treated as enabled (default)
      const disabledCoreNotInStore: string[] = []
      if (disabled.length === 0 && disabledCoreNotInStore.length === 0) {
        console.log(chalk.gray('  All plugins are already enabled.'))
        return
      }
      for (const n of disabled) {
        setPluginEnabled(n, true)
        console.log(chalk.green(`  ✓  Enabled`) + ` ${n}`)
      }
      console.log(chalk.gray(`  ${disabled.length} plugin(s) enabled.`))
      return
    }
    if (!name) {
      console.error(chalk.red('  Specify a plugin name or use --all'))
      process.exit(EXIT_USAGE_ERROR)
    }
    const communityPlugins = await fetchCommunityPlugins()
    const commDef = findCommunityPlugin(name, communityPlugins)
    if (commDef && !hasCommunityRunner(name)) {
      console.log(chalk.red(`  ✗  Cannot enable "${name}" — runner not installed`))
      console.log(chalk.gray(`     Run: voiden-runner plugin install ${name}`))
      process.exit(EXIT_USAGE_ERROR)
    }
    setPluginEnabled(name, true)
    console.log(chalk.green(`  ✓  Enabled`) + ` ${name}`)
  })

// voiden-runner plugin disable [name] --all
pluginCmd
  .command('disable [name]')
  .description(
    'Disable a plugin without uninstalling it\n\n' +
    '  Examples:\n' +
    '    voiden-runner plugin disable voiden-scripting\n' +
    '    voiden-runner plugin disable --all\n'
  )
  .option('--all', 'Disable all plugins (core and community)')
  .action(async (name: string | undefined, opts: { all?: boolean }) => {
    const corePlugins = await getCorePlugins()
    if (opts.all) {
      // Disable all core plugins
      for (const def of corePlugins) {
        setPluginEnabled(def.name, false)
        console.log(chalk.yellow(`  ·  Disabled`) + ` ${def.name}`)
      }
      // Disable all installed community plugins
      const store = readStore()
      const coreNames = new Set(corePlugins.map(p => p.name))
      const communityNames = Object.keys(store.installedPlugins).filter(n => !coreNames.has(n))
      for (const n of communityNames) {
        setPluginEnabled(n, false)
        console.log(chalk.yellow(`  ·  Disabled`) + ` ${n}`)
      }
      const total = corePlugins.length + communityNames.length
      console.log(chalk.gray(`  ${total} plugin(s) disabled.`))
      return
    }
    if (!name) {
      console.error(chalk.red('  Specify a plugin name or use --all'))
      process.exit(EXIT_USAGE_ERROR)
      return
    }
    setPluginEnabled(name, false)
    console.log(chalk.yellow(`  ·  Disabled`) + ` ${name}`)
    if (await findPlugin(name)) {
      console.log(chalk.gray(`     Core plugin disabled. Re-enable with: voiden-runner plugin enable ${name}`))
    }
  })

// voiden-runner plugin list
pluginCmd
  .command('list')
  .description('List all available and installed plugins')
  .action(async () => {
    const store = readStore()
    const corePlugins = await getCorePlugins()
    const communityPlugins = await fetchCommunityPlugins()

    // Per-plugin "update available" badge — compares the version recorded at
    // install/download time against the registry's current version.
    const updateBadge = (id: string, latestVersion: string): string => {
      const installedVersion = store.installedPlugins[id]?.version
      if (!installedVersion || installedVersion === latestVersion) return ''
      return chalk.yellow(`  ⬆ v${latestVersion} available`)
    }

    console.log()
    console.log(chalk.bold('  Core plugins') + chalk.gray('  (from VoidenHQ/plugin-registry)'))
    console.log(DIVIDER)

    for (const def of corePlugins) {
      const record = store.installedPlugins[def.name]
      let statusBadge: string
      if (record?.uninstalled) {
        statusBadge = chalk.gray('  not installed')
      } else if (record !== undefined && !record.enabled) {
        statusBadge = chalk.yellow('  · disabled')
      } else if (!hasCoreRunner(def.name)) {
        // "enabled" (the plugins.json bit, or no record = default-enabled) is not the
        // same as "usable" — loadEnabledPlugins() also requires an actual runner.js,
        // bundled in this package install or cached in ~/.voiden/extensions/. Reporting
        // "✓ enabled" here regardless would silently disagree with what run_request /
        // the MCP server can actually load, which is exactly the confusing state this
        // command exists to surface.
        statusBadge = chalk.gray('  not installed  [no runner]')
      } else {
        statusBadge = chalk.green('  ✓ enabled')
      }
      console.log(`  ${chalk.bold(def.name.padEnd(24))}${statusBadge}${updateBadge(def.name, def.version)}`)
      console.log(chalk.gray(`    ${def.description}`))
    }

    // ── Community plugins ───────────────────────────────────────────────────
    console.log()
    if (communityPlugins.length === 0) {
      console.log(chalk.bold('  Community plugins') + chalk.gray('  (could not fetch — check your connection)'))
      console.log(DIVIDER)
    } else {
      console.log(chalk.bold('  Community plugins') + chalk.gray('  (from VoidenHQ/plugin-registry)'))
      console.log(DIVIDER)
      for (const def of communityPlugins) {
        const installed = store.installedPlugins[def.id]
        let statusBadge: string
        if (!installed) {
          statusBadge = chalk.gray('  not installed')
        } else if (installed.enabled) {
          statusBadge = chalk.green('  ✓ enabled')
        } else {
          statusBadge = chalk.yellow('  · disabled')
        }
        const runnerBadge = hasCommunityRunner(def.id) ? '' : chalk.gray('  [no runner]')
        console.log(
          `  ${chalk.bold(def.id.padEnd(24))}${statusBadge}${runnerBadge}${updateBadge(def.id, def.version)}` +
          chalk.gray(`  v${def.version}`) +
          chalk.gray(`  by ${def.author}`)
        )
        console.log(chalk.gray(`    ${def.description}`))
      }
    }

    const knownIds = new Set([
      ...corePlugins.map(p => p.name),
      ...communityPlugins.map(p => p.id),
    ])
    const extras = getAllInstalledPlugins().filter(p => !knownIds.has(p.name))
    if (extras.length > 0) {
      console.log()
      console.log(chalk.bold('  Installed (external)'))
      console.log(DIVIDER)
      for (const p of extras) {
        const badge = p.enabled ? chalk.green('  ✓ enabled') : chalk.yellow('  · disabled')
        console.log(`  ${chalk.bold(p.name.padEnd(24))}${badge}`)
      }
    }

    const updates = await checkForPluginUpdates()
    if (updates.length > 0) {
      console.log()
      console.log(chalk.gray(`  Run: voiden-runner plugin update --all  (${updates.length} update${updates.length !== 1 ? 's' : ''} available)`))
    }

    console.log()
  })

// ── voiden-runner mcp ─────────────────────────────────────────────────────────
//
// Enables the AI-agent loop for CLI-only users (no Voiden app installed):
// registers @voiden/mcp with Claude Code / Codex, and installs a
// standalone skill teaching the run/verify/write-back workflow. The Voiden
// app's own Settings toggle does the equivalent for desktop users, reusing
// the same registration helpers from mcpInstall.ts.

function resolveMcpTargets(opts: { claude?: boolean; codex?: boolean }): { claude: boolean; codex: boolean } {
  // Default to both when neither flag is given — a single command should be
  // enough to "just enable this".
  if (!opts.claude && !opts.codex) return { claude: true, codex: true }
  return { claude: Boolean(opts.claude), codex: Boolean(opts.codex) }
}

const mcpCmd = program
  .command('mcp')
  .description('Enable AI-agent integration — registers this project\'s fixed-tools MCP server and installs a run/verify skill')

mcpCmd
  .command('install')
  .description(
    'Register this project with Claude Code and/or Codex — points .mcp.json / config.toml at ' +
    '`voiden-runner mcp serve` (the same 6 fixed tools, standalone, no other Voiden package ' +
    'required), and installs a skill teaching the run/verify/write-back loop.\n\n' +
    '  Examples:\n' +
    '    voiden-runner mcp install                                    # both Claude Code and Codex\n' +
    '    voiden-runner mcp install --claude                           # Claude Code only\n' +
    '    voiden-runner mcp install -p ./my-project                    # register against a specific project dir (default: cwd)\n' +
    '    voiden-runner mcp install --local-server ./dist/index.js     # point at a local build instead of npx\n'
  )
  .option('--claude', 'Install for Claude Code only')
  .option('--codex', 'Install for Codex only')
  .option('-p, --project <path>', 'Project directory to register the MCP server against', '.')
  .option('--local-server <path>', 'Use `node <path> mcp serve` instead of `npx -y @voiden/runner@<this version> mcp serve` — for testing against a local build')
  .action((opts) => {
    const targets = resolveMcpTargets(opts)
    // Pin to the exact version of this CLI the user is running `mcp install`
    // from — never a bare, unpinned `npx -y @voiden/runner`. Unpinned resolves
    // to whatever npm's "latest" dist-tag happens to point at, which can sit
    // far behind the actively-developed prerelease line this MCP tooling
    // actually lives on (e.g. "latest" stuck on a stable 2.2.0 cut from
    // before write_result/list_requests/the plugin registry existed, while
    // real fixes ship under the "beta" tag) — every agent session would
    // silently run that stale version forever, with no way to notice short of
    // diffing tool output against what this CLI's own docs say it does.
    // Pinning to what's actually installed right now is deterministic: it's
    // exactly what was tested when `mcp install` ran, and picks up newer
    // fixes the moment the user updates this CLI and re-runs `mcp install`.
    const serverCommand = opts.localServer
      ? { command: 'node', args: [resolve(opts.localServer), 'mcp', 'serve', resolve(opts.project)] }
      : { command: 'npx', args: ['-y', `@voiden/runner@${pkg.version}`, 'mcp', 'serve', resolve(opts.project)] }
    let installed: string[]
    try {
      installed = installMcpIntegration(opts.project, targets, MCP_SKILL_MARKDOWN, serverCommand)
    } catch (err: any) {
      console.error(chalk.red(`  ✗  ${err.message}`))
      process.exit(EXIT_USAGE_ERROR)
    }
    if (installed.length === 0) {
      console.log(chalk.yellow('  Nothing to install.'))
      return
    }
    console.log()
    for (const target of installed) {
      console.log(chalk.green(`  ✓  ${target === 'claude' ? 'Claude Code' : 'Codex'}`) + chalk.gray(`  —  skill installed, fixed-tools MCP server registered for ${resolve(opts.project)}`))
    }
    if (opts.localServer) {
      console.log(chalk.gray(`  Using local build: node ${serverCommand.args[0]}`))
    } else {
      console.log(chalk.gray(`  Pinned to this CLI's version: @voiden/runner@${pkg.version}`))
    }
    console.log()
    console.log(chalk.gray('  Restart Claude Code / Codex (or run /mcp) to pick up the new server.'))
  })

mcpCmd
  .command('uninstall')
  .description('Remove the MCP server registration and skill installed by `mcp install`')
  .option('--claude', 'Remove Claude Code integration only')
  .option('--codex', 'Remove Codex integration only')
  .option('-p, --project <path>', 'Project directory to unregister the MCP server from', '.')
  .action((opts) => {
    const targets = resolveMcpTargets(opts)
    const removed = uninstallMcpIntegration(opts.project, targets)
    if (removed.length === 0) {
      console.log(chalk.yellow('  Nothing to remove.'))
      return
    }
    for (const target of removed) {
      console.log(chalk.green(`  ✓  Removed`) + chalk.gray(` ${target === 'claude' ? 'Claude Code' : 'Codex'} integration`))
    }
  })

mcpCmd
  .command('status')
  .description('Show whether the MCP server + skill are installed for this project')
  .option('-p, --project <path>', 'Project directory to check', '.')
  .action((opts) => {
    const status = getMcpStatus(opts.project)
    console.log()
    console.log(chalk.bold('  Claude Code'))
    console.log(`    skill installed:     ${status.claude.skillInstalled ? chalk.green('yes') : chalk.gray('no')}`)
    console.log(`    server registered:   ${status.claude.serverRegistered ? chalk.green('yes') : chalk.gray('no')}`)
    console.log()
    console.log(chalk.bold('  Codex'))
    console.log(`    skill installed:      ${status.codex.skillInstalled ? chalk.green('yes') : chalk.gray('no')}`)
    console.log(`    server registered:   ${status.codex.serverRegistered ? chalk.green('yes') : chalk.gray('no')}`)
    console.log()
  })

mcpCmd
  .command('serve [path]')
  .description(
    'Serve this project as an MCP server — the same tools @voiden/mcp exposes ' +
    '(list/run/write plus declared /tool capabilities), over stdio (default) or HTTP.\n\n' +
    '  Examples:\n' +
    '    voiden-runner mcp serve                          # stdio, current directory\n' +
    '    voiden-runner mcp serve ./api                     # stdio, specific project\n' +
    '    voiden-runner mcp serve --http --port 3900         # HTTP on 127.0.0.1:3900\n' +
    '    voiden-runner mcp serve --check                   # dry run — print what would be served, no live server\n'
  )
  .option('--http', 'Serve over streamable HTTP instead of stdio')
  .option('-p, --port <port>', 'HTTP port (only with --http)', '3000')
  .option('--host <host>', 'HTTP bind address (only with --http) — binding beyond 127.0.0.1 is a real exposure risk', '127.0.0.1')
  .option('-e, --env <path>', 'Path to one plain .env file for variable substitution — for a file outside the project\'s profile convention. Mutually exclusive with --profile.')
  .option('--profile [name]', 'Use a project env profile (.voiden/env-<profile>-{public,private}.yaml, or its legacy .env* fallback) — same profile system the select_environment tool exposes to an agent, as the server\'s initial env before any select_environment call. Bare --profile means "default". Mutually exclusive with --env.')
  .option('--environment <name>', 'Scope --profile to one named environment within it (e.g. "dev", or a dotted child like "staging.eu") — only valid with --profile; a plain .env file (--env) has no named-environment concept to scope to')
  .option('--check', 'Print what would be served and exit, without starting a live server')
  .action(async (path: string | undefined, opts) => {
    const projectRoot = resolve(path ?? '.')

    const env: Record<string, string> = Object.fromEntries(
      Object.entries(process.env).filter(([, v]) => v !== undefined) as [string, string][]
    )
    try {
      Object.assign(env, resolveCliEnv(opts, projectRoot, env))
    } catch (err: any) {
      console.error(chalk.red(`  ✗  ${err.message}`))
      process.exit(EXIT_USAGE_ERROR)
    }

    if (opts.check) {
      // Dry run — no live server. Same underlying decision function real
      // serving uses, so this can never disagree with what actually gets
      // registered.
      const activePlugins = await loadEnabledPlugins()
      const decisions = await planServedTools(projectRoot, env, activePlugins)
      console.log(`\n${decisions.length} /tool block(s) found in ${projectRoot}\n`)
      for (const d of decisions) {
        if (d.excluded) {
          console.log(`  [EXCLUDED] ${d.tool.name}`)
          for (const reason of d.excludedReasons ?? []) console.log(`      ${reason}`)
          continue
        }
        const label = d.served ? (d.descriptionNote ? `SERVED (${d.status!.state})` : 'SERVED') : 'WITHDRAWN'
        console.log(`  [${label}] ${d.tool.name} — ${d.status!.state}${d.status!.note ? `: ${d.status!.note}` : ''}`)
      }
      console.log(chalk.gray(`  (plus the 6 fixed tools: list_void_files, list_requests, run_request, write_result, list_environments, select_environment)`))
      console.log()
      const anyFailing = decisions.some((d) => d.excluded || d.status?.state === 'failing')
      process.exit(anyFailing ? EXIT_RUN_FAILURE : EXIT_SUCCESS)
    }

    // Verification (real network calls) runs exactly once here, regardless
    // of transport — never repeated per HTTP request below.
    const activePlugins = await loadEnabledPlugins()
    const decisions = await planServedTools(projectRoot, env, activePlugins)
    const commitSha = getCommitSha(projectRoot)
    const servedCount = decisions.filter((d) => d.served).length
    const definition: McpServerDefinition = {
      name: 'voiden-runner',
      version: '1.0.0',
      register: (server, { runtimeVars, selectedEnv }) => {
        registerFixedTools(server, projectRoot, runtimeVars, activePlugins, selectedEnv)
        registerToolsFromDecisions(server, decisions, env, runtimeVars, activePlugins, commitSha, projectRoot)
      },
    }

    if (opts.http) {
      const port = Number(opts.port)
      const host = opts.host
      const httpServer = createHttpServer(createMcpHttpServing(definition).handle)
      httpServer.listen(port, host, () => {
        console.error(chalk.green(`  ✓  voiden-runner mcp serve — listening on http://${host}:${port}/mcp`))
        console.error(chalk.gray(`     ${servedCount} tool(s) served (plus list_void_files, list_requests, run_request, write_result, list_environments, select_environment)`))
        if (host !== '127.0.0.1' && host !== 'localhost') {
          console.error(chalk.red(`  ⚠  Bound to ${host} — reachable beyond this machine. Make sure that's intended.`))
        }
      })
      // No process.exit() — stays alive until Ctrl-C, same as the stdio path below.
    } else {
      // stdio: one persistent server for the process lifetime — stdout is
      // reserved for the JSON-RPC stream, so nothing gets printed there.
      // Startup info goes to stderr only, same discipline @voiden/mcp's
      // own entrypoint already follows (it prints nothing).
      serveMcpStdio(definition)
    }
  })

// ── voiden-runner tool ────────────────────────────────────────────────────────
//
// Discovery + verification for /tool blocks (voiden-mcp-tool plugin) — the
// standalone CLI surface for the same discoverTools/verifyTools functions
// @voiden/mcp will use for live agent-serving. No scheduling here:
// `cadence` on a verify entry is a tag `--cadence` filters by, not something
// this command enforces timing for — that's a human/CI decision, same as
// deciding when to run `voiden-runner run` at all.

const toolCmd = program
  .command('tool')
  .description('Discover and verify /tool blocks — capabilities declared for AI agents')

toolCmd
  .command('list [paths...]')
  .description('List every /tool block found under the given path(s) (default: current directory) — does not execute anything')
  .option('--json', 'Output as JSON')
  .action(async (paths: string[], opts) => {
    const targets = paths.length > 0 ? paths : ['.']
    const allTools: ToolDef[] = []
    const activePlugins = await loadEnabledPlugins()
    for (const p of targets) {
      allTools.push(...await discoverTools(resolve(p), { activePlugins }))
    }

    if (opts.json) {
      console.log(JSON.stringify(allTools, null, 2))
      return
    }

    if (allTools.length === 0) {
      console.log(chalk.yellow('  No /tool blocks found.'))
      return
    }

    console.log()
    for (const tool of allTools) {
      console.log(chalk.bold(`  ${tool.name}`) + chalk.gray(`  —  ${relative(process.cwd(), tool.filePath)}${tool.sectionLabel ? ` [${tool.sectionLabel}]` : ''}`))
      if (tool.description) console.log(chalk.gray(`    ${tool.description}`))
      // onFailure is per verify-entry now, not one tool-wide setting —
      // summarize instead of showing a single (no-longer-existing) value.
      const onFailureValues = new Set(tool.verifies.map((v) => v.onFailure || 'withdraw'))
      const onFailureSummary = tool.verifies.length === 0 ? '—' : onFailureValues.size === 1 ? [...onFailureValues][0] : 'mixed'
      console.log(chalk.gray(`    params: ${tool.params.length}   verifies: ${tool.verifies.length}   on-failure: ${onFailureSummary}`))
      console.log()
    }
  })

toolCmd
  .command('verify [paths...]')
  .description(
    "Run each /tool block's verification requests and report verified / unverified / failing.\n\n" +
    '  Examples:\n' +
    '    voiden-runner tool verify\n' +
    '    voiden-runner tool verify ./api/ --cadence nightly\n' +
    '    voiden-runner tool verify --json --write\n'
  )
  .option('--cadence <tag>', 'Only run verification requests tagged with this cadence — omit to run every entry regardless of tag')
  .option('--json', 'Output as JSON (suppresses normal output — useful for CI)')
  .option('--write', 'Write the computed status back into each /tool block. Off by default — verification always recomputes fresh and never trusts a stale write-back')
  .option('-e, --env <path>', 'Path to one plain .env file for variable substitution — for a file outside the project\'s profile convention. Mutually exclusive with --profile.')
  .option('--profile [name]', 'Use a project env profile (.voiden/env-<profile>-{public,private}.yaml, or its legacy .env* fallback). Bare --profile means "default". Mutually exclusive with --env.')
  .option('--environment <name>', 'Scope --profile to one named environment within it (e.g. "dev", or a dotted child like "staging.eu") — only valid with --profile; a plain .env file (--env) has no named-environment concept to scope to')
  .action(async (paths: string[], opts) => {
    const targets = paths.length > 0 ? paths : ['.']

    const env: Record<string, string> = Object.fromEntries(
      Object.entries(process.env).filter(([, v]) => v !== undefined) as [string, string][]
    )
    try {
      Object.assign(env, resolveCliEnv(opts, process.cwd(), env))
    } catch (err: any) {
      console.error(chalk.red(`  ✗  ${err.message}`))
      process.exit(EXIT_USAGE_ERROR)
    }

    const activePlugins = await loadEnabledPlugins()
    const allTools: ToolDef[] = []
    for (const p of targets) {
      allTools.push(...await discoverTools(resolve(p), { activePlugins }))
    }

    if (allTools.length === 0) {
      if (opts.json) console.log(JSON.stringify({ tools: [], issues: [] }, null, 2))
      else console.log(chalk.yellow('  No /tool blocks found.'))
      process.exit(EXIT_SUCCESS)
    }

    const { validTools, issues } = await validateTools(resolve(targets[0]), allTools)
    const statuses = await verifyTools(validTools, { cadence: opts.cadence, env, activePlugins, projectRoot: resolve(targets[0]) })

    if (opts.write) {
      for (const status of statuses) {
        try {
          upsertToolStatus(status.tool.filePath, status.tool.toolBlockUid, { state: status.state, note: status.note })
        } catch (err: any) {
          console.error(chalk.red(`  ✗  Failed to write status for "${status.tool.name}": ${err?.message ?? String(err)}`))
        }
      }
    }

    const anyFailing = statuses.some(s => s.state === 'failing') || issues.length > 0

    if (opts.json) {
      console.log(JSON.stringify({ tools: statuses, issues }, null, 2))
    } else {
      console.log()

      // Structurally excluded tools (§1.6) — reported distinctly from a
      // verification failure: this is "the contract itself doesn't add up,"
      // not "the contract's proof failed." Neither ran nor counted below.
      const excludedNames = [...new Set(issues.map(i => i.tool.name))]
      for (const name of excludedNames) {
        console.log(`  ${chalk.red('✗ excluded')}   ${chalk.bold(name)}`)
        for (const issue of issues.filter(i => i.tool.name === name)) {
          console.log(chalk.gray(`      [${issue.check}] ${issue.message}`))
        }
        console.log()
      }

      for (const status of statuses) {
        const icon =
          status.state === 'verified'   ? chalk.green('✓ verified  ') :
          status.state === 'failing'    ? chalk.red('✗ failing   ') :
                                           chalk.yellow('○ unverified')
        console.log(`  ${icon}  ${chalk.bold(status.tool.name)}` + chalk.gray(`  —  ${relative(process.cwd(), status.tool.filePath)}${status.tool.sectionLabel ? ` [${status.tool.sectionLabel}]` : ''}`))
        if (status.note) console.log(chalk.gray(`      ${status.note}`))
        for (const r of status.results) {
          const rIcon = r.passed ? chalk.green('✓') : chalk.red('✗')
          console.log(`      ${rIcon} ${r.entry.role}: ${r.entry.sectionLabel}` + (r.reason ? chalk.gray(`  (${r.reason})`) : ''))
        }
        console.log()
      }

      const verified = statuses.filter(s => s.state === 'verified').length
      const unverified = statuses.filter(s => s.state === 'unverified').length
      const failing = statuses.filter(s => s.state === 'failing').length
      console.log(chalk.bold(`  ${statuses.length} tool(s)`) + chalk.gray(` — ${chalk.green(verified + ' verified')}, ${chalk.yellow(unverified + ' unverified')}, ${chalk.red(failing + ' failing')}`) + (excludedNames.length > 0 ? chalk.red(`, ${excludedNames.length} excluded`) : ''))
      if (opts.write) console.log(chalk.gray('  Status written back into each /tool block.'))
      console.log()
    }

    process.exit(anyFailing ? EXIT_RUN_FAILURE : EXIT_SUCCESS)
  })

// ── voiden-runner export ──────────────────────────────────────────────────────

const exportCmd = program
  .command('export')
  .description('Export .void requests to other formats')

exportCmd
  .command('openapi [path]')
  .description(
    'Build an OpenAPI 3.1 spec from every .void file under a folder (default: current folder)\n\n' +
    '  Each REST request becomes an operation: path/query/header tables become parameters,\n' +
    '  body blocks the request body, auth blocks security schemes, and saved responses examples.\n\n' +
    '  Examples:\n' +
    '    voiden-runner export openapi                      # YAML to stdout\n' +
    '    voiden-runner export openapi ./api -o openapi.json\n' +
    '    voiden-runner export openapi --format json --title "Orders API"'
  )
  .option('-o, --output <file>', 'Write the spec to a file instead of stdout (format follows the extension)')
  .option('-f, --format <format>', 'yaml or json (default: yaml, or json for a .json --output)')
  .option('--title <title>', 'info.title of the spec', 'Voiden API')
  .option('--api-version <version>', 'info.version of the spec', '1.0.0')
  .option('--project-root <dir>', 'Root that linked blocks resolve against (default: the exported folder)')
  .action(async (inputPath: string | undefined, opts: { output?: string; format?: string; title: string; apiVersion: string; projectRoot?: string }) => {
    const target = resolve(inputPath ?? '.')
    if (!existsSync(target)) {
      console.error(chalk.red(`  ✗  Path not found: ${target}`))
      process.exit(EXIT_USAGE_ERROR)
    }

    let format
    try {
      format = openApiFormatFor(opts.format, opts.output)
    } catch (err) {
      console.error(chalk.red(`  ✗  ${(err as Error).message}`))
      process.exit(EXIT_USAGE_ERROR)
    }

    const result = await exportOpenApiFromPath(target, {
      format,
      title: opts.title,
      version: opts.apiVersion,
      projectRoot: opts.projectRoot ? resolve(opts.projectRoot) : undefined,
    })

    // Warnings go to stderr so `export openapi > spec.yaml` stays a clean spec.
    for (const w of result.warnings) console.error(chalk.yellow(`  ⚠  ${w.file}: ${w.message}`))

    if (opts.output) {
      const out = resolve(opts.output)
      mkdirSync(dirname(out), { recursive: true })
      writeFileSync(out, result.text, 'utf-8')
      console.error(chalk.green(`  ✓  ${result.operationCount} operation(s) from ${result.fileCount} file(s) written to ${out}`))
    } else {
      process.stdout.write(result.text)
    }

    process.exit(result.fileCount === 0 ? EXIT_USAGE_ERROR : EXIT_SUCCESS)
  })

program.parse()
