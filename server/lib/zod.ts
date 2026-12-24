import { z } from 'zod'

/**
 * PATCH schema from a full input schema: every field optional and **no defaults applied**. zod 4 keeps applying a
 * field's `.default()` inside `.partial()`, so a plain `schema.partial()` would silently reset untouched fields
 * (status back to "draft", flags back to their defaults) on every partial update.
 */
export function patchSchema<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  const shape = Object.fromEntries(Object.entries(schema.shape).map(([k, v]) => [k, v instanceof z.ZodDefault ? v.removeDefault() : v]))
  return z.object(shape).partial()
}
