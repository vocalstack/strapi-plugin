/**
 * The handful of VocalStack API calls the plugin needs, made through the VocalStack JS SDK
 * (`@vocalstack/js-sdk`). This adapter keeps the plugin's own shapes and one error type.
 * Contract: https://api.vocalstack.com/v1/openapi.json
 */

import type { VocalStack } from '@vocalstack/js-sdk'

import type { MetadataPatch } from './metadata'

import { VERSION } from './version'

/** Lets VocalStack record transcriptions made here as origin `strapi`. */
export const USER_AGENT = `VocalStack-Strapi/${VERSION}`

export const DEFAULT_API_URL = 'https://api.vocalstack.com'
export const DEFAULT_DASHBOARD_URL = 'https://app.vocalstack.com'

/** `stopped`: its owner stopped it before it was done (here, or in the VocalStack dashboard). */
export type JobState = 'cropping' | 'done' | 'failed' | 'fetching' | 'queued' | 'stopped' | 'transcribing'

export type Job = {
  error?: null | string
  /** Why a failed job failed; `stopped` when its owner stopped it. */
  errorCode?: null | string
  progress: { pct: number; phase?: null | string; phasePct?: null | number; processedS?: number; totalS?: null | number }
  state: JobState
  transcriptionId: string
}

/** A tag as a transcription lists it (`TagRef`). */
export type TagRef = { color?: string; id: string; name: string }

/** A transcription's metadata as VocalStack holds it (`TranscriptionMetadata`). */
export type TranscriptionMetadata = Record<string, unknown> & { custom?: Record<string, unknown> }

export type Transcription = {
  id: string
  job?: Job | null
  metadata?: TranscriptionMetadata
  name: string
  tags?: TagRef[]
}

type CreateOptions = { idempotencyKey: string; metadata?: MetadataPatch; name: string; spokenLanguage?: string }

export type Transcript = {
  lang?: null | string
  segments: { end: number; seq: number; start: number; suppressed?: boolean; words?: { end: number; start: number; text: string }[] | null }[]
  sentences: {
    end: number
    language?: null | string
    sentenceId: number
    speaker: number
    start: number
    suppressed?: boolean
    text: string
  }[]
}

export const UNAVAILABLE = 'VocalStack is unavailable, try again shortly.'

export class VocalStackAPIError extends Error {
  code: string
  status: number
  constructor(status: number, code: string, message: string) {
    super(message)
    this.code = code
    this.status = status
  }
}

type SDK = typeof import('@vocalstack/js-sdk')
let loading: Promise<SDK> | undefined
/** The SDK is an ES module and Strapi loads plugins with require(), so it is imported on first use. */
const sdk = () => (loading ??= import('@vocalstack/js-sdk'))

/** Every request says which plugin it comes from. */
const fetchAsPlugin: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  headers.set('user-agent', USER_AGENT)
  return globalThis.fetch(input, { ...init, headers })
}

async function client(baseURL: string, apiKey?: string): Promise<VocalStack> {
  const { VocalStack } = await sdk()
  // One retry of a busy or restarting API; the admin and the server's poller ask again anyway.
  return new VocalStack({ apiKey, baseUrl: baseURL, fetch: fetchAsPlugin, maxRetries: 1 })
}

/** One error type for every refusal; an API that cannot be reached is `unavailable`. */
async function toAPIError(err: unknown): Promise<VocalStackAPIError> {
  if (err instanceof VocalStackAPIError) return err
  const { VocalStackError } = await sdk()
  if (err instanceof VocalStackError) {
    if (err.status === undefined) return new VocalStackAPIError(503, 'unavailable', UNAVAILABLE)
    // An answer that is not VocalStack's error body (a proxy's page, an older API).
    if (err.code === 'internal' && err.message === `unexpected error (status ${err.status})`) return new VocalStackAPIError(err.status, 'http_error', `VocalStack answered ${err.status}`)
    return new VocalStackAPIError(err.status, err.code, err.message)
  }
  return new VocalStackAPIError(500, 'http_error', err instanceof Error ? err.message : String(err))
}

const createSettings = (opts: { spokenLanguage?: string }) => ({ summary: true, title: true, summaryTranslations: true, ...(opts.spokenLanguage ? { spokenLanguage: opts.spokenLanguage } : {}) })

