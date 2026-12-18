import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import YAML from 'yaml'
import { exportOpenApiFromPath, openApiFormatFor } from '../openapiExport.js'

const request = (method: string, url: string) =>
  '```void\n---\ntype: request\ncontent:\n  - type: method\n    content: ' + method +
  '\n  - type: url\n    content: "' + url + '"\n---\n```\n'

describe('voiden-runner export openapi', () => {
  let dir: string

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'voiden-openapi-'))
    mkdirSync(join(dir, 'users'))
    mkdirSync(join(dir, 'shared'))
    writeFileSync(join(dir, 'users', 'list.void'), '# List users\n\n' + request('GET', '{{baseUrl}}/users') +
      '```void\n---\ntype: linkedFile\nattrs:\n  originalFile: /shared/headers.void\n---\n```\n')
    writeFileSync(join(dir, 'shared', 'headers.void'),
      '```void\n---\ntype: headers-table\ncontent:\n  - type: table\n    rows:\n      - row: [X-Tenant, acme]\n---\n```\n')
    writeFileSync(join(dir, 'socket.void'), request('CONNECT', 'wss://example.com/live'))
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('exports every .void file under a folder, resolving linked files against that folder', async () => {
    const result = await exportOpenApiFromPath(dir, { title: 'Users API' })
    const doc = YAML.parse(result.text)

    expect(result.fileCount).toBe(3)
    expect(result.operationCount).toBe(1)
    expect(doc.info).toEqual({ title: 'Users API', version: '1.0.0' })
    expect(doc.paths['/users'].get).toMatchObject({
      summary: 'List users',
      tags: ['users'],
      parameters: [{ name: 'X-Tenant', in: 'header', schema: { type: 'string' }, example: 'acme' }],
    })
    expect(result.warnings).toEqual([{ file: 'socket.void', message: 'method "CONNECT" has no OpenAPI equivalent' }])
  })

  it('writes JSON when asked', async () => {
    const result = await exportOpenApiFromPath(dir, { format: 'json' })
    expect(JSON.parse(result.text).openapi).toBe('3.1.0')
  })

  it('picks the format from --format, then from the output file name', () => {
    expect(openApiFormatFor(undefined, undefined)).toBe('yaml')
    expect(openApiFormatFor(undefined, 'spec.JSON')).toBe('json')
    expect(openApiFormatFor('yml', 'spec.json')).toBe('yaml')
    expect(() => openApiFormatFor('xml', undefined)).toThrow('Unknown format "xml"')
  })
})
