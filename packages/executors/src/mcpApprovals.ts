/**
 * Answers the approval prompts ("form elicitation") an MCP server sends before
 * a sensitive tool runs, such as sending an email or trashing a file. Nobody
 * is there to click during a run, so the block decides, and anything but an
 * explicit "accept" declines.
 */

import type { Client } from '@modelcontextprotocol/client'

export interface McpApproval {
  message: string
  action: 'accept' | 'decline'
  /** The form values sent with an accept. */
  content?: Record<string, any>
  /** Why it was declined although the block says accept. */
  reason?: string
}

/** The value to accept `field` with, or undefined when only a person could give one. */
function acceptValue(field: any): any {
  if (field?.default !== undefined) return field.default
  if (field?.type === 'boolean') return true
  if (field?.type === 'array') {
    const first = field.items?.enum?.[0] ?? field.items?.anyOf?.[0]?.const
    return first === undefined ? undefined : [first]
  }
  return field?.enum?.[0] ?? field?.oneOf?.[0]?.const
}

function answer(params: any, onApproval: string | undefined): McpApproval {
  const message = String(params?.message ?? '')
  if (onApproval !== 'accept') return { message, action: 'decline' }

  const schema = params?.requestedSchema ?? {}
  const required = new Set<string>(schema.required ?? [])
  const content: Record<string, any> = {}
  for (const [name, field] of Object.entries<any>(schema.properties ?? {})) {
    if (!required.has(name) && field?.default === undefined) continue
    const value = acceptValue(field)
    if (value === undefined) {
      return { message, action: 'decline', reason: `The server asks for "${name}", which has no default.` }
    }
    content[name] = value
  }
  return { message, action: 'accept', content }
}

/** Answers every prompt on `client`, and returns the list they are recorded in. */
export function answerApprovals(client: Client, onApproval: string | undefined): McpApproval[] {
  const approvals: McpApproval[] = []
  client.setRequestHandler('elicitation/create', async (request) => {
    const approval = answer(request.params, onApproval)
    approvals.push(approval)
    return approval.action === 'accept'
      ? { action: 'accept', content: approval.content }
      : { action: 'decline' }
  })
  return approvals
}