export class VocalStackAPI {
  private sdk: Promise<VocalStack> | undefined

  constructor(
    private apiKey: string,
    private baseURL = DEFAULT_API_URL,
  ) {}

  private async call<T>(run: (sdk: VocalStack) => Promise<unknown>): Promise<T> {
    try {
      return (await run(await (this.sdk ??= client(this.baseURL, this.apiKey)))) as T
    } catch (err) {
      throw await toAPIError(err)
    }
  }

  me() {
    return this.call<Record<string, unknown>>((sdk) => sdk.me.get())
  }

  transcribeURL(url: string, opts: CreateOptions) {
    return this.call<Transcription>((sdk) =>
      sdk.transcriptions.create({ metadata: opts.metadata, name: opts.name, settings: createSettings(opts), url } as never, { idempotencyKey: opts.idempotencyKey }),
    )
  }

  transcribeFile(file: Blob, fileName: string, opts: CreateOptions) {
    return this.call<Transcription>((sdk) =>
      sdk.transcriptions.create({ file, fileName, metadata: opts.metadata, name: opts.name, settings: createSettings(opts) } as never, { idempotencyKey: opts.idempotencyKey }),
    )
  }

  get(transcriptionId: string) {
    return this.call<Transcription>((sdk) => sdk.transcriptions.get(transcriptionId))
  }

  /** Only the metadata keys given change; null clears one. */
  updateMetadata(transcriptionId: string, metadata: MetadataPatch) {
    return this.call<Transcription>((sdk) => sdk.transcriptions.update(transcriptionId, { metadata } as never))
  }

  tags() {
    return this.call<TagRef[]>((sdk) => sdk.tags.list())
  }

  createTag(name: string) {
    return this.call<TagRef>((sdk) => sdk.tags.create({ name }))
  }

  /** Put one tag on, or take it off, these transcriptions. */
  tagTranscriptions(tagId: string, change: { add?: string[]; remove?: string[] }) {
    return this.call<TagRef>((sdk) => sdk.tags.tagTranscriptions(tagId, { add: change.add ?? [], remove: change.remove ?? [] }))
  }

  job(transcriptionId: string) {
    return this.call<Job>((sdk) => sdk.transcriptions.job(transcriptionId))
  }

  /** Stop a job before it is done. Its job fails with `stopped`; what was transcribed so far stays in VocalStack. */
  stop(transcriptionId: string, reason?: string) {
    return this.call<unknown>((sdk) => sdk.transcriptions.stop(transcriptionId, reason))
  }

  transcript(transcriptionId: string) {
    return this.call<Transcript>((sdk) => sdk.transcriptions.transcript(transcriptionId))
  }
}

export type ConnectToken = { access_token: string; account?: { name?: string }; workspace?: unknown }

/**
 * Redeems a one-click connect code for an API key (`POST /v1/connect/token`, sent with no key).
 * A refusal answers why: VocalStack's own sentence, else the status, else `no answer`.
 */
export async function connectToken(baseURL: string, input: { code: string; codeVerifier: string; redirectUri: string }): Promise<{ refused: number | string } | { token: ConnectToken }> {
  try {
    const token = ((await (await client(baseURL)).connect.token(input)) ?? {}) as Partial<ConnectToken>
    return token.access_token ? { token: token as ConnectToken } : { refused: 200 }
  } catch (err) {
    const { VocalStackError } = await sdk()
    if (!(err instanceof VocalStackError) || err.status === undefined) return { refused: 'no answer' }
    const oauth = err.status === 400 && ['invalid_grant', 'invalid_request', 'unsupported_grant_type'].includes(err.code)
    return { refused: oauth ? err.message : err.status }
  }
}

/** A short label for the connected account, from whatever `/v1/me` carries (used when it names no workspace). */
export function accountLabel(me: Record<string, unknown>): string | undefined {
  const pick = (o: unknown, ...keys: string[]): string | undefined => {
    if (!o || typeof o !== 'object') return undefined
    for (const k of keys) {
      const v = (o as Record<string, unknown>)[k]
      if (typeof v === 'string' && v) return v
    }
  }
  return pick(me.principal, 'name', 'displayName') ?? pick(me.organization, 'name') ?? pick(me.user, 'email', 'name') ?? pick(me, 'email', 'name', 'displayName')
}
