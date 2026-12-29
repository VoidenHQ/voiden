/**
 * OAuth 2.0 auth support for headless runs (`voiden-runner`).
 *
 * Supports the machine-to-machine grants that need no browser:
 *   • client_credentials
 *   • password
 *   • refresh_token
 *
 * Tokens are requested from the block's token_url, cached per run keyed by
 * `variablePrefix`, and reused until `expires_in` elapses (then refreshed with
 * the returned refresh token when there is one, otherwise re-acquired).
 *
 * The browser flows (authorization_code, implicit) and auth types the runner
 * cannot apply headlessly fail the request before it is sent.
 */

import { createCliDispatcher, ensureUndiciAgent, type CliNetworkOptions } from './dispatcher.js'

function replaceEnvVarsFallback(text: string, env: Record<string, string>): string {
  return text.replace(/\{\{([^}]+)\}\}/g, (match, key) => env[key.trim()] ?? match)
}

export interface OAuth2AuthConfig {
  grantType: string
  tokenUrl: string
  clientId: string
  clientSecret: string
  scope: string
  username: string
  password: string
  refreshToken: string
  clientAuthMethod: string
  customParams: string
  variablePrefix: string
  addTokenTo: string
  headerPrefix: string
}

export interface OAuth2Token {
  accessToken: string
  tokenType?: string
  expiresIn?: number
  refreshToken?: string
}

interface CachedOAuth2Token extends OAuth2Token {
  expiresAt?: number
}

export type OAuth2TokenCache = Map<string, CachedOAuth2Token>

export interface OAuth2TokenOptions {
  /** Resolve `{{ENV}}` / `{{process.x}}` / `{{data.x}}` placeholders. */
  resolve: (text: string) => string
  /** Run-scoped cache keyed by variablePrefix. */
  cache: OAuth2TokenCache
  network?: CliNetworkOptions
  env?: Record<string, string>
}

/** Auth block types already applied by core plugins (or by this module). */
const HEADLESS_AUTH_TYPES = new Set([
  'bearer',
  'basic',
  'apiKey',
  'oauth2',
  'awsSignature',
  'hawk',
  'digest',
  'ntlm',
])

export const SUPPORTED_OAUTH2_GRANTS = ['client_credentials', 'password', 'refresh_token'] as const

export function isHeadlessAuthType(authType: string): boolean {
  return HEADLESS_AUTH_TYPES.has(authType)
}

export function isSupportedOAuth2Grant(grantType: string): boolean {
  return (SUPPORTED_OAUTH2_GRANTS as readonly string[]).includes(grantType)
}

// ─── Run-scoped token cache ───────────────────────────────────────────────────

const cachesByRun = new WeakMap<object, OAuth2TokenCache>()

/** The token cache shared by every section (and file) using the same runtime-variables map. */
export function oauth2CacheFor(runKey: object): OAuth2TokenCache {
  let cache = cachesByRun.get(runKey)
  if (!cache) {
    cache = new Map()
    cachesByRun.set(runKey, cache)
  }
  return cache
}

// ─── Auth block parsing ───────────────────────────────────────────────────────

function nodeText(node: any): string {
  if (!node) return ''
  if (typeof node === 'string') return node
  if (typeof node.text === 'string') return node.text
  if (Array.isArray(node.content)) return node.content.map(nodeText).join('')
  return ''
}

function extractAuthRows(block: any): Array<{ key: string; value: string; enabled: boolean }> {
  const rows: Array<{ key: string; value: string; enabled: boolean }> = []
  if (!Array.isArray(block?.content)) return rows

  for (const child of block.content) {
    if (child?.type !== 'table') continue

    if (Array.isArray(child.content)) {
      for (const tableRow of child.content) {
        if (tableRow?.type !== 'tableRow') continue
        const cells = Array.isArray(tableRow.content) ? tableRow.content : []
        const key = nodeText(cells[0]).trim()
        const value = nodeText(cells[1]).trim()
        if (key) rows.push({ key, value, enabled: tableRow.attrs?.disabled !== true })
      }
      continue
    }

    if (Array.isArray(child.rows)) {
      for (const r of child.rows) {
        if (Array.isArray(r?.row) && r.row.length >= 2) {
          const key = String(r.row[0] ?? '').trim()
          const value = String(r.row[1] ?? '').trim()
          if (key) rows.push({ key, value, enabled: r.attrs?.disabled !== true })
        }
      }
    }
  }

  return rows
}

/**
 * The auth block that applies to a section: local block wins unless it is
 * `inherit`/`none`, in which case an imported one is used (same rule as the
 * app's parseAuthNode).
 */
