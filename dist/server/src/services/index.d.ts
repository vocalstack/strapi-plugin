declare const _default: {
    settings: ({ strapi }: {
        strapi: import('@strapi/types/dist/core').Strapi;
    }) => {
        options(): import('../lib/types').VocalStackPluginOptions & {
            apiURL: string;
            dashboardURL: string;
        };
        read(): Promise<import('./settings').StoredSettings>;
        write(patch: import('./settings').StoredSettings): Promise<void>;
        apiKey(): Promise<string | undefined>;
    };
    transcript: ({ strapi, }: {
        strapi: import('@strapi/types/dist/core').Strapi;
    }) => Partial<import('@strapi/types/dist/core/core-api/service').CollectionType> & import('@strapi/types/dist/core/core-api/service').Generic & import('@strapi/types/dist/core/core-api/service').CollectionType;
    transcriber: ({ strapi }: {
        strapi: import('@strapi/types/dist/core').Strapi;
    }) => {
        file(fileId: number): Promise<import('../lib/types').UploadFile>;
        get(fileId: number): Promise<import('../lib/types').TranscriptData>;
        save(file: import('../lib/types').UploadFile, patch: import('../lib/types').TranscriptData): Promise<import('../lib/types').TranscriptData>;
        start(fileOrId: number | import('../lib/types').UploadFile, origin?: string, from?: import('./transcriber').EntryRef): Promise<import('../lib/types').StatusResponse>;
        status(fileId: number): Promise<import('../lib/types').StatusResponse>;
        stop(fileId: number): Promise<import('../lib/types').StatusResponse>;
        checkJob(client: import('../lib/api').VocalStackAPI, file: import('../lib/types').UploadFile, current: import('../lib/types').TranscriptData, transcriptionId: string): Promise<import('../lib/types').StatusResponse>;
        elsewhere(file: import('../lib/types').UploadFile): Promise<import('../lib/types').StatusResponse>;
        followJob(client: import('../lib/api').VocalStackAPI, file: import('../lib/types').UploadFile, current: import('../lib/types').TranscriptData, transcriptionId: string): Promise<import('../lib/types').StatusResponse>;
        restore(file: import('../lib/types').UploadFile, current: import('../lib/types').TranscriptData): Promise<import('../lib/types').StatusResponse>;
        saveTranscript(client: import('../lib/api').VocalStackAPI, file: import('../lib/types').UploadFile, transcriptionId: string): Promise<import('../lib/types').StatusResponse>;
        wantedFor(ref: import('./transcriber').EntryRef, fileId: number): Promise<{
            metadata: import('../lib/metadata').MetadataPatch;
            tags: string[];
        }>;
        entry(ref: import('./transcriber').EntryRef): Promise<null | Record<string, unknown>>;
        applyTags(client: import('../lib/api').VocalStackAPI, transcriptionId: string, change: {
            add: string[];
            remove: string[];
        }, current: import('../lib/api').TagRef[]): Promise<{
            error?: string;
            tags: string[];
        }>;
        syncEntry(model: string, documentId: string): Promise<void>;
        many(fileIds: number[]): Promise<Record<number, import('../lib/types').TranscriptData>>;
        pollAll(): Promise<void>;
        forget(fileId: number): Promise<void>;
    };
};
export default _default;
