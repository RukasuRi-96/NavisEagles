// Thin client for the Autodesk Platform Services (APS) REST APIs used by the app:
//   - Authentication v2 (2-legged / client credentials)
//   - OSS (bucket + direct-to-S3 signed uploads)
//   - Model Derivative (translate NWD/NWC to SVF2 for streaming in the viewer)
import { config } from './config.js';

const BASE = 'https://developer.api.autodesk.com';
const INTERNAL_SCOPES = ['bucket:create', 'bucket:read', 'data:read', 'data:create', 'data:write'];
const VIEWER_SCOPES = ['viewables:read'];

export class ApsError extends Error {
  constructor(message, status, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

async function toError(res, what) {
  let details = '';
  try { details = await res.text(); } catch { /* ignore */ }
  let reason = details;
  try {
    const j = JSON.parse(details);
    reason = j.developerMessage || j.reason || j.errorMessage || j.detail || j.diagnostic || j.title || details;
  } catch { /* not json */ }
  const hint = res.status === 401 || res.status === 403
    ? ' Check APS_CLIENT_ID / APS_CLIENT_SECRET and that the app has the Model Derivative and Data Management APIs enabled.'
    : '';
  return new ApsError(`${what} (HTTP ${res.status})${reason ? `: ${String(reason).slice(0, 300)}` : ''}.${hint}`, res.status, details);
}

// ---------------------------------------------------------------- auth
const tokenCache = new Map();

export async function getToken(scopes = INTERNAL_SCOPES) {
  const key = scopes.join(' ');
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > Date.now() + 120_000) {
    return { access_token: cached.access_token, expires_in: Math.floor((cached.expiresAt - Date.now()) / 1000) };
  }
  const res = await fetch(`${BASE}/authentication/v2/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      Authorization: 'Basic ' + Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64'),
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: key }),
  });
  if (!res.ok) throw await toError(res, 'Autodesk authentication failed');
  const json = await res.json();
  tokenCache.set(key, { access_token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 });
  return { access_token: json.access_token, expires_in: json.expires_in };
}

export const getViewerToken = () => getToken(VIEWER_SCOPES);

async function apsFetch(url, { method = 'GET', headers = {}, json, body } = {}) {
  const { access_token } = await getToken(INTERNAL_SCOPES);
  const h = { Authorization: `Bearer ${access_token}`, ...headers };
  if (json !== undefined) {
    h['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  return fetch(url.startsWith('http') ? url : BASE + url, { method, headers: h, body });
}

// ---------------------------------------------------------------- urn helpers
export const urnify = (objectId) => Buffer.from(objectId).toString('base64url');

export function deurnify(urn) {
  const objectId = Buffer.from(String(urn), 'base64url').toString('utf8');
  const prefix = `urn:adsk.objects:os.object:${config.bucket}/`;
  if (!objectId.startsWith(prefix)) throw new ApsError('This model does not belong to the configured bucket', 400);
  return { objectId, objectKey: objectId.slice(prefix.length) };
}

const md = () => (config.region === 'EMEA' ? '/modelderivative/v2/regions/eu' : '/modelderivative/v2');
const objPath = (key) => `/oss/v2/buckets/${encodeURIComponent(config.bucket)}/objects/${encodeURIComponent(key)}`;

// ---------------------------------------------------------------- bucket
let bucketReady = null;

export function ensureBucket() {
  if (!bucketReady) {
    bucketReady = (async () => {
      const res = await apsFetch(`/oss/v2/buckets/${encodeURIComponent(config.bucket)}/details`);
      if (res.ok) return;
      if (res.status === 403) {
        throw new ApsError(`The bucket "${config.bucket}" exists but belongs to another APS app. Set a different APS_BUCKET in .env.`, 403);
      }
      if (res.status !== 404) throw await toError(res, 'Could not read the storage bucket');
      const created = await apsFetch('/oss/v2/buckets', {
        method: 'POST',
        headers: { 'x-ads-region': config.region },
        json: { bucketKey: config.bucket, policyKey: 'persistent' },
      });
      if (!created.ok && created.status !== 409) throw await toError(created, 'Could not create the storage bucket');
    })().catch((err) => {
      bucketReady = null;
      throw err;
    });
  }
  return bucketReady;
}

export async function listObjects() {
  await ensureBucket();
  const items = [];
  let url = `/oss/v2/buckets/${encodeURIComponent(config.bucket)}/objects?limit=100`;
  while (url) {
    const res = await apsFetch(url);
    if (!res.ok) throw await toError(res, 'Could not list models');
    const json = await res.json();
    items.push(...(json.items || []));
    url = json.next || null;
  }
  return items.map((o) => ({ objectKey: o.objectKey, objectId: o.objectId, size: o.size, urn: urnify(o.objectId) }));
}

export async function deleteObject(objectKey) {
  const res = await apsFetch(objPath(objectKey), { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw await toError(res, 'Could not delete the file');
}

// ---------------------------------------------------------------- uploads
/** Get signed S3 URLs for `count` parts starting at `firstPart` (max 25 per call). */
export async function getUploadUrls(objectKey, firstPart, count, uploadKey) {
  const q = new URLSearchParams({ parts: String(count), firstPart: String(firstPart), minutesExpiration: '60' });
  if (uploadKey) q.set('uploadKey', uploadKey);
  const res = await apsFetch(`${objPath(objectKey)}/signeds3upload?${q}`);
  if (!res.ok) throw await toError(res, 'Could not prepare the upload');
  const json = await res.json();
  return { uploadKey: json.uploadKey, urls: json.urls || [] };
}

export async function completeUpload(objectKey, uploadKey) {
  const res = await apsFetch(`${objPath(objectKey)}/signeds3upload`, {
    method: 'POST',
    headers: { 'x-ads-meta-Content-Type': 'application/octet-stream' },
    json: { uploadKey },
  });
  if (!res.ok) throw await toError(res, 'Could not finish the upload');
  return res.json();
}

/** PUT one part to its signed S3 URL. */
export async function putPart(url, buffer) {
  const res = await fetch(url, { method: 'PUT', body: buffer });
  if (!res.ok) throw await toError(res, 'Upload of a file part failed');
}

// ---------------------------------------------------------------- model derivative
export async function translate(urn) {
  const res = await apsFetch(`${md()}/designdata/job`, {
    method: 'POST',
    headers: { 'x-ads-force': 'true' },
    json: {
      input: { urn },
      output: { formats: [{ type: 'svf2', views: ['2d', '3d'] }] },
    },
  });
  if (!res.ok) throw await toError(res, 'Could not start the model conversion');
  return res.json();
}

export async function getManifest(urn) {
  const res = await apsFetch(`${md()}/designdata/${encodeURIComponent(urn)}/manifest`);
  if (res.status === 404) return { status: 'none', progress: '', messages: [] };
  if (!res.ok) throw await toError(res, 'Could not read the conversion status');
  const manifest = await res.json();
  const messages = [];
  const seen = new Set();
  const walk = (node) => {
    for (const m of node.messages || []) {
      const text = Array.isArray(m.message) ? m.message.join(' ') : String(m.message || m.code || '');
      const key = `${m.type}|${text}`;
      if (!seen.has(key) && (m.type === 'error' || m.type === 'warning')) {
        seen.add(key);
        messages.push({ type: m.type, code: m.code, message: text.slice(0, 400) });
      }
    }
    for (const child of node.derivatives || node.children || []) walk(child);
  };
  walk(manifest);
  return {
    status: manifest.status, // pending | inprogress | success | failed | timeout
    progress: manifest.progress,
    messages: messages.slice(0, 15),
  };
}

export async function deleteManifest(urn) {
  const res = await apsFetch(`${md()}/designdata/${encodeURIComponent(urn)}/manifest`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw await toError(res, 'Could not delete the converted model');
}

export async function getThumbnail(urn) {
  const res = await apsFetch(`${md()}/designdata/${encodeURIComponent(urn)}/thumbnail?width=400&height=400`);
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}
