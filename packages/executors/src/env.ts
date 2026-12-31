/**
 * Replace {{key}} placeholders in a string with values from an env map.
 * `{{?key}}` ask-at-send placeholders read the same key in the map.
 * Unresolved placeholders are left as-is.
 */
export function replaceEnvVars(text: string, env: Record<string, string>): string {
  return text.replace(/\{\{([^}]+)\}\}/g, (match, key) => {
    const raw = key.trim()
    if (raw.startsWith('?')) {
      const askKey = raw.slice(1).trim()
      return askKey && Object.prototype.hasOwnProperty.call(env, askKey) ? env[askKey] : match
    }
    return env[raw] ?? match
  })
}
