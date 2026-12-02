// The fake VocalStack of the end-to-end test (e2e/fake-vocalstack.mjs) answers in the contract's
// shapes: every answer is read through the VocalStack SDK, as the plugin reads it, and held
// against the schemas of @vocalstack/contract (the contract the SDK is built on).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ApiErrorBodySchema, MetadataFieldListSchema, TagListSchema, TagSchema, TranscriptionJobSchema, TranscriptionSchema, TranscriptSnapshotSchema } from '@vocalstack/contract';
import { VocalStack, VocalStackError } from '@vocalstack/js-sdk';

import { startFake } from '../e2e/fake-vocalstack.mjs';

const KEY = 'vs_key_contract_test';
const contract = JSON.parse(readFileSync(new URL('../node_modules/@vocalstack/contract/contract.json', import.meta.url), 'utf8')).openapi;
const answerOf = (path, method, status) => contract.paths[path][method].responses[status].content['application/json'].schema;

/** An inline object schema of the contract: its required fields are there and every field has a type the schema allows. */
function holds(schema, value, where) {
  for (const key of schema.required ?? []) assert.ok(key in value, `${where}.${key} is required`);
  for (const [key, v] of Object.entries(value)) {
    const s = schema.properties[key];
    assert.ok(s, `${where}.${key} is not in the contract`);
    const types = [s.type ?? []].flat();
    const type = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
    assert.ok(types.includes(type), `${where}.${key} is ${type}, the contract says ${types}`);
    if (s.enum) assert.ok(s.enum.includes(v), `${where}.${key} is ${v}, not one of ${s.enum}`);
    if (type === 'object') holds(s, v, `${where}.${key}`);
  }
}

let fake, sdk;
before(async () => {
  fake = await startFake({ jobMs: 600, key: KEY, port: 0, quiet: true });
  sdk = new VocalStack({ apiKey: KEY, baseUrl: fake.url, maxRetries: 0 });
});
after(() => fake.close());

const refused = async (run) => {
  const err = await run().then(() => undefined, (e) => e);
  assert.ok(err instanceof VocalStackError, 'the call was not refused');
  return err;
};

test('/v1/me answers as the contract says, and names a workspace', async () => {
  const me = await sdk.me.get();
  holds(answerOf('/v1/me', 'get', '200'), me, 'me');
  assert.equal(typeof me.workspace.name, 'string');
});

test('another key is refused with 401 and the contract\'s error body', async () => {
  const res = await fetch(`${fake.url}/v1/me`, { headers: { authorization: 'Bearer vs_key_not_a_real_key' } });
  assert.equal(res.status, 401);
  ApiErrorBodySchema.parse(await res.json());
  const err = await refused(() => new VocalStack({ apiKey: 'vs_key_not_a_real_key', baseUrl: fake.url }).me.get());
  assert.equal(err.status, 401);
  assert.equal(err.code, 'invalid_token');
});

