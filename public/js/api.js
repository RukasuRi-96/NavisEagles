// REST client for the NavisEagles server.

export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

let onUnauthorized = null;
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

async function req(method, url, body, { raw = false, contentType } = {}) {
  const init = { method, headers: {}, credentials: 'same-origin' };
  if (body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    init.body = body;
    init.headers['Content-Type'] = contentType || 'application/octet-stream';
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError('Cannot reach the NavisEagles server. Is it running?', 0);
  }
  if (res.status === 401 && url !== '/api/login') onUnauthorized?.();
  if (raw && res.ok) return res;
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError((data && data.error) || res.statusText || `HTTP ${res.status}`, res.status);
  return data;
}

const P = (pid) => `/api/projects/${encodeURIComponent(pid)}`;

export const api = {
  config: () => req('GET', '/api/config'),
  login: (code) => req('POST', '/api/login', { code }),
  viewerToken: () => req('GET', '/api/auth/viewer-token'),

  listModels: () => req('GET', '/api/models'),
  modelStatus: (urn) => req('GET', `/api/models/${urn}/status`),
  translate: (urn) => req('POST', `/api/models/${urn}/translate`, {}),
  deleteModel: (urn) => req('DELETE', `/api/models/${urn}`),
  thumbnailUrl: (urn) => `/api/models/${urn}/thumbnail`,
  scanNwf: (file) => req('POST', '/api/nwf/scan', file),

  listProjects: () => req('GET', '/api/projects'),
  createProject: (data) => req('POST', '/api/projects', data),
  getProject: (pid) => req('GET', P(pid)),
  projectRev: (pid) => req('GET', `${P(pid)}/rev`),
  updateProject: (pid, data) => req('PATCH', P(pid), data),
  deleteProject: (pid) => req('DELETE', P(pid)),

  addItem: (pid, coll, data) => req('POST', `${P(pid)}/${coll}`, data),
  updateItem: (pid, coll, id, data) => req('PATCH', `${P(pid)}/${coll}/${id}`, data),
  deleteItem: (pid, coll, id) => req('DELETE', `${P(pid)}/${coll}/${id}`),

  addComment: (pid, vid, data) => req('POST', `${P(pid)}/viewpoints/${vid}/comments`, data),
  updateComment: (pid, vid, cid, data) => req('PATCH', `${P(pid)}/viewpoints/${vid}/comments/${cid}`, data),
  deleteComment: (pid, vid, cid) => req('DELETE', `${P(pid)}/viewpoints/${vid}/comments/${cid}`),

  putSnapshot: (pid, vid, blob) => req('PUT', `${P(pid)}/viewpoints/${vid}/snapshot`, blob, { contentType: 'image/png' }),
  snapshotUrl: (pid, vp) => `${P(pid)}/viewpoints/${vp.id}/snapshot?v=${vp.snapshot || 0}`,
  async snapshotBytes(pid, vp) {
    if (!vp.snapshot) return null;
    try {
      const res = await req('GET', api.snapshotUrl(pid, vp), undefined, { raw: true });
      return new Uint8Array(await res.arrayBuffer());
    } catch { return null; }
  },
};

/** Upload one part with XHR so we get byte-level progress. */
function putPart(url, blob, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let msg = `HTTP ${xhr.status}`;
      try { msg = JSON.parse(xhr.responseText).error || msg; } catch { /* ignore */ }
      reject(new ApiError(msg, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('Network error during upload', 0));
    xhr.send(blob);
  });
}

/**
 * Upload a (possibly multi-GB) file in parts, 3 in parallel.
 * Resolves with { urn, objectKey, name, size, translationError }.
 */
export async function uploadFile(file, { projectId, onProgress } = {}) {
  const { uploadId, chunkSize, parts } = await req('POST', '/api/uploads', { fileName: file.name, size: file.size, projectId });
  const loaded = new Map();
  const report = () => onProgress?.([...loaded.values()].reduce((a, b) => a + b, 0) / file.size);
  let next = 1;
  const worker = async () => {
    while (next <= parts) {
      const n = next++;
      const blob = file.slice((n - 1) * chunkSize, Math.min(file.size, n * chunkSize));
      for (let attempt = 0; ; attempt++) {
        try {
          await putPart(`/api/uploads/${uploadId}/parts/${n}`, blob, (b) => { loaded.set(n, b); report(); });
          loaded.set(n, blob.size);
          report();
          break;
        } catch (err) {
          if (attempt >= 3 || err.status === 404 || err.status === 400) throw err;
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, parts) }, worker));
  return req('POST', `/api/uploads/${uploadId}/complete`, {});
}
