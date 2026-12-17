/**
 * The cookie jar: which cookies are stored, and which go out with a request.
 *
 * Domain, path, expiry, Secure and public-suffix rules come from tough-cookie. This file works on
 * a plain array of cookies so the same rules serve the saved file, scripts and tests.
 */

import { Cookie, CookieJar, MemoryCookieStore, getPublicSuffix } from 'tough-cookie'

export interface StoredCookie {
  name: string
  value: string
  /** Host or parent domain, without a leading dot. */
  domain: string
  path: string
  /** ISO date, or null for a session cookie (kept until cleared). */
  expires: string | null
  secure: boolean
  httpOnly: boolean
  sameSite?: 'strict' | 'lax' | 'none'
  /** true: only this exact host. false: the domain and its subdomains. */
  hostOnly: boolean
}

export type SameSiteContext = 'strict' | 'lax' | 'none'

export interface CookiePair {
  name: string
  value: string
}

/** What the request executor needs from a jar. */
export interface CookieJarAdapter {
  getCookies(url: string, context?: SameSiteContext): CookiePair[] | Promise<CookiePair[]>
  setCookies(url: string, setCookieHeaders: string[]): void | Promise<void>
}

/** A change asked for by a script or the cookie screen. */
export type CookieOperation =
  | { op: 'set'; name: string; value: string; url?: string; domain?: string; path?: string; expires?: string | null; hostOnly?: boolean; secure?: boolean; httpOnly?: boolean; sameSite?: StoredCookie['sameSite'] }
  | { op: 'clear'; name?: string; domain?: string; path?: string }

/** What an HTTP header can carry: tab, printable ASCII and Latin-1. `;` would start another cookie. */
const SENDABLE = /^[\t\x20-\x3a\x3c-\x7e\x80-\xff]*$/

const isSendable = (name: string, value: string) =>
  SENDABLE.test(name) && SENDABLE.test(value) && !name.includes('=')

/** A server can ask for a lifetime too long for a date to hold. */
const LATEST_EXPIRY = Date.UTC(9999, 11, 31)

function toTough(cookie: StoredCookie): Cookie {
  return new Cookie({
    key: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    expires: cookie.expires ? new Date(cookie.expires) : 'Infinity',
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    hostOnly: cookie.hostOnly,
    pathIsDefault: false,
    creation: new Date(),
  })
}

function fromTough(cookie: Cookie): StoredCookie {
  const expiry = cookie.expiryTime()
  const sameSite = cookie.sameSite?.toLowerCase()
  return {
    name: cookie.key,
    value: cookie.value,
    domain: cookie.domain ?? '',
    path: cookie.path ?? '/',
    // Max-Age=0 comes back as -Infinity: already expired.
    expires: expiry === undefined || expiry === Infinity ? null : new Date(Math.min(LATEST_EXPIRY, Math.max(0, expiry))).toISOString(),
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    ...(sameSite === 'strict' || sameSite === 'lax' || sameSite === 'none' ? { sameSite } : {}),
    hostOnly: cookie.hostOnly === true,
  }
}

const sameCookie = (a: StoredCookie, b: Pick<StoredCookie, 'name' | 'domain' | 'path'>) =>
  a.name === b.name && a.domain === b.domain && a.path === b.path

export function isExpired(cookie: StoredCookie, now = Date.now()): boolean {
  return cookie.expires !== null && Date.parse(cookie.expires) <= now
}

function jarFrom(cookies: StoredCookie[]): { jar: CookieJar; store: MemoryCookieStore } {
  const store = new MemoryCookieStore()
  for (const cookie of cookies) {
    if (!isExpired(cookie)) store.putCookie(toTough(cookie), () => {})
  }
  return { jar: new CookieJar(store), store }
}

function allCookies(store: MemoryCookieStore): StoredCookie[] {
  let found: Cookie[] = []
  store.getAllCookies((_error, cookies) => { found = cookies ?? [] })
  return found.map(fromTough).filter(cookie => !isExpired(cookie))
}

/** The cookies to send to a URL, longest path first (the order browsers use). */
export function matchCookies(cookies: StoredCookie[], url: string, context?: SameSiteContext): StoredCookie[] {
  const { jar } = jarFrom(cookies)
  try {
    return jar.getCookiesSync(url, context ? { sameSiteContext: context } : {})
      .map(fromTough)
      // Skipped rather than sent: one such cookie would fail every request to its host.
      .filter(cookie => isSendable(cookie.name, cookie.value))
  } catch {
    return []
  }
}

/**
 * `Domain=127.0.0.1` (or a one-word host name) is refused as a public suffix. Browsers keep such a
 * cookie for that exact host when the Domain is the host itself, so drop the attribute and retry.
 */
function withoutOwnDomain(header: string, url: string): string | undefined {
  const host = hostOf(url)
  if (!host) return undefined
  const [pair, ...attributes] = header.split(';')
  const kept = attributes.filter(attribute => {
    const [key, value = ''] = attribute.split('=')
    return !(key.trim().toLowerCase() === 'domain' && normalizeDomain(value) === normalizeDomain(host))
  })
  return kept.length < attributes.length ? [pair, ...kept].join(';') : undefined
}

