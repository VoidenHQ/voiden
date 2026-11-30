/**
 * NTLM authenticates the TCP connection, so all of its messages must go over the same one.
 *
 * A normal connection pool can't promise that: a request that follows another straight away
 * usually opens a new connection, because the first isn't back in the pool yet. An agent
 * limited to one connection per origin queues the requests onto it, which does.
 *
 * The app passes its own dispatcher (with proxy and TLS settings) and asks it for a single
 * connection. This builds one for callers that pass none, from the runtime's own undici so
 * that no extra dependency is needed.
 */

export interface OwnedDispatcher {
  dispatcher: unknown
  close: () => Promise<void>
}

export function createSingleConnectionDispatcher(): OwnedDispatcher | undefined {
  // Node keeps its global dispatcher under this well-known symbol; its constructor is the Agent
  // class of the undici that Node's fetch uses.
  const globalDispatcher = (globalThis as any)[Symbol.for('undici.globalDispatcher.1')]
  const AgentClass = globalDispatcher?.constructor
  if (typeof AgentClass !== 'function') return undefined
  try {
    const agent = new AgentClass({ connections: 1 })
    return { dispatcher: agent, close: async () => { await agent.close?.() } }
  } catch {
    return undefined
  }
}