export function findEffectiveAuthBlock(blocks: any[]): any | undefined {
  const auths = blocks.filter((b) => b?.type === 'auth')
  if (auths.length === 0) return undefined
  const local = auths.find((a) => !a.attrs?.importedFrom)
  const localType = local?.attrs?.authType
  const useInherited = !localType || localType === 'inherit' || localType === 'none'
  return useInherited
    ? (auths.find((a) => a.attrs?.importedFrom && a.attrs.authType !== 'inherit' && a.attrs.authType !== 'none') ?? local)
    : local
}

function parseOAuth2Attrs(raw: unknown): Record<string, any> {
  if (!raw) return {}
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  return typeof raw === 'object' ? (raw as Record<string, any>) : {}
}

export function parseOAuth2Config(authBlock: any): OAuth2AuthConfig {
  const rows: Record<string, string> = {}
  for (const row of extractAuthRows(authBlock)) {
    if (row.enabled) rows[row.key] = row.value
  }
  const attrs = parseOAuth2Attrs(authBlock?.attrs?.oauth2Config)
  const pick = (keys: string[], fallback = '') => {
    for (const key of keys) {
      const value = rows[key] ?? attrs[key]
      if (value !== undefined && value !== null && String(value) !== '') return String(value)
    }
    return fallback
  }

  return {
    grantType: String(attrs.grantType || 'authorization_code'),
    tokenUrl: pick(['token_url', 'tokenUrl']),
    clientId: pick(['client_id', 'clientId']),
    clientSecret: pick(['client_secret', 'clientSecret']),
    scope: pick(['scope']),
    username: pick(['username']),
    password: pick(['password']),
    refreshToken: pick(['refresh_token', 'refreshToken']),
    clientAuthMethod: String(attrs.clientAuthMethod || 'client_secret_post'),
    customParams: String(attrs.customParams || ''),
    variablePrefix: String(attrs.variablePrefix || 'oauth2'),
    addTokenTo: String(attrs.addTokenTo || 'header'),
    headerPrefix: String(attrs.headerPrefix || ''),
  }
}

// ─── Token acquisition ────────────────────────────────────────────────────────

function unresolvedIn(text: string): string[] {
  const names: string[] = []
  for (const match of text.matchAll(/\{\{([^}]+)\}\}/g)) {
    const name = match[1]?.trim()
    if (name) names.push(name)
  }
  return names
}

function parseCustomParams(raw: string): Record<string, string> {
  const result: Record<string, string> = {}
  if (!raw.trim()) return result
  for (const pair of raw.split('&')) {
    const eq = pair.indexOf('=')
    if (eq === -1) continue
    let key: string
    try { key = decodeURIComponent(pair.slice(0, eq).trim()) } catch { key = pair.slice(0, eq).trim() }
    const value = pair.slice(eq + 1).trim()
    if (key) result[key] = value
  }
  return result
}

function requiredFields(config: OAuth2AuthConfig): string[] {
  const missing: string[] = []
  if (!config.tokenUrl) missing.push('token_url')
  if (!config.clientId) missing.push('client_id')
  if (config.grantType === 'password') {
    if (!config.username) missing.push('username')
    if (!config.password) missing.push('password')
  }
  if (config.grantType === 'refresh_token' && !config.refreshToken) {
    missing.push('refresh_token')
  }
  return missing
}

function resolveConfig(config: OAuth2AuthConfig, resolve: (text: string) => string): OAuth2AuthConfig {
  const fields: Array<keyof OAuth2AuthConfig> = [
    'tokenUrl', 'clientId', 'clientSecret', 'scope',
    'username', 'password', 'refreshToken', 'customParams',
  ]
  const resolved: OAuth2AuthConfig = { ...config }
  const unresolved = new Set<string>()
  for (const field of fields) {
    const raw = config[field]
    if (typeof raw !== 'string' || raw === '') continue
    const value = resolve(raw)
    resolved[field] = value
    for (const name of unresolvedIn(value)) unresolved.add(name)
  }
  if (unresolved.size > 0) {
    const names = [...unresolved].map((name) => `\`${name}\``).join(', ')
    throw new Error(
      `OAuth2: unresolved variable(s) in auth block: ${names}. Add them to the environment or --env file.`,
    )
  }
  return resolved
}

