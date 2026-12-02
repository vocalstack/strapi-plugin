/**
 * Content entry fields → VocalStack metadata and tags. Pure: no Strapi, no SDK, so the tests
 * import it as it is (test/load.mjs).
 */

/** VocalStack's typed metadata keys (`Transcription.metadata`); anything else goes under `custom`. */
export const SYSTEM_KEYS = ['recordedAt', 'location', 'event', 'description', 'externalId', 'externalUrl', 'episode', 'license'] as const
export type SystemKey = (typeof SYSTEM_KEYS)[number]

const CUSTOM_KEY = /^custom\.[A-Za-z][A-Za-z0-9_]{0,39}$/

/** One content type's mapping, from `config/plugins.ts` → `vocalstack.config.metadata[uid]`. */
export type MetadataMapping = {
  /**
   * VocalStack key → the entry's field, as a dotted path (`seo.summary`, `speaker.name`).
   * Keys: `recordedAt`, `location`, `event`, `description`, `externalId`, `externalUrl`,
   * `episode`, `license`, or `custom.<key>` for the workspace's own fields.
   */
  fields?: Record<string, string>
  /**
   * `true` (default): `externalId` is the entry's documentId when `fields` does not map it
   * (`<documentId>:<fileId>` when the entry holds more than one audio file); `false`: none.
   */
  externalId?: boolean
  /** The entry's field with its tags: a list of strings, a relation (each item's name, title or label) or a comma-separated string. */
  tags?: string
}

export type MetadataValue = boolean | null | number | string | string[]
/** What is sent as `metadata` (MetadataPatch): system keys, and `custom` by key; null clears. */
export type MetadataPatch = Partial<Record<SystemKey, MetadataValue>> & { custom?: Record<string, MetadataValue> }

/** What the plugin last sent for one transcription, so a save that changes nothing sends nothing. */
export type MetadataSent = { metadata: MetadataPatch; tags: string[]; transcriptionId: string }

/** A problem with a mapping, or nothing. */
export function mappingProblem(uid: string, m: unknown): string | undefined {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return `metadata['${uid}'] is { fields?, tags?, externalId? }.`
  const { externalId, fields, tags } = m as MetadataMapping
  if (externalId !== undefined && typeof externalId !== 'boolean') return `metadata['${uid}'].externalId is true or false.`
  if (tags !== undefined && (typeof tags !== 'string' || !tags)) return `metadata['${uid}'].tags is the name of the entry's tags field.`
  if (fields !== undefined) {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return `metadata['${uid}'].fields maps VocalStack keys to the entry's fields.`
    for (const [key, path] of Object.entries(fields)) {
      if (!(SYSTEM_KEYS as readonly string[]).includes(key) && !CUSTOM_KEY.test(key)) return `metadata['${uid}'].fields: "${key}" is not a VocalStack key (${SYSTEM_KEYS.join(', ')}, or custom.<key>).`
      if (typeof path !== 'string' || !path) return `metadata['${uid}'].fields.${key} is the name of one of the entry's fields.`
    }
  }
}

/** The dotted paths a mapping reads, each split into its parts. */
export function mappedPaths(m: MetadataMapping): string[][] {
  return [...Object.values(m.fields ?? {}), ...(m.tags ? [m.tags] : [])].map((p) => p.split('.').filter(Boolean))
}

/** The value at a dotted path; through a list (a repeatable component, a to-many relation), every item's. */
export function valueAt(entry: unknown, path: string[]): unknown {
  if (!path.length) return entry
  if (Array.isArray(entry)) return entry.flatMap((e) => [valueAt(e, path)].flat()).filter((v) => v !== undefined && v !== null)
  if (!entry || typeof entry !== 'object') return undefined
  return valueAt((entry as Record<string, unknown>)[path[0]], path.slice(1))
}

/** A related entry or a media item read as text: its name, title or label. */
const label = (v: unknown): string | undefined => {
  if (typeof v === 'string') return v.trim() || undefined
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (v instanceof Date) return v.toISOString()
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    for (const k of ['name', 'title', 'label', 'slug']) if (typeof o[k] === 'string' && (o[k] as string).trim()) return (o[k] as string).trim()
  }
}

