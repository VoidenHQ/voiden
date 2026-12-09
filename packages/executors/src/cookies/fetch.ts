/**
 * `fetch` with a cookie jar.
 *
 * Redirects are followed here because `redirect: 'follow'` hides the in-between responses, and a
 * login often sets its session cookie on a 302.
 */

import { isSameSite, type CookieJarAdapter, type CookiePair, type SameSiteContext } from './jar.js'

type FetchLike = (url: string, init?: any) => Promise<Response>

const MAX_REDIRECTS = 20
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

const findHeader = (headers: Record<string, string>, name: string) =>
  Object.keys(headers).find(key => key.toLowerCase() === name.toLowerCase())

function removeHeaders(headers: Record<string, string>, ...names: string[]): void {
  for (const name of names) {
    const key = findHeader(headers, name)
    if (key) delete headers[key]
  }
}

/**
 * The Cookie header to send: what the user wrote, then the stored cookies they did not name.
 */
export function mergeCookieHeader(manual: string | undefined, stored: CookiePair[]): string | undefined {
  const named = new Set(
    (manual ?? '').split(';').map(part => part.split('=')[0].trim()).filter(Boolean),
  )
  const parts = [
    ...(manual ? [manual] : []),
    ...stored.filter(c => !named.has(c.name)).map(c => (c.name ? `${c.name}=${c.value}` : c.value)),
  ]
  return parts.length > 0 ? parts.join('; ') : undefined
}

export interface CookieFetchOptions {
  jar: CookieJarAdapter
  followRedirects: boolean
  /** The Cookie header the user wrote on the request, without jar cookies. */
  manualCookie?: string
  fetch?: FetchLike
}

export function createCookieFetch(options: CookieFetchOptions): FetchLike {
  const { jar, followRedirects } = options
  const doFetch = options.fetch ?? (fetch as FetchLike)

  return async (initialUrl, init = {}) => {
    let url = initialUrl
    let method = String(init.method ?? 'GET').toUpperCase()
    let body = init.body
    const headers: Record<string, string> = { ...(init.headers ?? {}) }
    let manualCookie = options.manualCookie
    let context: SameSiteContext | undefined

    for (let redirects = 0; ; redirects++) {
      removeHeaders(headers, 'cookie')
      const cookie = mergeCookieHeader(manualCookie, await jar.getCookies(url, context))
      if (cookie) headers.Cookie = cookie

      const response = await doFetch(url, { ...init, method, body, headers: { ...headers }, redirect: 'manual' })

      const setCookies = response.headers.getSetCookie?.() ?? []
      if (setCookies.length > 0) await jar.setCookies(url, setCookies)

      const location = response.headers.get('location')
      if (!followRedirects || !REDIRECT_STATUSES.has(response.status) || !location) return response
      if (redirects >= MAX_REDIRECTS) throw new TypeError(`Too many redirects (more than ${MAX_REDIRECTS})`)

      const next = new URL(location, url)
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw new TypeError(`Redirect to an unsupported URL: ${next.protocol}`)
      }
      await response.arrayBuffer().catch(() => {})

      const toGet = response.status === 303
        ? method !== 'HEAD'
        : (response.status === 301 || response.status === 302) && method === 'POST'
      if (toGet) {
        method = 'GET'
        body = undefined
        removeHeaders(headers, 'content-type', 'content-length', 'content-encoding', 'content-language', 'content-location')
      }

      if (next.origin !== new URL(url).origin) {
        // Credentials written for one server are not handed to another.
        removeHeaders(headers, 'authorization', 'proxy-authorization')
        manualCookie = undefined
      }
      removeHeaders(headers, 'host')
      headers.Host = next.host

      // Once a chain has left the starting site it stays cross-site, as in a browser.
      if (context !== undefined || !isSameSite(initialUrl, next.href)) {
        context = method === 'GET' || method === 'HEAD' ? 'lax' : 'none'
      }
      url = next.href
    }
  }
}
