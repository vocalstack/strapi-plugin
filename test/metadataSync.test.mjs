// Metadata and tags from a content entry, through the built plugin's services, a stand-in
// Strapi and the fake VocalStack (e2e/fake-vocalstack.mjs, real HTTP through the SDK).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { VocalStack } from '@vocalstack/js-sdk';

import { startFake } from '../e2e/fake-vocalstack.mjs';

const plugin = createRequire(import.meta.url)('../dist/server/index.js').default;
const KEY = 'vs_key_metadata_test';
const EPISODE = 'api::episode.episode';

let fake, sdk;
before(async () => {
  fake = await startFake({ jobMs: 50, key: KEY, port: 0, quiet: true });
  sdk = new VocalStack({ apiKey: KEY, baseUrl: fake.url, maxRetries: 0 });
});
after(() => fake.close());

const MODELS = {
  [EPISODE]: { audio: { type: 'media' }, title: { type: 'string' }, host: { type: 'relation', target: 'api::person.person' }, topics: { type: 'json' } },
};

/** A stand-in Strapi with one transcript table, one episode entry per documentId and one audio file per id. */
function strapiWith(metadata, entries) {
  const rows = [];
  const services = {};
  const populated = [];
  const transcripts = {
    findFirst: async ({ filters }) => rows.find((r) => r.fileId === filters.fileId.$eq) ?? null,
    findMany: async ({ filters }) => rows.filter((r) => (filters.fileId?.$in ? filters.fileId.$in.includes(r.fileId) : r.status === filters.status?.$eq)),
    create: async ({ data }) => { const r = { documentId: `t${rows.length + 1}`, ...data }; rows.push(r); return r; },
    update: async ({ data, documentId }) => Object.assign(rows.find((r) => r.documentId === documentId), data),
    delete: async () => undefined,
  };
  const strapi = {
    config: { get: (key) => (key === 'plugin::vocalstack' ? { apiKey: KEY, apiURL: fake.url, metadata } : key === 'server.url' ? 'https://cms.example.com' : undefined) },
    db: { query: () => ({ findOne: async ({ where }) => ({ id: where.id, mime: 'audio/mpeg', name: `file${where.id}.mp3`, url: `https://cdn.example.com/${where.id}.mp3` }) }) },
    documents: (uid) => (uid === EPISODE ? { findOne: async ({ documentId, populate }) => { populated.push(populate); return entries[documentId] ?? null; } } : transcripts),
    getModel: (uid) => (MODELS[uid] ? { attributes: MODELS[uid] } : undefined),
    log: { debug() {}, error() {}, warn() {} },
    plugin: (name) => (name === 'upload' ? { service: () => ({ signFileUrls: async (f) => f }) } : { service: (n) => services[n] }),
    store: () => ({ get: async () => ({}), set: async () => undefined }),
  };
  services.settings = plugin.services.settings({ strapi });
  services.transcriber = plugin.services.transcriber({ strapi });
  return { populated, rows, transcriber: services.transcriber };
}

const audio = (id) => ({ id, mime: 'audio/mpeg', url: `/uploads/${id}.mp3` });
const MAPPING = { [EPISODE]: { fields: { event: 'title', 'custom.host': 'host' }, tags: 'topics' } };

