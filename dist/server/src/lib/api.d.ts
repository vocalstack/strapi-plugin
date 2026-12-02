import { MetadataPatch } from './metadata';
/** Lets VocalStack record transcriptions made here as origin `strapi`. */
export declare const USER_AGENT = "VocalStack-Strapi/0.5.0";
export declare const DEFAULT_API_URL = "https://api.vocalstack.com";
export declare const DEFAULT_DASHBOARD_URL = "https://app.vocalstack.com";
/** `stopped`: its owner stopped it before it was done (here, or in the VocalStack dashboard). */
export type JobState = 'cropping' | 'done' | 'failed' | 'fetching' | 'queued' | 'stopped' | 'transcribing';
export type Job = {
    error?: null | string;
    /** Why a failed job failed; `stopped` when its owner stopped it. */
    errorCode?: null | string;
    progress: {
        pct: number;
        phase?: null | string;
        phasePct?: null | number;
        processedS?: number;
        totalS?: null | number;
    };
    state: JobState;
    transcriptionId: string;
};
/** A tag as a transcription lists it (`TagRef`). */
export type TagRef = {
    color?: string;
    id: string;
    name: string;
};
/** A transcription's metadata as VocalStack holds it (`TranscriptionMetadata`). */
export type TranscriptionMetadata = Record<string, unknown> & {
    custom?: Record<string, unknown>;
};
export type Transcription = {
    id: string;
    job?: Job | null;
    metadata?: TranscriptionMetadata;
    name: string;
    tags?: TagRef[];
};
type CreateOptions = {
    idempotencyKey: string;
    metadata?: MetadataPatch;
    name: string;
    spokenLanguage?: string;
};
export type Transcript = {
    lang?: null | string;
    segments: {
        end: number;
        seq: number;
        start: number;
        suppressed?: boolean;
        words?: {
            end: number;
            start: number;
            text: string;
        }[] | null;
    }[];
    sentences: {
        end: number;
        language?: null | string;
        sentenceId: number;
        speaker: number;
        start: number;
        suppressed?: boolean;
        text: string;
    }[];
};
export declare const UNAVAILABLE = "VocalStack is unavailable, try again shortly.";
export declare class VocalStackAPIError extends Error {
    code: string;
    status: number;
    constructor(status: number, code: string, message: string);
}
export declare class VocalStackAPI {
    private apiKey;
    private baseURL;
    private sdk;
    constructor(apiKey: string, baseURL?: string);
    private call;
    me(): Promise<Record<string, unknown>>;
    transcribeURL(url: string, opts: CreateOptions): Promise<Transcription>;
    transcribeFile(file: Blob, fileName: string, opts: CreateOptions): Promise<Transcription>;
    get(transcriptionId: string): Promise<Transcription>;
    /** Only the metadata keys given change; null clears one. */
    updateMetadata(transcriptionId: string, metadata: MetadataPatch): Promise<Transcription>;
    tags(): Promise<TagRef[]>;
    createTag(name: string): Promise<TagRef>;
    /** Put one tag on, or take it off, these transcriptions. */
    tagTranscriptions(tagId: string, change: {
        add?: string[];
        remove?: string[];
    }): Promise<TagRef>;
    job(transcriptionId: string): Promise<Job>;
    /** Stop a job before it is done. Its job fails with `stopped`; what was transcribed so far stays in VocalStack. */
    stop(transcriptionId: string, reason?: string): Promise<unknown>;
    transcript(transcriptionId: string): Promise<Transcript>;
}
export type ConnectToken = {
    access_token: string;
    account?: {
        name?: string;
    };
    workspace?: unknown;
};
/**
 * Redeems a one-click connect code for an API key (`POST /v1/connect/token`, sent with no key).
 * A refusal answers why: VocalStack's own sentence, else the status, else `no answer`.
 */
export declare function connectToken(baseURL: string, input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
}): Promise<{
    refused: number | string;
} | {
    token: ConnectToken;
}>;
/** A short label for the connected account, from whatever `/v1/me` carries (used when it names no workspace). */
export declare function accountLabel(me: Record<string, unknown>): string | undefined;
export {};
