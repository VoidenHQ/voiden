/**
 * Turns a tool's `{ field: zodSchema }` input shape into the schema the MCP
 * SDK expects.
 *
 * The SDK only accepts zod 4.2+, but the voiden-mcp-tool plugin bundles its
 * own zod 3, and users keep the plugin version they installed when they
 * update the runner. So zod 3 fields are described as JSON Schema here, while
 * their own zod instance still validates the values.
 */

import { z } from 'zod'

type Shape = Record<string, any>

const isZod4 = (field: any): boolean => field?._zod !== undefined

/** JSON Schema for the zod 3 types a /tool block's params can have. Anything
 *  else is left open ({}); zod still validates it. */
function zod3FieldToJsonSchema(field: any): Record<string, any> {
  const def = field?._def ?? {}
  const description = field?.description ? { description: field.description } : {}
  switch (def.typeName) {
    case 'ZodOptional':
    case 'ZodDefault':
    case 'ZodNullable':
      return { ...zod3FieldToJsonSchema(def.innerType), ...description }
    case 'ZodString':
      return { type: 'string', ...description }
    case 'ZodNumber':
      return { type: def.checks?.some((c: any) => c.kind === 'int') ? 'integer' : 'number', ...description }
    case 'ZodBoolean':
      return { type: 'boolean', ...description }
    case 'ZodRecord':
    case 'ZodObject':
      return { type: 'object', ...description }
    case 'ZodArray':
      return { type: 'array', items: zod3FieldToJsonSchema(def.type), ...description }
    default:
      return description
  }
}

/** A zod 3 field as a zod 4 one: same validation, plus a JSON Schema. */
function wrapZod3Field(field: any): z.ZodType {
  const wrapped = z.any().superRefine((value, ctx) => {
    const parsed = field.safeParse(value)
    if (parsed.success) return
    for (const issue of parsed.error.issues) ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path })
  }).meta(zod3FieldToJsonSchema(field))
  return field.isOptional?.() ? wrapped.optional() : wrapped
}

export function toToolSchema(shape: Shape = {}, extra: Shape = {}): z.ZodObject {
  const fields = Object.entries({ ...shape, ...extra }).map(([name, field]) => [name, isZod4(field) ? field : wrapZod3Field(field)])
  return z.object(Object.fromEntries(fields))
}
