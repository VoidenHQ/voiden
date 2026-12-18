import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join, isAbsolute } from 'path'
import { exportToHtml } from '../report/html.js'
import { buildHtml } from '../report/mail.js'
import type { RunResult } from '../types.js'

const passing: RunResult = {
  protocol: 'rest',
  method: 'GET',
  url: 'https://api.test/passing-endpoint',
  success: true,
  status: 200,
  statusText: 'OK',
  durationMs: 120,
}

const failing: RunResult = {
  protocol: 'rest',
  method: 'POST',
  url: 'https://api.test/failing-endpoint',
  success: false,
  status: 500,
  statusText: 'Internal Server Error',
  durationMs: 340,
  reportEntries: [{ type: 'assertion', message: 'status is 200', passed: false, expected: 200, actual: 500, operator: '==' }],
}

describe('exportToHtml', () => {
  let dir: string

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'voiden-html-'))
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const results = [
    { file: 'ok.void', result: passing },
    { file: 'bad.void', result: failing },
  ]

  it('writes an HTML file containing every request URL and its pass/fail status', () => {
    const out = exportToHtml(results, 460, join(dir, 'report.html'))
    const html = readFileSync(out, 'utf-8')

    expect(html.startsWith('<!DOCTYPE html>')).toBe(true)
    expect(html).toContain('https://api.test/passing-endpoint')
    expect(html).toContain('https://api.test/failing-endpoint')
    expect(html).toContain('ok.void')
    expect(html).toContain('bad.void')

    // Summary counts: 1 passed, 1 failed, 2 total, plus both sections present.
    expect(html).toMatch(/Passed<\/div>\s*<div[^>]*>1<\/div>/)
    expect(html).toMatch(/Failed<\/div>\s*<div[^>]*>1<\/div>/)
    expect(html).toMatch(/Total<\/div>\s*<div[^>]*>2<\/div>/)
    expect(html).toContain('&#x2713; Passed')
    expect(html).toContain('&#x2717; Failed')

    // The failing request's status and its failed assertion are rendered.
    expect(html).toContain('500')
    expect(html).toContain('status is 200')
  })

  it('omits the email attachment footer from the exported file', () => {
    const html = readFileSync(exportToHtml(results, 460, join(dir, 'nofooter.html')), 'utf-8')
    expect(html).not.toContain('to attach detailed logs')
    expect(html).not.toContain('Detailed logs attached')
    expect(html).not.toContain('<!-- Footer -->')
    // ...while the rest of the document is intact.
    expect(html).toContain('https://api.test/passing-endpoint')
    expect(html.trimEnd().endsWith('</html>')).toBe(true)
  })

  it('keeps the footer in the email rendering (buildHtml without `standalone`)', () => {
    // Guards the test above: the absence there is due to `standalone`, not a missing footer.
    expect(buildHtml(results, 460)).toContain('to attach detailed logs')
    expect(buildHtml(results, 460, { csv: '/x/r.csv' })).toContain('Detailed logs attached as <strong>CSV</strong>')
    expect(buildHtml(results, 460, {}, { standalone: false })).toContain('<!-- Footer -->')
    expect(buildHtml(results, 460, {}, { standalone: true })).not.toContain('<!-- Footer -->')
  })

  it('shows the total duration when totalMs > 0 and omits it at 0', () => {
    const withDuration = readFileSync(exportToHtml(results, 2500, join(dir, 'd1.html')), 'utf-8')
    const without = readFileSync(exportToHtml(results, 0, join(dir, 'd2.html')), 'utf-8')
    expect(withDuration).toContain('2.50s')
    expect(without).not.toContain('Duration')
  })

  it('escapes HTML in URLs', () => {
    const out = exportToHtml(
      [{ file: 'x.void', result: { ...passing, url: 'https://x.test/?a=<script>&b="1"' } }],
      0,
      join(dir, 'escaped.html'),
    )
    const html = readFileSync(out, 'utf-8')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('creates a timestamped .html inside an existing directory and returns its absolute path', () => {
    const outDir = mkdtempSync(join(dir, 'outdir-'))
    const out = exportToHtml(results, 0, outDir)

    expect(isAbsolute(out)).toBe(true)
    const files = readdirSync(outDir)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^voiden-report-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.html$/)
    expect(out).toBe(join(outDir, files[0]))
  })

  it('creates missing parent directories for a file path', () => {
    const out = exportToHtml(results, 0, join(dir, 'deep', 'er', 'report.html'))
    expect(existsSync(out)).toBe(true)
    expect(isAbsolute(out)).toBe(true)
  })

  it('writes a valid report for an empty result set', () => {
    const html = readFileSync(exportToHtml([], 0, join(dir, 'empty.html')), 'utf-8')
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toMatch(/Total<\/div>\s*<div[^>]*>0<\/div>/)
  })
  // --- Section labels on the result card ---

  it('shows each request\'s section label, so cards with the same URL can be told apart', () => {
    const html = buildHtml([
      { file: 'a.void', label: 'Login', result: passing },
      { file: 'a.void', label: 'Again', result: { ...passing, success: false, status: 500 } },
    ], 0)
    // Each card's first line is the file name followed by its own label.
    expect(html).toMatch(/>a\.void<span[^>]*> &middot; Login<\/span><\/div>/)
    expect(html).toMatch(/>a\.void<span[^>]*> &middot; Again<\/span><\/div>/)
  })

  it('escapes < & " in a label', () => {
    const html = buildHtml([{ file: 'a.void', label: `<b>Log</b> & "in"`, result: passing }], 0)
    expect(html).toContain('&lt;b&gt;Log&lt;/b&gt; &amp; &quot;in&quot;')
    expect(html).not.toContain('<b>Log</b>')
  })

  it('shows the label in the exported file as well as the email body', () => {
    const out = exportToHtml([{ file: 'a.void', label: 'Login', result: passing }], 0, join(dir, 'label.html'))
    expect(readFileSync(out, 'utf-8')).toContain('Login')
  })

  it('adds nothing to a card without a label (a saved session from an older run)', () => {
    const withoutLabel = buildHtml([{ file: 'a.void', result: passing }], 0)
    expect(withoutLabel).not.toContain('undefined')
    expect(withoutLabel).toContain('a.void')
    // Same card as before the label existed: no separator dot between the file name and the URL line.
    expect(withoutLabel).toContain('margin-bottom:4px">a.void</div>')
  })
  // --- Long assertion values ---

  const failedAssertion = (actual: unknown, expected: unknown, message = 'value check', operator = 'equals'): RunResult => ({
    ...failing,
    reportEntries: [{ type: 'assertion', message, passed: false, actual, expected, operator }],
  })
  const cardFor = (result: RunResult): string => buildHtml([{ file: 'a.void', result }], 0)

  it('cuts a very long actual value to 200 characters and says so', () => {
    const html = cardFor(failedAssertion('A'.repeat(5000), 'zzz'))
    // JSON.stringify adds the quotes: the cut keeps the opening quote and 199 characters.
    expect(html).toContain(`got &quot;${'A'.repeat(199)}... (truncated), expected equals &quot;zzz&quot;`)
    expect(html).not.toContain('A'.repeat(200))
  })

  it('cuts a very long expected value the same way', () => {
    const html = cardFor(failedAssertion('short', 'Z'.repeat(5000)))
    expect(html).toContain(`expected equals &quot;${'Z'.repeat(199)}... (truncated)`)
    expect(html).not.toContain('Z'.repeat(200))
  })

  it('leaves a short value exactly as it was, with no "(truncated)"', () => {
    const html = cardFor(failedAssertion(500, 200, 'status is 200', '=='))
    expect(html).toContain('(got 500, expected == 200)')
    expect(html).not.toContain('(truncated)')
  })

  it('leaves a value of exactly 200 characters whole', () => {
    const value = 'B'.repeat(198) // 198 characters plus the two quotes
    const html = cardFor(failedAssertion(value, 'x'))
    expect(html).toContain(`got &quot;${value}&quot;`)
    expect(html).not.toContain('(truncated)')
  })

  it('still escapes <script> and & in a long value', () => {
    const html = cardFor(failedAssertion(`<script>alert(1)</script>&${'x'.repeat(5000)}`, 'y'))
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&amp;')
    expect(html).toContain('... (truncated)')
  })

  it('cuts before escaping, so an escaped character is never split', () => {
    // The 200th character is the "&", which becomes "&amp;" after escaping.
    const html = cardFor(failedAssertion(`${'A'.repeat(198)}&${'B'.repeat(100)}`, 'y'))
    expect(html).toContain(`${'A'.repeat(198)}&amp;... (truncated)`)
    expect(html).not.toMatch(/&[a-z]*\.\.\. \(truncated\)/)
  })

  it('does not leave half of an emoji at the cut', () => {
    // The emoji straddles the 200-character limit (it is two UTF-16 units).
    const html = cardFor(failedAssertion(`${'A'.repeat(198)}\u{1F600}${'B'.repeat(100)}`, 'y'))
    expect(html).not.toMatch(/[\uD800-\uDBFF]\.\.\. \(truncated\)/)
    expect(html).toContain(`${'A'.repeat(198)}... (truncated)`)
  })

  it('lets long values and long assertion messages wrap inside the card', () => {
    const html = cardFor(failedAssertion('A'.repeat(5000), 'zzz', 'M'.repeat(3000)))
    expect(html).toMatch(/<div style="[^"]*overflow-wrap:anywhere;word-break:break-word[^"]*"><span style="color:#ee8da0">&#x2717;/)
  })

  it('wraps passing assertions as well', () => {
    const html = cardFor({ ...passing, reportEntries: [{ type: 'assertion', message: 'M'.repeat(3000), passed: true }] })
    expect(html).toMatch(/overflow-wrap:anywhere;word-break:break-word[^"]*"><span style="color:#7fd0b2">&#x2713;/)
  })

  it('leaves the response body\'s own 2000-character limit alone', () => {
    const html = cardFor({ ...failing, body: 'R'.repeat(5000) })
    expect(html).toContain('R'.repeat(2000) + '\n… (truncated)')
  })
})
