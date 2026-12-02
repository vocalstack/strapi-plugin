import type { Core } from '@strapi/strapi'

import { randomUUID } from 'node:crypto'

import type { SettingsService } from './settings'

import { type TagRef, type Transcript, type Transcription, VocalStackAPI, VocalStackAPIError } from '../lib/api'
import { fetchFile, isPublicURL, resolveFileURL } from '../lib/fileSource'
import { audioFileIds, entryMetadata, externalIdTaken, type MetadataPatch, metadataPatch, type MetadataSent, mappedPaths, populateFor, sameSent, tagChanges, withoutEmpty } from '../lib/metadata'
import { attachWords, transcriptText } from '../lib/text'
import { FILE_UID, PLUGIN_ID, type StatusResponse, TRANSCRIPT_UID, type TranscriptData, type TranscriptSentence, type UploadFile } from '../lib/types'

/** An error a route answers with its own status and code. */
export class RouteError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

const FIELDS = [
  'documentId', 'fileId', 'fileName', 'status', 'transcript', 'sentences', 'language', 'error', 'transcriptionId', 'jobTranscriptionId', 'transcribedAt',
  'entryModel', 'entryDocumentId', 'metadata', 'tags', 'metadataError',
] as const

/** The content entry a transcription takes its metadata and tags from. */
export type EntryRef = { documentId: string; model: string }

/** What VocalStack answered about a transcription's metadata and tags, as the entry keeps it. */
const seen = (tx: Pick<Transcription, 'metadata' | 'tags'>) => ({ metadata: tx.metadata ?? {}, tags: (tx.tags ?? []).map((t) => t.name) })

/** A refusal of the metadata as the admin reads it. */
const metadataRefusal = (err: unknown, metadata?: MetadataPatch) =>
  err instanceof VocalStackAPIError && err.status === 409 ? externalIdTaken(metadata?.externalId) : `VocalStack did not take the metadata: ${err instanceof Error ? err.message : String(err)}`

/**
 * The running job's transcription. Entries saved by 0.1.0 kept it in transcriptionId while processing.
 * The recordingId and jobRecordingId columns of older entries stay in the content type but are no longer read:
 * VocalStack's API addresses everything by transcription.
 */
const jobOf = (t: TranscriptData) => t.jobTranscriptionId ?? (t.status === 'processing' ? t.transcriptionId : undefined) ?? undefined

/** Clears the recording columns older versions wrote, whenever an entry is saved with a new job or transcript. */
const LEGACY = { jobRecordingId: null, recordingId: null }

const pick = (entry: Record<string, unknown> | null | undefined): TranscriptData =>
  Object.fromEntries(FIELDS.filter((k) => entry?.[k] !== undefined).map((k) => [k, entry?.[k]])) as TranscriptData

/** A transcript's sentences, each with its words. */
export function toSentences(t: Pick<Transcript, 'segments' | 'sentences'>): TranscriptSentence[] {
  const sentences = t.sentences
    .filter((s) => !s.suppressed && s.text.trim())
    .map(({ end, sentenceId, speaker, start, text }) => ({ id: sentenceId, end, speaker, start, text: text.trim() }))
  return attachWords(sentences, (t.segments ?? []).filter((g) => !g.suppressed).flatMap((g) => g.words ?? []))
}

/** A stored job that the connected key cannot see: the connection was changed to another workspace, or it was deleted. */
export const ELSEWHERE = 'This transcription is not in the connected VocalStack workspace: it was made in another workspace, or deleted there. Transcribe the file again to make it in this one.'

const notFound = (err: unknown) => err instanceof VocalStackAPIError && err.status === 404

/** A VocalStack refusal, as the route answers it. */
export function routeError(err: unknown): RouteError {
  if (err instanceof RouteError) return err
  if (err instanceof VocalStackAPIError) {
    if (err.status === 401) return new RouteError(409, 'The VocalStack API key was refused. Reconnect VocalStack.', 'not_connected')
    return new RouteError(err.status >= 500 ? 502 : err.status, err.message, err.code)
  }
  return new RouteError(500, err instanceof Error ? err.message : String(err))
}

