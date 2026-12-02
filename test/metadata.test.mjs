// Content entry fields → VocalStack metadata and tags (server/src/lib/metadata.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const { audioFileIds, entryMetadata, mappingProblem, metadataPatch, populateFor, sameSent, tagChanges, tagNames, withoutEmpty } = await load('../server/src/lib/metadata.ts');

const ENTRY = {
  documentId: 'doc1',
  title: 'Week 12',
  airDate: '2026-11-30',
  publishedAt: '2026-11-30T18:00:00.000Z',
  number: '12',
  host: { id: 3, name: 'Ana Pop' },
  guests: [{ name: 'Ion' }, { name: 'Maria' }],
  summary: [{ type: 'paragraph', children: [{ type: 'text', text: 'About ' }, { type: 'text', text: 'teams.' }] }],
  live: true,
  topics: 'Faith, faith ,Hope,',
  audio: { id: 5, mime: 'audio/mpeg', url: '/uploads/a.mp3' },
};

test('system keys are typed, custom keys keep their kind, externalId defaults to the documentId', () => {
  const m = { fields: { recordedAt: 'airDate', episode: 'number', event: 'title', description: 'summary', location: 'missing', 'custom.host': 'host', 'custom.guests': 'guests', 'custom.live': 'live' }, tags: 'topics' };
  assert.deepEqual(entryMetadata(ENTRY, m, { audioFiles: 1, fileId: 5 }), {
    metadata: { custom: { guests: ['Ion', 'Maria'], host: 'Ana Pop', live: true }, description: 'About teams.', episode: 12, event: 'Week 12', externalId: 'doc1', location: null, recordedAt: '2026-11-30' },
    tags: ['Faith', 'Hope'],
  });
  assert.equal(entryMetadata(ENTRY, { fields: { recordedAt: 'publishedAt' } }, { audioFiles: 1, fileId: 5 }).metadata.recordedAt, '2026-11-30T18:00:00.000Z');
});

test('externalId: per file when the entry holds several, a mapped field wins, false turns it off', () => {
  assert.equal(entryMetadata(ENTRY, {}, { audioFiles: 2, fileId: 5 }).metadata.externalId, 'doc1:5');
  assert.equal(entryMetadata(ENTRY, { fields: { externalId: 'title' } }, { audioFiles: 1, fileId: 5 }).metadata.externalId, 'Week 12');
  assert.deepEqual(entryMetadata(ENTRY, { externalId: false }, { audioFiles: 1, fileId: 5 }).metadata, {});
});

test('tag names from a list, a relation or a comma string, once each however cased, at most 40 characters', () => {
  assert.deepEqual(tagNames(['A', 'a', ' B ']), ['A', 'B']);
  assert.deepEqual(tagNames([{ name: 'X' }, { title: 'Y' }, { id: 1 }]), ['X', 'Y']);
  assert.deepEqual(tagNames('one, two,,One'), ['one', 'two']);
  assert.equal(tagNames(['x'.repeat(50)])[0].length, 40);
  assert.deepEqual(tagNames(undefined), []);
});

test('a new transcription gets only the keys with values', () => {
  assert.deepEqual(withoutEmpty({ custom: { a: null, b: 'x' }, event: null, externalId: 'd' }), { custom: { b: 'x' }, externalId: 'd' });
  assert.equal(withoutEmpty({ event: null }), undefined);
});

test('an update clears only what the plugin set: emptied keys and keys no longer mapped', () => {
  const before = { custom: { host: 'Ana', old: 'x' }, event: 'E', location: null, license: 'CC' };
  const next = { custom: { host: null, guest: null }, event: 'E2', location: null };
  assert.deepEqual(metadataPatch(before, next), { custom: { host: null, old: null }, event: 'E2', license: null });
  assert.deepEqual(metadataPatch(undefined, { event: null, externalId: 'd' }), { externalId: 'd' });
});

test('tags: add what is missing, take off only what the plugin had put on', () => {
  assert.deepEqual(tagChanges(['Old', 'Kept'], ['kept', 'New'], ['Old', 'Kept', 'Mine']), { add: ['New'], remove: ['Old'] });
  assert.deepEqual(tagChanges([], [], ['Mine']), { add: [], remove: [] });
});

test('nothing changed: same values in any key order, tags in any order and case', () => {
  assert.equal(sameSent({ metadata: { a: 1, custom: { x: ['1'] } }, tags: ['B', 'a'] }, { metadata: { custom: { x: ['1'] }, a: 1 }, tags: ['A', 'b'] }), true);
  assert.equal(sameSent({ metadata: { a: 1 }, tags: [] }, { metadata: { a: 2 }, tags: [] }), false);
  assert.equal(sameSent(undefined, { metadata: {}, tags: [] }), false);
});

test('audio files at any depth', () => {
  assert.deepEqual(audioFileIds({ a: ENTRY.audio, z: [{ c: { id: 6, mime: 'audio/wav', url: 'u' } }, { id: 7, mime: 'image/png', url: 'u' }] }), [5, 6]);
});

test('populate: media at any depth, and only the relations a mapping reads', () => {
  const models = {
    'api::episode.episode': { audio: { type: 'media' }, host: { type: 'relation', target: 'api::person.person' }, other: { type: 'relation', target: 'api::x.x' }, blocks: { type: 'dynamiczone', components: ['c.media'] }, seo: { type: 'component', component: 'c.seo' } },
    'c.media': { file: { type: 'media' } },
    'c.seo': { title: { type: 'string' } },
    'api::person.person': { team: { type: 'relation', target: 'api::team.team' } },
  };
  const populate = populateFor({ attributesOf: (uid) => models[uid] }, 'api::episode.episode', [['host', 'team', 'name']]);
  assert.deepEqual(populate, { audio: true, host: { populate: { team: true } }, blocks: { on: { 'c.media': { populate: { file: true } } } }, seo: true });
});

test('a mapping is checked when Strapi loads the config', () => {
  assert.equal(mappingProblem('u', { fields: { event: 'title', 'custom.host': 'host' }, tags: 'topics', externalId: false }), undefined);
  assert.match(mappingProblem('u', { fields: { speaker: 'x' } }), /not a VocalStack key/);
  assert.match(mappingProblem('u', { fields: { 'custom.1x': 'x' } }), /not a VocalStack key/);
  assert.match(mappingProblem('u', { externalId: 'yes' }), /true or false/);
  assert.match(mappingProblem('u', 'x'), /fields\?/);
});