/** Rich text (blocks) as its plain text. */
const blocksText = (v: unknown): string | undefined => {
  if (!Array.isArray(v) || !v.every((b) => b && typeof b === 'object' && 'type' in b)) return undefined
  const walk = (n: unknown): string => (Array.isArray(n) ? n.map(walk).join('') : n && typeof n === 'object' ? (typeof (n as { text?: unknown }).text === 'string' ? (n as { text: string }).text : walk((n as { children?: unknown }).children)) : '')
  return v.map(walk).filter(Boolean).join('\n').trim() || undefined
}

const asText = (v: unknown): null | string => {
  const rich = blocksText(v)
  if (rich) return rich
  const list = (Array.isArray(v) ? v : [v]).map(label).filter((s): s is string => Boolean(s))
  return list.length ? list.join(', ') : null
}

/** A date or time as VocalStack takes it: `YYYY-MM-DD`, or RFC 3339. */
const asDate = (v: unknown): null | string => {
  const s = v instanceof Date ? v.toISOString() : typeof v === 'string' ? v.trim() : typeof v === 'number' ? new Date(v).toISOString() : ''
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

const asNumber = (v: unknown): null | number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

/** A custom field's value as it was in the entry: a list stays a list of strings, a number or boolean stays one. */
const asCustom = (v: unknown): MetadataValue => {
  if (typeof v === 'number' || typeof v === 'boolean') return Number.isFinite(v as number) || typeof v === 'boolean' ? v : null
  if (Array.isArray(v) && !blocksText(v)) {
    const list = [...new Set(v.map(label).filter((s): s is string => Boolean(s)))]
    return list.length ? list : null
  }
  return asText(v)
}

/** Tag names: trimmed, at most 40 characters, once each however they are cased. */
export function tagNames(v: unknown): string[] {
  const raw = typeof v === 'string' ? v.split(',') : Array.isArray(v) ? v.map(label) : v === undefined || v === null ? [] : [label(v)]
  const seen = new Set<string>()
  const out: string[] = []
  for (const r of raw) {
    const name = (r ?? '').trim().slice(0, 40)
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase())
      out.push(name)
    }
  }
  return out
}

/**
 * The metadata and tags an entry gives one of its audio files. Every mapped key is there,
 * null when the entry's field is empty, so sending it clears what an earlier save set.
 */
export function entryMetadata(entry: Record<string, unknown>, m: MetadataMapping, at: { audioFiles: number; fileId: number }): { metadata: MetadataPatch; tags: string[] } {
  const metadata: MetadataPatch = {}
  for (const [key, path] of Object.entries(m.fields ?? {})) {
    const v = valueAt(entry, path.split('.').filter(Boolean))
    if (key.startsWith('custom.')) (metadata.custom ??= {})[key.slice(7)] = asCustom(v)
    else if (key === 'recordedAt') metadata.recordedAt = asDate(v)
    else if (key === 'episode') metadata.episode = asNumber(v)
    else metadata[key as SystemKey] = asText(v)
  }
  if (m.externalId !== false && !('externalId' in metadata) && typeof entry.documentId === 'string' && entry.documentId) {
    metadata.externalId = at.audioFiles > 1 ? `${entry.documentId}:${at.fileId}` : entry.documentId
  }
  return { metadata, tags: m.tags ? tagNames(valueAt(entry, m.tags.split('.').filter(Boolean))) : [] }
}

/** Without the keys that are empty: what a new transcription is created with. */
export function withoutEmpty(m: MetadataPatch): MetadataPatch | undefined {
  const out: MetadataPatch = {}
  for (const [k, v] of Object.entries(m)) {
    if (k === 'custom') {
      const custom = Object.fromEntries(Object.entries(v as Record<string, MetadataValue>).filter(([, x]) => x !== null))
      if (Object.keys(custom).length) out.custom = custom
    } else if (v !== null && v !== undefined) (out as Record<string, unknown>)[k] = v
  }
  return Object.keys(out).length ? out : undefined
}

