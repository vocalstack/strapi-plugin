"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
Object.defineProperties(exports, { __esModule: { value: true }, [Symbol.toStringTag]: { value: "Module" } });
const strapi = require("@strapi/strapi");
const node_crypto = require("node:crypto");
const promises = require("node:fs/promises");
const path = require("node:path");
const _interopDefault = (e) => e && e.__esModule ? e : { default: e };
const path__default = /* @__PURE__ */ _interopDefault(path);
const PLUGIN_ID = "vocalstack";
const TRANSCRIPT_UID = "plugin::vocalstack.transcript";
const FILE_UID = "plugin::upload.file";
const POLL_MS = 1e4;
let timer;
const bootstrap = async ({ strapi: strapi2 }) => {
  await strapi2.service("admin::permission").actionProvider.registerMany([
    { section: "plugins", displayName: "Transcribe audio", uid: "transcribe", pluginName: PLUGIN_ID },
    { section: "settings", displayName: "Connect a VocalStack account", uid: "settings", category: "VocalStack", pluginName: PLUGIN_ID }
  ]);
  const settings2 = strapi2.plugin(PLUGIN_ID).service("settings");
  const transcriber2 = strapi2.plugin(PLUGIN_ID).service("transcriber");
  if (settings2.options().enabled === false) return;
  strapi2.db.lifecycles.subscribe({
    models: [FILE_UID],
    afterCreate(event) {
      const file = event.result;
      if (!settings2.options().autoTranscribe || !file?.mime?.startsWith("audio/")) return;
      setImmediate(() => {
        transcriber2.start(file).catch((err) => strapi2.log.warn(`[vocalstack] auto-transcribing ${file.name ?? file.id}: ${err.message}`));
      });
    },
    afterDelete(event) {
      const file = event.result;
      if (file?.id) transcriber2.forget(file.id).catch(() => void 0);
    }
  });
  let running = false;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    transcriber2.pollAll().catch((err) => strapi2.log.debug(`[vocalstack] ${err.message}`)).finally(() => running = false);
  }, POLL_MS);
  timer.unref?.();
};
const stopPolling = () => {
  clearInterval(timer);
  timer = void 0;
};
const SYSTEM_KEYS = ["recordedAt", "location", "event", "description", "externalId", "externalUrl", "episode", "license"];
const CUSTOM_KEY = /^custom\.[A-Za-z][A-Za-z0-9_]{0,39}$/;
function mappingProblem(uid, m) {
  if (!m || typeof m !== "object" || Array.isArray(m)) return `metadata['${uid}'] is { fields?, tags?, externalId? }.`;
  const { externalId, fields, tags } = m;
  if (externalId !== void 0 && typeof externalId !== "boolean") return `metadata['${uid}'].externalId is true or false.`;
  if (tags !== void 0 && (typeof tags !== "string" || !tags)) return `metadata['${uid}'].tags is the name of the entry's tags field.`;
  if (fields !== void 0) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return `metadata['${uid}'].fields maps VocalStack keys to the entry's fields.`;
    for (const [key, path2] of Object.entries(fields)) {
      if (!SYSTEM_KEYS.includes(key) && !CUSTOM_KEY.test(key)) return `metadata['${uid}'].fields: "${key}" is not a VocalStack key (${SYSTEM_KEYS.join(", ")}, or custom.<key>).`;
      if (typeof path2 !== "string" || !path2) return `metadata['${uid}'].fields.${key} is the name of one of the entry's fields.`;
    }
  }
}
function mappedPaths(m) {
  return [...Object.values(m.fields ?? {}), ...m.tags ? [m.tags] : []].map((p) => p.split(".").filter(Boolean));
}
function valueAt(entry, path2) {
  if (!path2.length) return entry;
  if (Array.isArray(entry)) return entry.flatMap((e) => [valueAt(e, path2)].flat()).filter((v) => v !== void 0 && v !== null);
  if (!entry || typeof entry !== "object") return void 0;
  return valueAt(entry[path2[0]], path2.slice(1));
}
const label = (v) => {
  if (typeof v === "string") return v.trim() || void 0;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v instanceof Date) return v.toISOString();
  if (v && typeof v === "object") {
    const o = v;
    for (const k of ["name", "title", "label", "slug"]) if (typeof o[k] === "string" && o[k].trim()) return o[k].trim();
  }
};
const blocksText = (v) => {
  if (!Array.isArray(v) || !v.every((b) => b && typeof b === "object" && "type" in b)) return void 0;
  const walk = (n) => Array.isArray(n) ? n.map(walk).join("") : n && typeof n === "object" ? typeof n.text === "string" ? n.text : walk(n.children) : "";
  return v.map(walk).filter(Boolean).join("\n").trim() || void 0;
};
const asText = (v) => {
  const rich = blocksText(v);
  if (rich) return rich;
  const list = (Array.isArray(v) ? v : [v]).map(label).filter((s) => Boolean(s));
  return list.length ? list.join(", ") : null;
};
const asDate = (v) => {
  const s = v instanceof Date ? v.toISOString() : typeof v === "string" ? v.trim() : typeof v === "number" ? new Date(v).toISOString() : "";
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const asNumber = (v) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const asCustom = (v) => {
  if (typeof v === "number" || typeof v === "boolean") return Number.isFinite(v) || typeof v === "boolean" ? v : null;
  if (Array.isArray(v) && !blocksText(v)) {
    const list = [...new Set(v.map(label).filter((s) => Boolean(s)))];
    return list.length ? list : null;
  }
  return asText(v);
};
function tagNames(v) {
  const raw = typeof v === "string" ? v.split(",") : Array.isArray(v) ? v.map(label) : v === void 0 || v === null ? [] : [label(v)];
  const seen2 = /* @__PURE__ */ new Set();
  const out = [];
  for (const r of raw) {
    const name = (r ?? "").trim().slice(0, 40);
    if (name && !seen2.has(name.toLowerCase())) {
      seen2.add(name.toLowerCase());
      out.push(name);
    }
  }
  return out;
}
function entryMetadata(entry, m, at) {
  const metadata = {};
  for (const [key, path2] of Object.entries(m.fields ?? {})) {
    const v = valueAt(entry, path2.split(".").filter(Boolean));
    if (key.startsWith("custom.")) (metadata.custom ??= {})[key.slice(7)] = asCustom(v);
    else if (key === "recordedAt") metadata.recordedAt = asDate(v);
    else if (key === "episode") metadata.episode = asNumber(v);
    else metadata[key] = asText(v);
  }
  if (m.externalId !== false && !("externalId" in metadata) && typeof entry.documentId === "string" && entry.documentId) {
    metadata.externalId = at.audioFiles > 1 ? `${entry.documentId}:${at.fileId}` : entry.documentId;
  }
  return { metadata, tags: m.tags ? tagNames(valueAt(entry, m.tags.split(".").filter(Boolean))) : [] };
}
function withoutEmpty(m) {
  const out = {};
  for (const [k, v] of Object.entries(m)) {
    if (k === "custom") {
      const custom = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null));
      if (Object.keys(custom).length) out.custom = custom;
    } else if (v !== null && v !== void 0) out[k] = v;
  }
  return Object.keys(out).length ? out : void 0;
}
function metadataPatch(before, next) {
  const had = (k, ck) => {
    const v = ck === void 0 ? before?.[k] : before?.custom?.[ck];
    return v !== void 0 && v !== null;
  };
  const out = {};
  for (const [k, v] of Object.entries(next)) {
    if (k === "custom") {
      for (const [ck, cv] of Object.entries(v)) if (cv !== null || had("custom", ck)) (out.custom ??= {})[ck] = cv;
    } else if (v !== null || had(k)) out[k] = v;
  }
  for (const [k, v] of Object.entries(before ?? {})) {
    if (k === "custom") {
      for (const [ck, cv] of Object.entries(v)) if (cv !== null && !(next.custom && ck in next.custom)) (out.custom ??= {})[ck] = null;
    } else if (v !== null && !(k in next)) out[k] = null;
  }
  if (out.custom && !Object.keys(out.custom).length) delete out.custom;
  return out;
}
function tagChanges(sentBefore, next, current) {
  const lower = (l) => new Set(l.map((s) => s.toLowerCase()));
  const has = lower(current);
  const wanted = lower(next);
  return {
    add: next.filter((n) => !has.has(n.toLowerCase())),
    remove: sentBefore.filter((n) => !wanted.has(n.toLowerCase()) && has.has(n.toLowerCase()))
  };
}
function sameSent(a, b) {
  if (!a) return false;
  const stable = (v) => Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v ?? null);
  const tags = (t) => [...t].map((s) => s.toLowerCase()).sort();
  return stable(a.metadata) === stable(b.metadata) && stable(tags(a.tags ?? [])) === stable(tags(b.tags));
}
function audioFileIds(value, found = /* @__PURE__ */ new Set(), depth = 0) {
  if (value && typeof value === "object" && depth < 12) {
    if (Array.isArray(value)) value.forEach((v) => audioFileIds(v, found, depth + 1));
    else {
      const v = value;
      if (typeof v.mime === "string" && typeof v.id === "number" && "url" in v) {
        if (v.mime.startsWith("audio/")) found.add(v.id);
      } else Object.values(v).forEach((x) => audioFileIds(x, found, depth + 1));
    }
  }
  return [...found];
}
const nested = (p) => Object.keys(p).length ? { populate: p } : true;
function populateFor(schemas, uid, paths, depth = 0) {
  const out = {};
  if (depth > 5) return out;
  for (const [name, a] of Object.entries(schemas.attributesOf(uid) ?? {})) {
    const below = paths.filter((p) => p[0] === name).map((p) => p.slice(1));
    if (a.type === "media") out[name] = true;
    else if (a.type === "component" && a.component) out[name] = nested(populateFor(schemas, a.component, below, depth + 1));
    else if (a.type === "dynamiczone" && a.components?.length) out[name] = { on: Object.fromEntries(a.components.map((c) => [c, nested(populateFor(schemas, c, below, depth + 1))])) };
    else if (a.type === "relation" && below.length && a.target) {
      const deeper = below.filter((p) => p.length > 1);
      out[name] = deeper.length ? nested(populateFor(schemas, a.target, deeper, depth + 1)) : true;
    }
  }
  return out;
}
const externalIdTaken = (id) => `Another transcription in the VocalStack workspace already has the external id "${String(id ?? "")}". Change it there, or map externalId to another field (or set externalId: false) in the plugin's metadata option.`;
const config = {
  default: {
    autoTranscribe: false,
    enabled: true,
    oneClickConnect: false
  },
  validator(config2) {
    if (config2.apiKey !== void 0 && config2.apiKey !== "" && !String(config2.apiKey).startsWith("vs_key_")) {
      throw new Error("vocalstack: apiKey is a VocalStack API key and starts with vs_key_.");
    }
    if (config2.fileURL !== void 0 && typeof config2.fileURL !== "function") throw new Error("vocalstack: fileURL is a function ({ file, strapi }) => string.");
    if (config2.metadata !== void 0) {
      if (!config2.metadata || typeof config2.metadata !== "object" || Array.isArray(config2.metadata)) throw new Error("vocalstack: metadata maps content type uids ('api::episode.episode') to { fields, tags, externalId }.");
      for (const [uid, m] of Object.entries(config2.metadata)) {
        const problem = mappingProblem(uid, m);
        if (problem) throw new Error(`vocalstack: ${problem}`);
      }
    }
    for (const key of ["apiURL", "dashboardURL"]) {
      if (config2[key]) new URL(config2[key]);
    }
  }
};
const kind = "collectionType";
const collectionName = "vocalstack_transcripts";
const info = { "singularName": "transcript", "pluralName": "transcripts", "displayName": "Transcript", "description": "VocalStack transcripts of Media Library audio files." };
const options = { "draftAndPublish": false };
const pluginOptions = { "content-manager": { "visible": true }, "content-type-builder": { "visible": false } };
const attributes = { "fileName": { "type": "string" }, "file": { "type": "media", "multiple": false, "allowedTypes": ["audios"] }, "fileId": { "type": "integer", "required": true, "unique": true }, "status": { "type": "enumeration", "enum": ["idle", "processing", "done", "failed"], "default": "idle" }, "transcript": { "type": "text" }, "sentences": { "type": "json" }, "language": { "type": "string" }, "error": { "type": "text" }, "recordingId": { "type": "string" }, "transcriptionId": { "type": "string" }, "jobRecordingId": { "type": "string" }, "jobTranscriptionId": { "type": "string" }, "transcribedAt": { "type": "datetime" }, "entryModel": { "type": "string" }, "entryDocumentId": { "type": "string" }, "metadata": { "type": "json" }, "tags": { "type": "json" }, "metadataError": { "type": "text" }, "metadataSent": { "type": "json", "private": true } };
const schema = {
  kind,
  collectionName,
  info,
  options,
  pluginOptions,
  attributes
};
const contentTypes = {
  transcript: { schema }
};
const VERSION = "0.5.0";
const USER_AGENT = `VocalStack-Strapi/${VERSION}`;
const DEFAULT_API_URL = "https://api.vocalstack.com";
const DEFAULT_DASHBOARD_URL = "https://app.vocalstack.com";
const UNAVAILABLE = "VocalStack is unavailable, try again shortly.";
class VocalStackAPIError extends Error {
  constructor(status, code, message) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
let loading;
const sdk = () => loading ??= import("@vocalstack/js-sdk");
const fetchAsPlugin = (input, init) => {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : void 0));
  headers.set("user-agent", USER_AGENT);
  return globalThis.fetch(input, { ...init, headers });
};
async function client(baseURL, apiKey) {
  const { VocalStack } = await sdk();
  return new VocalStack({ apiKey, baseUrl: baseURL, fetch: fetchAsPlugin, maxRetries: 1 });
}
async function toAPIError(err) {
  if (err instanceof VocalStackAPIError) return err;
  const { VocalStackError } = await sdk();
  if (err instanceof VocalStackError) {
    if (err.status === void 0) return new VocalStackAPIError(503, "unavailable", UNAVAILABLE);
    if (err.code === "internal" && err.message === `unexpected error (status ${err.status})`) return new VocalStackAPIError(err.status, "http_error", `VocalStack answered ${err.status}`);
    return new VocalStackAPIError(err.status, err.code, err.message);
  }
  return new VocalStackAPIError(500, "http_error", err instanceof Error ? err.message : String(err));
}
const createSettings = (opts) => ({ summary: true, title: true, summaryTranslations: true, ...opts.spokenLanguage ? { spokenLanguage: opts.spokenLanguage } : {} });
class VocalStackAPI {
  constructor(apiKey, baseURL = DEFAULT_API_URL) {
    this.apiKey = apiKey;
    this.baseURL = baseURL;
  }
  async call(run) {
    try {
      return await run(await (this.sdk ??= client(this.baseURL, this.apiKey)));
    } catch (err) {
      throw await toAPIError(err);
    }
  }
  me() {
    return this.call((sdk2) => sdk2.me.get());
  }
  transcribeURL(url, opts) {
    return this.call(
      (sdk2) => sdk2.transcriptions.create({ metadata: opts.metadata, name: opts.name, settings: createSettings(opts), url }, { idempotencyKey: opts.idempotencyKey })
    );
  }
  transcribeFile(file, fileName, opts) {
    return this.call(
      (sdk2) => sdk2.transcriptions.create({ file, fileName, metadata: opts.metadata, name: opts.name, settings: createSettings(opts) }, { idempotencyKey: opts.idempotencyKey })
    );
  }
  get(transcriptionId) {
    return this.call((sdk2) => sdk2.transcriptions.get(transcriptionId));
  }
  /** Only the metadata keys given change; null clears one. */
  updateMetadata(transcriptionId, metadata) {
    return this.call((sdk2) => sdk2.transcriptions.update(transcriptionId, { metadata }));
  }
  tags() {
    return this.call((sdk2) => sdk2.tags.list());
  }
  createTag(name) {
    return this.call((sdk2) => sdk2.tags.create({ name }));
  }
  /** Put one tag on, or take it off, these transcriptions. */
  tagTranscriptions(tagId, change) {
    return this.call((sdk2) => sdk2.tags.tagTranscriptions(tagId, { add: change.add ?? [], remove: change.remove ?? [] }));
  }
  job(transcriptionId) {
    return this.call((sdk2) => sdk2.transcriptions.job(transcriptionId));
  }
  /** Stop a job before it is done. Its job fails with `stopped`; what was transcribed so far stays in VocalStack. */
  stop(transcriptionId, reason) {
    return this.call((sdk2) => sdk2.transcriptions.stop(transcriptionId, reason));
  }
  transcript(transcriptionId) {
    return this.call((sdk2) => sdk2.transcriptions.transcript(transcriptionId));
  }
}
async function connectToken(baseURL, input) {
  try {
    const token = await (await client(baseURL)).connect.token(input) ?? {};
    return token.access_token ? { token } : { refused: 200 };
  } catch (err) {
    const { VocalStackError } = await sdk();
    if (!(err instanceof VocalStackError) || err.status === void 0) return { refused: "no answer" };
    const oauth = err.status === 400 && ["invalid_grant", "invalid_request", "unsupported_grant_type"].includes(err.code);
    return { refused: oauth ? err.message : err.status };
  }
}
function accountLabel(me) {
  const pick2 = (o, ...keys) => {
    if (!o || typeof o !== "object") return void 0;
    for (const k of keys) {
      const v = o[k];
      if (typeof v === "string" && v) return v;
    }
  };
  return pick2(me.principal, "name", "displayName") ?? pick2(me.organization, "name") ?? pick2(me.user, "email", "name") ?? pick2(me, "email", "name", "displayName");
}
function serverBase(strapi2, origin) {
  const url = strapi2.config.get("server.url") ?? "";
  if (/^https?:\/\//.test(url)) return url;
  return origin ?? strapi2.config.get("server.absoluteUrl");
}
async function resolveFileURL(strapi2, file, options2, origin) {
  const custom = await options2.fileURL?.({ file, strapi: strapi2 });
  const url = custom ?? (await strapi2.plugin("upload").service("file").signFileUrls(file)).url;
  if (!url) return void 0;
  return new URL(url, serverBase(strapi2, origin)).toString();
}
function isPublicURL(url) {
  const { hostname, protocol } = new URL(url);
  if (protocol !== "https:" && protocol !== "http:") return false;
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) return isPublicIPv4(Number(v4[1]), Number(v4[2]));
  if (host.includes(":")) {
    const mapped = host.match(/^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/);
    if (mapped) {
      const high = parseInt(mapped[1], 16);
      return isPublicIPv4(high >> 8, high & 255);
    }
    return !(host === "::" || host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80"));
  }
  return true;
}
const isPublicIPv4 = (a, b) => !(a === 10 || a === 127 || a === 0 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127);
async function fetchFile(strapi2, file, url) {
  if (file.provider === "local" && file.url?.startsWith("/")) {
    const root = path__default.default.resolve(strapi2.dirs.static.public);
    const local = path__default.default.resolve(root, `.${decodeURIComponent(file.url.split("?")[0])}`);
    if (local.startsWith(root + path__default.default.sep)) {
      const bytes = await promises.readFile(local).catch(() => void 0);
      if (bytes) return new Blob([bytes], { type: file.mime ?? "application/octet-stream" });
    }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not read the file (${res.status} from ${url})`);
  return res.blob();
}
function workspaceOf(answer) {
  const w = answer?.workspace;
  if (!w || typeof w !== "object" || typeof w.id !== "string" || !w.id || typeof w.name !== "string" || !w.name.trim()) return void 0;
  return { id: w.id, name: w.name.trim(), personal: w.personal === true, iconUrl: typeof w.iconUrl === "string" && w.iconUrl ? w.iconUrl : null };
}
function iconLink(apiURL, iconUrl) {
  if (!iconUrl) return void 0;
  try {
    const api = new URL(apiURL);
    const url = new URL(iconUrl, api);
    return url.origin === api.origin ? url.toString() : void 0;
  } catch {
    return void 0;
  }
}
function iconVersion(link) {
  const url = new URL(link);
  return `${url.origin}${url.pathname}?v=${url.searchParams.get("v") ?? ""}`;
}
const ICON_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const ICON_MAX_BYTES = 1024 * 1024;
const ICON_CACHE_MAX = 20;
const icons = /* @__PURE__ */ new Map();
async function workspaceIcon(apiURL, iconUrl, load = true, fetcher = fetch) {
  const link = iconLink(apiURL, iconUrl);
  if (!link) return null;
  const version = iconVersion(link);
  const known = icons.get(version);
  if (known || !load) return known ?? null;
  try {
    const res = await fetcher(link, { headers: { accept: "image/*" }, signal: AbortSignal.timeout(8e3) });
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!res.ok || !ICON_TYPES.includes(type)) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (!bytes.length || bytes.length > ICON_MAX_BYTES) return null;
    const data = `data:${type};base64,${bytes.toString("base64")}`;
    if (icons.size >= ICON_CACHE_MAX) icons.delete(icons.keys().next().value);
    icons.set(version, data);
    return data;
  } catch {
    return null;
  }
}
const breaksParagraph = (s, prev) => !prev || s.speaker !== prev.speaker || s.start - prev.end > 2.5;
function paragraphs(sentences) {
  const out = [];
  sentences.forEach((s, i) => {
    if (breaksParagraph(s, sentences[i - 1])) out.push([]);
    out[out.length - 1].push(s);
  });
  return out;
}
function transcriptText(sentences) {
  return paragraphs(sentences).map((p) => p.map((s) => s.text.trim()).join(" ")).join("\n\n");
}
function attachWords(sentences, words) {
  const sorted = [...words].sort((a, b) => a.start - b.start);
  let i = 0;
  return sentences.map((s) => {
    const own = [];
    while (i < sorted.length && sorted[i].start < s.start - 0.05) i++;
    while (i < sorted.length && sorted[i].start < s.end + 0.05) {
      const w = sorted[i++];
      own.push([round(w.start), round(w.end), w.text.trim()]);
    }
    return own.length ? { ...s, words: own } : s;
  });
}
const round = (n) => Math.round(n * 100) / 100;
class RouteError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const FIELDS = [
  "documentId",
  "fileId",
  "fileName",
  "status",
  "transcript",
  "sentences",
  "language",
  "error",
  "transcriptionId",
  "jobTranscriptionId",
  "transcribedAt",
  "entryModel",
  "entryDocumentId",
  "metadata",
  "tags",
  "metadataError"
];
const seen = (tx) => ({ metadata: tx.metadata ?? {}, tags: (tx.tags ?? []).map((t) => t.name) });
const metadataRefusal = (err, metadata) => err instanceof VocalStackAPIError && err.status === 409 ? externalIdTaken(metadata?.externalId) : `VocalStack did not take the metadata: ${err instanceof Error ? err.message : String(err)}`;
const jobOf = (t) => t.jobTranscriptionId ?? (t.status === "processing" ? t.transcriptionId : void 0) ?? void 0;
const LEGACY = { jobRecordingId: null, recordingId: null };
const pick = (entry) => Object.fromEntries(FIELDS.filter((k) => entry?.[k] !== void 0).map((k) => [k, entry?.[k]]));
function toSentences(t) {
  const sentences = t.sentences.filter((s) => !s.suppressed && s.text.trim()).map(({ end, sentenceId, speaker, start, text }) => ({ id: sentenceId, end, speaker, start, text: text.trim() }));
  return attachWords(sentences, (t.segments ?? []).filter((g) => !g.suppressed).flatMap((g) => g.words ?? []));
}
const ELSEWHERE = "This transcription is not in the connected VocalStack workspace: it was made in another workspace, or deleted there. Transcribe the file again to make it in this one.";
const notFound = (err) => err instanceof VocalStackAPIError && err.status === 404;
function routeError(err) {
  if (err instanceof RouteError) return err;
  if (err instanceof VocalStackAPIError) {
    if (err.status === 401) return new RouteError(409, "The VocalStack API key was refused. Reconnect VocalStack.", "not_connected");
    return new RouteError(err.status >= 500 ? 502 : err.status, err.message, err.code);
  }
  return new RouteError(500, err instanceof Error ? err.message : String(err));
}
const transcriber = ({ strapi: strapi2 }) => {
  const settings2 = () => strapi2.plugin(PLUGIN_ID).service("settings");
  const transcripts = () => strapi2.documents(TRANSCRIPT_UID);
  const queue = () => {
    const queues = /* @__PURE__ */ new Map();
    return (key, run) => {
      const next = (queues.get(key) ?? Promise.resolve()).then(run, run);
      const settled = next.catch(() => void 0);
      queues.set(key, settled);
      void settled.then(() => queues.get(key) === settled && queues.delete(key));
      return next;
    };
  };
  const serially = queue();
  const syncing = queue();
  const mappingOf = (model) => model ? settings2().options().metadata?.[model] : void 0;
  const sentOf = async (fileId) => {
    const row = await transcripts().findFirst({ filters: { fileId: { $eq: fileId } } });
    const sent = row?.metadataSent;
    return sent && typeof sent === "object" && typeof sent.transcriptionId === "string" ? sent : void 0;
  };
  const finishing = /* @__PURE__ */ new Map();
  const api = async () => {
    const apiKey = await settings2().apiKey();
    if (!apiKey) throw new RouteError(409, "Connect VocalStack first.", "not_connected");
    return new VocalStackAPI(apiKey, settings2().options().apiURL);
  };
  const self = {
    async file(fileId) {
      const file = await strapi2.db.query(FILE_UID).findOne({ where: { id: fileId } });
      if (!file) throw new RouteError(404, "Not found.");
      return file;
    },
    async get(fileId) {
      return pick(await transcripts().findFirst({ filters: { fileId: { $eq: fileId } } }));
    },
    /** Merge into the file's transcript entry, creating it on first use. */
    save(file, patch) {
      return serially(file.id, async () => {
        const existing = await transcripts().findFirst({ filters: { fileId: { $eq: file.id } } });
        const data = { ...patch, ...patch.status ? LEGACY : {}, fileName: file.name ?? null };
        const saved = existing?.documentId ? await transcripts().update({ data, documentId: String(existing.documentId) }) : await transcripts().create({ data: { ...data, file: file.id, fileId: file.id } });
        return pick(saved);
      });
    },
    /** Start a job for this file on VocalStack. */
    async start(fileOrId, origin, from) {
      const file = typeof fileOrId === "number" ? await self.file(fileOrId) : fileOrId;
      if (!file.mime?.startsWith("audio/")) throw new RouteError(400, "Only audio files can be transcribed.");
      const client2 = await api();
      const current = await self.get(file.id);
      if (current.status === "processing") return { status: "processing", transcript: current };
      const options2 = settings2().options();
      const url = await resolveFileURL(strapi2, file, options2, origin);
      if (!url) throw new RouteError(400, "There is no audio file here.");
      const name = file.name || `file ${file.id}`;
      const ref = from && mappingOf(from.model) ? from : current.entryModel && current.entryDocumentId && mappingOf(current.entryModel) ? { documentId: current.entryDocumentId, model: current.entryModel } : void 0;
      const wanted = ref ? await self.wantedFor(ref, file.id).catch((err) => void strapi2.log.warn(`[vocalstack] reading ${ref.model} ${ref.documentId}: ${err.message}`)) : void 0;
      const sent = await sentOf(file.id);
      if (wanted?.metadata.externalId && sent?.metadata.externalId === wanted.metadata.externalId) {
        await client2.updateMetadata(sent.transcriptionId, { externalId: null }).catch(() => void 0);
      }
      const metadata = wanted ? withoutEmpty(wanted.metadata) : void 0;
      const call = { idempotencyKey: `strapi:file:${file.id}:${node_crypto.randomUUID()}`, metadata, name, spokenLanguage: options2.spokenLanguage };
      try {
        const tx = isPublicURL(url) ? await client2.transcribeURL(url, call) : await client2.transcribeFile(await fetchFile(strapi2, file, url), file.name || decodeURIComponent(new URL(url).pathname.split("/").pop() || "audio"), call);
        if (!tx.job) throw new Error("VocalStack did not start a job for this file.");
        let tagged = { tags: (tx.tags ?? []).map((t) => t.name) };
        if (wanted?.tags.length) tagged = await self.applyTags(client2, tx.id, { add: wanted.tags, remove: [] }, tx.tags ?? []);
        const linked = ref && wanted ? {
          entryDocumentId: ref.documentId,
          entryModel: ref.model,
          metadata: tx.metadata ?? {},
          metadataError: tagged.error ?? null,
          metadataSent: { metadata: wanted.metadata, tags: tagged.error ? [] : wanted.tags, transcriptionId: tx.id },
          tags: tagged.tags
        } : {};
        const transcript = await self.save(file, { error: null, jobTranscriptionId: tx.id, status: "processing", ...linked });
        return { phase: tx.job.state, progress: 0, status: "processing", transcript };
      } catch (err) {
        if (metadata && err instanceof VocalStackAPIError && err.status === 409 && err.code === "conflict") throw new RouteError(409, externalIdTaken(metadata.externalId), "external_id_taken");
        throw routeError(err);
      }
    },
    /** Where the file's transcript stands; while a job runs, asks VocalStack and saves the outcome once it is over. */
    async status(fileId) {
      const current = await self.get(fileId);
      const transcriptionId = jobOf(current);
      if (current.status !== "processing" || !transcriptionId) return { status: current.status ?? "idle", transcript: current };
      const file = await self.file(fileId);
      try {
        return await self.checkJob(await api(), file, current, transcriptionId);
      } catch (err) {
        throw routeError(err);
      }
    },
    /** Stop the job. The transcript goes back to how it was; VocalStack keeps what it transcribed so far. */
    async stop(fileId) {
      const file = await self.file(fileId);
      const client2 = await api();
      const current = await self.get(fileId);
      const { status } = current;
      const transcriptionId = jobOf(current);
      if (status !== "processing" || !transcriptionId) return { status: status ?? "idle", transcript: current };
      try {
        await client2.stop(transcriptionId, "Stopped from Strapi");
        return await self.restore(file, current);
      } catch (err) {
        if (err instanceof VocalStackAPIError && err.status === 409) return self.checkJob(client2, file, current, transcriptionId).catch(() => self.restore(file, current));
        if (notFound(err)) return self.elsewhere(file);
        throw routeError(err);
      }
    },
    /** Where a job stands, saving the outcome once it is over: the whole transcript when done, the reason when it failed. */
    async checkJob(client2, file, current, transcriptionId) {
      try {
        return await self.followJob(client2, file, current, transcriptionId);
      } catch (err) {
        if (notFound(err)) return self.elsewhere(file);
        throw err;
      }
    },
    /**
     * The job is not there for the connected key (the connection moved to another workspace, or
     * the transcription was deleted): stop following it and say so. An earlier transcript stays.
     */
    async elsewhere(file) {
      return { error: ELSEWHERE, status: "failed", transcript: await self.save(file, { error: ELSEWHERE, jobTranscriptionId: null, status: "failed" }) };
    },
    async followJob(client2, file, current, transcriptionId) {
      const job = await client2.job(transcriptionId);
      if (job.state === "stopped" || job.state === "failed" && job.errorCode === "stopped") return self.restore(file, current);
      if (job.state === "failed" || job.state === "cropping") {
        const error = job.state === "cropping" ? "VocalStack is waiting for a crop window; open the transcription in VocalStack." : job.error ?? "The transcription failed.";
        return { error, status: "failed", transcript: await self.save(file, { error, jobTranscriptionId: null, status: "failed" }) };
      }
      if (job.state !== "done") {
        const progress = job.state === "fetching" ? job.progress.phasePct ?? 0 : job.progress.pct;
        const audio = job.state === "transcribing" ? { processedS: job.progress.processedS ?? 0, totalS: job.progress.totalS ?? void 0 } : void 0;
        return { audio, phase: job.progress.phase ?? job.state, progress, status: "processing" };
      }
      let saving = finishing.get(transcriptionId);
      if (!saving) {
        saving = self.saveTranscript(client2, file, transcriptionId);
        finishing.set(transcriptionId, saving);
        void saving.catch(() => void 0).then(() => finishing.delete(transcriptionId));
      }
      return saving;
    },
    /**
     * A stopped job leaves the entry as it was before Transcribe: the earlier transcript, if
     * there was one (a new job only replaces it once done), or none.
     */
    async restore(file, current) {
      const status = current.transcript ? "done" : "idle";
      return { status, stopped: true, transcript: await self.save(file, { error: null, jobTranscriptionId: null, status }) };
    },
    async saveTranscript(client2, file, transcriptionId) {
      const transcript = await client2.transcript(transcriptionId);
      const sentences = toSentences(transcript);
      const now = await client2.get(transcriptionId).then(seen, () => void 0);
      const saved = await self.save(file, {
        ...now,
        error: null,
        jobTranscriptionId: null,
        language: transcript.lang ?? transcript.sentences.find((s) => s.language)?.language ?? null,
        sentences,
        status: "done",
        transcribedAt: (/* @__PURE__ */ new Date()).toISOString(),
        transcript: transcriptText(sentences),
        transcriptionId
      });
      return { progress: 100, status: "done", transcript: saved };
    },
    /** The metadata and tags an entry gives one of its files, from the `metadata` option; undefined when its type is not mapped or it is gone. */
    async wantedFor(ref, fileId) {
      const mapping = mappingOf(ref.model);
      if (!mapping) return void 0;
      const entry = await self.entry(ref);
      if (!entry) return void 0;
      return entryMetadata(entry, mapping, { audioFiles: Math.max(1, audioFileIds(entry).length), fileId });
    },
    /** An entry with every media field and the relations its mapping reads. */
    async entry(ref) {
      const mapping = mappingOf(ref.model);
      if (!mapping) return null;
      const schemas = { attributesOf: (uid) => strapi2.getModel(uid)?.attributes };
      const docs = strapi2.documents(ref.model);
      return docs.findOne({ documentId: ref.documentId, populate: populateFor(schemas, ref.model, mappedPaths(mapping)) });
    },
    /**
     * Tags by name onto a transcription: each found in the workspace however it is cased, or made.
     * Answers the tags it has after, and why not when VocalStack refused.
     */
    async applyTags(client2, transcriptionId, change, current) {
      const names = current.map((t) => t.name);
      const same = (a) => (t) => t.name.toLowerCase() === a.toLowerCase();
      let all;
      try {
        for (const name of change.add) {
          all ??= await client2.tags();
          let tag = all.find(same(name));
          if (!tag) {
            tag = await client2.createTag(name).catch(async (err) => {
              if (!(err instanceof VocalStackAPIError) || err.status !== 409) throw err;
              all = await client2.tags();
              const found = all.find(same(name));
              if (!found) throw err;
              return found;
            });
            all.push(tag);
          }
          await client2.tagTranscriptions(tag.id, { add: [transcriptionId] });
          if (!names.some((n) => same(n)({ name }))) names.push(tag.name);
        }
        for (const name of change.remove) {
          const tag = current.find(same(name));
          if (!tag) continue;
          await client2.tagTranscriptions(tag.id, { remove: [transcriptionId] });
          names.splice(names.findIndex((n) => same(n)({ name })), 1);
        }
        return { tags: names };
      } catch (err) {
        return { error: `VocalStack did not take the tags: ${err instanceof Error ? err.message : String(err)}`, tags: names };
      }
    },
    /**
     * After an entry of a mapped type is saved: its audio files' transcriptions get its metadata
     * and tags again, when they changed since they were last sent. Never throws; a refusal is kept
     * on the transcript (`metadataError`) and tried again at the next save.
     */
    async syncEntry(model, documentId) {
      const mapping = mappingOf(model);
      const apiKey = await settings2().apiKey();
      if (!mapping || !apiKey) return;
      const entry = await self.entry({ documentId, model });
      if (!entry) return;
      const ids = audioFileIds(entry);
      if (!ids.length) return;
      const client2 = new VocalStackAPI(apiKey, settings2().options().apiURL);
      const rows = await transcripts().findMany({ filters: { fileId: { $in: ids } }, limit: ids.length });
      for (const row of rows) {
        const fileId = Number(row.fileId);
        await syncing(fileId, async () => {
          const current = pick(await transcripts().findFirst({ filters: { fileId: { $eq: fileId } } }));
          const target = current.status === "processing" ? jobOf(current) : current.transcriptionId;
          if (!target) return;
          if (current.entryModel && current.entryDocumentId && (current.entryModel !== model || current.entryDocumentId !== documentId)) return;
          const wanted = entryMetadata(entry, mapping, { audioFiles: ids.length, fileId });
          const raw = await sentOf(fileId);
          const before = raw?.transcriptionId === target ? raw : void 0;
          if (before && current.entryModel && !current.metadataError && sameSent(before, wanted)) return;
          const file = await self.file(fileId).catch(() => void 0);
          if (!file) return;
          const link = { entryDocumentId: documentId, entryModel: model };
          try {
            const patch = metadataPatch(before?.metadata, wanted.metadata);
            const tx = Object.keys(patch).length ? await client2.updateMetadata(target, patch) : await client2.get(target);
            const tagged = await self.applyTags(client2, target, tagChanges(before?.tags ?? [], wanted.tags, (tx.tags ?? []).map((t) => t.name)), tx.tags ?? []);
            await self.save(file, {
              ...link,
              metadata: tx.metadata ?? {},
              metadataError: tagged.error ?? null,
              metadataSent: { metadata: wanted.metadata, tags: tagged.error ? before?.tags ?? [] : wanted.tags, transcriptionId: target },
              tags: tagged.tags
            });
          } catch (err) {
            if (notFound(err)) return;
            await self.save(file, { ...link, metadataError: metadataRefusal(err, wanted.metadata) });
            strapi2.log.warn(`[vocalstack] metadata of file ${fileId}: ${err.message}`);
          }
        });
      }
    },
    /** Statuses for several files at once (the Media Library list and the side panel). */
    async many(fileIds) {
      if (!fileIds.length) return {};
      const rows = await transcripts().findMany({ filters: { fileId: { $in: fileIds } }, limit: fileIds.length });
      return Object.fromEntries(rows.map((r) => [Number(r.fileId), pick(r)]));
    },
    /**
     * Follow every running job from the server, so a transcript is saved even when no
     * admin has the file open (autoTranscribe, a closed tab).
     */
    async pollAll() {
      const apiKey = await settings2().apiKey();
      if (!apiKey) return;
      const client2 = new VocalStackAPI(apiKey, settings2().options().apiURL);
      const running = await transcripts().findMany({ filters: { status: { $eq: "processing" } }, limit: 100 });
      for (const row of running) {
        const current = pick(row);
        const transcriptionId = jobOf(current);
        if (!transcriptionId || !current.fileId) continue;
        try {
          const file = await strapi2.db.query(FILE_UID).findOne({ where: { id: current.fileId } });
          if (file) await self.checkJob(client2, file, current, transcriptionId);
        } catch (err) {
          strapi2.log.debug(`[vocalstack] checking file ${current.fileId}: ${err.message}`);
        }
      }
    },
    /** The transcript goes with its file. */
    async forget(fileId) {
      const existing = await transcripts().findFirst({ filters: { fileId: { $eq: fileId } } });
      if (existing?.documentId) await transcripts().delete({ documentId: String(existing.documentId) });
    }
  };
  return self;
};
const base64url = (b) => b.toString("base64url");
const CONNECT_TTL_MS = 10 * 60 * 1e3;
const controller = ({ strapi: strapi2 }) => {
  const settings2 = () => strapi2.plugin(PLUGIN_ID).service("settings");
  const transcriber2 = () => strapi2.plugin(PLUGIN_ID).service("transcriber");
  const callbackURL = (ctx) => `${serverBase(strapi2, ctx.request.origin)}/${PLUGIN_ID}/callback`;
  const fail = (ctx, status, error, code) => {
    ctx.status = status;
    ctx.body = code ? { code, error } : { error };
  };
  const route = (handler) => async (ctx) => {
    if (settings2().options().enabled === false) return fail(ctx, 404, "VocalStack is turned off (enabled: false).");
    try {
      await handler(ctx);
    } catch (err) {
      if (err instanceof RouteError) return fail(ctx, err.status, err.message, err.code);
      strapi2.log.error(`[vocalstack] ${err.stack ?? err}`);
      fail(ctx, 500, err.message ?? String(err));
    }
  };
  const fileId = (ctx) => {
    const id = Number(ctx.params.fileId);
    if (!Number.isInteger(id) || id <= 0) throw new RouteError(400, "fileId is a Media Library file id.");
    return id;
  };
  let configKey;
  const connection = async ({ check = false, icon = check } = {}) => {
    const options2 = settings2().options();
    const common = { enabled: options2.enabled !== false, oneClickConnect: Boolean(options2.oneClickConnect) };
    const stored = options2.apiKey ? void 0 : await settings2().read();
    const apiKey = options2.apiKey || stored?.apiKey;
    if (!apiKey) return { ...common, account: stored?.account ?? void 0, connected: false, source: void 0 };
    let known = stored ?? (configKey?.apiKey === apiKey ? configKey : {});
    if (check && common.enabled) {
      const me = await new VocalStackAPI(apiKey, options2.apiURL).me().catch(() => void 0);
      if (me) {
        const workspace2 = workspaceOf(me) ?? null;
        const seen2 = { account: workspace2?.name ?? known.account ?? (stored ? accountLabel(me) : void 0) ?? null, workspace: workspace2 };
        if (!stored) configKey = { ...seen2, apiKey };
        else if (JSON.stringify([seen2.account, seen2.workspace]) !== JSON.stringify([stored.account ?? null, stored.workspace ?? null])) {
          if ((await settings2().read()).apiKey === apiKey) await settings2().write(seen2);
        }
        known = seen2;
      }
    }
    const workspace = known.workspace ? { ...known.workspace, iconUrl: await workspaceIcon(options2.apiURL, known.workspace.iconUrl, icon) } : void 0;
    return { ...common, account: workspace?.name ?? known.account ?? void 0, connected: true, source: stored ? "admin" : "options", workspace };
  };
  const connectedWorkspaceId = async () => {
    const configured = settings2().options().apiKey;
    const known = configured ? configKey?.apiKey === configured ? configKey : void 0 : await settings2().read();
    const id = known?.apiKey ? known.workspace?.id : void 0;
    return typeof id === "string" && id ? id : void 0;
  };
  return {
    // Answers even when turned off, so the admin can say so.
    async connection(ctx) {
      ctx.body = await connection({ check: ctx.query.check === "1" });
    },
    /** Paste a key (the fallback, and the way to connect until the dashboard ships /connect). */
    saveKey: route(async (ctx) => {
      const apiKey = ctx.request.body?.apiKey?.trim();
      if (!apiKey?.startsWith("vs_key_")) throw new RouteError(400, "A VocalStack API key starts with vs_key_.");
      try {
        const me = await new VocalStackAPI(apiKey, settings2().options().apiURL).me();
        const workspace = workspaceOf(me) ?? null;
        await settings2().write({ account: workspace?.name ?? accountLabel(me) ?? null, apiKey, workspace });
      } catch (err) {
        throw new RouteError(400, err instanceof VocalStackAPIError && err.status === 401 ? "VocalStack refused that key." : String(err.message));
      }
      ctx.body = await connection({ icon: true });
    }),
    deleteKey: route(async (ctx) => {
      await settings2().write({ account: null, apiKey: null, workspace: null });
      ctx.body = await connection();
    }),
    /**
     * One-click connect, as OAuth 2.0 authorization code + PKCE (RFC 7636) whose
     * token is a VocalStack API key:
     *
     * 1. POST /vocalstack/connect   → state + verifier stored here; the admin opens
     *    {dashboard}/connect?response_type=code&redirect_uri=…&state=…&code_challenge=…
     * 2. The person picks a workspace and clicks Authenticate on the dashboard, which
     *    redirects to /vocalstack/callback?code=…&state=…
     * 3. The callback redeems the code server-to-server at {api}/v1/connect/token with
     *    the verifier and stores the key it answers. The key never passes through a browser.
     *
     * Changing the workspace is the same flow again: a key belongs to one workspace, so the
     * new workspace comes with a new key. The key in use is replaced only in step 3, once the
     * new one is in hand; a cancelled or failed connect leaves it as it was.
     */
    connect: route(async (ctx) => {
      const options2 = settings2().options();
      const state = base64url(node_crypto.randomBytes(24));
      const verifier = base64url(node_crypto.randomBytes(48));
      const challenge = base64url(node_crypto.createHash("sha256").update(verifier).digest());
      await settings2().write({
        connectAdmin: ctx.state.user?.id ?? null,
        connectExpiresAt: new Date(Date.now() + CONNECT_TTL_MS).toISOString(),
        connectState: state,
        connectVerifier: verifier
      });
      const site = new URL(serverBase(strapi2, ctx.request.origin));
      const url = new URL("/connect", options2.dashboardURL);
      const params = new URLSearchParams({
        client_name: `${site.host} (Strapi)`,
        code_challenge: challenge,
        code_challenge_method: "S256",
        redirect_uri: callbackURL(ctx),
        response_type: "code",
        scope: "read write",
        state
      });
      const current = await connectedWorkspaceId().catch(() => void 0);
      if (current) params.set("workspace", current);
      url.search = params.toString();
      ctx.body = { url: url.toString() };
    }),
    /**
     * Where the dashboard sends the browser back. Strapi's admin signs requests with a
     * bearer token the redirect cannot carry, so this route is public: the state (random,
     * single-use, ten minutes, stored for the admin who clicked Connect) is what admits it.
     */
    async callback(ctx) {
      const page = (message, ok) => {
        ctx.status = ok ? 200 : 400;
        ctx.type = "text/html; charset=utf-8";
        ctx.set("cache-control", "no-store");
        ctx.set("content-security-policy", "default-src 'none'; img-src https://vocalstack.com; style-src 'unsafe-inline'; script-src 'unsafe-inline'");
        ctx.body = callbackPage(message, ok);
      };
      const options2 = settings2().options();
      if (options2.enabled === false) return page("VocalStack is turned off in this Strapi.", false);
      const query = (k) => typeof ctx.query[k] === "string" ? ctx.query[k] : "";
      const stored = await settings2().read();
      const expected = stored.connectState ?? "";
      const state = query("state");
      const fresh = stored.connectExpiresAt && new Date(stored.connectExpiresAt).getTime() > Date.now();
      const matches = expected.length > 0 && state.length === expected.length && node_crypto.timingSafeEqual(Buffer.from(state), Buffer.from(expected));
      if (!matches || !fresh || !stored.connectVerifier) return page("This connect link has expired. Start again from the admin panel.", false);
      await settings2().write({ connectAdmin: null, connectExpiresAt: null, connectState: null, connectVerifier: null });
      if (query("error")) return page(query("error") === "access_denied" ? "Connection cancelled." : `VocalStack said: ${query("error_description") || query("error")}`, false);
      const redeemed = await connectToken(options2.apiURL, { code: query("code"), codeVerifier: stored.connectVerifier, redirectUri: callbackURL(ctx) });
      if ("refused" in redeemed) return page(`VocalStack did not issue a key: ${redeemed.refused}`, false);
      const { token } = redeemed;
      const me = workspaceOf(token) ? {} : await new VocalStackAPI(token.access_token, options2.apiURL).me().catch(() => ({}));
      const workspace = workspaceOf(token) ?? workspaceOf(me) ?? null;
      const account = workspace?.name ?? token.account?.name ?? accountLabel(me) ?? null;
      await settings2().write({ account, apiKey: token.access_token, workspace });
      page(workspace ? `Connected to the VocalStack workspace ${workspace.name}.` : account ? `Connected to VocalStack as ${account}.` : "Connected to VocalStack.", true);
    },
    transcribe: route(async (ctx) => {
      const body = ctx.request.body ?? {};
      const from = typeof body.model === "string" && typeof body.documentId === "string" && body.model && body.documentId ? { documentId: body.documentId, model: body.model } : void 0;
      const result = await transcriber2().start(fileId(ctx), ctx.request.origin, from);
      ctx.status = result.status === "processing" && result.progress === 0 ? 202 : 200;
      ctx.body = result;
    }),
    status: route(async (ctx) => {
      ctx.body = await transcriber2().status(fileId(ctx));
    }),
    stop: route(async (ctx) => {
      ctx.body = await transcriber2().stop(fileId(ctx));
    }),
    /** Audio in the Media Library, newest first, with each file's transcript. `?ids=1,2` for given files; `?page=` otherwise. */
    files: route(async (ctx) => {
      const pageSize = 20;
      const page = Math.max(1, Number(ctx.query.page) || 1);
      const ids = typeof ctx.query.ids === "string" ? ctx.query.ids.split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0) : void 0;
      const where = ids ? { id: { $in: ids }, mime: { $startsWith: "audio/" } } : { mime: { $startsWith: "audio/" } };
      const query = strapi2.db.query(FILE_UID);
      const [files, total] = await Promise.all([
        query.findMany({ limit: ids ? ids.length : pageSize, offset: ids ? 0 : (page - 1) * pageSize, orderBy: { createdAt: "desc" }, select: ["id", "documentId", "name", "mime", "size", "url", "createdAt"], where }),
        query.count({ where })
      ]);
      const transcripts = await transcriber2().many(files.map((f) => f.id));
      ctx.body = {
        files: files.map((f) => ({ ...f, transcript: transcripts[f.id] ?? null })),
        page,
        pageCount: Math.max(1, Math.ceil(total / pageSize)),
        total
      };
    })
  };
};
const escapeHTML = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function callbackPage(message, ok) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>VocalStack</title>
<style>body{font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#fafafa;color:#131326}@media(prefers-color-scheme:dark){body{background:#131326;color:#eee}}main{text-align:center;padding:0 16px}main img{height:28px;width:auto}p{max-width:28rem;margin:24px auto 0}</style></head>
<body><main><picture><source media="(prefers-color-scheme: dark)" srcset="https://vocalstack.com/assets/logo-dark.svg"><img alt="VocalStack" height="28" src="https://vocalstack.com/assets/logo-light.svg"></picture><p>${escapeHTML(message)}${ok ? "<br><br>You can close this tab." : ""}</p></main>
<script>try{new BroadcastChannel('vocalstack').postMessage(${JSON.stringify({ ok, type: "connect" })})}catch(e){}${ok ? "setTimeout(function(){window.close()},1200)" : ""}<\/script></body></html>`;
}
const controllers = {
  // find / findOne / update for the content API (REST); enable them per role in Users & Permissions.
  transcript: strapi.factories.createCoreController(TRANSCRIPT_UID),
  vocalstack: controller
};
const destroy = () => {
  stopPolling();
};
const SAVES = /* @__PURE__ */ new Set(["create", "update", "publish"]);
const register = ({ strapi: strapi2 }) => {
  strapi2.documents.use(async (context, next) => {
    const result = await next();
    const options2 = strapi2.config.get(`plugin::${PLUGIN_ID}`) ?? {};
    if (options2.enabled === false || !SAVES.has(context.action) || !options2.metadata?.[context.uid]) return result;
    const saved = Array.isArray(result) ? result[0] : result;
    const documentId = saved?.documentId ?? saved?.entries?.[0]?.documentId ?? context.params?.documentId;
    if (documentId) {
      setImmediate(() => {
        const transcriber2 = strapi2.plugin(PLUGIN_ID).service("transcriber");
        transcriber2.syncEntry(context.uid, documentId).catch((err) => strapi2.log.warn(`[vocalstack] metadata of ${context.uid} ${documentId}: ${err.message}`));
      });
    }
    return result;
  });
};
const authenticated = ["admin::isAuthenticatedAdmin"];
const can = (action) => [...authenticated, { name: "admin::hasPermissions", config: { actions: [`plugin::vocalstack.${action}`] } }];
const admin = {
  type: "admin",
  routes: [
    { method: "GET", path: "/connection", handler: "vocalstack.connection", config: { policies: authenticated } },
    { method: "POST", path: "/key", handler: "vocalstack.saveKey", config: { policies: can("settings") } },
    { method: "DELETE", path: "/key", handler: "vocalstack.deleteKey", config: { policies: can("settings") } },
    { method: "POST", path: "/connect", handler: "vocalstack.connect", config: { policies: can("settings") } },
    { method: "GET", path: "/callback", handler: "vocalstack.callback", config: { auth: false } },
    { method: "GET", path: "/files", handler: "vocalstack.files", config: { policies: can("transcribe") } },
    { method: "POST", path: "/transcribe/:fileId", handler: "vocalstack.transcribe", config: { policies: can("transcribe") } },
    { method: "POST", path: "/stop/:fileId", handler: "vocalstack.stop", config: { policies: can("transcribe") } },
    { method: "GET", path: "/status/:fileId", handler: "vocalstack.status", config: { policies: can("transcribe") } }
  ]
};
const contentAPI = {
  type: "content-api",
  routes: [
    { method: "GET", path: "/transcripts", handler: "transcript.find", config: { policies: [] } },
    { method: "GET", path: "/transcripts/:id", handler: "transcript.findOne", config: { policies: [] } },
    { method: "PUT", path: "/transcripts/:id", handler: "transcript.update", config: { policies: [] } }
  ]
};
const routes = {
  admin,
  "content-api": contentAPI
};
const settings = ({ strapi: strapi2 }) => {
  const store = () => strapi2.store({ type: "plugin", name: PLUGIN_ID, key: "settings" });
  return {
    options() {
      const options2 = strapi2.config.get(`plugin::${PLUGIN_ID}`) ?? {};
      return { ...options2, apiURL: options2.apiURL || DEFAULT_API_URL, dashboardURL: options2.dashboardURL || DEFAULT_DASHBOARD_URL };
    },
    async read() {
      return await store().get({}) ?? {};
    },
    async write(patch) {
      await store().set({ value: { ...await this.read(), ...patch } });
    },
    /** The key to call VocalStack with: the plugin option first, then a connected one. */
    async apiKey() {
      return this.options().apiKey || (await this.read()).apiKey || void 0;
    }
  };
};
const services = {
  settings,
  // The core service behind the content API's transcript controller.
  transcript: strapi.factories.createCoreService(TRANSCRIPT_UID),
  transcriber
};
const index = {
  bootstrap,
  config,
  contentTypes,
  controllers,
  destroy,
  register,
  routes,
  services
};
exports.default = index;
