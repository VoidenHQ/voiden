/**
 * Export: a set of .void files → one OpenAPI 3.1 document.
 *
 * The reverse of the app's OpenAPI import. Each REST `request` block becomes
 * an operation; its path, query and header tables become parameters, its
 * body block becomes the request body, its auth block becomes a security
 * scheme, and any saved `response` blocks in the same section become example
 * responses.
 *
 * Lives in @voiden/executors (next to the parser it builds on) so both the
 * Voiden app and @voiden/runner can call it without pulling in either one's
 * own dependencies. Pure apart from the optional linked-block resolver: the
 * caller reads the files and decides how to serialize the result.
 */

import { parseVoidFile, groupBlocksIntoSections, type Block } from './voidParser.js'
import { resolveLinkedBlocks, resolveLinkedFiles, type LinkedBlockResolver } from './linkedBlocks.js'

export interface OpenApiExportFile {
  /** Path relative to the exported folder, used for tags, operationIds and warnings. */
  path: string
  /** Raw .void markdown. */
  content: string
}

export interface OpenApiExportOptions {
  /** info.title — defaults to "Voiden API". */
  title?: string
  /** info.version — defaults to "1.0.0". */
  version?: string
  /** Resolves linkedBlock/linkedFile imports the same way the runner does. Without one, linked blocks are left out. */
  resolver?: LinkedBlockResolver
}

export interface OpenApiExportWarning {
  file: string
  message: string
}

export interface OpenApiExportResult {
  document: Record<string, any>
  /** Requests that could not be exported, and why. */
  warnings: OpenApiExportWarning[]
}

const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'])

// OpenAPI ignores header parameters with these names: they are described by
// the request body's media type, `responses`, and security schemes instead.
const IGNORED_HEADERS = new Set(['accept', 'content-type', 'authorization'])

const TEMPLATE = /\{\{\s*([^}]+?)\s*\}\}/g

interface TableRow {
  key: string
  value: string
  isFile: boolean
}

interface SecurityScheme {
  name: string
  scheme: Record<string, any>
}

/** Plain text of a leaf block whose content is either a bare string or a list of text nodes. */
function leafText(block: Block | undefined): string {
  if (!block) return ''
  if (typeof block.content === 'string') return block.content.trim()
  if (Array.isArray(block.content)) {
    return block.content.map((node: any) => (typeof node?.text === 'string' ? node.text : '')).join('').trim()
  }
  return ''
}

function cellText(cell: any): { text: string; isFile: boolean } {
  const nodes: any[] = cell?.content?.[0]?.content ?? []
  const isFile = nodes.some((n) => n?.type === 'fileLink')
  const text = nodes.map((n) => (typeof n?.text === 'string' ? n.text : '')).join('').trim()
  return { text, isFile }
}

/** Enabled key/value rows of a table block (headers-table, query-table, ...). */
function tableRows(block: Block): TableRow[] {
  const rows: TableRow[] = []
  const tables = Array.isArray(block.content) ? block.content.filter((c) => c.type === 'table') : []
  for (const table of tables) {
    for (const row of Array.isArray(table.content) ? table.content : []) {
      if (row.type !== 'tableRow' || row.attrs?.disabled) continue
      const cells = Array.isArray(row.content) ? row.content : []
      const key = cellText(cells[0]).text
      if (!key) continue
      const value = cellText(cells[1])
      rows.push({ key, value: value.text, isFile: value.isFile })
    }
  }
  return rows
}

function findAll(blocks: Block[], type: string): Block[] {
  return blocks.filter((b) => b.type === type)
}

/** An example value is only useful when it isn't a {{variable}} placeholder. */
function exampleOf(value: string): string | undefined {
  return value && !value.includes('{{') ? value : undefined
}

