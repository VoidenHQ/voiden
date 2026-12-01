/**
 * The two auth schemes that are answered, not signed: Digest and NTLM.
 *
 * Both start by sending the request without credentials and reading the server's challenge
 * from a 401 response. `fetch` is passed in so the flows can run against a test server.
 */

import { buildDigestAuthorization, parseDigestChallenge, requestTarget } from './digest.js'
import {
  createAuthenticateMessage, createNegotiateMessage, extractNtlmToken, parseChallengeMessage,
} from './ntlm.js'

type FetchLike = (url: string, init?: any) => Promise<Response>

export interface ChallengeAuthContext {
  url: string
  /** The request's fetch options (method, body, dispatcher, redirect...). Headers are passed separately. */
  init: Record<string, any>
  /**
   * The request's headers. The Authorization header that finally succeeds is written back here,
   * so the request shown to the user is the one that was sent.
   */
  headers: Record<string, string>
  /** The auth block's config with variables already resolved. */
  config: Record<string, string>
  fetch?: FetchLike
}

/** Read a response to the end so its connection is free for the next request. */
async function drain(response: Response): Promise<void> {
  try {
    await response.arrayBuffer()
  } catch {
    // A failed read only costs a connection.
  }
}

function withoutAuthorization(headers: Record<string, string>): Record<string, string> {
  const copy: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'authorization') copy[name] = value
  }
  return copy
}

/**
 * Send the request; on a Digest challenge, answer it and send again. A `stale` challenge (the
 * nonce expired) is answered once more with the fresh nonce.
 */
export async function fetchWithDigest(ctx: ChallengeAuthContext): Promise<Response> {
  const doFetch = ctx.fetch ?? (fetch as FetchLike)
  const { url, init, headers, config } = ctx
  const username = config.username ?? ''
  if (!username) throw new Error('Digest authentication: a username is required')

  const baseHeaders = withoutAuthorization(headers)
  let response = await doFetch(url, { ...init, headers: baseHeaders })

  const method = String(init.method ?? 'GET').toUpperCase()
  const body = typeof init.body === 'string' || init.body instanceof Uint8Array ? init.body : undefined

  for (let attempt = 0; attempt < 2 && response.status === 401; attempt++) {
    const challenge = parseDigestChallenge(response.headers.get('www-authenticate'))
    if (!challenge) break
    await drain(response)

    const authorization = buildDigestAuthorization({
      challenge: { ...challenge, realm: challenge.realm || config.realm || '' },
      username,
      password: config.password ?? '',
      method,
      uri: requestTarget(url),
      body,
    })
    headers.Authorization = authorization
    response = await doFetch(url, { ...init, headers: { ...baseHeaders, Authorization: authorization } })

    const next = response.status === 401 ? parseDigestChallenge(response.headers.get('www-authenticate')) : null
    if (!next?.stale) break
  }
  return response
}

/**
 * NTLM: send a Negotiate message, read the server's challenge from the 401, and send the real
 * request with the Authenticate message. NTLM authenticates the connection, so the three
 * messages must travel on the same one; each response is read to the end so the connection
 * is reused.
 *
 * The first message goes out without the request body, which is sent once with the last.
 */
export async function fetchWithNtlm(ctx: ChallengeAuthContext): Promise<Response> {
  const doFetch = ctx.fetch ?? (fetch as FetchLike)
  const { url, init, headers, config } = ctx
  const username = config.username ?? ''
  if (!username) throw new Error('NTLM authentication: a username is required')

  const baseHeaders = withoutAuthorization(headers)
  const negotiate = await doFetch(url, {
    ...init,
    body: undefined,
    headers: { ...baseHeaders, Authorization: `NTLM ${createNegotiateMessage().toString('base64')}` },
  })

  // The server didn't ask for NTLM (no 401, or a 401 offering something else): show what it said.
  if (negotiate.status !== 401) return negotiate
  const token = extractNtlmToken(negotiate.headers.get('www-authenticate'))
  if (!token) return negotiate
  await drain(negotiate)

  const authenticate = createAuthenticateMessage(parseChallengeMessage(token), {
    username,
    password: config.password ?? '',
    domain: config.domain ?? '',
    workstation: config.workstation ?? '',
  })
  const authorization = `NTLM ${authenticate.toString('base64')}`
  headers.Authorization = authorization
  return doFetch(url, { ...init, headers: { ...baseHeaders, Authorization: authorization } })
}
