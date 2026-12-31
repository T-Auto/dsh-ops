/** Public settings descriptors beside the existing strict Standard Schema validators.
 * Settings reads meta.volatile to select editable fields. Keep our own vendor:
 * the loader must remount these components instead of assuming Schemastery refs.
 */
export type Field = {
  type: 'string' | 'boolean' | 'number' | 'array' | 'object' | 'dict'
  meta?: { volatile?: boolean; description?: string }
  inner?: Field
  dict?: Record<string, Field>
}
export type SerializedNode = {
  type: Field['type']
  meta: NonNullable<Field['meta']>
  inner?: number
  dict?: Record<string, number>
}
export type SerializedField = { uid: number; refs: Record<string, SerializedNode> }
export interface Descriptor extends Field {
  readonly uid: number
  meta: NonNullable<Field['meta']>
  inner?: Descriptor
  dict?: Record<string, Descriptor>
  toJSON(): SerializedField
}
let nextUid = 1
function descriptor(field: Field): Descriptor {
  return {
    uid: nextUid++, type: field.type, meta: { ...field.meta },
    ...(field.inner ? { inner: descriptor(field.inner) } : {}),
    ...(field.dict ? { dict: Object.fromEntries(Object.entries(field.dict).map(([key, value]) => [key, descriptor(value)])) } : {}),
    // The host strips volatile metadata from its validation copy, then rehydrates
    // the form with Schemastery. That deserializer only resolves nodes from the
    // { uid, refs } graph real Schemastery schemas emit; a plain nested tree
    // leaves nested inner/dict fields as plain objects, and the client turns
    // them into undefined refs (the form then never leaves its loading state).
    toJSON() {
      const refs: Record<string, SerializedNode> = {}
      const visit = (current: Descriptor): number => {
        const key = String(current.uid)
        if (!(key in refs)) {
          const copy: SerializedNode = { type: current.type, meta: { ...current.meta } }
          if (current.inner) copy.inner = visit(current.inner)
          if (current.dict) copy.dict = Object.fromEntries(Object.entries(current.dict).map(([name, child]) => [name, visit(child)]))
          refs[key] = copy
        }
        return current.uid
      }
      return { uid: visit(this), refs }
    },
  }
}
export const editable = (type: Field['type'], description: string, inner?: Field): Field => ({
  type, meta: { volatile: true, description }, ...(inner ? { inner } : {}),
})
export function settingsConfig<T>(normalize: (value: unknown) => T, fields: Record<string, Field>) {
  return Object.assign(descriptor({ type: 'object', dict: fields }), {
    '~standard': {
      version: 1 as const, vendor: 'dsh-ops',
      validate(value: unknown): { value: T } | { issues: { message: string }[] } {
        try { return { value: normalize(value) } }
        catch (error) { return { issues: [{ message: error instanceof Error ? error.message : String(error) }] } }
      },
    },
  })
}
export function configObject(value: unknown): Record<string, unknown> {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('config must be an object')
  return value as Record<string, unknown>
}
