import express from 'express';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { config, isConfigured, viewerEnv } from './config.js';
import * as aps from './aps.js';
import { scanNwf } from './nwf.js';
import { sanitize, NotFoundError, BadRequestError } from './store.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const jsonBody = express.json({ limit: '12mb' });

function requireAps(req, res, next) {
  if (!isConfigured()) {
    return res.status(503).json({ error: 'Autodesk Platform Services is not configured. Add APS_CLIENT_ID and APS_CLIENT_SECRET to the .env file and restart the app.' });
  }
  next();
}

function safeFileName(name) {
  return String(name || 'model').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 200);
}

export function createApi(store) {
  const r = express.Router();

  // ------------------------------------------------------------ config & auth
  r.get('/config', (req, res) => {
    res.json({
      configured: isConfigured(),
      region: config.region,
      bucket: isConfigured() ? config.bucket : null,
      viewer: viewerEnv(),
      chunkSize: config.chunkSize,
      modelExtensions: config.modelExtensions,
      accessRequired: Boolean(config.accessCode),
      authenticated: req.authenticated,
    });
  });

  r.get('/auth/viewer-token', requireAps, wrap(async (req, res) => {
    res.json(await aps.getViewerToken());
  }));

  // ------------------------------------------------------------ models (APS objects)
  r.get('/models', requireAps, wrap(async (req, res) => {
    const objects = await aps.listObjects();
    res.json(objects.map((o) => ({
      ...o,
      name: o.objectKey.includes('__') ? o.objectKey.slice(o.objectKey.indexOf('__') + 2) : o.objectKey,
    })));
  }));

  r.get('/models/:urn/status', requireAps, wrap(async (req, res) => {
    res.json(await aps.getManifest(req.params.urn));
  }));

  r.get('/models/:urn/thumbnail', requireAps, wrap(async (req, res) => {
    const png = await aps.getThumbnail(req.params.urn);
    if (!png) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=600').type('png').send(png);
  }));

  r.post('/models/:urn/translate', requireAps, wrap(async (req, res) => {
    aps.deurnify(req.params.urn);
    await aps.translate(req.params.urn);
    res.json({ ok: true });
  }));

  r.delete('/models/:urn', requireAps, wrap(async (req, res) => {
    const { objectKey } = aps.deurnify(req.params.urn);
    await aps.deleteManifest(req.params.urn).catch(() => {});
    await aps.deleteObject(objectKey);
    res.json({ ok: true });
  }));

  // ------------------------------------------------------------ chunked uploads
  // Browser -> this server (in parts) -> Autodesk S3 storage. Files of many GB are
  // supported without being held in memory or written to local disk.
  const uploads = new Map();
  setInterval(() => {
    const cutoff = Date.now() - 24 * 3600_000;
    for (const [id, u] of uploads) if (u.createdAt < cutoff) uploads.delete(id);
  }, 3600_000).unref();

  r.post('/uploads', requireAps, jsonBody, wrap(async (req, res) => {
    const { fileName, size, projectId } = req.body || {};
    const ext = String(fileName || '').split('.').pop().toLowerCase();
    if (!fileName || !config.modelExtensions.includes(ext)) {
      throw new BadRequestError(`Unsupported file type ".${ext}". Supported: ${config.modelExtensions.join(', ')}`);
    }
    if (!Number.isFinite(size) || size <= 0) throw new BadRequestError('The file is empty');
    const parts = Math.ceil(size / config.chunkSize);
    if (parts > 10_000) throw new BadRequestError('File is too large');
    await aps.ensureBucket();
    const prefix = projectId ? String(projectId).replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64) : 'library';
    const objectKey = `${prefix}__${safeFileName(fileName)}`;
    const first = await aps.getUploadUrls(objectKey, 1, Math.min(parts, 25));
    const id = randomUUID();
    const urls = new Map();
    first.urls.forEach((u, i) => urls.set(i + 1, { url: u, at: Date.now() }));
    uploads.set(id, { objectKey, fileName, size, parts, uploadKey: first.uploadKey, urls, done: new Set(), createdAt: Date.now() });
    res.json({ uploadId: id, chunkSize: config.chunkSize, parts, objectKey });
  }));

  async function partUrl(u, n, refresh = false) {
    const cached = u.urls.get(n);
    if (!refresh && cached && Date.now() - cached.at < 50 * 60_000) return cached.url;
    const count = Math.min(25, u.parts - n + 1);
    const { urls } = await aps.getUploadUrls(u.objectKey, n, count, u.uploadKey);
    urls.forEach((url, i) => u.urls.set(n + i, { url, at: Date.now() }));
    return u.urls.get(n).url;
  }

  r.put('/uploads/:id/parts/:n', requireAps,
    express.raw({ type: () => true, limit: config.chunkSize + 1024 * 1024 }),
    wrap(async (req, res) => {
      const u = uploads.get(req.params.id);
      if (!u) throw new NotFoundError('Upload session expired - please upload the file again');
      const n = Number(req.params.n);
      if (!Number.isInteger(n) || n < 1 || n > u.parts) throw new BadRequestError('Invalid part number');
      const body = req.body;
      const expected = n < u.parts ? config.chunkSize : u.size - config.chunkSize * (u.parts - 1);
      if (!Buffer.isBuffer(body) || body.length !== expected) {
        throw new BadRequestError(`Part ${n} has ${body?.length ?? 0} bytes, expected ${expected}`);
      }
      let lastErr;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          await aps.putPart(await partUrl(u, n, attempt > 0), body);
          u.done.add(n);
          return res.json({ ok: true, done: u.done.size, parts: u.parts });
        } catch (err) {
          lastErr = err;
          await new Promise((ok) => setTimeout(ok, 500 * 2 ** attempt));
        }
      }
      throw lastErr;
    }));

  r.post('/uploads/:id/complete', requireAps, wrap(async (req, res) => {
    const u = uploads.get(req.params.id);
    if (!u) throw new NotFoundError('Upload session expired - please upload the file again');
    if (u.done.size !== u.parts) throw new BadRequestError(`Only ${u.done.size} of ${u.parts} parts were received`);
    const obj = await aps.completeUpload(u.objectKey, u.uploadKey);
    uploads.delete(req.params.id);
    const urn = aps.urnify(obj.objectId);
    let translationError = null;
    try {
      await aps.translate(urn);
    } catch (err) {
      translationError = err.message;
    }
    res.json({ urn, objectKey: u.objectKey, name: u.fileName, size: u.size, translationError });
  }));

  // ------------------------------------------------------------ NWF
  r.post('/nwf/scan', express.raw({ type: () => true, limit: '400mb' }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new BadRequestError('Empty file');
    res.json({ references: scanNwf(req.body) });
  });

  // ------------------------------------------------------------ projects
  r.get('/projects', wrap(async (req, res) => res.json(await store.list())));

  r.post('/projects', jsonBody, wrap(async (req, res) => {
    res.status(201).json(await store.create(req.body || {}));
  }));

  r.get('/projects/:pid', wrap(async (req, res) => res.json(await store.get(req.params.pid))));

  r.get('/projects/:pid/rev', wrap(async (req, res) => {
    const p = await store.get(req.params.pid);
    res.json({ rev: p.rev, updatedAt: p.updatedAt });
  }));

  r.patch('/projects/:pid', jsonBody, wrap(async (req, res) => {
    res.json(await store.update(req.params.pid, (p) => {
      if (req.body?.name) p.name = String(req.body.name).slice(0, 200);
    }));
  }));

  r.delete('/projects/:pid', wrap(async (req, res) => {
    await store.remove(req.params.pid);
    res.json({ ok: true });
  }));

  // Generic sub-collections: models, viewpoints, sets
  for (const coll of ['models', 'viewpoints', 'sets']) {
    r.post(`/projects/:pid/${coll}`, jsonBody, wrap(async (req, res) => {
      const item = await store.update(req.params.pid, (p) => {
        const now = new Date().toISOString();
        const base = { id: randomUUID(), createdAt: now, updatedAt: now };
        let it;
        if (coll === 'models') {
          it = { ...base, addedAt: now, visible: true, ...sanitize.models(req.body || {}) };
          if (p.models.some((m) => m.urn === it.urn)) throw new BadRequestError('This model is already in the project');
        } else if (coll === 'viewpoints') {
          it = { ...base, createdBy: String(req.body?.createdBy || '').slice(0, 120), ...sanitize.viewpoints(req.body || {}), comments: [] };
          for (const c of req.body?.comments || []) {
            try { it.comments.push({ id: randomUUID(), createdAt: c.createdAt || now, ...sanitize.comment(c) }); } catch { /* skip */ }
          }
          if (it.tag) it.tag.number = ++p.tagCounter;
        } else {
          it = { ...base, ...sanitize.sets(req.body || {}) };
        }
        p[coll].push(it);
        return it;
      });
      res.status(201).json(item);
    }));

    r.patch(`/projects/:pid/${coll}/:iid`, jsonBody, wrap(async (req, res) => {
      const item = await store.update(req.params.pid, (p) => {
        const it = p[coll].find((x) => x.id === req.params.iid);
        if (!it) throw new NotFoundError();
        const patch = sanitize[coll](req.body || {}, true);
        if (coll === 'viewpoints' && 'tag' in patch && patch.tag) patch.tag.number = it.tag?.number ?? ++p.tagCounter;
        Object.assign(it, patch, { updatedAt: new Date().toISOString() });
        return it;
      });
      res.json(item);
    }));

    r.delete(`/projects/:pid/${coll}/:iid`, wrap(async (req, res) => {
      await store.update(req.params.pid, (p) => {
        const before = p[coll].length;
        p[coll] = p[coll].filter((x) => x.id !== req.params.iid);
        if (p[coll].length === before) throw new NotFoundError();
      });
      if (coll === 'viewpoints') await store.deleteSnapshot(req.params.pid, req.params.iid).catch(() => {});
      res.json({ ok: true });
    }));
  }

  // ------------------------------------------------------------ comments
  const findVp = (p, vid) => {
    const vp = p.viewpoints.find((v) => v.id === vid);
    if (!vp) throw new NotFoundError('Viewpoint not found');
    return vp;
  };

  r.post('/projects/:pid/viewpoints/:vid/comments', jsonBody, wrap(async (req, res) => {
    const c = await store.update(req.params.pid, (p) => {
      const vp = findVp(p, req.params.vid);
      const comment = { id: randomUUID(), createdAt: new Date().toISOString(), ...sanitize.comment(req.body || {}) };
      vp.comments.push(comment);
      vp.updatedAt = comment.createdAt;
      return comment;
    });
    res.status(201).json(c);
  }));

  r.patch('/projects/:pid/viewpoints/:vid/comments/:cid', jsonBody, wrap(async (req, res) => {
    const c = await store.update(req.params.pid, (p) => {
      const vp = findVp(p, req.params.vid);
      const comment = vp.comments.find((x) => x.id === req.params.cid);
      if (!comment) throw new NotFoundError('Comment not found');
      Object.assign(comment, sanitize.comment(req.body || {}, true), { editedAt: new Date().toISOString() });
      vp.updatedAt = comment.editedAt;
      return comment;
    });
    res.json(c);
  }));

  r.delete('/projects/:pid/viewpoints/:vid/comments/:cid', wrap(async (req, res) => {
    await store.update(req.params.pid, (p) => {
      const vp = findVp(p, req.params.vid);
      vp.comments = vp.comments.filter((x) => x.id !== req.params.cid);
    });
    res.json({ ok: true });
  }));

  // ------------------------------------------------------------ snapshots
  r.put('/projects/:pid/viewpoints/:vid/snapshot', express.raw({ type: () => true, limit: '15mb' }), wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length < 8) throw new BadRequestError('Empty image');
    const isPng = req.body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!isPng) throw new BadRequestError('Snapshot must be a PNG image');
    await store.update(req.params.pid, (p) => { findVp(p, req.params.vid).snapshot = Date.now(); });
    await store.putSnapshot(req.params.pid, req.params.vid, req.body);
    res.json({ ok: true });
  }));

  r.get('/projects/:pid/viewpoints/:vid/snapshot', (req, res, next) => {
    let file;
    try { file = store.snapshotPath(req.params.pid, req.params.vid); } catch (err) { return next(err); }
    if (!fs.existsSync(file)) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=60').type('png');
    fs.createReadStream(file).pipe(res);
  });

  return r;
}
