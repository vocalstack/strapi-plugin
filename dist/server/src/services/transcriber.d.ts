import { Core } from '@strapi/strapi';
import { TagRef, Transcript, VocalStackAPI } from '../lib/api';
import { MetadataPatch } from '../lib/metadata';
import { StatusResponse, TranscriptData, TranscriptSentence, UploadFile } from '../lib/types';
/** An error a route answers with its own status and code. */
export declare class RouteError extends Error {
    status: number;
    code?: string;
    constructor(status: number, message: string, code?: string);
}
/** The content entry a transcription takes its metadata and tags from. */
export type EntryRef = {
    documentId: string;
    model: string;
};
/** A transcript's sentences, each with its words. */
export declare function toSentences(t: Pick<Transcript, 'segments' | 'sentences'>): TranscriptSentence[];
/** A stored job that the connected key cannot see: the connection was changed to another workspace, or it was deleted. */
export declare const ELSEWHERE = "This transcription is not in the connected VocalStack workspace: it was made in another workspace, or deleted there. Transcribe the file again to make it in this one.";
/** A VocalStack refusal, as the route answers it. */
export declare function routeError(err: unknown): RouteError;
declare const transcriber: ({ strapi }: {
    strapi: Core.Strapi;
}) => {
    file(fileId: number): Promise<UploadFile>;
    get(fileId: number): Promise<TranscriptData>;
    /** Merge into the file's transcript entry, creating it on first use. */
    save(file: UploadFile, patch: TranscriptData): Promise<TranscriptData>;
    /** Start a job for this file on VocalStack. */
    start(fileOrId: number | UploadFile, origin?: string, from?: EntryRef): Promise<StatusResponse>;
    /** Where the file's transcript stands; while a job runs, asks VocalStack and saves the outcome once it is over. */
    status(fileId: number): Promise<StatusResponse>;
    /** Stop the job. The transcript goes back to how it was; VocalStack keeps what it transcribed so far. */
    stop(fileId: number): Promise<StatusResponse>;
    /** Where a job stands, saving the outcome once it is over: the whole transcript when done, the reason when it failed. */
    checkJob(client: VocalStackAPI, file: UploadFile, current: TranscriptData, transcriptionId: string): Promise<StatusResponse>;
    /**
     * The job is not there for the connected key (the connection moved to another workspace, or
     * the transcription was deleted): stop following it and say so. An earlier transcript stays.
     */
    elsewhere(file: UploadFile): Promise<StatusResponse>;
    followJob(client: VocalStackAPI, file: UploadFile, current: TranscriptData, transcriptionId: string): Promise<StatusResponse>;
    /**
     * A stopped job leaves the entry as it was before Transcribe: the earlier transcript, if
     * there was one (a new job only replaces it once done), or none.
     */
    restore(file: UploadFile, current: TranscriptData): Promise<StatusResponse>;
    saveTranscript(client: VocalStackAPI, file: UploadFile, transcriptionId: string): Promise<StatusResponse>;
    /** The metadata and tags an entry gives one of its files, from the `metadata` option; undefined when its type is not mapped or it is gone. */
    wantedFor(ref: EntryRef, fileId: number): Promise<{
        metadata: MetadataPatch;
        tags: string[];
    }>;
    /** An entry with every media field and the relations its mapping reads. */
    entry(ref: EntryRef): Promise<null | Record<string, unknown>>;
    /**
     * Tags by name onto a transcription: each found in the workspace however it is cased, or made.
     * Answers the tags it has after, and why not when VocalStack refused.
     */
    applyTags(client: VocalStackAPI, transcriptionId: string, change: {
        add: string[];
        remove: string[];
    }, current: TagRef[]): Promise<{
        error?: string;
        tags: string[];
    }>;
    /**
     * After an entry of a mapped type is saved: its audio files' transcriptions get its metadata
     * and tags again, when they changed since they were last sent. Never throws; a refusal is kept
     * on the transcript (`metadataError`) and tried again at the next save.
     */
    syncEntry(model: string, documentId: string): Promise<void>;
    /** Statuses for several files at once (the Media Library list and the side panel). */
    many(fileIds: number[]): Promise<Record<number, TranscriptData>>;
    /**
     * Follow every running job from the server, so a transcript is saved even when no
     * admin has the file open (autoTranscribe, a closed tab).
     */
    pollAll(): Promise<void>;
    /** The transcript goes with its file. */
    forget(fileId: number): Promise<void>;
};
export default transcriber;
export type TranscriberService = ReturnType<typeof transcriber>;
