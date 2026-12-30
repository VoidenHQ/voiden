// ─── Block ────────────────────────────────────────────────────────────────────

export type { Block } from '@voiden/executors'

// ─── Protocol request / result types (from shared executors package) ──────────

export type {
  WebSocketRequest,
  GrpcRequest,
  RunResult as BaseRunResult,
} from '@voiden/executors'

// ─── Report entries ───────────────────────────────────────────────────────────

export type CliReportEntry =
  | { type: 'assertion'; message: string; passed: boolean; actual?: any; expected?: any; operator?: string; path?: string }
  | { type: 'log';       message: string; level?: 'info' | 'debug' | 'warn' | 'error' | 'log' }
  | { type: 'section';   title: string;   message?: string }

// ─── Runner-extended result ───────────────────────────────────────────────────
//
// Extends the base RunResult with plugin report entries and legacy assertion
// fields that the CLI output layer uses.

import type { RunResult as _RunResult } from '@voiden/executors'

export interface ContractIssue {
  message: string
  /** Where it is, e.g. `response.body.id`. */
  path?: string
  expected?: any
  actual?: any
}

/** How a request compares with an OpenAPI spec. */
export interface ContractResult {
  spec: string
  /** `error`: the spec could not be loaded, so nothing was checked. */
  status: 'passed' | 'failed' | 'not-in-spec' | 'error'
  /** The spec's endpoint for the request, e.g. `GET /users/{id}`. */
  endpoint?: string
  /** Violations fail the request (`--fail-on-contract`). */
  enforced: boolean
  violations: ContractIssue[]
  warnings: ContractIssue[]
}

export interface RunResult extends _RunResult {
  /** Present when the request was checked against an OpenAPI spec */
  contract?: ContractResult
  /** Structured entries emitted by plugins during the run */
  reportEntries?: CliReportEntry[]
  /** Sent request headers (key → value map) */
  requestHeaders?: Record<string, string>
  /** Header or query names that carry a secret for this request, on top of the well-known ones. Masked in output. */
  secretNames?: string[]
  /** Serialised request body that was sent */
  requestBody?: string
  /** Response headers (key → value map) */
  responseHeaders?: Record<string, string>
  /** @deprecated Use reportEntries with type:'assertion' instead */
  assertions?: Array<{ passed: boolean; message: string; condition?: string; actualValue?: any; operator?: string; expectedValue?: any }>
  assertionsPassed?: number
  assertionsFailed?: number
}

// ─── Run entry ────────────────────────────────────────────────────────────────

/** One request's result in a run, with the .void file it came from. */
export interface RunEntry {
  file: string
  /** The label of the request-separator section the request ran in. Absent for a file with no labelled sections, and for results saved before labels were recorded. */
  label?: string
  /** 1-based row of the `--data` file the request ran with. Absent when the run had no data file. */
  iteration?: number
  /** How many rows the iteration's data has. Only used for printing. */
  iterationTotal?: number
  /** The row's label, from its `name` column. Printed in the terminal and used in JUnit test names. */
  iterationName?: string
  result: RunResult
}
