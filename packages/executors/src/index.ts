export { replaceEnvVars } from './env.js'
export type { WebSocketRequest, GrpcRequest, RunResult } from './types.js'
export { executeWebSocket } from './websocket.js'
export { executeGrpc } from './grpc.js'
export type { GrpcCallRequest, GrpcCallResult, GrpcStatus, GrpcTransport } from './grpcCall.js'
export { callGrpc } from './grpcCall.js'
export type { McpOperation, McpRequest, McpOperationResult } from './mcp.js'
export { executeMcpOperation } from './mcp.js'

export type { SecureRequestAdapter, SecureHandoffResult, SecureHttpResult, SecureRequestResult } from './secureRequest.js'
export { describeRequestError } from './requestError.js'
export { executeSecureRequest, tlsOverride, hasHttpHeader, deleteHttpHeader, addDefaultHttpHeaders, getFileMimeType } from './secureRequest.js'

export {
  UnresolvedVariablesError,
  assertNoUnresolvedTemplates,
  formatUnresolvedVariablesError,
  validateResolvedStrings,
} from './unresolvedVariables.js'

export type {
  ClientCertificateProfile,
  ClientCertificateConnectOptions,
  ResolvedClientCertificate,
  ResolveClientCertificateParams,
} from './clientCertificates.js'
export {
  CERTIFICATES_FILE,
  ClientCertificateError,
  parseCertificateProfiles,
  hostMatchesPattern,
  selectClientCertificateProfile,
  resolveClientCertificate,
  describeKeyLoadError,
  loadClientCertificateProfile,
  readCertificateProfiles,
  serializeCertificateProfiles,
  RESERVED_PROFILE_NAMES,
} from './clientCertificates.js'

export type { RequestAuth, ExecutorAuthType, PreparedAuth } from './auth/index.js'
export { EXECUTOR_AUTH_TYPES, isExecutorAuth } from './auth/index.js'

export type { StoredCookie, CookiePair, CookieJarAdapter, CookieOperation, SameSiteContext } from './cookies/jar.js'
export { MemoryJar, matchCookies, storeResponseCookies, applyCookieOperations } from './cookies/jar.js'
export type { CookieFile } from './cookies/fileStore.js'
export { FileJar, COOKIES_FILE, cookieEnvironmentKey, readCookieFile, writeCookieFile, setCookieJarEnabled } from './cookies/fileStore.js'

export * from './pipeline/index.js'

export type { HeadlessEditor, RequestBuildHandler, ResponseProcessHandler } from './orchestrator.js'
export { RequestOrchestrator, requestOrchestrator } from './orchestrator.js'

export type { DeclaredBlockVersion, BlockVersionStatus, InstalledPluginInfo } from './blockVersioning.js'
export { classifyBlockVersion, blockVersionMismatchKind } from './blockVersioning.js'

// .void file parsing — shared by @voiden/runner (execution) and the Voiden
// app (validating externally-written files), so it lives here rather than
// in either of those.
export type { Block, VoidSection } from './voidParser.js'
export { parseVoidFile, parseVoidFileSections, groupBlocksIntoSections } from './voidParser.js'

// linkedBlock / linkedFile resolution — headless counterpart to the app's
// expandLinkedBlocks.ts, used by @voiden/runner so imported blocks/sections
// resolve the same way when executing a .void file outside the app.
export type { LinkedBlockResolver } from './linkedBlocks.js'
export { resolveLinkedBlocks, resolveLinkedFiles, getBlocksForSection } from './linkedBlocks.js'

// Shared `.voiden-inherited.void` rules — used by the app's request engine and
// the headless runner so both inherit the same blocks the same way.
export type { InheritableBlock, InjectInheritedBlocksOptions } from './inheritedConfig.js'
export {
  INHERITED_CONFIG_FILENAME,
  NON_INHERITABLE_BLOCK_TYPES,
  markInheritedBlock,
  selectEffectiveAuthBlock,
  injectInheritedBlocks,
  prioritizeEffectiveAuth,
} from './inheritedConfig.js'
export { inheritedChainDirs, resolveInheritedChain } from './inheritedChain.js'

// AI-agent integration (MCP server registration + skill install) — shared by
// @voiden/runner's `mcp` CLI command and the Voiden app's Settings toggle.
export type { ServerCommand, McpTargets, McpStatus } from './mcpInstall.js'
export {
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
} from './mcpInstall.js'

export { MCP_SKILL_MARKDOWN } from './skillContent.js'

export type {
  ScriptKeyValueItem,
  ScriptHeadersInput,
  ScriptSendRequestOptions,
  ScriptResponseCookie,
  ScriptResponse,
} from './scriptRequest.js'
export {
  normalizeScriptKeyValueList,
  parseSetCookieHeaders,
  normalizeScriptRequest,
  toScriptResponse,
  executeScriptRequest,
} from './scriptRequest.js'

export type { IterationRow, IterationDataFormat } from './iterationData.js'
export {
  iterationDataFormat,
  parseIterationData,
  parseCsvIterationData,
  parseJsonIterationData,
  parseYamlIterationData,
  resolveDataVariables,
} from './iterationData.js'
export type { DataBlockAttrs, DataRowContext } from './dataBlock.js'
export {
  DATA_BLOCK_TYPE,
  findDataBlock,
  resolveDataSourcePath,
  loadIterationData,
  loadIterationDataAsync,
  dataColumns,
  previewRowIndex,
  dataRowContext,
} from './dataBlock.js'

export type { OpenApiExportFile, OpenApiExportOptions, OpenApiExportResult, OpenApiExportWarning } from './openapiExport.js'
export { exportOpenApi } from './openapiExport.js'
