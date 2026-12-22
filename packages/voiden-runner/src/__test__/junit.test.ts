import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join, isAbsolute } from 'path'
import { exportToJunit } from '../report/junit.js'
import type { RunResult } from '../types.js'

const ok = (overrides: Partial<RunResult> = {}): RunResult => ({
  protocol: 'rest',
  method: 'GET',
  url: 'https://api.test/ok',
  success: true,
  status: 200,
  statusText: 'OK',
  durationMs: 120,
  ...overrides,
})

describe('exportToJunit', () => {
  let dir: string
  let n = 0

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'voiden-junit-'))
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  // Each test gets its own output file, and the XML is read back from disk.
  const render = (results: Array<{ file: string; label?: string; iteration?: number; result: RunResult }>): string => {
    const out = exportToJunit(results, join(dir, `report-${n++}.xml`))
    return readFileSync(out, 'utf-8')
  }

  const count = (xml: string, re: RegExp): number => (xml.match(re) ?? []).length

  it('reports correct counts and no <failure>/<error> when everything passes', () => {
    const xml = render([
      { file: 'a.void', result: ok({ durationMs: 100 }) },
      { file: 'a.void', result: ok({ url: 'https://api.test/two', durationMs: 250 }) },
    ])

    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true)
    expect(xml).toContain('<testsuites tests="2" failures="0" errors="0" time="0.350">')
    expect(xml).toContain('<testsuite name="a.void" tests="2" failures="0" errors="0" time="0.350">')
    expect(xml).toContain('<testcase name="GET https://api.test/ok" classname="a.void" time="0.100"/>')
    expect(xml).not.toContain('<failure')
    expect(xml).not.toContain('<error')
  })

  it('falls back to the upper-cased protocol when there is no method', () => {
    const xml = render([{ file: 'ws.void', result: ok({ protocol: 'ws', method: undefined, url: 'wss://x.test' }) }])
    expect(xml).toContain('name="WS wss://x.test"')
  })

  it('emits one <failure> with expected and actual values for a failed assertion', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({
        reportEntries: [
          { type: 'assertion', message: 'status is 201', passed: false, expected: 201, actual: 200, operator: '==' },
          { type: 'assertion', message: 'has id', passed: true },
          { type: 'assertion', message: 'name matches', passed: false, expected: 'bob', actual: 'alice', operator: 'eq' },
        ],
      }),
    }])

    expect(count(xml, /<failure /g)).toBe(1)
    expect(xml).toContain('<failure message="2 assertion(s) failed">')
    expect(xml).toContain('status is 201 (expected == 201, actual 200)')
    expect(xml).toContain('name matches (expected eq &quot;bob&quot;, actual &quot;alice&quot;)')
    expect(xml).not.toContain('has id')
    expect(xml).toContain('<testsuites tests="1" failures="1" errors="0"')
    expect(xml).not.toContain('<error')
  })

  it('lists a failed assertion that has no expected/actual by message only', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({ reportEntries: [{ type: 'assertion', message: 'body is json', passed: false }] }),
    }])
    expect(xml).toContain('<failure message="1 assertion(s) failed">- body is json</failure>')
  })

  it('reports a network error as <error>, not as a failure', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({ success: false, status: undefined, statusText: undefined, error: 'connect ECONNREFUSED 127.0.0.1:1' }),
    }])

    expect(xml).toContain('<error message="connect ECONNREFUSED 127.0.0.1:1">')
    expect(xml).not.toContain('<failure')
    expect(xml).toContain('<testsuites tests="1" failures="0" errors="1"')
  })

  it('counts an error once even when assertions also failed (error wins)', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({
        success: false,
        error: 'socket hang up',
        reportEntries: [{ type: 'assertion', message: 'status is 200', passed: false, expected: 200, actual: 0 }],
      }),
    }])

    expect(count(xml, /<error /g)).toBe(1)
    expect(count(xml, /<failure/g)).toBe(0)
    expect(xml).toContain('<testsuites tests="1" failures="0" errors="1"')
    // the failed assertion is not lost — it is listed in the error body
    expect(xml).toContain('status is 200 (expected == 200, actual 0)')
  })

  it('reports an unsuccessful result with no assertions as <error>', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({ success: false, status: 500, statusText: 'Internal Server Error' }),
    }])
    expect(xml).toContain('<error message="HTTP 500 Internal Server Error">')
    expect(xml).toContain('errors="1"')
  })

  it('reports an unsuccessful result with only passing assertions as <error> (success is status-derived)', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({
        success: false,
        status: 503,
        statusText: undefined,
        reportEntries: [{ type: 'assertion', message: 'body exists', passed: true }],
      }),
    }])
    expect(xml).toContain('<error message="HTTP 503">')
    expect(xml).not.toContain('<failure')
  })

  it('uses a generic message when an unsuccessful result has neither error nor status', () => {
    const xml = render([{ file: 'a.void', result: ok({ success: false, status: undefined, statusText: undefined }) }])
    expect(xml).toContain('<error message="Request failed">')
  })

  it('honours the legacy `assertions` field', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({
        assertions: [
          { passed: true, message: 'fine' },
          { passed: false, message: 'legacy failure', actualValue: 'x', expectedValue: 'y', operator: '!=' },
        ],
      }),
    }])

    expect(xml).toContain('<failure message="1 assertion(s) failed">')
    expect(xml).toContain('legacy failure (expected != &quot;y&quot;, actual &quot;x&quot;)')
  })

  it('does not double-count when reportEntries and legacy assertions are both set', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({
        reportEntries: [{ type: 'assertion', message: 'new style', passed: false }],
        assertions: [{ passed: false, message: 'old style' }],
      }),
    }])
    expect(xml).toContain('<failure message="1 assertion(s) failed">')
    expect(xml).not.toContain('old style')
  })

  it('ignores log and section report entries', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({
        reportEntries: [
          { type: 'log', message: 'hello', level: 'info' },
          { type: 'section', title: 'Setup' },
        ],
      }),
    }])
    expect(xml).not.toContain('<failure')
    expect(xml).not.toContain('<error')
    expect(xml).not.toContain('hello')
  })

  it('escapes & < > " \' in attributes and text (raw characters never appear inside attributes)', () => {
    const nasty = `https://x.test/?a=1&b=<2>&c="q"&d='s'`
    const xml = render([{
      file: `dir/it's & "mine" <1>.void`,
      result: ok({
        url: nasty,
        success: false,
        error: `bad <tag> & "quote" 'apos'`,
        reportEntries: [{ type: 'assertion', message: `m <&> "'`, passed: false, expected: `<e>&`, actual: `"a"` }],
      }),
    }])

    expect(xml).toContain(
      'name="GET https://x.test/?a=1&amp;b=&lt;2&gt;&amp;c=&quot;q&quot;&amp;d=&apos;s&apos;"',
    )
    expect(xml).toContain('classname="dir/it&apos;s &amp; &quot;mine&quot; &lt;1&gt;.void"')
    expect(xml).toContain('<error message="bad &lt;tag&gt; &amp; &quot;quote&quot; &apos;apos&apos;">')

    // Every attribute value must be free of raw < > ' and of bare '&'.
    const values = [...xml.matchAll(/ [\w:-]+="([^"]*)"/g)].map(m => m[1])
    expect(values.length).toBeGreaterThan(5)
    for (const v of values) {
      expect(v).not.toMatch(/[<>']/)
      expect(v).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos|#\d+);)/)
    }

    // Text nodes: nothing between tags may contain a raw < or bare &.
    const texts = [...xml.matchAll(/>([^<]+)</g)].map(m => m[1]).filter(t => t.trim())
    expect(texts.length).toBeGreaterThan(0)
    for (const t of texts) expect(t).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos|#\d+);)/)
  })

  it('removes characters that are invalid in XML 1.0 and keeps valid astral characters', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({ url: 'https://x.test/\u0000\u0008\u001B\uD800\uFFFE\uFFFFok-\u{1F600}', success: false, error: 'e\u0001rr' }),
    }])

    // eslint-disable-next-line no-control-regex
    expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800\uFFFE\uFFFF]/)
    expect(xml).toContain('name="GET https://x.test/ok-\u{1F600}"')
    expect(xml).toContain('<error message="err">')
  })

  it('keeps newlines and tabs in attribute values as character references', () => {
    const xml = render([{ file: 'a.void', result: ok({ success: false, error: 'line1\nline2\tx\r\ny' }) }])
    expect(xml).toContain('<error message="line1&#10;line2&#9;x&#13;&#10;y">')
  })

  it('never includes request/response bodies or headers', () => {
    const xml = render([{
      file: 'a.void',
      result: ok({
        body: 'RESPONSE-BODY-SECRET',
        requestBody: 'REQUEST-BODY-SECRET',
        requestHeaders: { Authorization: 'Bearer TOKEN-SECRET' },
        responseHeaders: { 'Set-Cookie': 'COOKIE-SECRET' },
        success: false,
        status: 500,
      }),
    }])
    for (const secret of ['RESPONSE-BODY-SECRET', 'REQUEST-BODY-SECRET', 'TOKEN-SECRET', 'COOKIE-SECRET', 'Authorization', 'Set-Cookie']) {
      expect(xml).not.toContain(secret)
    }
  })

  it('truncates very large assertion values', () => {
    const huge = 'x'.repeat(5000)
    const xml = render([{
      file: 'a.void',
      result: ok({ reportEntries: [{ type: 'assertion', message: 'big', passed: false, expected: 'y', actual: huge }] }),
    }])
    expect(xml).toContain('(truncated)')
    expect(xml.length).toBeLessThan(2000)
  })

  it('survives assertion values that JSON.stringify cannot handle', () => {
    const circular: any = {}
    circular.self = circular
    const xml = render([{
      file: 'a.void',
      result: ok({ reportEntries: [{ type: 'assertion', message: 'weird', passed: false, expected: 1n, actual: circular }] }),
    }])
    expect(xml).toContain('<failure message="1 assertion(s) failed">')
  })

  it('writes one <testsuite> per file in first-seen order with correct per-suite and root totals', () => {
    const xml = render([
      { file: 'b.void', result: ok({ url: 'https://api.test/b1', durationMs: 1000 }) },
      { file: 'a.void', result: ok({ url: 'https://api.test/a1', durationMs: 500, reportEntries: [{ type: 'assertion', message: 'x', passed: false }] }) },
      { file: 'b.void', result: ok({ url: 'https://api.test/b2', durationMs: 2000, success: false, error: 'boom' }) },
      { file: 'a.void', result: ok({ url: 'https://api.test/a2', durationMs: 250 }) },
    ])

    expect(count(xml, /<testsuite /g)).toBe(2)
    expect(xml.indexOf('<testsuite name="b.void"')).toBeLessThan(xml.indexOf('<testsuite name="a.void"'))
    expect(xml).toContain('<testsuite name="b.void" tests="2" failures="0" errors="1" time="3.000">')
    expect(xml).toContain('<testsuite name="a.void" tests="2" failures="1" errors="0" time="0.750">')
    expect(xml).toContain('<testsuites tests="4" failures="1" errors="1" time="3.750">')
    expect(count(xml, /<testcase /g)).toBe(4)
  })

  it('writes an empty <testsuites> for no results', () => {
    const xml = render([])
    expect(xml).toContain('<testsuites tests="0" failures="0" errors="0" time="0.000">')
    expect(xml).not.toContain('<testsuite ')
  })

  it('clamps negative or non-finite durations to 0', () => {
    const xml = render([
      { file: 'a.void', result: ok({ durationMs: -5 }) },
      { file: 'a.void', result: ok({ durationMs: NaN }) },
    ])
    expect(xml).not.toContain('NaN')
    expect(xml).not.toContain('-0')
    expect(xml).toContain('<testsuites tests="2" failures="0" errors="0" time="0.000">')
  })

  it('creates a timestamped .xml inside an existing directory and returns its absolute path', () => {
    const outDir = mkdtempSync(join(dir, 'outdir-'))
    const out = exportToJunit([{ file: 'a.void', result: ok() }], outDir)

    expect(isAbsolute(out)).toBe(true)
    const files = readdirSync(outDir)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^voiden-report-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.xml$/)
    expect(out).toBe(join(outDir, files[0]))
    expect(readFileSync(out, 'utf-8')).toContain('<testsuites')
  })

  it('creates missing parent directories for a file path', () => {
    const out = exportToJunit([{ file: 'a.void', result: ok() }], join(dir, 'deep', 'er', 'report.xml'))
    expect(existsSync(out)).toBe(true)
    expect(isAbsolute(out)).toBe(true)
  })

  it('adds the iteration to the test name for --data runs', () => {
    const xml = render([
      { file: 'a.void', iteration: 1, result: ok() },
      { file: 'a.void', iteration: 2, result: ok() },
    ])
    expect(xml).toContain('(iteration 1)"')
    expect(xml).toContain('(iteration 2)"')
  })

  it('names suites by their path relative to the working directory', () => {
    const xml = render([{ file: join(process.cwd(), 'tests', 'users.void'), result: ok() }])
    expect(xml).toContain('<testsuite name="tests/users.void"')
    expect(xml).toContain('classname="tests/users.void"')
  })

  it('keeps the path as given when the file is outside the working directory', () => {
    const xml = render([{ file: '/elsewhere/users.void', result: ok() }])
    expect(xml).toContain('<testsuite name="/elsewhere/users.void"')
  })
  // --- Requests that share a method and URL ---

  const names = (xml: string): string[] => [...xml.matchAll(/<testcase name="([^"]*)"/g)].map(m => m[1])

  it('keeps the name of a single unlabelled request exactly as before', () => {
    expect(names(render([{ file: 'a.void', result: ok() }]))).toEqual(['GET https://api.test/ok'])
  })

  it('puts the section label in the test name, so two requests with the same URL differ', () => {
    const xml = render([
      { file: 'a.void', label: 'Login', result: ok() },
      { file: 'a.void', label: 'Again', result: ok({ success: false, status: 500 }) },
    ])
    expect(names(xml)).toEqual(['Login - GET https://api.test/ok', 'Again - GET https://api.test/ok'])
  })

  it('numbers the later one when the same URL repeats without labels', () => {
    const xml = render([
      { file: 'a.void', result: ok() },
      { file: 'a.void', result: ok() },
      { file: 'a.void', result: ok() },
    ])
    expect(names(xml)).toEqual(['GET https://api.test/ok', 'GET https://api.test/ok #2', 'GET https://api.test/ok #3'])
  })

  it('keeps names unique when the same label and URL appear twice', () => {
    const xml = render([
      { file: 'a.void', label: 'Login', result: ok() },
      { file: 'a.void', label: 'Login', result: ok() },
    ])
    expect(names(xml)).toEqual(['Login - GET https://api.test/ok', 'Login - GET https://api.test/ok #2'])
  })

  it('does not reuse a name that another request already has', () => {
    const xml = render([
      { file: 'a.void', result: ok() },
      { file: 'a.void', result: ok() },
      { file: 'a.void', result: ok({ url: 'https://api.test/ok #2' }) },
    ])
    const all = names(xml)
    expect(new Set(all).size).toBe(3)
    // The request that really is called "... #2" keeps that name; the repeat moves on to #3.
    expect(all).toEqual(['GET https://api.test/ok', 'GET https://api.test/ok #3', 'GET https://api.test/ok #2'])
  })

  it('only numbers repeats inside one file', () => {
    const xml = render([
      { file: 'a.void', result: ok() },
      { file: 'b.void', result: ok() },
    ])
    expect(names(xml)).toEqual(['GET https://api.test/ok', 'GET https://api.test/ok'])
  })

  it('puts the label before the method and keeps the iteration suffix', () => {
    const xml = render([
      { file: 'a.void', label: 'Login', iteration: 1, result: ok() },
      { file: 'a.void', label: 'Login', iteration: 2, result: ok() },
      { file: 'a.void', label: 'Again', iteration: 1, result: ok() },
    ])
    expect(names(xml)).toEqual([
      'Login - GET https://api.test/ok (iteration 1)',
      'Login - GET https://api.test/ok (iteration 2)',
      'Again - GET https://api.test/ok (iteration 1)',
    ])
  })

  it('escapes < & " in a label', () => {
    const xml = render([{ file: 'a.void', label: `<Log> & "in"`, result: ok() }])
    expect(xml).toContain('name="&lt;Log&gt; &amp; &quot;in&quot; - GET https://api.test/ok"')
    expect(xml).not.toContain('<Log>')
  })

  describe('names that differ only in characters XML cannot hold', () => {
    it('keeps section labels unique', () => {
      const xml = render([
        { file: 'a.void', label: 'L\x01', result: ok() },
        { file: 'a.void', label: 'L', result: ok() },
        { file: 'a.void', label: 'L\x00\x1b', result: ok() },
      ])
      const n = names(xml)
      expect(new Set(n).size).toBe(3)
      expect(n[0]).toBe('L - GET https://api.test/ok')
    })

    it('keeps URLs unique', () => {
      const xml = render([
        { file: 'a.void', result: ok({ url: 'https://api.test/x\x01' }) },
        { file: 'a.void', result: ok({ url: 'https://api.test/x' }) },
      ])
      expect(new Set(names(xml)).size).toBe(2)
    })

    it('keeps names unique when a lone surrogate is the only difference', () => {
      const xml = render([
        { file: 'a.void', label: 'b\ud83d', result: ok() },
        { file: 'a.void', label: 'b', result: ok() },
      ])
      expect(new Set(names(xml)).size).toBe(2)
    })
  })

  describe('data rows with a name column', () => {
    it("uses the row's name instead of 'iteration N'", () => {
      const xml = render([
        { file: 'a.void', iteration: 1, iterationName: 'alice', result: ok() },
        { file: 'a.void', iteration: 2, iterationName: 'bob', result: ok() },
      ])
      expect(names(xml)).toEqual(['GET https://api.test/ok (alice)', 'GET https://api.test/ok (bob)'])
      expect(xml).not.toContain('iteration')
    })

    it("keeps 'iteration N' for rows without a name, in the same run", () => {
      const xml = render([
        { file: 'a.void', iteration: 1, iterationName: 'alice', result: ok() },
        { file: 'a.void', iteration: 2, result: ok() },
        { file: 'a.void', iteration: 3, iterationName: '', result: ok() },
        { file: 'a.void', iteration: 4, iterationName: '   ', result: ok() },
      ])
      expect(names(xml)).toEqual([
        'GET https://api.test/ok (alice)',
        'GET https://api.test/ok (iteration 2)',
        'GET https://api.test/ok (iteration 3)',
        'GET https://api.test/ok (iteration 4)',
      ])
    })

    it('puts the section label before the method and the row name after the URL', () => {
      const xml = render([{ file: 'a.void', label: 'Login', iteration: 6, iterationName: 'carol', result: ok() }])
      expect(names(xml)).toEqual(['Login - GET https://api.test/ok (carol)'])
    })

    it('trims the name', () => {
      const xml = render([{ file: 'a.void', iteration: 1, iterationName: '  dave  ', result: ok() }])
      expect(names(xml)).toEqual(['GET https://api.test/ok (dave)'])
    })

    it('escapes < & " in the name', () => {
      const xml = render([{ file: 'a.void', iteration: 1, iterationName: `<a> & "b"`, result: ok() }])
      expect(xml).toContain('(&lt;a&gt; &amp; &quot;b&quot;)"')
      expect(xml).not.toContain('<a>')
    })

    it('keeps test names unique when two rows have the same name', () => {
      const xml = render([
        { file: 'a.void', iteration: 1, iterationName: 'same', result: ok() },
        { file: 'a.void', iteration: 2, iterationName: 'same', result: ok({ success: false, status: 500, statusText: 'x', error: 'boom' }) },
      ])
      const n = names(xml)
      expect(new Set(n).size).toBe(2)
      expect(n[0]).toBe('GET https://api.test/ok (same, iteration 1)')
      expect(n[1]).toBe('GET https://api.test/ok (same, iteration 2)')
      // the failing second row is not hidden
      expect(count(xml, /<failure|<error/g)).toBeGreaterThan(0)
    })

    it('does not treat a name that looks like a number or contains parentheses specially', () => {
      const xml = render([
        { file: 'a.void', iteration: 1, iterationName: '42', result: ok() },
        { file: 'a.void', iteration: 2, iterationName: 'a (b)', result: ok() },
      ])
      expect(names(xml)).toEqual(['GET https://api.test/ok (42)', 'GET https://api.test/ok (a (b))'])
    })

    it('collapses newlines, tabs and repeated spaces in a name to single spaces', () => {
      const xml = render([
        { file: 'a.void', iteration: 1, iterationName: 'line1\nline2', result: ok() },
        { file: 'a.void', iteration: 2, iterationName: 'tab\there', result: ok() },
        { file: 'a.void', iteration: 3, iterationName: 'a    b', result: ok() },
        { file: 'a.void', iteration: 4, iterationName: '\n\t ', result: ok() },
      ])
      expect(names(xml)).toEqual([
        'GET https://api.test/ok (line1 line2)',
        'GET https://api.test/ok (tab here)',
        'GET https://api.test/ok (a b)',
        'GET https://api.test/ok (iteration 4)',
      ])
    })

    it('cuts a very long name to 100 characters with an ellipsis', () => {
      const xml = render([{ file: 'a.void', iteration: 1, iterationName: 'x'.repeat(1200), result: ok() }])
      expect(names(xml)).toEqual([`GET https://api.test/ok (${'x'.repeat(100)}…)`])
    })

    it('does not cut a name of exactly 100 characters', () => {
      const xml = render([{ file: 'a.void', iteration: 1, iterationName: 'y'.repeat(100), result: ok() }])
      expect(names(xml)).toEqual([`GET https://api.test/ok (${'y'.repeat(100)})`])
    })

    it('does not split an emoji when cutting', () => {
      const xml = render([{ file: 'a.void', iteration: 1, iterationName: '😀'.repeat(150), result: ok() }])
      const name = names(xml)[0]
      expect(name).toBe(`GET https://api.test/ok (${'😀'.repeat(100)}…)`)
      expect(name).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/)
    })

    it('keeps names unique when two long names are cut to the same text', () => {
      const xml = render([
        { file: 'a.void', iteration: 1, iterationName: 'z'.repeat(150) + '1', result: ok() },
        { file: 'a.void', iteration: 2, iterationName: 'z'.repeat(150) + '2', result: ok() },
      ])
      const n = names(xml)
      expect(new Set(n).size).toBe(2)
      expect(n[0]).toMatch(/, iteration 1\)$/)
      expect(n[1]).toMatch(/, iteration 2\)$/)
    })

    it('keeps names unique when they differ only in characters XML cannot hold', () => {
      const xml = render([
        { file: 'a.void', iteration: 1, iterationName: 'a\x01', result: ok() },
        { file: 'a.void', iteration: 2, iterationName: 'a', result: ok() },
        { file: 'a.void', iteration: 3, iterationName: 'a\x00\x1b', result: ok() },
      ])
      const n = names(xml)
      expect(new Set(n).size).toBe(3)
      expect(n[0]).toBe('GET https://api.test/ok (a, iteration 1)')
      expect(n[2]).toBe('GET https://api.test/ok (a, iteration 3)')
    })

    it('keeps names unique when a lone surrogate is the only difference', () => {
      const xml = render([
        { file: 'a.void', iteration: 1, iterationName: 'b\ud83d', result: ok() },
        { file: 'a.void', iteration: 2, iterationName: 'b', result: ok() },
      ])
      expect(new Set(names(xml)).size).toBe(2)
    })

    it('does the same for section labels', () => {
      const xml = render([
        { file: 'a.void', label: 'L\x01', result: ok() },
        { file: 'a.void', label: 'L', result: ok() },
      ])
      expect(new Set(names(xml)).size).toBe(2)
    })

    it('ignores a name when the request is not part of a data run', () => {
      const xml = render([{ file: 'a.void', iterationName: 'x', result: ok() }])
      expect(names(xml)).toEqual(['GET https://api.test/ok'])
    })

    describe('review fixes', () => {
      const KEY = 'sk_live_abcdef123456'

      it('masks a secret that is also in the row name', () => {
        const xml = render([{ file: 'a.void', iteration: 1, iterationName: KEY, result: ok({ url: `https://api.test/u?api_key=${KEY}` }) }])
        expect(xml).not.toContain(KEY)
        expect(names(xml)).toEqual(['GET https://api.test/u?api_key=**** (****)'])
      })

      it('masks the secret before cutting a long name, so no part of it survives', () => {
        const name = 'x'.repeat(95) + KEY
        const xml = render([{ file: 'a.void', iteration: 1, iterationName: name, result: ok({ url: `https://api.test/u?api_key=${KEY}` }) }])
        expect(xml).not.toContain('sk_live')
        expect(xml).toContain('x'.repeat(95) + '****')
      })

      it('leaves a name that holds no secret as it is', () => {
        const xml = render([{ file: 'a.void', iteration: 1, iterationName: 'alice', result: ok({ url: `https://api.test/u?api_key=${KEY}` }) }])
        expect(names(xml)).toEqual(['GET https://api.test/u?api_key=**** (alice)'])
      })

      it('keeps the row number when two rows share a name', () => {
        const xml = render([
          { file: 'a.void', iteration: 3, iterationName: 'admin', result: ok() },
          { file: 'a.void', iteration: 3, iterationName: 'admin', result: ok() },
          { file: 'a.void', iteration: 40, iterationName: 'admin', result: ok() },
          { file: 'a.void', iteration: 40, iterationName: 'admin', result: ok() },
        ])
        expect(names(xml)).toEqual([
          'GET https://api.test/ok (admin, iteration 3)',
          'GET https://api.test/ok (admin, iteration 3) #2',
          'GET https://api.test/ok (admin, iteration 40)',
          'GET https://api.test/ok (admin, iteration 40) #2',
        ])
      })

      it('keeps plain names for rows whose name is unique, in the same run', () => {
        const xml = render([
          { file: 'a.void', iteration: 1, iterationName: 'alice', result: ok() },
          { file: 'a.void', iteration: 2, iterationName: 'admin', result: ok() },
          { file: 'a.void', iteration: 3, iterationName: 'admin', result: ok() },
        ])
        expect(names(xml)).toEqual([
          'GET https://api.test/ok (alice)',
          'GET https://api.test/ok (admin, iteration 2)',
          'GET https://api.test/ok (admin, iteration 3)',
        ])
      })

      it('keeps the row number when long names are cut to the same text', () => {
        const long = 'y'.repeat(120)
        const xml = render([
          { file: 'a.void', iteration: 1, iterationName: long + 'A', result: ok() },
          { file: 'a.void', iteration: 2, iterationName: long + 'B', result: ok() },
        ])
        const n = names(xml)
        expect(n[0]).toMatch(/…, iteration 1\)$/)
        expect(n[1]).toMatch(/…, iteration 2\)$/)
      })

      it('compares names per file, since each file counts its own rows', () => {
        const xml = render([
          { file: 'a.void', iteration: 1, iterationName: 'admin', result: ok() },
          { file: 'b.void', iteration: 1, iterationName: 'admin', result: ok() },
        ])
        expect(names(xml)).toEqual(['GET https://api.test/ok (admin)', 'GET https://api.test/ok (admin)'])
      })

      it('does not cut a joined emoji in half', () => {
        const family = '👨‍👩‍👧'
        const xml = render([{ file: 'a.void', iteration: 1, iterationName: 'a'.repeat(99) + family + 'tail', result: ok() }])
        const name = names(xml)[0]
        expect(name).toContain('a'.repeat(99) + family + '…')
        expect(name).not.toContain('tail')
      })
    })
  })
})