const transcriber = ({ strapi }: { strapi: Core.Strapi }) => {
  const settings = () => strapi.plugin(PLUGIN_ID).service('settings') as SettingsService
  // The document service is typed by the app's generated content types, which a plugin does not have.
  const transcripts = () => strapi.documents(TRANSCRIPT_UID as never) as unknown as {
    create(args: { data: Record<string, unknown> }): Promise<Record<string, unknown>>
    delete(args: { documentId: string }): Promise<unknown>
    findFirst(args: { filters: Record<string, unknown> }): Promise<null | Record<string, unknown>>
    findOne?(args: { documentId: string; populate?: unknown }): Promise<null | Record<string, unknown>>
    findMany(args: { filters?: Record<string, unknown>; limit?: number }): Promise<Record<string, unknown>[]>
    update(args: { data: Record<string, unknown>; documentId: string }): Promise<Record<string, unknown>>
  }

  /** Runs one at a time per key. */
  const queue = () => {
    const queues = new Map<number, Promise<unknown>>()
    return <T>(key: number, run: () => Promise<T>): Promise<T> => {
      const next = (queues.get(key) ?? Promise.resolve()).then(run, run)
      const settled = next.catch(() => undefined)
      queues.set(key, settled)
      void settled.then(() => queues.get(key) === settled && queues.delete(key))
      return next
    }
  }
  /** Saves to one transcript, one at a time, so two overlapping saves cannot create two entries. */
  const serially = queue()
  /** Metadata sends for one file, one at a time, so two quick saves of an entry cannot cross. */
  const syncing = queue()

  const mappingOf = (model: string | undefined) => (model ? settings().options().metadata?.[model] : undefined)

  /** The raw entry of a file's transcript, with what was last sent (a private field the routes never answer). */
  const sentOf = async (fileId: number): Promise<MetadataSent | undefined> => {
    const row = await transcripts().findFirst({ filters: { fileId: { $eq: fileId } } })
    const sent = row?.metadataSent as MetadataSent | null | undefined
    return sent && typeof sent === 'object' && typeof sent.transcriptionId === 'string' ? sent : undefined
  }

  /** Finished jobs being saved, so that every "done" signal for one job shares a single save. */
  const finishing = new Map<string, Promise<StatusResponse>>()

  const api = async () => {
    const apiKey = await settings().apiKey()
    if (!apiKey) throw new RouteError(409, 'Connect VocalStack first.', 'not_connected')
    return new VocalStackAPI(apiKey, settings().options().apiURL)
  }

  const self = {
    async file(fileId: number): Promise<UploadFile> {
      const file = (await strapi.db.query(FILE_UID).findOne({ where: { id: fileId } })) as null | UploadFile
      if (!file) throw new RouteError(404, 'Not found.')
      return file
    },

    async get(fileId: number): Promise<TranscriptData> {
      return pick(await transcripts().findFirst({ filters: { fileId: { $eq: fileId } } }))
    },

    /** Merge into the file's transcript entry, creating it on first use. */
    save(file: UploadFile, patch: TranscriptData): Promise<TranscriptData> {
      return serially(file.id, async () => {
        const existing = await transcripts().findFirst({ filters: { fileId: { $eq: file.id } } })
        const data = { ...patch, ...(patch.status ? LEGACY : {}), fileName: file.name ?? null }
        const saved = existing?.documentId
          ? await transcripts().update({ data, documentId: String(existing.documentId) })
          : await transcripts().create({ data: { ...data, file: file.id, fileId: file.id } })
        return pick(saved)
      })
    },

    /** Start a job for this file on VocalStack. */
    async start(fileOrId: number | UploadFile, origin?: string, from?: EntryRef): Promise<StatusResponse> {
      const file = typeof fileOrId === 'number' ? await self.file(fileOrId) : fileOrId
      if (!file.mime?.startsWith('audio/')) throw new RouteError(400, 'Only audio files can be transcribed.')
      const client = await api()
      const current = await self.get(file.id)
      if (current.status === 'processing') return { status: 'processing', transcript: current }

      const options = settings().options()
      const url = await resolveFileURL(strapi, file, options, origin)
      if (!url) throw new RouteError(400, 'There is no audio file here.')

      const name = file.name || `file ${file.id}`
      // The entry the Transcribe was clicked on, else the one the file was transcribed from before.
      const ref = from && mappingOf(from.model) ? from : current.entryModel && current.entryDocumentId && mappingOf(current.entryModel) ? { documentId: current.entryDocumentId, model: current.entryModel } : undefined
      const wanted = ref ? await self.wantedFor(ref, file.id).catch((err: Error) => void strapi.log.warn(`[vocalstack] reading ${ref.model} ${ref.documentId}: ${err.message}`)) : undefined
      const sent = await sentOf(file.id)
      // The file's earlier transcription holds the same externalId: the new one takes it over.
      if (wanted?.metadata.externalId && sent?.metadata.externalId === wanted.metadata.externalId) {
        await client.updateMetadata(sent.transcriptionId, { externalId: null }).catch(() => undefined)
      }
      const metadata = wanted ? withoutEmpty(wanted.metadata) : undefined
      const call = { idempotencyKey: `strapi:file:${file.id}:${randomUUID()}`, metadata, name, spokenLanguage: options.spokenLanguage }
      try {
        const tx = isPublicURL(url)
          ? await client.transcribeURL(url, call)
          : await client.transcribeFile(await fetchFile(strapi, file, url), file.name || decodeURIComponent(new URL(url).pathname.split('/').pop() || 'audio'), call)
        if (!tx.job) throw new Error('VocalStack did not start a job for this file.')
        let tagged: { error?: string; tags: string[] } = { tags: (tx.tags ?? []).map((t) => t.name) }
        if (wanted?.tags.length) tagged = await self.applyTags(client, tx.id, { add: wanted.tags, remove: [] }, tx.tags ?? [])
        const linked = ref && wanted
          ? {
              entryDocumentId: ref.documentId,
              entryModel: ref.model,
              metadata: tx.metadata ?? {},
              metadataError: tagged.error ?? null,
              metadataSent: { metadata: wanted.metadata, tags: tagged.error ? [] : wanted.tags, transcriptionId: tx.id } satisfies MetadataSent,
              tags: tagged.tags,
            }
          : {}
        // transcriptionId stays with the saved transcript until this job is done.
        const transcript = await self.save(file, { error: null, jobTranscriptionId: tx.id, status: 'processing', ...linked })
        return { phase: tx.job.state, progress: 0, status: 'processing', transcript }
      } catch (err) {
        if (metadata && err instanceof VocalStackAPIError && err.status === 409 && err.code === 'conflict') throw new RouteError(409, externalIdTaken(metadata.externalId), 'external_id_taken')
        throw routeError(err)
      }
    },

    /** Where the file's transcript stands; while a job runs, asks VocalStack and saves the outcome once it is over. */
    async status(fileId: number): Promise<StatusResponse> {
      const current = await self.get(fileId)
      const transcriptionId = jobOf(current)
      if (current.status !== 'processing' || !transcriptionId) return { status: current.status ?? 'idle', transcript: current }
      const file = await self.file(fileId)
      try {
        return await self.checkJob(await api(), file, current, transcriptionId)
      } catch (err) {
        throw routeError(err)
      }
    },

    /** Stop the job. The transcript goes back to how it was; VocalStack keeps what it transcribed so far. */
    async stop(fileId: number): Promise<StatusResponse> {
      const file = await self.file(fileId)
      const client = await api()
      const current = await self.get(fileId)
      const { status } = current
      const transcriptionId = jobOf(current)
      if (status !== 'processing' || !transcriptionId) return { status: status ?? 'idle', transcript: current }
      try {
        await client.stop(transcriptionId, 'Stopped from Strapi')
        return await self.restore(file, current)
      } catch (err) {
        // Too late to stop: the job ended meanwhile, so take its outcome instead.
        if (err instanceof VocalStackAPIError && err.status === 409) return self.checkJob(client, file, current, transcriptionId).catch(() => self.restore(file, current))
        if (notFound(err)) return self.elsewhere(file)
        throw routeError(err)
      }
    },

    /** Where a job stands, saving the outcome once it is over: the whole transcript when done, the reason when it failed. */
    async checkJob(client: VocalStackAPI, file: UploadFile, current: TranscriptData, transcriptionId: string): Promise<StatusResponse> {
      try {
        return await self.followJob(client, file, current, transcriptionId)
      } catch (err) {
        if (notFound(err)) return self.elsewhere(file)
        throw err
      }
    },

    /**
     * The job is not there for the connected key (the connection moved to another workspace, or
     * the transcription was deleted): stop following it and say so. An earlier transcript stays.
     */
    async elsewhere(file: UploadFile): Promise<StatusResponse> {
      return { error: ELSEWHERE, status: 'failed', transcript: await self.save(file, { error: ELSEWHERE, jobTranscriptionId: null, status: 'failed' }) }
    },

    async followJob(client: VocalStackAPI, file: UploadFile, current: TranscriptData, transcriptionId: string): Promise<StatusResponse> {
      const job = await client.job(transcriptionId)
      if (job.state === 'stopped' || (job.state === 'failed' && job.errorCode === 'stopped')) return self.restore(file, current)
      if (job.state === 'failed' || job.state === 'cropping') {
        const error = job.state === 'cropping' ? 'VocalStack is waiting for a crop window; open the transcription in VocalStack.' : (job.error ?? 'The transcription failed.')
        return { error, status: 'failed', transcript: await self.save(file, { error, jobTranscriptionId: null, status: 'failed' }) }
      }
      if (job.state !== 'done') {
        const progress = job.state === 'fetching' ? (job.progress.phasePct ?? 0) : job.progress.pct
        const audio = job.state === 'transcribing' ? { processedS: job.progress.processedS ?? 0, totalS: job.progress.totalS ?? undefined } : undefined
        return { audio, phase: job.progress.phase ?? job.state, progress, status: 'processing' }
      }
      let saving = finishing.get(transcriptionId)
      if (!saving) {
        saving = self.saveTranscript(client, file, transcriptionId)
        finishing.set(transcriptionId, saving)
        void saving.catch(() => undefined).then(() => finishing.delete(transcriptionId))
      }
      return saving
    },

    /**
     * A stopped job leaves the entry as it was before Transcribe: the earlier transcript, if
     * there was one (a new job only replaces it once done), or none.
     */
    async restore(file: UploadFile, current: TranscriptData): Promise<StatusResponse> {
      const status = current.transcript ? 'done' : 'idle'
      return { status, stopped: true, transcript: await self.save(file, { error: null, jobTranscriptionId: null, status }) }
    },

    async saveTranscript(client: VocalStackAPI, file: UploadFile, transcriptionId: string): Promise<StatusResponse> {
      const transcript = await client.transcript(transcriptionId)
      const sentences = toSentences(transcript)
      // Metadata and tags as they are now: they may have been changed in VocalStack meanwhile.
      const now = await client.get(transcriptionId).then(seen, () => undefined)
      const saved = await self.save(file, {
        ...now,
        error: null,
        jobTranscriptionId: null,
        language: transcript.lang ?? transcript.sentences.find((s) => s.language)?.language ?? null,
        sentences,
        status: 'done',
        transcribedAt: new Date().toISOString(),
        transcript: transcriptText(sentences),
        transcriptionId,
      })
      return { progress: 100, status: 'done', transcript: saved }
    },

    /** The metadata and tags an entry gives one of its files, from the `metadata` option; undefined when its type is not mapped or it is gone. */
    async wantedFor(ref: EntryRef, fileId: number) {
      const mapping = mappingOf(ref.model)
      if (!mapping) return undefined
      const entry = await self.entry(ref)
      if (!entry) return undefined
      return entryMetadata(entry, mapping, { audioFiles: Math.max(1, audioFileIds(entry).length), fileId })
    },

    /** An entry with every media field and the relations its mapping reads. */
    async entry(ref: EntryRef): Promise<null | Record<string, unknown>> {
      const mapping = mappingOf(ref.model)
      if (!mapping) return null
      const schemas = { attributesOf: (uid: string) => (strapi.getModel(uid as never) as undefined | { attributes?: Record<string, never> })?.attributes }
      const docs = strapi.documents(ref.model as never) as unknown as { findOne(args: { documentId: string; populate?: unknown }): Promise<null | Record<string, unknown>> }
      return docs.findOne({ documentId: ref.documentId, populate: populateFor(schemas, ref.model, mappedPaths(mapping)) })
    },

    /**
     * Tags by name onto a transcription: each found in the workspace however it is cased, or made.
     * Answers the tags it has after, and why not when VocalStack refused.
     */
    async applyTags(client: VocalStackAPI, transcriptionId: string, change: { add: string[]; remove: string[] }, current: TagRef[]): Promise<{ error?: string; tags: string[] }> {
      const names = current.map((t) => t.name)
      const same = (a: string) => (t: { name: string }) => t.name.toLowerCase() === a.toLowerCase()
      let all: TagRef[] | undefined
      try {
        for (const name of change.add) {
          all ??= await client.tags()
          let tag = all.find(same(name))
          if (!tag) {
            tag = await client.createTag(name).catch(async (err) => {
              // Made meanwhile by someone else.
              if (!(err instanceof VocalStackAPIError) || err.status !== 409) throw err
              all = await client.tags()
              const found = all.find(same(name))
              if (!found) throw err
              return found
            })
            all.push(tag)
          }
          await client.tagTranscriptions(tag.id, { add: [transcriptionId] })
          if (!names.some((n) => same(n)({ name }))) names.push(tag.name)
        }
        for (const name of change.remove) {
          const tag = current.find(same(name))
          if (!tag) continue
          await client.tagTranscriptions(tag.id, { remove: [transcriptionId] })
          names.splice(names.findIndex((n) => same(n)({ name })), 1)
        }
        return { tags: names }
      } catch (err) {
        return { error: `VocalStack did not take the tags: ${err instanceof Error ? err.message : String(err)}`, tags: names }
      }
    },

    /**
     * After an entry of a mapped type is saved: its audio files' transcriptions get its metadata
     * and tags again, when they changed since they were last sent. Never throws; a refusal is kept
     * on the transcript (`metadataError`) and tried again at the next save.
     */
    async syncEntry(model: string, documentId: string): Promise<void> {
      const mapping = mappingOf(model)
      const apiKey = await settings().apiKey()
      if (!mapping || !apiKey) return
      const entry = await self.entry({ documentId, model })
      if (!entry) return
      const ids = audioFileIds(entry)
      if (!ids.length) return
      const client = new VocalStackAPI(apiKey, settings().options().apiURL)
      const rows = await transcripts().findMany({ filters: { fileId: { $in: ids } }, limit: ids.length })
      for (const row of rows) {
        const fileId = Number(row.fileId)
        await syncing(fileId, async () => {
          const current = pick(await transcripts().findFirst({ filters: { fileId: { $eq: fileId } } }))
          const target = current.status === 'processing' ? jobOf(current) : current.transcriptionId
          if (!target) return
          // A file shared by entries keeps the entry it was transcribed from.
          if (current.entryModel && current.entryDocumentId && (current.entryModel !== model || current.entryDocumentId !== documentId)) return
          const wanted = entryMetadata(entry, mapping, { audioFiles: ids.length, fileId })
          const raw = await sentOf(fileId)
          const before = raw?.transcriptionId === target ? raw : undefined
          if (before && current.entryModel && !current.metadataError && sameSent(before, wanted)) return
          const file = await self.file(fileId).catch(() => undefined)
          if (!file) return
          const link = { entryDocumentId: documentId, entryModel: model }
          try {
            const patch = metadataPatch(before?.metadata, wanted.metadata)
            const tx = Object.keys(patch).length ? await client.updateMetadata(target, patch) : await client.get(target)
            const tagged = await self.applyTags(client, target, tagChanges(before?.tags ?? [], wanted.tags, (tx.tags ?? []).map((t) => t.name)), tx.tags ?? [])
            await self.save(file, {
              ...link,
              metadata: tx.metadata ?? {},
              metadataError: tagged.error ?? null,
              metadataSent: { metadata: wanted.metadata, tags: tagged.error ? (before?.tags ?? []) : wanted.tags, transcriptionId: target },
              tags: tagged.tags,
            } as TranscriptData)
          } catch (err) {
            if (notFound(err)) return
            await self.save(file, { ...link, metadataError: metadataRefusal(err, wanted.metadata) })
            strapi.log.warn(`[vocalstack] metadata of file ${fileId}: ${(err as Error).message}`)
          }
        })
      }
    },

    /** Statuses for several files at once (the Media Library list and the side panel). */
    async many(fileIds: number[]): Promise<Record<number, TranscriptData>> {
      if (!fileIds.length) return {}
      const rows = await transcripts().findMany({ filters: { fileId: { $in: fileIds } }, limit: fileIds.length })
      return Object.fromEntries(rows.map((r) => [Number(r.fileId), pick(r)]))
    },

    /**
     * Follow every running job from the server, so a transcript is saved even when no
     * admin has the file open (autoTranscribe, a closed tab).
     */
    async pollAll(): Promise<void> {
      const apiKey = await settings().apiKey()
      if (!apiKey) return
      const client = new VocalStackAPI(apiKey, settings().options().apiURL)
      const running = await transcripts().findMany({ filters: { status: { $eq: 'processing' } }, limit: 100 })
      for (const row of running) {
        const current = pick(row)
        const transcriptionId = jobOf(current)
        if (!transcriptionId || !current.fileId) continue
        try {
          const file = (await strapi.db.query(FILE_UID).findOne({ where: { id: current.fileId } })) as null | UploadFile
          if (file) await self.checkJob(client, file, current, transcriptionId)
        } catch (err) {
          strapi.log.debug(`[vocalstack] checking file ${current.fileId}: ${(err as Error).message}`)
        }
      }
    },

    /** The transcript goes with its file. */
    async forget(fileId: number): Promise<void> {
      const existing = await transcripts().findFirst({ filters: { fileId: { $eq: fileId } } })
      if (existing?.documentId) await transcripts().delete({ documentId: String(existing.documentId) })
    },
  }
  return self
}

export default transcriber
export type TranscriberService = ReturnType<typeof transcriber>
