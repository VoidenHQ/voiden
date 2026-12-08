/**
 * Advanced request authentication: AWS Signature V4, Hawk, Digest and NTLM.
 *
 * `executeSecureRequest` applies these. The first two sign the finished request, so they run
 * just before it is sent. Digest and NTLM answer a challenge from the server, so they wrap the
 * send itself (see challengeAuth.ts). Bearer, basic, API key and OAuth are added to the request
 * by the app before it gets here and are not handled in this folder.
 */

import { signAwsV4 } from './awsSigV4.js'
import { buildHawkHeader } from './hawk.js'

/** The `auth` object an auth block turns into (see parseAuthNode in the app). */
export interface RequestAuth {
  enabled?: boolean
  type: string
  config: Record<string, any>
}

export type ExecutorAuthType = 'aws-signature' | 'hawk' | 'digest-auth' | 'ntlm'

export const EXECUTOR_AUTH_TYPES: readonly ExecutorAuthType[] = ['aws-signature', 'hawk', 'digest-auth', 'ntlm']

/** An auth block of a type this folder handles, with its config values resolved. */
export interface PreparedAuth {
  type: ExecutorAuthType
  config: Record<string, string>
}

export function isExecutorAuth(auth: unknown): auth is RequestAuth & { type: ExecutorAuthType } {
  if (!auth || typeof auth !== 'object') return false
  const { type, enabled } = auth as RequestAuth
  return enabled !== false && (EXECUTOR_AUTH_TYPES as readonly string[]).includes(type)
}

/**
 * Resolve `{{variables}}` in the auth config. Returns null when the request has no auth of a
 * type handled here.
 */
export async function prepareAuth(
  auth: unknown,
  resolve: (text: string) => Promise<string>,
): Promise<PreparedAuth | null> {
  if (!isExecutorAuth(auth)) return null
  const config: Record<string, string> = {}
  for (const [key, value] of Object.entries(auth.config ?? {})) {
    if (value === undefined || value === null) continue
    config[key] = typeof value === 'string' ? await resolve(value) : String(value)
  }
  return { type: auth.type, config }
}

/** First non-empty value among the keys, so both the app's names and plain ones work. */
const pick = (config: Record<string, string>, ...keys: string[]): string => {
  for (const key of keys) {
    const value = config[key]
    if (value !== undefined && value !== '') return value
  }
  return ''
}

export interface SigningContext {
  method: string
  url: string
  /** Headers as they will be sent. The signature is added to this object. */
  headers: Record<string, string>
  /** The body as sent. `null` when it can't be hashed up front (multipart, streams). */
  body: string | Uint8Array | null | undefined
  contentType?: string
}

/** Names of the headers in `headers`, matched without regard to case. */
const findHeader = (headers: Record<string, string>, name: string): string | undefined =>
  Object.keys(headers).find(key => key.toLowerCase() === name.toLowerCase())

/** Set a header, replacing any existing one of the same name in any case. */
export function setHeader(headers: Record<string, string>, name: string, value: string): void {
  const existing = findHeader(headers, name)
  if (existing) delete headers[existing]
  headers[name] = value
}

/**
 * Apply an auth type that signs the finished request (AWS, Hawk) to `ctx.headers`.
 * Does nothing for the types that answer a challenge instead.
 */
export function signRequest(auth: PreparedAuth, ctx: SigningContext): void {
  if (auth.type === 'aws-signature') {
    const accessKey = pick(auth.config, 'accessKey', 'access_key')
    const secretKey = pick(auth.config, 'secretKey', 'secret_key')
    if (!accessKey || !secretKey) throw new Error('AWS Signature authentication: an access key and a secret key are required')
    const signed = signAwsV4({
      method: ctx.method,
      url: ctx.url,
      headers: ctx.headers,
      body: ctx.body,
      accessKey,
      secretKey,
      sessionToken: pick(auth.config, 'sessionToken', 'session_token') || undefined,
      region: pick(auth.config, 'region') || 'us-east-1',
      service: pick(auth.config, 'service') || 'execute-api',
    })
    for (const [name, value] of Object.entries(signed)) setHeader(ctx.headers, name, value)
    return
  }

  if (auth.type === 'hawk') {
    const id = pick(auth.config, 'hawk_id', 'id')
    const key = pick(auth.config, 'hawk_key', 'key')
    if (!id || !key) throw new Error('Hawk authentication: a key id and a key are required')
    const coverPayload = pick(auth.config, 'include_payload_hash', 'payload_hash').toLowerCase() === 'true'
    const contentType = ctx.contentType ?? ctx.headers[findHeader(ctx.headers, 'content-type') ?? ''] ?? ''
    setHeader(ctx.headers, 'Authorization', buildHawkHeader({
      id,
      key,
      algorithm: pick(auth.config, 'algorithm') || 'sha256',
      method: ctx.method,
      url: ctx.url,
      ext: pick(auth.config, 'ext') || undefined,
      app: pick(auth.config, 'app') || undefined,
      dlg: pick(auth.config, 'dlg') || undefined,
      payload: coverPayload && typeof ctx.body === 'string' ? { contentType, body: ctx.body } : undefined,
    }))
  }
}

export { fetchWithDigest, fetchWithNtlm } from './challengeAuth.js'
export { createSingleConnectionDispatcher } from './connection.js'
