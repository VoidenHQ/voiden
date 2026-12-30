/**
 * OpenAPI contract checks (`run --contract`, and requests that link to a spec).
 *
 * The openapi-import plugin validates each request and leaves its outcome in
 * `metadata.openAPIValidation`. This file loads the `--contract` spec, turns that outcome into
 * the result's `contract` field, and works out which of the spec's endpoints were not tested.
 */
import { readFileSync } from 'fs'
import { basename, resolve } from 'path'
import { parse as parseYaml } from 'yaml'
import type { CliReportEntry, ContractIssue, ContractResult, RunEntry } from './types.js'

export const CONTRACT_PLUGIN = 'openapi-import'

const FETCH_TIMEOUT_MS = 30_000
const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']

export interface ContractSpec {
  name: string
  spec: any
}

/** Reads the `--contract` spec from a file or URL. Throws a message for the user when it can't be used. */
export async function loadContractSpec(source: string): Promise<ContractSpec> {
  const isUrl = /^https?:\/\//i.test(source)
  const shown = isUrl ? withoutSecrets(source) : source
  let text: string
  try {
    if (isUrl) {
      const response = await fetch(source, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      text = await response.text()
    } else {
      text = readFileSync(resolve(source), 'utf-8')
    }
  } catch (err: any) {
    throw new Error(`Could not read the --contract spec ${shown}: ${err?.cause?.message ?? err?.message ?? err}`)
  }

  let spec: any
  try {
    text = text.replace(/^\uFEFF/, '')
    // YAML includes JSON, but its parser is slow on a large JSON spec.
    try { spec = JSON.parse(text) } catch { spec = parseYaml(text) }
  } catch (err: any) {
    throw new Error(`The --contract spec ${shown} is not valid YAML or JSON: ${err?.message ?? err}`)
  }
  if (!/^3\./.test(String(spec?.openapi ?? ''))) {
    throw new Error(`The --contract spec ${shown} is not an OpenAPI 3 spec${spec?.swagger ? ` (it is Swagger ${spec.swagger})` : ''}`)
  }
  if (listEndpoints(spec).length === 0) throw new Error(`The --contract spec ${shown} has no endpoints`)
  return { name: isUrl ? shown : basename(source), spec }
}

/** A spec URL can carry a token or password, which must not end up in a report. */
function withoutSecrets(url: string): string {
  if (!URL.canParse(url)) return url
  const { origin, pathname } = new URL(url)
  return origin + pathname
}

/** A path can be a `$ref` to an item elsewhere in the spec. */
function resolveRef(item: any, spec: any): any {
  if (typeof item?.$ref !== 'string' || !item.$ref.startsWith('#/')) return item
  return item.$ref.slice(2).split('/').reduce((node: any, part: string) => node?.[part.replace(/~1/g, '/').replace(/~0/g, '~')], spec)
}

function listEndpoints(spec: any): string[] {
  return Object.entries<any>(spec?.paths ?? {}).flatMap(([path, item]) =>
    Object.keys(resolveRef(item, spec) ?? {}).filter((key) => HTTP_METHODS.includes(key)).map((key) => `${key.toUpperCase()} ${path}`),
  )
}

/** The plugin's outcome for one request, or undefined when it was not checked. */
export function toContractResult(outcome: any, enforced: boolean): ContractResult | undefined {
  if (!outcome) return undefined
  const base = { spec: String(outcome.spec ?? ''), enforced }
  if (outcome.error) return { ...base, status: 'error', violations: [{ message: String(outcome.error) }], warnings: [] }

  const issue = ({ message, path, expected, actual }: any): ContractIssue => ({ message, path, expected, actual })
  const warnings: ContractIssue[] = (outcome.warnings ?? []).map(issue)
  const { method, path } = outcome.validatedAgainst ?? {}
  if (outcome.notInSpec) {
    return { ...base, status: 'not-in-spec', violations: [], warnings: [{ message: `${method} ${path} is not in the spec` }, ...warnings] }
  }
  return {
    ...base,
    status: outcome.passed ? 'passed' : 'failed',
    endpoint: `${method} ${path}`,
    violations: (outcome.errors ?? []).map(issue),
    warnings,
  }
}

/** With `--fail-on-contract`, violations count as failed assertions, so every report already shows them. */
export function contractAssertions(contract: ContractResult | undefined): CliReportEntry[] {
  if (!contract?.enforced) return []
  return contract.violations.map(({ message, path, expected, actual }) => ({
    type: 'assertion', message: `Contract: ${message}`, passed: false, expected, actual, path,
  }))
}

export interface ContractNote {
  level: 'violation' | 'warning'
  message: string
}

/**
 * What a report says about a request's contract besides its assertions. Differences in what the
 * request itself sent (an extra header or query parameter) are only in the JSON report.
 */
export function contractNotes(contract: ContractResult | undefined): ContractNote[] {
  if (!contract) return []
  const violations = contract.enforced ? [] : contract.violations
  return [
    ...violations.map(({ message, expected, actual }) => ({
      level: 'violation' as const,
      message: expected === undefined ? message : `${message} (expected ${asText(expected)}, got ${asText(actual)})`,
    })),
    ...contract.warnings
      .filter(({ path }) => !path?.startsWith('request.'))
      .map(({ message }) => ({ level: 'warning' as const, message })),
  ]
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)
}

export interface ContractSummary {
  /** The `--contract` spec. Absent when only linked specs were used. */
  spec?: string
  /** Requests compared with an endpoint of a spec. */
  checked: number
  /** Requests that broke the contract. */
  failed: number
  /** Requests whose linked spec could not be loaded. */
  notChecked: number
  notInSpec: number
  /** Endpoints of the `--contract` spec, and those no request got a response from. */
  coverage?: { total: number; covered: number; uncovered: string[] }
}

/** Undefined when the run had no `--contract` and no request with a linked spec. */
export function summarizeContract(results: RunEntry[], contract?: ContractSpec): ContractSummary | undefined {
  const outcomes = results.flatMap(({ result }) => result.contract ?? [])
  if (!contract && outcomes.length === 0) return undefined
  const tested = new Set(outcomes.map(({ endpoint }) => endpoint))
  const endpoints = contract ? listEndpoints(contract.spec) : []
  const uncovered = endpoints.filter((endpoint) => !tested.has(endpoint))
  return {
    ...(contract ? { spec: contract.name } : {}),
    checked: outcomes.filter(({ endpoint }) => endpoint).length,
    failed: outcomes.filter(({ status }) => status === 'failed').length,
    notChecked: outcomes.filter(({ status }) => status === 'error').length,
    notInSpec: outcomes.filter(({ status }) => status === 'not-in-spec').length,
    ...(contract ? { coverage: { total: endpoints.length, covered: endpoints.length - uncovered.length, uncovered } } : {}),
  }
}

/** The totals as short phrases, e.g. "5 checked", "1 broke the contract", "4 of 6 endpoints tested". */
export function contractCounts({ checked, failed, notChecked, notInSpec, coverage }: ContractSummary): string[] {
  return [
    `${checked} request${checked !== 1 ? 's' : ''} checked`,
    `${failed} broke the contract`,
    ...(notChecked ? [`${notChecked} could not be checked`] : []),
    ...(notInSpec ? [`${notInSpec} not in the spec`] : []),
    ...(coverage ? [`${coverage.covered} of ${coverage.total} endpoint${coverage.total !== 1 ? 's' : ''} tested`] : []),
  ]
}