/** Apply a response's Set-Cookie headers. A header the rules reject is ignored. */
export function storeResponseCookies(cookies: StoredCookie[], url: string, setCookieHeaders: string[]): StoredCookie[] {
  const { jar, store } = jarFrom(cookies)
  for (const header of setCookieHeaders) {
    try {
      if (jar.setCookieSync(header, url, { ignoreError: true })) continue
      const hostOnly = withoutOwnDomain(header, url)
      if (hostOnly) jar.setCookieSync(hostOnly, url, { ignoreError: true })
    } catch {
      // A malformed header must not fail the request.
    }
  }
  return allCookies(store)
}

/** A domain as typed by a person: a scheme, port, path, spaces or leading dot are dropped. */
export function normalizeDomain(input: string): string {
  const text = input.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^\./, '')
  try {
    return new URL(`http://${text}`).hostname.replace(/^\[|\]$/g, '')
  } catch {
    return ''
  }
}

/**
 * Whether a cookie for this name can cover its subdomains. A public suffix (github.io, co.uk, com),
 * an IP address, localhost or a one-word host has no registrable domain, so browsers refuse a
 * Domain attribute that names one and keep a cookie for that exact host only.
 */
export function canCoverSubdomains(domain: string): boolean {
  try {
    return getPublicSuffix(domain, { ignoreError: true }) != null
  } catch {
    return false
  }
}

function expiryDate(name: string, expires: string): string {
  const date = new Date(expires)
  if (Number.isNaN(date.getTime())) throw new Error(`Cannot set cookie "${name}": "${expires}" is not a date`)
  return date.toISOString()
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).hostname
  } catch {
    return undefined
  }
}

export function applyCookieOperations(
  cookies: StoredCookie[],
  operations: CookieOperation[],
  defaultUrl?: string,
): StoredCookie[] {
  let result = cookies.filter(cookie => !isExpired(cookie))
  for (const operation of operations) {
    if (operation.op === 'clear') {
      const domain = operation.domain === undefined ? undefined : normalizeDomain(operation.domain)
      result = result.filter(cookie => !(
        (operation.name === undefined || cookie.name === operation.name) &&
        (domain === undefined || cookie.domain === domain) &&
        (operation.path === undefined || cookie.path === operation.path)
      ))
      continue
    }
    const domain = normalizeDomain(operation.domain ?? hostOf(operation.url ?? defaultUrl) ?? '')
    if (!domain) {
      const problem = operation.domain ? `"${operation.domain}" is not a valid domain` : 'give a domain or a url'
      throw new Error(`Cannot set cookie "${operation.name}": ${problem}`)
    }
    if (!isSendable(operation.name, String(operation.value ?? ''))) {
      throw new Error(
        `Cannot set cookie "${operation.name}": names and values cannot contain ";", line breaks or ` +
        'characters outside Latin-1 (names also no "="). Encode the value first, for example with encodeURIComponent.',
      )
    }
    const cookie: StoredCookie = {
      name: operation.name,
      value: String(operation.value ?? ''),
      domain,
      path: operation.path || '/',
      expires: operation.expires ? expiryDate(operation.name, operation.expires) : null,
      secure: operation.secure === true,
      httpOnly: operation.httpOnly === true,
      ...(operation.sameSite ? { sameSite: operation.sameSite } : {}),
      // A domain given explicitly covers subdomains, as the Domain attribute does, unless the name
      // is one that cannot have any. The list says "Includes subdomains" for hostOnly: false.
      hostOnly: (operation.hostOnly ?? operation.domain === undefined) || !canCoverSubdomains(domain),
    }
    result = [...result.filter(existing => !sameCookie(existing, cookie)), cookie]
  }
  return result
}

/** Whether two URLs belong to the same site (registrable domain), for SameSite on redirects. */
export function isSameSite(a: string, b: string): boolean {
  const site = (url: string) => {
    const { hostname, protocol } = new URL(url)
    let registrable: string | null | undefined
    try {
      registrable = getPublicSuffix(hostname, { allowSpecialUseDomain: true, ignoreError: true })
    } catch {
      registrable = undefined
    }
    return `${protocol}//${registrable ?? hostname}`
  }
  return site(a) === site(b)
}

/** A jar held only in memory, for runs that must not touch disk. */
export class MemoryJar implements CookieJarAdapter {
  constructor(public cookies: StoredCookie[] = []) {}

  getCookies(url: string, context?: SameSiteContext): CookiePair[] {
    return matchCookies(this.cookies, url, context).map(({ name, value }) => ({ name, value }))
  }

  setCookies(url: string, setCookieHeaders: string[]): void {
    this.cookies = storeResponseCookies(this.cookies, url, setCookieHeaders)
  }

  list(): StoredCookie[] {
    return this.cookies.filter(cookie => !isExpired(cookie))
  }

  apply(operations: CookieOperation[], defaultUrl?: string): void {
    this.cookies = applyCookieOperations(this.cookies, operations, defaultUrl)
  }
}
