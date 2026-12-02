import type { Core } from '@strapi/strapi'

import type { TranscriberService } from './services/transcriber'

import { PLUGIN_ID, type VocalStackPluginOptions } from './lib/types'

const SAVES = new Set(['create', 'update', 'publish'])

/** Saving an entry of a type the `metadata` option maps sends its metadata and tags to its transcriptions again, after the save has answered. */
const register = ({ strapi }: { strapi: Core.Strapi }) => {
  strapi.documents.use(async (context, next) => {
    const result = await next()
    const options = (strapi.config.get(`plugin::${PLUGIN_ID}`) ?? {}) as VocalStackPluginOptions
    if (options.enabled === false || !SAVES.has(context.action) || !options.metadata?.[context.uid]) return result
    const saved = (Array.isArray(result) ? result[0] : result) as undefined | { documentId?: string; entries?: { documentId?: string }[] }
    const documentId = saved?.documentId ?? saved?.entries?.[0]?.documentId ?? (context.params as { documentId?: string } | undefined)?.documentId
    if (documentId) {
      setImmediate(() => {
        const transcriber = strapi.plugin(PLUGIN_ID).service('transcriber') as TranscriberService
        transcriber.syncEntry(context.uid, documentId).catch((err: Error) => strapi.log.warn(`[vocalstack] metadata of ${context.uid} ${documentId}: ${err.message}`))
      })
    }
    return result
  })
}

export default register
