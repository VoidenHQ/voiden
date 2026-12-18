import { describe, it, expect } from 'vitest'
import { exportOpenApi } from '../openapiExport.js'

/** A .void block as the app saves it: a fenced ```void block with a YAML header. */
function block(yaml: string): string {
  return '```void\n---\n' + yaml.trim() + '\n---\n```\n'
}

function request(method: string, url: string): string {
  return block(`
type: request
content:
  - type: method
    content: ${method}
  - type: url
    content: "${url}"
`)
}

function table(type: string, rows: Array<[string, string, boolean?]>): string {
  const body = rows
    .map(([k, v, disabled]) => `      - attrs:\n          disabled: ${disabled ? 'true' : 'false'}\n        row:\n          - "${k}"\n          - "${v}"`)
    .join('\n')
  return block(`
type: ${type}
content:
  - type: table
    rows:
${body}
`)
}

describe('exportOpenApi', () => {
  it('turns a request into an operation with a server, path params, query and headers', async () => {
    const content = '# Get a user\n\n' +
      request('GET', '{{baseUrl}}/users/{{userId}}?expand=teams') +
      table('query-table', [['limit', '10'], ['debug', 'true', true]]) +
      table('headers-table', [['X-Trace', 'abc'], ['Content-Type', 'application/json'], ['Authorization', 'Bearer {{token}}']])

    const { document, warnings } = await exportOpenApi([{ path: 'users/get-user.void', content }])

    expect(warnings).toEqual([])
    expect(document.openapi).toBe('3.1.0')
    expect(document.servers).toEqual([
      { url: '{baseUrl}', variables: { baseUrl: { default: '', description: 'Voiden environment variable "baseUrl"' } } },
    ])
    const op = document.paths['/users/{userId}'].get
    expect(op.summary).toBe('Get a user')
    expect(op.tags).toEqual(['users'])
    expect(op.parameters).toEqual([
      { name: 'userId', in: 'path', required: true, schema: { type: 'string' } },
      { name: 'expand', in: 'query', schema: { type: 'string' }, example: 'teams' },
      { name: 'limit', in: 'query', schema: { type: 'string' }, example: '10' },
      { name: 'X-Trace', in: 'header', schema: { type: 'string' }, example: 'abc' },
    ])
    expect(op.responses).toEqual({ default: { description: 'Response' } })
  })

  it('keeps an absolute URL host as the server and fills path examples from the path table', async () => {
    const content = request('DELETE', 'https://api.example.com/v1/orders/{id}') + table('path-table', [['id', '42']])

    const { document } = await exportOpenApi([{ path: 'delete-order.void', content }])

    expect(document.servers).toEqual([{ url: 'https://api.example.com' }])
    expect(document.paths['/v1/orders/{id}'].delete.parameters).toEqual([
      { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: '42' },
    ])
  })

  it('describes a JSON body with an inferred schema and the body as its example', async () => {
    const content = request('POST', '{{baseUrl}}/users') + block(`
type: json_body
attrs:
  body: '{"name": "Ada", "age": 36, "admin": false, "tags": ["x"]}'
  contentType: application/json
`)

    const { document } = await exportOpenApi([{ path: 'create-user.void', content }])

    expect(document.paths['/users'].post.requestBody).toEqual({
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              age: { type: 'integer' },
              admin: { type: 'boolean' },
              tags: { type: 'array', items: { type: 'string' } },
            },
          },
          example: { name: 'Ada', age: 36, admin: false, tags: ['x'] },
        },
      },
    })
  })

  it('describes multipart fields, marking file fields as binary', async () => {
    const content = request('POST', '{{baseUrl}}/upload') + block(`
type: multipart-table
content:
  - type: table
    rows:
      - attrs:
          disabled: false
        row:
          - caption
          - holiday
      - attrs:
          disabled: false
        row:
          - photo
          - - type: fileLink
              attrs:
                filePath: /tmp/a.png
                filename: a.png
`)

    const { document } = await exportOpenApi([{ path: 'upload.void', content }])

    expect(document.paths['/upload'].post.requestBody.content['multipart/form-data'].schema).toEqual({
      type: 'object',
      properties: {
        caption: { type: 'string', example: 'holiday' },
        photo: { type: 'string', format: 'binary' },
      },
    })
  })

  it('maps auth blocks to security schemes', async () => {
    const auth = (authType: string, rows = '') => block(`
type: auth
attrs:
  authType: ${authType}
content:
  - type: table
    rows:${rows || ' []'}
`)
    const apiKeyRows = `
      - row: [key, X-Api-Key]
      - row: [value, "{{apiKey}}"]
      - row: [add_to, header]`

    const { document } = await exportOpenApi([
      { path: 'a.void', content: request('GET', '/a') + auth('bearer') },
      { path: 'b.void', content: request('GET', '/b') + auth('apiKey', apiKeyRows) },
      { path: 'c.void', content: request('GET', '/c') + auth('inherit') },
    ])

    expect(document.components.securitySchemes).toEqual({
      bearerAuth: { type: 'http', scheme: 'bearer' },
      'apiKey_header-x-api-key': { type: 'apiKey', name: 'X-Api-Key', in: 'header' },
    })
    expect(document.paths['/a'].get.security).toEqual([{ bearerAuth: [] }])
    expect(document.paths['/b'].get.security).toEqual([{ 'apiKey_header-x-api-key': [] }])
    expect(document.paths['/c'].get.security).toBeUndefined()
  })

  it('turns saved responses into example responses keyed by status', async () => {
    const content = request('GET', '/health') + block(`
type: response
attrs:
  status: 200
  statusText: OK
  responseHeaders:
    content-type: application/json; charset=utf-8
  body: '{"ok": true}'
`)

    const { document } = await exportOpenApi([{ path: 'health.void', content }])

    expect(document.paths['/health'].get.responses).toEqual({
      200: {
        description: 'OK',
        content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } }, example: { ok: true } } },
      },
    })
  })

  it('exports each section of a multi-request file as its own operation', async () => {
    const content = request('GET', '/items') +
      block('type: request-separator\nattrs:\n  label: Create item') +
      request('POST', '/items')

    const { document } = await exportOpenApi([{ path: 'items.void', content }])

    expect(document.paths['/items'].get.operationId).toBe('items-1')
    expect(document.paths['/items'].post).toMatchObject({ operationId: 'items-2', summary: 'Create item' })
  })

  it('exports files saved with CRLF line endings, with a plain-text summary', async () => {
    const content = ('# **Ping** the `server`\n\n' + request('GET', '/ping')).replace(/\n/g, '\r\n')

    const { document } = await exportOpenApi([{ path: 'ping.void', content }])

    expect(document.paths['/ping'].get.summary).toBe('Ping the server')
  })

  it('skips requests OpenAPI cannot hold and reports why', async () => {
    const { document, warnings } = await exportOpenApi([
      { path: 'a.void', content: request('GET', '/dup') },
      { path: 'b.void', content: request('GET', '/dup') },
      { path: 'c.void', content: request('CONNECT', '/tunnel') },
      { path: 'notes.void', content: '# Just notes\n' },
    ])

    expect(Object.keys(document.paths)).toEqual(['/dup'])
    expect(warnings).toEqual([
      { file: 'b.void', message: 'GET /dup is already exported from another file' },
      { file: 'c.void', message: 'method "CONNECT" has no OpenAPI equivalent' },
    ])
  })

  it('includes blocks linked from other files when given a resolver', async () => {
    const shared = table('headers-table', [['X-Tenant', 'acme']])
    const content = request('GET', '/me') + block(`
type: linkedFile
attrs:
  originalFile: /shared/headers.void
`)

    const { document } = await exportOpenApi([{ path: 'me.void', content }], {
      resolver: { readFile: async (p) => (p === '/shared/headers.void' ? shared : null) },
    })

    expect(document.paths['/me'].get.parameters).toEqual([
      { name: 'X-Tenant', in: 'header', schema: { type: 'string' }, example: 'acme' },
    ])
  })
})