async function postTokenRequest(
  config: OAuth2AuthConfig,
  grantType: string,
  refreshToken: string | undefined,
  options: OAuth2TokenOptions,
): Promise<OAuth2Token> {
  if (!isSupportedOAuth2Grant(grantType)) {
    throw new Error(
      `OAuth2 grant type "${grantType}" is not supported by voiden-runner (browser-based login requires the Voiden app). ` +
      'Use client_credentials, password or refresh_token, or capture a token in a separate request and use bearer auth.',
    )
  }

  const resolved = resolveConfig(config, options.resolve)
  const missing = requiredFields({ ...resolved, grantType, refreshToken: refreshToken || resolved.refreshToken })
  if (missing.length > 0) {
    throw new Error(`OAuth2 ${grantType} flow requires ${missing.join(', ')}`)
  }

  let tokenUrl: URL
  try {
    tokenUrl = new URL(resolved.tokenUrl)
  } catch {
    throw new Error(`OAuth2: invalid token_url "${resolved.tokenUrl}"`)
  }

  const form = new URLSearchParams()
  form.set('grant_type', grantType)

  let authHeader: string | undefined
  if (resolved.clientAuthMethod === 'client_secret_basic' && resolved.clientId) {
    authHeader = `Basic ${Buffer.from(`${resolved.clientId}:${resolved.clientSecret}`).toString('base64')}`
  } else {
    if (resolved.clientId) form.set('client_id', resolved.clientId)
    if (resolved.clientSecret) form.set('client_secret', resolved.clientSecret)
  }

  if (grantType === 'password') {
    form.set('username', resolved.username)
    form.set('password', resolved.password)
  }
  if (grantType === 'refresh_token') {
    form.set('refresh_token', refreshToken || resolved.refreshToken)
  }
  if (resolved.scope) form.set('scope', resolved.scope)

  for (const [key, value] of Object.entries(parseCustomParams(resolved.customParams))) {
    if (value !== '') form.set(key, value)
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  }
  if (authHeader) headers.Authorization = authHeader

  await ensureUndiciAgent()
  const { dispatcher, close } = createCliDispatcher(tokenUrl.toString(), options.network, options.env ?? {})
  let response: Response
  let text: string
  try {
    response = await fetch(tokenUrl.toString(), {
      method: 'POST',
      headers,
      body: form.toString(),
      ...(dispatcher ? { dispatcher } : {}),
    } as any)
    text = await response.text()
  } catch (error: any) {
    throw new Error(`OAuth2 token request failed: ${error?.message || String(error)}`)
  } finally {
    await close?.().catch(() => {})
  }

  let payload: any
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(
      `OAuth2 token endpoint returned non-JSON (HTTP ${response.status}): ${text.slice(0, 200)}`,
    )
  }

  if (!response.ok || payload?.error) {
    const detail = payload?.error
      ? `${payload.error}${payload.error_description ? ` - ${payload.error_description}` : ''}`
      : `HTTP ${response.status} ${response.statusText}`
    throw new Error(`OAuth2 token request failed: ${detail}`)
  }

  if (!payload?.access_token || typeof payload.access_token !== 'string') {
    throw new Error('OAuth2 token request failed: token endpoint returned no access_token')
  }

  const rawExpires = payload.expires_in
  const expiresIn = typeof rawExpires === 'number'
    ? rawExpires
    : typeof rawExpires === 'string' && rawExpires.trim() !== ''
      ? Number(rawExpires)
      : undefined

  return {
    accessToken: payload.access_token,
    tokenType: typeof payload.token_type === 'string' && payload.token_type ? payload.token_type : undefined,
    expiresIn: typeof expiresIn === 'number' && Number.isFinite(expiresIn) ? expiresIn : undefined,
    refreshToken: typeof payload.refresh_token === 'string' && payload.refresh_token ? payload.refresh_token : undefined,
  }
}

function toCached(token: OAuth2Token, fallbackRefreshToken?: string): CachedOAuth2Token {
  return {
    accessToken: token.accessToken,
    tokenType: token.tokenType,
    expiresIn: token.expiresIn,
    refreshToken: token.refreshToken ?? fallbackRefreshToken,
    expiresAt: token.expiresIn !== undefined ? Date.now() + token.expiresIn * 1000 : undefined,
  }
}

/**
 * Get an access token for a block's config, reusing the run's cached token
 * until it expires. When expired, refreshes with the cached refresh token if
 * there is one; otherwise acquires a fresh token using the block's grant.
 */
export async function acquireOAuth2Token(
  config: OAuth2AuthConfig,
  options: OAuth2TokenOptions,
): Promise<OAuth2Token> {
  // Same prefix shares one token, matching the app's {{process.<prefix>_access_token}}.
  const key = config.variablePrefix || 'oauth2'
  const cached = options.cache.get(key)
  if (cached) {
    const expired = cached.expiresAt !== undefined && Date.now() >= cached.expiresAt
    if (!expired) return cached
    if (cached.refreshToken) {
      const refreshed = await postTokenRequest(config, 'refresh_token', cached.refreshToken, options)
      const next = toCached(refreshed, cached.refreshToken)
      options.cache.set(key, next)
      return next
    }
  }

  const token = await postTokenRequest(config, config.grantType, undefined, options)
  const fallbackRefresh = config.grantType === 'refresh_token' ? config.refreshToken : undefined
  const next = toCached(token, fallbackRefresh)
  options.cache.set(key, next)
  return next
}

