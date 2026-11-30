// A stand-in VocalStack for e2e/run.sh: only the endpoints the plugin calls, answered in the
// shapes of VocalStack's contract (https://api.vocalstack.com/v1/openapi.json: `Transcription`,
// `TranscriptionJob`, `TranscriptSnapshot`, `ApiErrorBody`, the answers of /v1/me and
// /v1/connect/token). Node built-ins only.
//
//   PORT=4621 FAKE_KEY=vs_key_… node e2e/fake-vocalstack.mjs
//
// A job is queued, fetches, transcribes with rising progress and is done after FAKE_JOB_MS
// (default 9000) and at least three reads of it; a stop before that fails it with
// errorCode `stopped`. Every key but FAKE_KEY is refused.

import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

let PORT = Number(process.env.PORT ?? 4621)
let KEY = process.env.FAKE_KEY ?? 'vs_key_e2e_fake'
let JOB_MS = Number(process.env.FAKE_JOB_MS ?? 9000)
let log = console.log

const WORKSPACE = { id: '7b0d7c0e-0000-4000-8000-0000000000e2', name: 'E2E workspace', personal: false, iconUrl: null }
const PRINCIPAL = WORKSPACE.id
const KEY_ID = '7b0d7c0e-0000-4000-8000-0000000000e3'

// What e2e/fixtures/episode.mp3 says.
const SPOKEN = [
  'Welcome to the show.',
  'Today we are going to talk about how a small team can publish a podcast every week.',
  'Thank you for listening, and we will see you in the next episode.',
]
const AUDIO_S = 9.48

/** id → { createdAt, id, idempotencyKey, name, reads, source, startedAt, stoppedAt } */
const transcriptions = new Map()
const byIdempotencyKey = new Map()

const iso = (ms) => new Date(ms).toISOString()
const round = (n) => Math.round(n * 100) / 100

function send(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-length': Buffer.byteLength(text), 'content-type': 'application/json' })
  res.end(text)
}

/** `ApiErrorBody`. */
const refuse = (res, status, code, message) => send(res, status, { code, data: { retryable: false }, defined: true, message, requestId: randomUUID(), status })

