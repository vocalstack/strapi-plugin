/**
 * Content entry fields → VocalStack metadata and tags. Pure: no Strapi, no SDK, so the tests
 * import it as it is (test/load.mjs).
 */
/** VocalStack's typed metadata keys (`Transcription.metadata`); anything else goes under `custom`. */
export declare const SYSTEM_KEYS: readonly ["recordedAt", "location", "event", "description", "externalId", "externalUrl", "episode", "license"];
export type SystemKey = (typeof SYSTEM_KEYS)[number];
/** One content type's mapping, from `config/plugins.ts` → `vocalstack.config.metadata[uid]`. */
export type MetadataMapping = {
    /**
     * VocalStack key → the entry's field, as a dotted path (`seo.summary`, `speaker.name`).
     * Keys: `recordedAt`, `location`, `event`, `description`, `externalId`, `externalUrl`,
     * `episode`, `license`, or `custom.<key>` for the workspace's own fields.
     */
    fields?: Record<string, string>;
    /**
     * `true` (default): `externalId` is the entry's documentId when `fields` does not map it
     * (`<documentId>:<fileId>` when the entry holds more than one audio file); `false`: none.
     */
    externalId?: boolean;
    /** The entry's field with its tags: a list of strings, a relation (each item's name, title or label) or a comma-separated string. */
    tags?: string;
};
export type MetadataValue = boolean | null | number | string | string[];
/** What is sent as `metadata` (MetadataPatch): system keys, and `custom` by key; null clears. */
export type MetadataPatch = Partial<Record<SystemKey, MetadataValue>> & {
    custom?: Record<string, MetadataValue>;
};
/** What the plugin last sent for one transcription, so a save that changes nothing sends nothing. */
export type MetadataSent = {
    metadata: MetadataPatch;
    tags: string[];
    transcriptionId: string;
};
/** A problem with a mapping, or nothing. */
export declare function mappingProblem(uid: string, m: unknown): string | undefined;
/** The dotted paths a mapping reads, each split into its parts. */
export declare function mappedPaths(m: MetadataMapping): string[][];
/** The value at a dotted path; through a list (a repeatable component, a to-many relation), every item's. */
export declare function valueAt(entry: unknown, path: string[]): unknown;
/** Tag names: trimmed, at most 40 characters, once each however they are cased. */
export declare function tagNames(v: unknown): string[];
/**
 * The metadata and tags an entry gives one of its audio files. Every mapped key is there,
 * null when the entry's field is empty, so sending it clears what an earlier save set.
 */
export declare function entryMetadata(entry: Record<string, unknown>, m: MetadataMapping, at: {
    audioFiles: number;
    fileId: number;
}): {
    metadata: MetadataPatch;
    tags: string[];
};
/** Without the keys that are empty: what a new transcription is created with. */
export declare function withoutEmpty(m: MetadataPatch): MetadataPatch | undefined;
/** The update for a transcription the plugin sent `before` to (undefined: never): the new values, and null for what it set that is now empty or no longer mapped. */
export declare function metadataPatch(before: MetadataPatch | undefined, next: MetadataPatch): MetadataPatch;
/**
 * The tags to put on and take off: the entry's tags the transcription lacks, and only the tags
 * the plugin sent before that the entry no longer has. Tags added in VocalStack are never taken off.
 */
export declare function tagChanges(sentBefore: string[], next: string[], current: string[]): {
    add: string[];
    remove: string[];
};
/** One text per value, whatever the key order: whether anything changed since the last send. */
export declare function sameSent(a: Omit<MetadataSent, 'transcriptionId'> | undefined, b: Omit<MetadataSent, 'transcriptionId'>): boolean;
/** Every audio file in an entry: media at any depth (components, dynamic zones, repeatables). */
export declare function audioFileIds(value: unknown, found?: Set<number>, depth?: number): number[];
type Attribute = {
    component?: string;
    components?: string[];
    target?: string;
    type: string;
};
type Schemas = {
    attributesOf(uid: string): Record<string, Attribute> | undefined;
};
/**
 * Strapi's `populate` for an entry: every media field at any depth (to find its audio) and the
 * relations a mapping reads, one level, or as deep as the mapped path goes.
 */
export declare function populateFor(schemas: Schemas, uid: string, paths: string[][], depth?: number): Record<string, unknown>;
/** A 409 from VocalStack on metadata: another transcription of the workspace has this externalId. */
export declare const externalIdTaken: (id: unknown) => string;
export {};