function slug(text: string): string {
  return text.replace(/\.void$/i, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase()
}

/**
 * Split a request URL into a server and an OpenAPI path.
 * `{{baseUrl}}/users/{{id}}?x=1` → server `{baseUrl}`, path `/users/{id}`, query x=1.
 */
function splitUrl(rawUrl: string): { server?: string; serverVars: string[]; path: string; query: TableRow[] } {
  let url = rawUrl.trim()
  const query: TableRow[] = []

  const q = url.indexOf('?')
  if (q !== -1) {
    for (const pair of url.slice(q + 1).split('&')) {
      if (!pair) continue
      const eq = pair.indexOf('=')
      const key = decodeURIComponentSafe(eq === -1 ? pair : pair.slice(0, eq))
      const value = eq === -1 ? '' : decodeURIComponentSafe(pair.slice(eq + 1))
      if (key) query.push({ key, value, isFile: false })
    }
    url = url.slice(0, q)
  }
  url = url.split('#')[0]

  let server: string | undefined
  let rest = url
  const serverVars: string[] = []

  const absolute = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)(.*)$/i.exec(url)
  const leadingVar = /^\{\{\s*([^}]+?)\s*\}\}(.*)$/.exec(url)
  if (absolute) {
    server = absolute[1]
    rest = absolute[2]
  } else if (leadingVar && !leadingVar[2].startsWith('{{')) {
    // A leading variable is the environment's base URL, e.g. {{baseUrl}}/users.
    server = `{${leadingVar[1]}}`
    serverVars.push(leadingVar[1])
    rest = leadingVar[2]
  }

  if (server) {
    server = server.replace(TEMPLATE, (_m, name: string) => {
      serverVars.push(name)
      return `{${name}}`
    })
  }

  let path = rest.replace(TEMPLATE, (_m, name: string) => `{${name}}`)
  if (!path.startsWith('/')) path = `/${path}`
  if (path.length > 1) path = path.replace(/\/+$/, '')
  return { server, serverVars, path, query }
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '))
  } catch {
    return text
  }
}

/** A JSON Schema describing an example value — enough for gateways and SDK generators to start from. */
function inferSchema(value: unknown): Record<string, any> {
  if (value === null) return { type: 'null' }
  if (Array.isArray(value)) return value.length > 0 ? { type: 'array', items: inferSchema(value[0]) } : { type: 'array' }
  switch (typeof value) {
    case 'string':
      return { type: 'string' }
    case 'boolean':
      return { type: 'boolean' }
    case 'number':
      return { type: Number.isInteger(value) ? 'integer' : 'number' }
    case 'object': {
      const properties: Record<string, any> = {}
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) properties[k] = inferSchema(v)
      return { type: 'object', properties }
    }
    default:
      return {}
  }
}

function mediaFromText(text: string, contentType: string): Record<string, any> {
  if (/json/i.test(contentType)) {
    try {
      const parsed = JSON.parse(text)
      return { schema: inferSchema(parsed), example: parsed }
    } catch {
      // Bodies with {{variables}} are often not valid JSON; keep them as a string example.
    }
  }
  return { schema: { type: 'string' }, example: text }
}

function formSchema(rows: TableRow[], allowFiles: boolean): Record<string, any> {
  const properties: Record<string, any> = {}
  for (const row of rows) {
    if (allowFiles && row.isFile) {
      properties[row.key] = { type: 'string', format: 'binary' }
    } else {
      const example = exampleOf(row.value)
      properties[row.key] = example === undefined ? { type: 'string' } : { type: 'string', example }
    }
  }
  return { type: 'object', properties }
}

function requestBody(blocks: Block[], headers: TableRow[]): Record<string, any> | undefined {
  const declared = headers.find((h) => h.key.toLowerCase() === 'content-type')?.value

  const json = findAll(blocks, 'json_body')[0]
  if (json && typeof json.attrs?.body === 'string' && json.attrs.body.trim()) {
    const ct = json.attrs.contentType || declared || 'application/json'
    return { content: { [ct]: mediaFromText(json.attrs.body, ct) } }
  }

  const xml = findAll(blocks, 'xml_body')[0]
  if (xml && typeof xml.attrs?.body === 'string' && xml.attrs.body.trim()) {
    const ct = xml.attrs.contentType || declared || 'application/xml'
    return { content: { [ct]: { schema: { type: 'string' }, example: xml.attrs.body } } }
  }

  const multipart = findAll(blocks, 'multipart-table').flatMap(tableRows)
  if (multipart.length > 0) {
    return { content: { 'multipart/form-data': { schema: formSchema(multipart, true) } } }
  }

  const urlEncoded = findAll(blocks, 'url-table').flatMap(tableRows)
  if (urlEncoded.length > 0) {
    return { content: { 'application/x-www-form-urlencoded': { schema: formSchema(urlEncoded, false) } } }
  }

  return undefined
}

/**
 * The request's auth as an OpenAPI security scheme. Mirrors the app's
 * parseAuthNode: a local auth block wins unless it is "inherit"/"none", in
 * which case an imported one is used. Types OpenAPI can't express
 * (digest, NTLM, AWS signature, ...) are left out.
 */