/** Add the access token to the request as the configured header or query param. */
export function applyOAuth2Token(
  requestState: any,
  token: OAuth2Token,
  config: OAuth2AuthConfig,
): void {
  if (config.addTokenTo === 'query') {
    if (!Array.isArray(requestState.queryParams)) requestState.queryParams = []
    const existing = requestState.queryParams.find((p: any) => p?.key === 'access_token')
    if (existing) existing.value = token.accessToken
    else requestState.queryParams.push({ key: 'access_token', value: token.accessToken, enabled: true })
    return
  }

  if (!Array.isArray(requestState.headers)) requestState.headers = []
  const prefix = config.headerPrefix || token.tokenType || 'Bearer'
  const value = `${prefix} ${token.accessToken}`
  const existing = requestState.headers.find((h: any) => String(h?.key ?? '').toLowerCase() === 'authorization')
  if (existing) existing.value = value
  else requestState.headers.push({ key: 'Authorization', value, enabled: true })
}

// ─── Pipeline hook ────────────────────────────────────────────────────────────

const CORE_AUTH_EXTENSION = 'voiden-runner-core-auth'

/** Mirror the app's OAuth2 runtime variables so scripts and later blocks can read {{process.<prefix>_access_token}}. */
function storeTokenInRuntimeVars(
  runtimeVars: unknown,
  prefix: string,
  token: OAuth2Token,
): void {
  if (!runtimeVars || typeof runtimeVars !== 'object') return
  const vars = runtimeVars as Record<string, unknown>
  vars[`${prefix}_access_token`] = token.accessToken
  vars[`${prefix}_token_type`] = token.tokenType || 'Bearer'
  if (token.refreshToken) vars[`${prefix}_refresh_token`] = token.refreshToken
  if (token.expiresIn !== undefined) vars[`${prefix}_expires_at`] = Date.now() + token.expiresIn * 1000
}

function setAuthError(requestState: any, message: string): void {
  requestState.metadata ??= {}
  requestState.metadata.authError = message
}

/**
 * Apply OAuth 2.0 auth blocks and reject auth types that cannot run
 * headlessly, before the request is sent.
 */
export async function handleHeadlessAuth(
  editor: any,
  requestState: any,
): Promise<void> {
  const blocks: any[] = editor?.getJSON?.()?.content ?? []
  const authBlock = findEffectiveAuthBlock(blocks)
  const authType = authBlock?.attrs?.authType
  if (!authBlock || !authType || authType === 'inherit' || authType === 'none') return

  if (!isHeadlessAuthType(authType)) {
    setAuthError(
      requestState,
      `Auth type "${authType}" is not supported by voiden-runner and cannot be sent headlessly.`,
    )
    return
  }

  // bearer / basic / apiKey / awsSignature / hawk / digest / ntlm are applied by
  // voiden-advanced-auth's headless runner.
  if (authType !== 'oauth2') return

  try {
    const config = parseOAuth2Config(authBlock)
    if (!isSupportedOAuth2Grant(config.grantType)) {
      setAuthError(
        requestState,
        `OAuth2 grant type "${config.grantType}" is not supported by voiden-runner (browser-based login requires the Voiden app). ` +
        'Use client_credentials, password or refresh_token, or capture a token in a separate request and use bearer auth.',
      )
      return
    }

    const resolve = typeof editor?.__cliReplaceVariables === 'function'
      ? editor.__cliReplaceVariables as (text: string) => string
      : (text: string) => replaceEnvVarsFallback(text, editor?.__cliEnv ?? {})

    const cacheKey = editor?.__cliVars && typeof editor.__cliVars === 'object' ? editor.__cliVars : editor
    const token = await acquireOAuth2Token(config, {
      resolve,
      cache: oauth2CacheFor(cacheKey),
      network: editor?.__cliNetwork,
      env: editor?.__cliEnv ?? {},
    })
    applyOAuth2Token(requestState, token, config)
    storeTokenInRuntimeVars(editor?.__cliVars, config.variablePrefix || 'oauth2', token)
  } catch (err: any) {
    setAuthError(requestState, err?.message ?? String(err))
  }
}

/** Register the runner's core auth hook once per hook registry. */
export function registerCoreAuthHook(hookRegistry: any, stage: string): void {
  if (!hookRegistry?.getHooks || !hookRegistry?.registerHook) return
  const hooks = (hookRegistry.getHooks(stage) ?? []) as any[]
  if (hooks.some((h: any) => h.extensionId === CORE_AUTH_EXTENSION)) return
  hookRegistry.registerHook(
    CORE_AUTH_EXTENSION,
    stage,
    async (ctx: any) => {
      await handleHeadlessAuth(ctx?.editor, ctx?.requestState)
    },
    1,
  )
}