/** The update for a transcription the plugin sent `before` to (undefined: never): the new values, and null for what it set that is now empty or no longer mapped. */
export function metadataPatch(before: MetadataPatch | undefined, next: MetadataPatch): MetadataPatch {
  const had = (k: string, ck?: string) => {
    const v = ck === undefined ? (before as Record<string, unknown> | undefined)?.[k] : before?.custom?.[ck]
    return v !== undefined && v !== null
  }
  // An empty field clears only what the plugin set: a value typed in VocalStack for a key it never sent stays.
  const out: MetadataPatch = {}
  for (const [k, v] of Object.entries(next)) {
    if (k === 'custom') {
      for (const [ck, cv] of Object.entries(v as Record<string, MetadataValue>)) if (cv !== null || had('custom', ck)) (out.custom ??= {})[ck] = cv
    } else if (v !== null || had(k)) (out as Record<string, unknown>)[k] = v
  }
  for (const [k, v] of Object.entries(before ?? {})) {
    if (k === 'custom') {
      for (const [ck, cv] of Object.entries(v as Record<string, MetadataValue>)) if (cv !== null && !(next.custom && ck in next.custom)) (out.custom ??= {})[ck] = null
    } else if (v !== null && !(k in next)) (out as Record<string, unknown>)[k] = null
  }
  if (out.custom && !Object.keys(out.custom).length) delete out.custom
  return out
}

/**
 * The tags to put on and take off: the entry's tags the transcription lacks, and only the tags
 * the plugin sent before that the entry no longer has. Tags added in VocalStack are never taken off.
 */
export function tagChanges(sentBefore: string[], next: string[], current: string[]): { add: string[]; remove: string[] } {
  const lower = (l: string[]) => new Set(l.map((s) => s.toLowerCase()))
  const has = lower(current)
  const wanted = lower(next)
  return {
    add: next.filter((n) => !has.has(n.toLowerCase())),
    remove: sentBefore.filter((n) => !wanted.has(n.toLowerCase()) && has.has(n.toLowerCase())),
  }
}

/** One text per value, whatever the key order: whether anything changed since the last send. */
export function sameSent(a: Omit<MetadataSent, 'transcriptionId'> | undefined, b: Omit<MetadataSent, 'transcriptionId'>): boolean {
  if (!a) return false
  const stable = (v: unknown): string => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v ?? null))
  const tags = (t: string[]) => [...t].map((s) => s.toLowerCase()).sort()
  return stable(a.metadata) === stable(b.metadata) && stable(tags(a.tags ?? [])) === stable(tags(b.tags))
}

/** Every audio file in an entry: media at any depth (components, dynamic zones, repeatables). */
export function audioFileIds(value: unknown, found = new Set<number>(), depth = 0): number[] {
  if (value && typeof value === 'object' && depth < 12) {
    if (Array.isArray(value)) value.forEach((v) => audioFileIds(v, found, depth + 1))
    else {
      const v = value as Record<string, unknown>
      if (typeof v.mime === 'string' && typeof v.id === 'number' && 'url' in v) {
        if (v.mime.startsWith('audio/')) found.add(v.id)
      } else Object.values(v).forEach((x) => audioFileIds(x, found, depth + 1))
    }
  }
  return [...found]
}

const nested = (p: Record<string, unknown>) => (Object.keys(p).length ? { populate: p } : true)

type Attribute = { component?: string; components?: string[]; target?: string; type: string }
type Schemas = { attributesOf(uid: string): Record<string, Attribute> | undefined }

/**
 * Strapi's `populate` for an entry: every media field at any depth (to find its audio) and the
 * relations a mapping reads, one level, or as deep as the mapped path goes.
 */
export function populateFor(schemas: Schemas, uid: string, paths: string[][], depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (depth > 5) return out
  for (const [name, a] of Object.entries(schemas.attributesOf(uid) ?? {})) {
    const below = paths.filter((p) => p[0] === name).map((p) => p.slice(1))
    if (a.type === 'media') out[name] = true
    else if (a.type === 'component' && a.component) out[name] = nested(populateFor(schemas, a.component, below, depth + 1))
    else if (a.type === 'dynamiczone' && a.components?.length) out[name] = { on: Object.fromEntries(a.components.map((c) => [c, nested(populateFor(schemas, c, below, depth + 1))])) }
    else if (a.type === 'relation' && below.length && a.target) {
      const deeper = below.filter((p) => p.length > 1)
      out[name] = deeper.length ? nested(populateFor(schemas, a.target, deeper, depth + 1)) : true
    }
  }
  return out
}

/** A 409 from VocalStack on metadata: another transcription of the workspace has this externalId. */
export const externalIdTaken = (id: unknown) =>
  `Another transcription in the VocalStack workspace already has the external id "${String(id ?? '')}". Change it there, or map externalId to another field (or set externalId: false) in the plugin's metadata option.`
