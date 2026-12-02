import { Core } from '@strapi/strapi';
/** Saving an entry of a type the `metadata` option maps sends its metadata and tags to its transcriptions again, after the save has answered. */
declare const register: ({ strapi }: {
    strapi: Core.Strapi;
}) => void;
export default register;
