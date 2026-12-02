declare const _default: {
    transcript: {
        schema: {
            kind: string;
            collectionName: string;
            info: {
                singularName: string;
                pluralName: string;
                displayName: string;
                description: string;
            };
            options: {
                draftAndPublish: boolean;
            };
            pluginOptions: {
                "content-manager": {
                    visible: boolean;
                };
                "content-type-builder": {
                    visible: boolean;
                };
            };
            attributes: {
                fileName: {
                    type: string;
                };
                file: {
                    type: string;
                    multiple: boolean;
                    allowedTypes: string[];
                };
                fileId: {
                    type: string;
                    required: boolean;
                    unique: boolean;
                };
                status: {
                    type: string;
                    enum: string[];
                    default: string;
                };
                transcript: {
                    type: string;
                };
                sentences: {
                    type: string;
                };
                language: {
                    type: string;
                };
                error: {
                    type: string;
                };
                recordingId: {
                    type: string;
                };
                transcriptionId: {
                    type: string;
                };
                jobRecordingId: {
                    type: string;
                };
                jobTranscriptionId: {
                    type: string;
                };
                transcribedAt: {
                    type: string;
                };
                entryModel: {
                    type: string;
                };
                entryDocumentId: {
                    type: string;
                };
                metadata: {
                    type: string;
                };
                tags: {
                    type: string;
                };
                metadataError: {
                    type: string;
                };
                metadataSent: {
                    type: string;
                    private: boolean;
                };
            };
        };
    };
};
export default _default;
