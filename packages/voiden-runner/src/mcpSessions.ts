/**
 * Per-client state for the streamable-HTTP MCP servers (`voiden-runner mcp
 * serve --http`, `@voiden/mcp --http`). Clients on the older protocol are
 * told apart by Mcp-Session-Id (createMcpSessionStore, described below);
 * 2026-07-28 removed that header, so there the client passes back an explicit
 * id instead (createStateHandleStore).
 *
 * Both servers build a fresh McpServer + transport per HTTP request with
 * the SDK's session management off (sessionIdGenerator: undefined), so a
 * scheduler tick's new tool decisions take effect on the very next request.
 * The catch: anything meant to persist *between* calls — {{process.*}}
 * runtime variables one tool captures for the next, select_environment's
 * choice — had nowhere to live but one process-wide object, shared by every
 * connected client. One user's captured token or id leaked into another's
 * calls.
 *
 * This keeps the stateless transport and does session identification
 * itself: a request with no Mcp-Session-Id header (the client's
 * `initialize`) gets a fresh id on its response, which the MCP spec
 * requires a streamable-HTTP client to echo on every later request. The
 * SDK's stateless transport ignores the header entirely, so nothing else
 * changes. A client that never echoes it just gets a fresh, isolated
 * session per request — no chaining for that client, but never another
 * client's values.
 */

import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

const SESSION_HEADER = 'mcp-session-id'
const DEFAULT_IDLE_TTL_MS = 60 * 60 * 1000
const SWEEP_INTERVAL_MS = 5 * 60 * 1000

interface Entry<T> {
  state: T
  lastUsed: number
}

/** Regularly drops entries unused for `idleTtlMs`. Returns a function that stops it. */
function sweepIdle(entries: Map<string, Entry<unknown>>, idleTtlMs: number): () => void {
  const sweep = setInterval(() => {
    const cutoff = Date.now() - idleTtlMs
    for (const [id, e] of entries) if (e.lastUsed < cutoff) entries.delete(id)
  }, SWEEP_INTERVAL_MS)
  sweep.unref()
  return () => clearInterval(sweep)
}

export interface McpSessionStore<T> {
  /** The calling client's session state — created on first use. Sets the
   *  Mcp-Session-Id response header when the request carried none, so call
   *  this before the transport writes the response. */
  forRequest(req: IncomingMessage, res: ServerResponse): T
  /** Stops the idle sweep (for shutdown). */
  close(): void
}

export function createMcpSessionStore<T>(create: () => T, opts?: { idleTtlMs?: number }): McpSessionStore<T> {
  const sessions = new Map<string, Entry<T>>()
  const stopSweep = sweepIdle(sessions, opts?.idleTtlMs ?? DEFAULT_IDLE_TTL_MS)

  return {
    forRequest(req, res) {
      const header = req.headers[SESSION_HEADER]
      let id = typeof header === 'string' && header ? header : undefined
      if (!id) {
        id = randomUUID()
        res.setHeader(SESSION_HEADER, id)
      }
      // DELETE is the client ending its session — drop the state now
      // rather than waiting out the idle TTL.
      if (req.method === 'DELETE') {
        sessions.delete(id)
        return create()
      }
      let s = sessions.get(id)
      if (!s) {
        s = { state: create(), lastUsed: Date.now() }
        sessions.set(id, s)
      }
      s.lastUsed = Date.now()
      return s.state
    },
    close: stopSweep,
  }
}

export interface StateHandleStore<T> {
  /** Keeps `state` and returns the id to get it back with. */
  create(owner: string, state: T): string
  /** The state behind an id from create(), for that same owner only. */
  get(owner: string, id: string): T | undefined
  /** Stops the idle sweep (for shutdown). */
  close(): void
}

/** State the client refers to by an explicit id. Unlike a session, an id is
 *  only ever made by this server: an unknown one is not accepted. `owner` is
 *  the authenticated client, so an id is no use to anybody else. */
export function createStateHandleStore<T>(opts?: { idleTtlMs?: number }): StateHandleStore<T> {
  const idleTtlMs = opts?.idleTtlMs ?? DEFAULT_IDLE_TTL_MS
  const entries = new Map<string, Entry<T> & { owner: string }>()
  const stopSweep = sweepIdle(entries, idleTtlMs)

  return {
    create(owner, state) {
      const id = randomUUID()
      entries.set(id, { owner, state, lastUsed: Date.now() })
      return id
    },
    get(owner, id) {
      const entry = entries.get(id)
      if (!entry || entry.owner !== owner || entry.lastUsed < Date.now() - idleTtlMs) return undefined
      entry.lastUsed = Date.now()
      return entry.state
    },
    close: stopSweep,
  }
}