async function bodyOf(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function stateOf(t) {
  if (t.stoppedAt) return 'failed'
  const elapsed = Date.now() - t.startedAt
  if (elapsed >= JOB_MS && t.reads >= 3) return 'done'
  if (elapsed < JOB_MS * 0.1) return 'queued'
  if (elapsed < JOB_MS * 0.25) return 'fetching'
  return 'transcribing'
}

/** `TranscriptionJob`. */
function jobOf(t) {
  const state = stateOf(t)
  const share = state === 'done' ? 1 : state === 'transcribing' ? Math.min(0.95, Math.max(0, (Date.now() - t.startedAt) / JOB_MS - 0.25) / 0.75) : 0
  const stoppedShare = t.stoppedAt ? Math.min(0.95, Math.max(0, (t.stoppedAt - t.startedAt) / JOB_MS - 0.25) / 0.75) : share
  const done = t.stoppedAt ? stoppedShare : share
  return {
    attempts: 1,
    createdAt: iso(t.createdAt),
    crop: null,
    error: t.stoppedAt ? (t.stopReason ?? 'Stopped.') : null,
    errorCode: t.stoppedAt ? 'stopped' : null,
    finishedAt: state === 'done' ? iso(t.startedAt + JOB_MS) : t.stoppedAt ? iso(t.stoppedAt) : null,
    hasAudio: true,
    hasVideo: false,
    peaks: null,
    preview: false,
    progress: {
      fetchedBytes: state === 'queued' ? null : t.source.bytes,
      fetchTotalBytes: t.source.bytes,
      pct: Math.round(done * 100),
      phase: state === 'fetching' ? 'fetching' : null,
      phasePct: state === 'fetching' ? 50 : null,
      processedS: round(done * AUDIO_S),
      segmentsDone: Math.floor(done * SPOKEN.length),
      segmentsTotal: SPOKEN.length,
      totalS: state === 'queued' ? null : AUDIO_S,
    },
    queue: null,
    source: t.source,
    startedAt: iso(t.startedAt),
    state,
    transcriptionId: t.id,
    videoNotKept: false,
  }
}

/** `Transcription`. */
function transcriptionOf(t) {
  const job = jobOf(t)
  const over = job.state === 'done' || job.state === 'failed'
  return {
    archivedAt: null,
    blocked: null,
    broadcasts: [],
    code: t.code,
    createdAt: iso(t.createdAt),
    createdByApiKeyId: KEY_ID,
    durationS: job.state === 'done' ? AUDIO_S : null,
    endedAt: job.finishedAt,
    endReason: t.stoppedAt ? 'stopped' : null,
    finalizedAt: job.state === 'done' ? job.finishedAt : null,
    id: t.id,
    ingest: null,
    job,
    kind: 'transcription',
    lifecycle: 'active',
    live: false,
    locked: false,
    name: t.name,
    origin: 'strapi',
    ownerPrincipalId: PRINCIPAL,
    settings: {
      confidence: {},
      latencyMode: 'auto',
      maxDurationS: 7200,
      maxPauseS: 300,
      silenceAutoPauseS: null,
      speakerLabels: 'auto',
      spokenLanguage: t.spokenLanguage,
      summary: false,
      summaryTranslations: false,
      title: false,
      translationTts: false,
      voiceByLang: {},
      voiceCloning: false,
    },
    shareCode: null,
    shareUrl: `http://127.0.0.1:${PORT}/t/${t.code}`,
    source: { kind: 'mic' },
    spokenLanguage: t.spokenLanguage,
    startedAt: iso(t.startedAt),
    state: job.state === 'done' ? 'finalized' : over ? 'ended' : 'processing',
    tags: [],
    updatedAt: iso(Date.now()),
  }
}

/** `TranscriptSnapshot`: one segment and one sentence per spoken sentence, the words spread evenly. */
function transcriptOf(t) {
  const done = stateOf(t) === 'done'
  const total = SPOKEN.join(' ').split(' ').length
  let at = 0.2
  const segments = []
  const sentences = []
  if (done) {
    SPOKEN.forEach((text, i) => {
      const words = text.split(' ').map((word) => {
        const start = at
        at += (AUDIO_S - 0.6) / total
        return { end: round(at - 0.04), prob: 0.97, start: round(start), text: word }
      })
      const start = words[0].start
      const end = words[words.length - 1].end
      segments.push({ catchup: false, confidence: 0.97, corrected: false, end, language: 'en', seq: i + 1, settled: true, speaker: 0, start, suppressed: false, text, translations: {}, unclear: false, wallStart: start, words })
      sentences.push({ end, language: 'en', sentenceId: i + 1, seqs: [i + 1], settled: true, speaker: 0, start, status: 'final', suppressed: false, text, translations: {}, unclear: false, wallStart: start })
    })
  }
  return {
    lang: done ? 'en' : null,
    lastSeq: segments.length,
    segments,
    sentences,
    spans: [],
    speakerLabels: 'auto',
    speakers: [],
    state: done ? 'finalized' : t.stoppedAt ? 'ended' : 'processing',
    transcriptionId: t.id,
    translationPending: false,
  }
}

/** POST /v1/transcriptions: JSON with `url`, or multipart with a `file` part and an optional `options` JSON part. */
async function create(req, res) {
  const type = req.headers['content-type'] ?? ''
  const raw = await bodyOf(req)
  let options
  let source
  try {
    if (type.startsWith('multipart/form-data')) {
      const form = await new Response(raw, { headers: { 'content-type': type } }).formData()
      const file = form.get('file')
      if (!file || typeof file === 'string' || !file.size) return refuse(res, 400, 'invalid_body', 'Send the recording as the `file` part.')
      options = JSON.parse(form.get('options') || '{}')
      source = { bytes: file.size, durationS: AUDIO_S, kind: 'file', mime: file.type || null, name: file.name || 'file' }
    } else if (type.startsWith('application/json')) {
      const { url, ...rest } = JSON.parse(raw.toString() || '{}')
      if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return refuse(res, 400, 'invalid_options', 'input.url is not a URL.')
      options = rest
      source = { bytes: null, durationS: AUDIO_S, kind: 'url', mime: null, name: decodeURIComponent(new URL(url).pathname.split('/').pop() || url), url }
    } else return refuse(res, 415, 'unsupported_media_type', 'Send multipart/form-data with a `file` part, or JSON with `url`.')
  } catch {
    return refuse(res, 400, 'invalid_body', 'The body could not be read.')
  }
  const idempotencyKey = req.headers['idempotency-key']
  const earlier = idempotencyKey && transcriptions.get(byIdempotencyKey.get(idempotencyKey))
  if (earlier) return send(res, 201, transcriptionOf(earlier))

  const now = Date.now()
  const id = randomUUID()
  const t = { code: id.slice(0, 8), createdAt: now, id, name: options.name || source.name, reads: 0, source, spokenLanguage: options.settings?.spokenLanguage ?? null, startedAt: now, stoppedAt: null }
  transcriptions.set(id, t)
  if (idempotencyKey) byIdempotencyKey.set(idempotencyKey, id)
  log(`created ${id} "${t.name}" from a ${source.kind}${source.bytes ? ` of ${source.bytes} bytes` : ''}, sent by ${req.headers['user-agent']}`)
  send(res, 201, transcriptionOf(t))
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x')
  const route = `${req.method} ${pathname}`
  try {
    if (route === 'GET /health') return send(res, 200, { ok: true, transcriptions: transcriptions.size })

    // A code is never issued here, so none can be redeemed.
    if (route === 'POST /v1/connect/token') {
      await bodyOf(req)
      return send(res, 400, { error: 'invalid_grant', error_description: 'The code is unknown or was already used.' })
    }

    if (!pathname.startsWith('/v1/')) return refuse(res, 404, 'not_found', 'Not found.')
    if (req.headers.authorization !== `Bearer ${KEY}`) {
      await bodyOf(req)
      log(`refused ${route}: not the configured key`)
      return refuse(res, 401, 'invalid_token', 'The API key is not valid.')
    }

    if (route === 'GET /v1/me') {
      return send(res, 200, { apiKeyId: KEY_ID, displayName: WORKSPACE.name, principalId: PRINCIPAL, principals: [PRINCIPAL], reach: 'account', scopes: ['read', 'write'], staff: false, userId: null, workspace: WORKSPACE })
    }
    if (route === 'POST /v1/transcriptions') return await create(req, res)

    const [, id, action] = pathname.match(/^\/v1\/transcriptions\/([^/]+)\/(job|stop|transcript)$/) ?? []
    const t = transcriptions.get(id)
    if (!action) return refuse(res, 404, 'not_found', 'Not found.')
    if (!t) return refuse(res, 404, 'not_found', 'There is no such transcription.')

    if (req.method === 'GET' && action === 'job') {
      t.reads++
      const job = jobOf(t)
      log(`job ${id}: ${job.state} ${job.progress.pct}%`)
      return send(res, 200, job)
    }
    if (req.method === 'GET' && action === 'transcript') return send(res, 200, transcriptOf(t))
    if (req.method === 'POST' && action === 'stop') {
      const { reason } = JSON.parse((await bodyOf(req)).toString() || '{}')
      if (stateOf(t) === 'done' || t.stoppedAt) return refuse(res, 409, 'invalid_state', 'The transcription has already ended.')
      t.stoppedAt = Date.now()
      t.stopReason = reason ?? null
      log(`stopped ${id}${reason ? `: ${reason}` : ''}`)
      return send(res, 200, transcriptionOf(t))
    }
    refuse(res, 405, 'method_not_allowed', 'Method not allowed.')
  } catch (err) {
    log(`${route}: ${err.stack ?? err}`)
    if (!res.headersSent) refuse(res, 500, 'internal', 'The fake VocalStack failed.')
  }
})

/** Starts it (test/fakeVocalstack.test.mjs holds its answers against the contract). Answers its address. */
export function startFake({ jobMs = JOB_MS, key = KEY, port = PORT, quiet = false } = {}) {
  JOB_MS = jobMs
  KEY = key
  if (quiet) log = () => undefined
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      PORT = server.address().port
      resolve({ close: () => new Promise((done) => server.close(done)), url: `http://127.0.0.1:${PORT}` })
    })
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { url } = await startFake()
  console.log(`fake VocalStack on ${url}`)
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0))
}
