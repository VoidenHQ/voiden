/**
 * The one place that touches the MCP server SDK. Every Voiden MCP server
 * (`voiden-runner mcp serve`, `@voiden/mcp`, the app CLI's `mcp-stdio`)
 * passes in a function that registers its tools and picks stdio or HTTP.
 *
 * Each server speaks both the 2026-07-28 protocol (stateless) and the older
 * one (initialize handshake, Mcp-Session-Id) — the client's first request
 * decides which.
 *
 * Tools share state between calls: {{process.*}} values one tool captures for
 * the next, and select_environment's choice. Where that state lives depends
 * on the connection:
 *   - stdio: one client per process, so one state for the process.
 *   - HTTP, older protocol: per Mcp-Session-Id (see mcpSessions.ts).
 *   - HTTP, 2026-07-28: sessions no longer exist, so a call that saves
 *     something returns a `stateId`, and the agent passes it as an argument on
 *     later calls. Every tool gets that optional argument here.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { McpServer, createMcpHandler, type McpRequestContext } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { z } from 'zod'
import { createMcpSessionStore, createStateHandleStore, type StateHandleStore } from './mcpSessions.js'
import { toToolSchema } from './mcpToolSchema.js'

/** What select_environment last resolved — the base env layer for later run_request calls. */
export interface SelectedEnv {
  profile?: string
  environment?: string
  vars: Record<string, string>
}

export interface McpServerState {
  runtimeVars: Record<string, any>
  selectedEnv: SelectedEnv
}

/** The part of the SDK's McpServer that tools are registered through. */
export interface McpToolRegistrar {
  registerTool(name: string, config: any, handler: any): unknown
}

/** Registers tools whose handlers read and write `state`. Called again for
 *  each state a request needs, so it must only register — no other effects. */
export type RegisterMcpTools = (server: McpToolRegistrar, state: McpServerState) => void

export interface McpServerDefinition {
  name: string
  version: string
  register: RegisterMcpTools
}

export function createMcpServerState(): McpServerState {
  return { runtimeVars: {}, selectedEnv: { vars: {} } }
}

function hasSavedState(state: McpServerState): boolean {
  return Object.keys(state.runtimeVars).length > 0 || state.selectedEnv.profile !== undefined
}

type ToolHandler = (args: Record<string, any>, ctx: unknown) => any

function collectTools(def: McpServerDefinition, state: McpServerState): Map<string, { config: any; handler: ToolHandler }> {
  const tools = new Map<string, { config: any; handler: ToolHandler }>()
  def.register({ registerTool: (name, config, handler) => tools.set(name, { config, handler }) }, state)
  return tools
}

/** A server whose tools all share `state`. */
export function buildServerWithState(def: McpServerDefinition, state: McpServerState): McpServer {
  const server = new McpServer({ name: def.name, version: def.version })
  for (const [name, { config, handler }] of collectTools(def, state)) {
    server.registerTool(name, { ...config, inputSchema: toToolSchema(config.inputSchema) }, handler)
  }
  return server
}

const STATE_ID_PARAM = z.string().optional().describe(
  'The stateId an earlier tool call returned. Pass it so this call can use the values and environment that call saved.',
)

function toolError(text: string) {
  return { content: [{ type: 'text' as const, text }], isError: true }
}

/** A server whose tools take the state to use as a `stateId` argument. */
function buildServerWithStateIds(def: McpServerDefinition, store: StateHandleStore<McpServerState>, owner: string): McpServer {
  const server = new McpServer({ name: def.name, version: def.version })
  for (const [name, { config, handler }] of collectTools(def, createMcpServerState())) {
    // A tool that declares its own `stateId` parameter keeps it, and doesn't
    // take part in carrying values over.
    if (config.inputSchema && 'stateId' in config.inputSchema) {
      server.registerTool(name, { ...config, inputSchema: toToolSchema(config.inputSchema) }, handler)
      continue
    }
    server.registerTool(
      name,
      { ...config, inputSchema: toToolSchema(config.inputSchema, { stateId: STATE_ID_PARAM }) },
      async ({ stateId, ...args }: Record<string, any>, ctx: unknown) => {
        const saved = stateId ? store.get(owner, stateId) : undefined
        if (stateId && !saved) {
          return toolError(`Unknown or expired stateId "${stateId}". Call without stateId to start again, then use the stateId that call returns.`)
        }
        const state = saved ?? createMcpServerState()
        const result = await collectTools(def, state).get(name)!.handler(args, ctx)

        const content = [...(result?.content ?? [])]
        let meta = result?._meta
        if (saved || hasSavedState(state)) {
          const id = saved ? stateId : store.create(owner, state)
          content.push({ type: 'text' as const, text: `stateId: ${id}\nPass this stateId to later tool calls that need the values or environment saved here.` })
          // Same id as a plain field, for clients that capture values by path.
          // Not structuredContent: some clients show that instead of `content`.
          meta = { ...meta, stateId: id }
        } else if (result?.isError && /runtime variable\(s\)/.test(JSON.stringify(content))) {
          content.push({ type: 'text' as const, text: 'If an earlier tool call already set this value, repeat this call with the stateId it returned.' })
        }
        return { ...result, content, ...(meta && { _meta: meta }) }
      },
    )
  }
  return server
}

/** Serves over this process's stdin/stdout. Nothing else may write to stdout. */
export function serveMcpStdio(def: McpServerDefinition, state: McpServerState = createMcpServerState()): { close(): Promise<void> } {
  return serveStdio(() => buildServerWithState(def, state), {
    onerror: (err) => console.error(`  ✗  MCP error: ${err.message}`),
  })
}

export interface McpHttpServing {
  /** Usable as a node:http listener and as an Express handler. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>
  /** Stops the cleanup timers (for shutdown). */
  close(): void
}

/** Serves over HTTP. `def.register` runs per request, so a change in what it
 *  registers takes effect on the next request. */
export function createMcpHttpServing(def: McpServerDefinition): McpHttpServing {
  const sessions = createMcpSessionStore(createMcpServerState)
  const handles = createStateHandleStore<McpServerState>()

  return {
    async handle(req, res) {
      // An older client ending its session. The SDK's stateless serving has
      // no sessions of its own to end and would answer 405.
      if (req.method === 'DELETE' && req.headers['mcp-session-id']) {
        sessions.forRequest(req, res)
        res.writeHead(200).end()
        return
      }
      const factory = (ctx: McpRequestContext) =>
        ctx.era === 'modern'
          ? buildServerWithStateIds(def, handles, ctx.authInfo?.clientId ?? '')
          : buildServerWithState(def, sessions.forRequest(req, res))
      const onerror = (err: Error) => console.error(`  ✗  Error handling MCP request: ${err.message}`)
      await toNodeHandler(createMcpHandler(factory, { onerror }), { onerror })(req, res)
    },
    close() {
      sessions.close()
      handles.close()
    },
  }
}