function securityScheme(blocks: Block[]): SecurityScheme | undefined {
  const auths = findAll(blocks, 'auth')
  const local = auths.find((a) => !a.attrs?.importedFrom)
  const localType = local?.attrs?.authType
  const inherit = !localType || localType === 'inherit' || localType === 'none'
  const node = inherit
    ? (auths.find((a) => a.attrs?.importedFrom && a.attrs.authType !== 'inherit' && a.attrs.authType !== 'none') ?? local)
    : local
  const type = node?.attrs?.authType
  if (!node || !type || type === 'inherit' || type === 'none') return undefined

  const config: Record<string, string> = {}
  for (const row of tableRows(node)) config[row.key] = row.value

  switch (type) {
    case 'bearer':
      return { name: 'bearerAuth', scheme: { type: 'http', scheme: 'bearer' } }
    case 'basic':
      return { name: 'basicAuth', scheme: { type: 'http', scheme: 'basic' } }
    case 'apiKey': {
      const keyName = config.key || 'X-API-Key'
      const location = config.add_to === 'query' ? 'query' : config.add_to === 'cookie' ? 'cookie' : 'header'
      return { name: `apiKey_${slug(`${location}-${keyName}`)}`, scheme: { type: 'apiKey', name: keyName, in: location } }
    }
    case 'oauth2': {
      let attrs: Record<string, any> = {}
      const raw = node.attrs?.oauth2Config
      if (typeof raw === 'string') {
        try { attrs = JSON.parse(raw) } catch { attrs = {} }
      } else if (raw && typeof raw === 'object') {
        attrs = raw
      }
      const tokenUrl = config.token_url || attrs.tokenUrl || ''
      const authUrl = config.auth_url || attrs.authUrl || ''
      const grant = attrs.grantType || 'authorization_code'
      if (grant === 'client_credentials' && tokenUrl) {
        return { name: 'oauth2', scheme: { type: 'oauth2', flows: { clientCredentials: { tokenUrl, scopes: {} } } } }
      }
      if (grant === 'password' && tokenUrl) {
        return { name: 'oauth2', scheme: { type: 'oauth2', flows: { password: { tokenUrl, scopes: {} } } } }
      }
      if (grant === 'authorization_code' && tokenUrl && authUrl) {
        return { name: 'oauth2', scheme: { type: 'oauth2', flows: { authorizationCode: { authorizationUrl: authUrl, tokenUrl, scopes: {} } } } }
      }
      // Without the flow's URLs a valid oauth2 scheme can't be written; describe the token instead.
      return { name: 'bearerAuth', scheme: { type: 'http', scheme: 'bearer' } }
    }
    default:
      return undefined
  }
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  const entries = Array.isArray(headers)
    ? headers.map((h: any) => [h?.key ?? h?.name, h?.value])
    : Object.entries(headers as Record<string, unknown>)
  const hit = entries.find(([k]) => typeof k === 'string' && k.toLowerCase() === name)
  return typeof hit?.[1] === 'string' ? hit[1] : undefined
}

/** Saved `response` blocks → OpenAPI responses keyed by status code. */
function responses(blocks: Block[]): Record<string, any> {
  const out: Record<string, any> = {}
  for (const res of findAll(blocks, 'response')) {
    const status = res.attrs?.status
    if (typeof status !== 'number' || out[String(status)]) continue
    const response: Record<string, any> = { description: res.attrs?.statusText || `Response ${status}` }
    const body = res.attrs?.body
    if (typeof body === 'string' && body.length > 0 && !res.attrs?.truncated) {
      const ct = (headerValue(res.attrs?.responseHeaders, 'content-type') || 'application/json').split(';')[0].trim()
      response.content = { [ct]: mediaFromText(body, ct) }
    }
    out[String(status)] = response
  }
  if (Object.keys(out).length === 0) out.default = { description: 'Response' }
  return out
}

