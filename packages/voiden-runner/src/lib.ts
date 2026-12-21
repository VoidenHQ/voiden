/**
 * Library entry point for @voiden/runner.
 *
 * index.ts is the CLI (commander) entry point, wired via package.json's "bin".
 * This file is the programmatic surface for other packages in the monorepo
 * (e.g. @voiden/mcp) to import directly, wired via "main"/"exports".
 */

export { runVoidFile, getRequestPreview, findRequestBlock } from './runner.js'
export type { RunOptions, SectionResult, RunFileResult, RawRequestInfo } from './runner.js'
export { createCliElectron, createCliScriptSendRequest, replaceCliVariables } from './cliElectron.js'
export type { CliElectron } from './cliElectron.js'
export {
  createCliDispatcher,
  ensureUndiciAgent,
  isHostBypassed,
  resolveCliExtraCa,
  resolveCliProxyForUrl,
  resolveCliTlsDisabled,
} from './dispatcher.js'
export type { CliNetworkOptions, ResolvedCliProxy } from './dispatcher.js'

export { collectVoidFiles, resolveFiles } from './discovery.js'

export { buildResponseBlockText, upsertResponseBlock } from './resultBlock.js'

export { loadEnabledPlugins } from './plugins/loader.js'

export { loadEnvFile } from './envFile.js'

export { resolveCliEnv, resolveEnvProfile, discoverEnvProfiles, EnvCliOptsError } from './envProfiles.js'
export type { EnvCliOpts, EnvProfileInfo } from './envProfiles.js'

// Data-driven runs (`run --data <file>`) — shared with the bundled `voiden run`.
// The data file parser lives in @voiden/executors, shared with the app.
export { iterationDataFormat, parseIterationData, parseCsvIterationData, parseJsonIterationData, parseYamlIterationData, resolveDataVariables } from '@voiden/executors'
export type { IterationRow, IterationDataFormat } from '@voiden/executors'
export { loadIterationData, planRunSteps, readFileDataRows, summarizeIterations } from './iterationRun.js'
export type { RunStep } from './iterationRun.js'
export type { IterationSummary } from './iterationRun.js'

export type { RunResult, RunEntry, CliReportEntry } from './types.js'

export { discoverTools, verifyTools, validateTools, upsertToolStatus, registerDynamicTools, registerToolsFromDecisions, planServedTools, getCommitSha, registerMcpToolCapabilityProvider } from './mcpToolCapability.js'
export type { ToolState, ToolVerifyResult, ToolStatus, ToolValidationIssue, DiscoverToolsOptions, VerifyToolsOptions, ToolStatusRecord, ServeDecision, McpToolCapabilityProvider, VerifyEntryCacheRecord, VerifyEntryCache, PlanServedToolsOptions } from './mcpToolCapability.js'
export type { ToolDef, ToolExtraction, ToolParamDef, ToolVerifyEntry, ToolVerifyRole, ToolVerifyMode, ToolOnFailure, ToolAnnotations, ToolExtractFn } from './toolRegistry.js'

export { buildMcpServer, registerFixedTools } from './mcpServing.js'
export { createMcpSessionStore, type McpSessionStore } from './mcpSessions.js'
export type { BuildMcpServerOptions } from './mcpServing.js'
export { createMcpHttpServing, serveMcpStdio } from './mcpServer.js'
export type { McpHttpServing, McpServerDefinition, McpServerState, McpToolRegistrar, RegisterMcpTools, SelectedEnv } from './mcpServer.js'

// Opt-in — NOT part of registerFixedTools/buildMcpServer's shared tool set,
// see managementTools.ts's own doc comment for why. Lets a caller give an
// agent write access to the local plugin cache (install/update) on top of
// the 6 fixed tools everyone gets.
export { registerPluginManagementTools, autoInstallMissingRunners } from './plugins/managementTools.js'
export { setBundledRunnersDirs } from './plugins/bundledRunners.js'

// Shared CLI pretty-printing for a RunResult — same --show-req/--show-res
// detail and per-request formatting `voiden-runner run` itself uses,
// exported so other CLIs (the bundled `voiden run` in apps/electron) can
// render identical output instead of reimplementing it.
export { maskSecrets } from './report/maskSecrets.js'
export { printRequestResult, printRunSummary, printIterationHeader } from './cliPrint.js'

// .void parsing, AI-agent integration (MCP registration + the standalone
// "voiden-mcp" skill installed alongside the app's own richer "voiden"
// skill) — all live in @voiden/executors, shared with the Voiden app, and
// re-exported here so existing imports of these from @voiden/runner
// (e.g. @voiden/mcp) keep working unchanged.
export {
  parseVoidFile,
  parseVoidFileSections,
  registerClaudeMcpServer,
  unregisterClaudeMcpServer,
  upsertCodexMcpSection,
  removeCodexMcpSection,
  installClaudeSkill,
  uninstallClaudeSkill,
  installCodexSkill,
  uninstallCodexSkill,
  installMcpIntegration,
  uninstallMcpIntegration,
  getMcpStatus,
  MCP_SKILL_MARKDOWN,
} from '@voiden/executors'
export type { Block, VoidSection, McpTargets, McpStatus } from '@voiden/executors'
