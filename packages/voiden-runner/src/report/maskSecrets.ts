import type { RunEntry } from '../types.js'

const MASK = '****'

// Shorter values are still masked where their name gives them away, but not
// searched for elsewhere: replacing every "abc" would shred the report.
const MIN_LENGTH_TO_SEARCH = 8

const SECRET_LAST_WORDS = new Set([
  'authorization', 'auth', 'token', 'secret', 'password', 'passwd', 'pwd',
  'cookie', 'signature', 'sig', 'credential', 'credentials', 'sid',
])
const SECRET_SUFFIX = /(apikey|accesskey|secretkey|privatekey|sessionid)$/

function isSecretName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  return SECRET_LAST_WORDS.has(words[words.length - 1] ?? '') || SECRET_SUFFIX.test(words.join(''))
}

const JSON_STRING_FIELD = /"((?:[^"\\]|\\.)*)"(\s*:\s*)"((?:[^"\\]|\\.)*)"/g
const PARAM = /(^|[?&])([^=&?#\s"']+)=([^&#\s"']+)/gm
const JSON_NUMBER_FIELD = /"((?:[^"\\]|\\.)*)"(\s*:\s*)(\d+)/g
const XML_ELEMENT = /<((?:[\w.-]+:)?([\w.-]+))(\s[^<>]*)?>([^<]+)<\/\1>/g
// YAML bodies, and multipart bodies as the runner records them.
const KEY_VALUE_LINE = /^([ \t]*(?:-[ \t]+)?)(["']?)([\w.-]+)\2([ \t]*:[ \t]*)([^\r\n]+)$/gm
const MULTIPART_FIELD = /(\bname="([^"\r\n]+)"[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n)([^\r\n]+)/g
const URL_PASSWORD = /(\/\/[^/\s:@"']+:)([^/\s@"']+)(@)/g

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '))
  } catch {
    return s
  }
}

/**
 * Returns a copy of `results` with tokens, API keys, cookies and passwords
 * replaced by `****`, for anything that leaves the run as a report. The input
 * is not modified: the real values are still needed to send requests.
 *
 * Secrets are found by name (header, query parameter, JSON or form field),
 * then every other occurrence of the same value is masked too, so a token
 * echoed in a response body or quoted in a failed assertion does not survive.
 */
export function maskSecrets<T extends RunEntry[]>(results: T): T {
  const found = new Set<string>()
  const extraNames = new Set(results.flatMap(e => e.result.secretNames ?? []).map(n => n.toLowerCase()))
  const isSecret = (name: string) => extraNames.has(name.toLowerCase()) || isSecretName(name)
  const remember = (value: string) => {
    for (const v of [value, safeDecode(value)]) {
      if (v.length >= MIN_LENGTH_TO_SEARCH && v !== MASK) found.add(v)
    }
  }

  const maskHeader = (name: string, value: string): string => {
    const lower = name.toLowerCase()
    if (lower === 'cookie') {
      for (const pair of value.split(';')) remember(pair.slice(pair.indexOf('=') + 1).trim())
      return MASK
    }
    if (lower === 'set-cookie') {
      const pair = value.split(';')[0]
      remember(pair.slice(pair.indexOf('=') + 1).trim())
      return MASK
    }
    const scheme = /^(Bearer|Basic|Token|Digest)\s+(.+)$/i.exec(value)
    remember(scheme ? scheme[2] : value)
    return scheme ? `${scheme[1]} ${MASK}` : MASK
  }

  const maskText = (text: string): string =>
    text
      .replace(JSON_STRING_FIELD, (match, key: string, colon: string, value: string) => {
        if (!value || !isSecret(key)) return match
        const scheme = /^(Bearer|Basic|Token|Digest)\s+(.+)$/i.exec(value)
        remember(scheme ? scheme[2] : value)
        return `"${key}"${colon}"${scheme ? `${scheme[1]} ` : ''}${MASK}"`
      })
      .replace(PARAM, (match, sep: string, key: string, value: string) => {
        const name = safeDecode(key)
        if (!isSecret(name) && name.toLowerCase() !== 'key') return match
        remember(value)
        return `${sep}${key}=${MASK}`
      })
      .replace(JSON_NUMBER_FIELD, (match, key: string, colon: string, value: string) => {
        if (!isSecret(key)) return match
        remember(value)
        return `"${key}"${colon}"${MASK}"`
      })
      .replace(XML_ELEMENT, (match, tag: string, name: string, attrs: string | undefined, value: string) => {
        if (!value.trim() || !isSecret(name)) return match
        remember(value.trim())
        return `<${tag}${attrs ?? ''}>${MASK}</${tag}>`
      })
      .replace(KEY_VALUE_LINE, (match, indent: string, quote: string, key: string, colon: string, value: string) => {
        if (!isSecret(key) || value.includes(MASK) || /^[{[|>]/.test(value)) return match
        return `${indent}${quote}${key}${quote}${colon}${maskHeader(key, value.replace(/^(["'])(.*)\1$/, '$2'))}`
      })
      .replace(MULTIPART_FIELD, (match, head: string, name: string, value: string) => {
        if (!isSecret(name)) return match
        remember(value)
        return head + MASK
      })
      .replace(URL_PASSWORD, (_match, before: string, value: string, at: string) => {
        remember(value)
        return `${before}${MASK}${at}`
      })

  // Assertion values come from plugins and can be circular.
  const ancestors = new Set<object>()
  const walk = (value: object, map: (v: unknown, k: string) => unknown, key: string): unknown => {
    if (ancestors.has(value)) return value
    ancestors.add(value)
    const out = Array.isArray(value)
      ? value.map(v => map(v, key))
      : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, map(v, k)]))
    ancestors.delete(value)
    return out
  }

  const byName = (value: unknown, key = ''): unknown => {
    if (typeof value === 'string') {
      if (value && isSecret(key)) return maskHeader(key, value)
      return maskText(value)
    }
    if (!value || typeof value !== 'object') return value
    const out = walk(value, byName, key) as any
    // A contract violation names the field its value came from in `path`.
    if (typeof out.path === 'string' && out.actual !== undefined && isSecret(/([^.[\]]+)(?:\[\d+\])*$/.exec(out.path)?.[1] ?? '')) {
      return { ...out, actual: MASK }
    }
    return out
  }

  const masked = results.map(entry => ({ ...entry, result: byName(entry.result) }))

  const values = [...found].sort((a, b) => b.length - a.length)
  const byValue = (value: unknown): unknown => {
    if (typeof value === 'string') return values.reduce((s, secret) => s.split(secret).join(MASK), value)
    return value && typeof value === 'object' ? walk(value, byValue, '') : value
  }

  // A data row's name can hold a secret too (a CSV `name` column that is also sent as a token).
  return masked.map(entry => ({
    ...entry,
    result: byValue(entry.result),
    ...(entry.iterationName ? { iterationName: byValue(entry.iterationName) as string } : {}),
  })) as T
}