async function finish(transcriber, fileId) {
  for (let i = 0; i < 50; i++) {
    const s = await transcriber.status(fileId);
    if (s.status !== 'processing') return s;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('the job never finished');
}

test('Transcribe from an entry: created with its metadata, its tags made and put on, externalId the documentId', async () => {
  const entries = { e1: { documentId: 'e1', title: 'Week 1', host: { name: 'Ana' }, topics: ['Faith', 'Hope'], audio: audio(11) } };
  const { populated, rows, transcriber } = strapiWith(MAPPING, entries);
  const started = await transcriber.start(11, undefined, { documentId: 'e1', model: EPISODE });
  assert.equal(started.status, 'processing');
  assert.deepEqual(populated[0], { audio: true, host: true });
  const id = rows[0].jobTranscriptionId;
  const tx = await sdk.transcriptions.get(id);
  assert.deepEqual(tx.metadata, { custom: { host: 'Ana' }, event: 'Week 1', externalId: 'e1' });
  assert.deepEqual(tx.tags.map((t) => t.name).sort(), ['Faith', 'Hope']);
  assert.equal(rows[0].entryModel, EPISODE);
  assert.equal(rows[0].entryDocumentId, 'e1');
  assert.deepEqual(rows[0].tags.sort(), ['Faith', 'Hope']);
  const done = await finish(transcriber, 11);
  assert.equal(done.status, 'done');
  assert.equal(done.transcript.metadata.event, 'Week 1');
  assert.equal(done.transcript.metadataError, null);
});

test('saving the entry sends what changed; tags added in VocalStack stay; an unchanged save sends nothing', async () => {
  const entries = { e2: { documentId: 'e2', title: 'Week 2', host: { name: 'Ana' }, topics: ['Love', 'Joy'], audio: audio(12) } };
  const { rows, transcriber } = strapiWith(MAPPING, entries);
  await transcriber.start(12, undefined, { documentId: 'e2', model: EPISODE });
  await finish(transcriber, 12);
  const id = rows[0].transcriptionId;
  const mine = await sdk.tags.create({ name: 'Mine' });
  await sdk.tags.tagTranscriptions(mine.id, { add: [id] });

  entries.e2 = { ...entries.e2, title: 'Week 2, part 1', host: null, topics: ['joy', 'Peace'] };
  await transcriber.syncEntry(EPISODE, 'e2');
  const tx = await sdk.transcriptions.get(id);
  assert.deepEqual(tx.metadata, { event: 'Week 2, part 1', externalId: 'e2' });
  assert.deepEqual(tx.tags.map((t) => t.name).sort(), ['Joy', 'Mine', 'Peace']);
  assert.deepEqual(rows[0].tags.sort(), ['Joy', 'Mine', 'Peace']);

  // Changed in VocalStack meanwhile: a save with the same fields does not send them again.
  await sdk.transcriptions.update(id, { metadata: { event: 'Edited in VocalStack' } });
  await transcriber.syncEntry(EPISODE, 'e2');
  assert.equal((await sdk.transcriptions.get(id)).metadata.event, 'Edited in VocalStack');
});

test('a file transcribed with no entry gets the entry\'s metadata at its next save, without clearing values set in VocalStack', async () => {
  const entries = { e3: { documentId: 'e3', title: 'Week 3', topics: 'Advent', audio: audio(13) } };
  const { rows, transcriber } = strapiWith(MAPPING, entries);
  await transcriber.start(13);
  await finish(transcriber, 13);
  const id = rows[0].transcriptionId;
  assert.deepEqual((await sdk.transcriptions.get(id)).metadata, {});
  await sdk.transcriptions.update(id, { metadata: { custom: { host: 'Set by hand' } } });
  await transcriber.syncEntry(EPISODE, 'e3');
  const tx = await sdk.transcriptions.get(id);
  assert.deepEqual(tx.metadata, { custom: { host: 'Set by hand' }, event: 'Week 3', externalId: 'e3' });
  assert.deepEqual(tx.tags.map((t) => t.name), ['Advent']);
  assert.equal(rows[0].entryDocumentId, 'e3');
});

test('Transcribe again: the new transcription takes the externalId over from the earlier one', async () => {
  const entries = { e4: { documentId: 'e4', title: 'Week 4', audio: audio(14) } };
  const { rows, transcriber } = strapiWith(MAPPING, entries);
  await transcriber.start(14, undefined, { documentId: 'e4', model: EPISODE });
  await finish(transcriber, 14);
  const first = rows[0].transcriptionId;
  await transcriber.start(14, undefined, { documentId: 'e4', model: EPISODE });
  const second = rows[0].jobTranscriptionId;
  assert.notEqual(first, second);
  assert.equal((await sdk.transcriptions.get(second)).metadata.externalId, 'e4');
  assert.equal((await sdk.transcriptions.get(first)).metadata.externalId, undefined);
});

test('an externalId another transcription has: Transcribe says so plainly; a save keeps the reason on the transcript', async () => {
  await sdk.transcriptions.create({ metadata: { externalId: 'taken' }, url: 'https://cdn.example.com/x.mp3' });
  const entries = { e5: { documentId: 'e5', title: 'taken', audio: audio(15) } };
  const { rows, transcriber } = strapiWith({ [EPISODE]: { fields: { externalId: 'title' } } }, entries);
  const err = await transcriber.start(15, undefined, { documentId: 'e5', model: EPISODE }).then(() => undefined, (e) => e);
  assert.equal(err.status, 409);
  assert.equal(err.code, 'external_id_taken');
  assert.match(err.message, /already has the external id "taken"/);

  await transcriber.start(15);
  await finish(transcriber, 15);
  await transcriber.syncEntry(EPISODE, 'e5');
  assert.match(rows[0].metadataError, /already has the external id "taken"/);
  entries.e5 = { ...entries.e5, title: 'free now' };
  await transcriber.syncEntry(EPISODE, 'e5');
  assert.equal(rows[0].metadataError, null);
  assert.equal((await sdk.transcriptions.get(rows[0].transcriptionId)).metadata.externalId, 'free now');
});

test('a type the option does not map is left alone', async () => {
  const { rows, transcriber } = strapiWith({}, { e6: { documentId: 'e6', title: 'x', audio: audio(16) } });
  await transcriber.start(16, undefined, { documentId: 'e6', model: EPISODE });
  assert.equal(rows[0].entryModel, undefined);
  assert.deepEqual((await sdk.transcriptions.get(rows[0].jobTranscriptionId)).metadata, {});
  await transcriber.syncEntry(EPISODE, 'e6');
});