test('a file job: created, followed through its states to done, read as a transcript', async () => {
  const created = await sdk.transcriptions.create({ file: new Blob(['ID3 bytes'], { type: 'audio/mpeg' }), fileName: 'episode.mp3', name: 'Episode', settings: { spokenLanguage: 'en' } }, { idempotencyKey: 'k1' });
  TranscriptionSchema.parse(created);
  assert.equal(created.name, 'Episode');
  assert.equal(created.job.source.kind, 'file');
  assert.equal(created.job.source.bytes, 9);
  assert.equal((await sdk.transcriptions.create({ file: new Blob(['ID3 bytes']), fileName: 'episode.mp3' }, { idempotencyKey: 'k1' })).id, created.id, 'the same idempotency key makes a second transcription');

  TranscriptSnapshotSchema.parse(await sdk.transcriptions.transcript(created.id));
  const seen = [];
  for (let i = 0; i < 100 && seen.at(-1) !== 'done'; i++) {
    const job = await sdk.transcriptions.job(created.id);
    TranscriptionJobSchema.parse(job);
    assert.ok(job.progress.pct >= 0 && job.progress.pct <= 100);
    if (seen.at(-1) !== job.state) seen.push(job.state);
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.deepEqual(seen, ['queued', 'fetching', 'transcribing', 'done']);

  const transcript = await sdk.transcriptions.transcript(created.id);
  TranscriptSnapshotSchema.parse(transcript);
  assert.equal(transcript.lang, 'en');
  assert.ok(transcript.sentences.map((s) => s.text).join(' ').split(' ').length >= 8);
  assert.ok(transcript.segments.every((g) => g.words.length && g.words.every((w) => w.start >= g.start - 0.01 && w.end <= g.end + 0.01)));

  const late = await refused(() => sdk.transcriptions.stop(created.id, 'too late'));
  assert.equal(late.status, 409);
});

test('a link job, stopped before it is done: the job fails with errorCode `stopped` and stays so', async () => {
  const created = await sdk.transcriptions.create({ name: 'Talk', url: 'https://cdn.example.com/talk.mp3' });
  TranscriptionSchema.parse(created);
  assert.equal(created.job.source.kind, 'url');
  const stopped = await sdk.transcriptions.stop(created.id, 'Stopped from Strapi');
  TranscriptionSchema.parse(stopped);
  await new Promise((r) => setTimeout(r, 700));
  const job = await sdk.transcriptions.job(created.id);
  TranscriptionJobSchema.parse(job);
  assert.equal(job.state, 'failed');
  assert.equal(job.errorCode, 'stopped');
  assert.equal((await sdk.transcriptions.transcript(created.id)).sentences.length, 0);
});

test('an unknown transcription is 404; a connect code is never redeemed', async () => {
  assert.equal((await refused(() => sdk.transcriptions.job('nope'))).status, 404);
  const res = await fetch(`${fake.url}/v1/transcriptions/nope/job`, { headers: { authorization: `Bearer ${KEY}` } });
  ApiErrorBodySchema.parse(await res.json());
  const err = await refused(() => sdk.connect.token({ code: 'abc', codeVerifier: 'v'.repeat(43), redirectUri: 'https://cms.example.com/cb' }));
  assert.equal(err.code, 'invalid_grant');
  const oauth = await fetch(`${fake.url}/v1/connect/token`, { body: new URLSearchParams({ code: 'abc' }), method: 'POST' });
  holds(answerOf('/v1/connect/token', 'post', '400'), await oauth.json(), 'token error');
});

test('metadata and tags: created with metadata, merged by update (null clears), externalId unique, tags made and put on by id', async () => {
  const a = await sdk.transcriptions.create({ metadata: { custom: { host: 'Ana' }, episode: 12, externalId: 'doc-1', recordedAt: '2026-11-30' }, name: 'A', url: 'https://cdn.example.com/a.mp3' });
  TranscriptionSchema.parse(a);
  assert.deepEqual(a.metadata, { custom: { host: 'Ana' }, episode: 12, externalId: 'doc-1', recordedAt: '2026-11-30' });
  const clash = await refused(() => sdk.transcriptions.create({ metadata: { externalId: 'doc-1' }, url: 'https://cdn.example.com/b.mp3' }));
  assert.equal(clash.status, 409);
  assert.equal(clash.code, 'conflict');

  const updated = await sdk.transcriptions.update(a.id, { metadata: { custom: { host: null }, episode: null, location: 'Cluj' } });
  TranscriptionSchema.parse(updated);
  assert.deepEqual(updated.metadata, { externalId: 'doc-1', location: 'Cluj', recordedAt: '2026-11-30' });

  const tag = await sdk.tags.create({ name: 'Sermons' });
  TagSchema.parse(tag);
  assert.equal((await refused(() => sdk.tags.create({ name: 'sermons' }))).status, 409);
  TagSchema.parse(await sdk.tags.tagTranscriptions(tag.id, { add: [a.id] }));
  assert.deepEqual((await sdk.transcriptions.get(a.id)).tags.map((t) => t.name), ['Sermons']);
  TagListSchema.parse(await fetch(`${fake.url}/v1/tags`, { headers: { authorization: `Bearer ${KEY}` } }).then((r) => r.json()));
  await sdk.tags.tagTranscriptions(tag.id, { remove: [a.id] });
  assert.deepEqual((await sdk.transcriptions.get(a.id)).tags, []);

  const fields = await fetch(`${fake.url}/v1/metadata-fields`, { headers: { authorization: `Bearer ${KEY}` } }).then((r) => r.json());
  MetadataFieldListSchema.parse(fields);
  assert.ok(fields.fields.some((f) => f.key === 'host' && !f.system));
  assert.equal((await sdk.metadataFields.list()).filter((f) => f.system).length, 8);
});