function firstHeading(content: string): string | undefined {
  const match = /^#{1,6}\s+(.+?)\s*$/m.exec(content.replace(/^---[\s\S]*?\n---\n/, ''))
  // Drop inline markdown (**bold**, _italic_, `code`) so the summary reads as plain text.
  return match?.[1].replace(/[*_`]+/g, '').trim() || undefined
}

/**
 * Build an OpenAPI 3.1 document from .void files. Requests that can't be
 * expressed in OpenAPI (non-REST protocols, unknown methods, a path+method
 * pair already taken by an earlier file) are skipped and reported in
 * `warnings` rather than failing the whole export.
 */
export async function exportOpenApi(files: OpenApiExportFile[], options: OpenApiExportOptions = {}): Promise<OpenApiExportResult> {
  const warnings: OpenApiExportWarning[] = []
  const paths: Record<string, Record<string, any>> = {}
  const servers = new Map<string, Set<string>>()
  const schemes = new Map<string, Record<string, any>>()
  const operationIds = new Set<string>()
  const tags = new Set<string>()

  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path))

  for (const file of sorted) {
    const relPath = file.path.replace(/\\/g, '/')
    // The parser only matches \n line endings; a file checked out with CRLF (Windows) would otherwise export nothing.
    const content = file.content.replace(/\r\n/g, '\n')
    let blocks = parseVoidFile(content)
    if (options.resolver) {
      blocks = await resolveLinkedFiles(blocks, options.resolver)
      blocks = await resolveLinkedBlocks(blocks, options.resolver)
    }
    const sections = groupBlocksIntoSections(blocks)
    const heading = firstHeading(content)
    const folder = relPath.includes('/') ? relPath.slice(0, relPath.indexOf('/')) : undefined

    sections.forEach((section, index) => {
      const request = section.blocks.find((b) => b.type === 'request')
      if (!request) return

      const children = Array.isArray(request.content) ? request.content : []
      const method = leafText(children.find((c) => c.type === 'method')).toLowerCase() || 'get'
      const rawUrl = leafText(children.find((c) => c.type === 'url'))
      const where = sections.length > 1 ? `${relPath} (request ${index + 1})` : relPath

      if (!HTTP_METHODS.has(method)) {
        warnings.push({ file: where, message: `method "${method.toUpperCase()}" has no OpenAPI equivalent` })
        return
      }
      if (!rawUrl) {
        warnings.push({ file: where, message: 'request has no URL' })
        return
      }

      const { server, serverVars, path, query } = splitUrl(rawUrl)
      if (paths[path]?.[method]) {
        warnings.push({ file: where, message: `${method.toUpperCase()} ${path} is already exported from another file` })
        return
      }
      if (server) {
        const vars = servers.get(server) ?? new Set<string>()
        serverVars.forEach((v) => vars.add(v))
        servers.set(server, vars)
      }

      const headers = findAll(section.blocks, 'headers-table').flatMap(tableRows)
      const parameters: Record<string, any>[] = []
      const seen = new Set<string>()
      const addParam = (name: string, location: string, value: string, required: boolean) => {
        const id = `${location}:${location === 'header' ? name.toLowerCase() : name}`
        if (seen.has(id)) return
        seen.add(id)
        const param: Record<string, any> = { name, in: location, schema: { type: 'string' } }
        if (required) param.required = true
        const example = exampleOf(value)
        if (example !== undefined) param.example = example
        parameters.push(param)
      }

      const pathValues = new Map(findAll(section.blocks, 'path-table').flatMap(tableRows).map((r) => [r.key, r.value]))
      for (const [, name] of path.matchAll(/\{([^}]+)\}/g)) addParam(name, 'path', pathValues.get(name) ?? '', true)
      for (const row of [...query, ...findAll(section.blocks, 'query-table').flatMap(tableRows)]) addParam(row.key, 'query', row.value, false)
      for (const row of headers) {
        if (!IGNORED_HEADERS.has(row.key.toLowerCase())) addParam(row.key, 'header', row.value, false)
      }

      const base = relPath.replace(/\.void$/i, '')
      let operationId = slug(sections.length > 1 ? `${base}-${index + 1}` : base) || `${method}-operation`
      for (let n = 2; operationIds.has(operationId); n++) operationId = `${operationId}-${n}`
      operationIds.add(operationId)

      const operation: Record<string, any> = {
        operationId,
        summary: section.label || (sections.length > 1 ? undefined : heading) || `${method.toUpperCase()} ${path}`,
      }
      if (folder) {
        operation.tags = [folder]
        tags.add(folder)
      }
      if (parameters.length > 0) operation.parameters = parameters
      const body = requestBody(section.blocks, headers)
      if (body) operation.requestBody = body
      const security = securityScheme(section.blocks)
      if (security) {
        schemes.set(security.name, security.scheme)
        operation.security = [{ [security.name]: [] }]
      }
      operation.responses = responses(section.blocks)

      paths[path] = { ...paths[path], [method]: operation }
    })
  }

  const document: Record<string, any> = {
    openapi: '3.1.0',
    info: { title: options.title || 'Voiden API', version: options.version || '1.0.0' },
  }
  if (servers.size > 0) {
    document.servers = [...servers.entries()].map(([url, vars]) => {
      const entry: Record<string, any> = { url }
      if (vars.size > 0) {
        entry.variables = Object.fromEntries([...vars].map((v) => [v, { default: '', description: `Voiden environment variable "${v}"` }]))
      }
      return entry
    })
  }
  if (tags.size > 0) document.tags = [...tags].sort().map((name) => ({ name }))
  document.paths = paths
  if (schemes.size > 0) document.components = { securitySchemes: Object.fromEntries(schemes) }

  return { document, warnings }
}
