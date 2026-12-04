// File-based project storage. A "project" is the app's equivalent of a
// Navisworks NWF: a list of appended models plus review data (viewpoints,
// comments, tags, redlines, selection/search sets). Writes to one project are
// serialised so several team members can comment at the same time safely.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ID_RE = /^[a-zA-Z0-9-]{1,64}$/;
export const COMMENT_STATUSES = ['new', 'active', 'approved', 'resolved'];

export class NotFoundError extends Error {
  constructor(what = 'Not found') { super(what); this.status = 404; }
}
export class BadRequestError extends Error {
  constructor(msg) { super(msg); this.status = 400; }
}

const str = (v, max = 500) => (v == null ? '' : String(v).slice(0, max));
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Whitelist + clamp incoming data for each collection. */
export const sanitize = {
  models(input, partial = false) {
    const out = {};
    if (!partial || 'urn' in input) {
      if (!input.urn || typeof input.urn !== 'string') throw new BadRequestError('A model needs a urn');
      out.urn = str(input.urn, 400);
    }
    if (!partial || 'name' in input) out.name = str(input.name || input.fileName || 'Model', 200);
    if ('fileName' in input) out.fileName = str(input.fileName, 260);
    if ('objectKey' in input) out.objectKey = str(input.objectKey, 400);
    if ('visible' in input) out.visible = input.visible !== false;
    if ('transform' in input && isObj(input.transform)) {
      const t = input.transform;
      out.transform = { tx: num(t.tx), ty: num(t.ty), tz: num(t.tz), rz: num(t.rz), scale: num(t.scale, 1) || 1 };
    }
    return out;
  },
  viewpoints(input, partial = false) {
    const out = {};
    if (!partial || 'name' in input) out.name = str(input.name || 'Viewpoint', 200);
    for (const k of ['camera', 'visibility', 'selection']) if (k in input) out[k] = isObj(input[k]) ? input[k] : null;
    if ('cutplanes' in input) out.cutplanes = Array.isArray(input.cutplanes) ? input.cutplanes.slice(0, 12) : [];
    if ('markupSvg' in input) out.markupSvg = input.markupSvg ? str(input.markupSvg, 3_000_000) : null;
    if ('tag' in input) out.tag = isObj(input.tag) ? { ...input.tag } : null;
    if ('source' in input) out.source = str(input.source, 40);
    if ('folder' in input) out.folder = str(input.folder, 120);
    return out;
  },
  sets(input, partial = false) {
    const out = {};
    if (!partial || 'name' in input) out.name = str(input.name || 'Set', 200);
    if (!partial || 'type' in input) out.type = input.type === 'search' ? 'search' : 'selection';
    if ('items' in input) out.items = isObj(input.items) ? input.items : {};
    if ('criteria' in input) out.criteria = Array.isArray(input.criteria) ? input.criteria.slice(0, 20) : [];
    if ('matchAny' in input) out.matchAny = Boolean(input.matchAny);
    if ('color' in input) out.color = input.color ? str(input.color, 20) : null;
    return out;
  },
  comment(input, partial = false) {
    const out = {};
    if (!partial || 'body' in input) {
      out.body = str(input.body, 10_000).trim();
      if (!out.body) throw new BadRequestError('Comment text is empty');
    }
    if (!partial || 'author' in input) out.author = str(input.author || 'Anonymous', 120);
    if (!partial || 'status' in input) out.status = COMMENT_STATUSES.includes(input.status) ? input.status : 'new';
    return out;
  },
};

export class ProjectStore {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'projects');
    this.locks = new Map();
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true });
  }

  #check(id) {
    if (!ID_RE.test(String(id))) throw new NotFoundError('Project not found');
  }

  #file(id) { this.#check(id); return path.join(this.dir, `${id}.json`); }

  snapshotPath(id, vpId) {
    this.#check(id);
    this.#check(vpId);
    return path.join(this.dir, id, 'snapshots', `${vpId}.png`);
  }

  async #withLock(id, fn) {
    const prev = this.locks.get(id) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    this.locks.set(id, tail);
    tail.then(() => { if (this.locks.get(id) === tail) this.locks.delete(id); });
    return run;
  }

  async #read(id) {
    try {
      return JSON.parse(await fs.readFile(this.#file(id), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') throw new NotFoundError('Project not found');
      throw err;
    }
  }

  async #write(project) {
    const file = this.#file(project.id);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(project));
    await fs.rename(tmp, file);
  }

  async list() {
    const files = (await fs.readdir(this.dir)).filter((f) => f.endsWith('.json'));
    const out = [];
    for (const f of files) {
      try {
        const p = JSON.parse(await fs.readFile(path.join(this.dir, f), 'utf8'));
        out.push({
          id: p.id, name: p.name, createdBy: p.createdBy, createdAt: p.createdAt, updatedAt: p.updatedAt,
          modelCount: p.models.length, viewpointCount: p.viewpoints.length,
          commentCount: p.viewpoints.reduce((n, v) => n + (v.comments?.length || 0), 0),
          models: p.models.slice(0, 8).map((m) => ({ name: m.name, urn: m.urn })),
        });
      } catch { /* skip unreadable file */ }
    }
    return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  get(id) { return this.#read(id); }

  async create({ name, createdBy, models = [], viewpoints = [], sets = [] }) {
    const now = new Date().toISOString();
    const project = {
      id: randomUUID(),
      name: str(name || 'Untitled project', 200),
      createdBy: str(createdBy || '', 120),
      createdAt: now,
      updatedAt: now,
      rev: 1,
      tagCounter: 0,
      models: [],
      viewpoints: [],
      sets: [],
    };
    for (const m of models) project.models.push({ id: randomUUID(), addedAt: now, visible: true, ...sanitize.models(m) });
    for (const v of viewpoints) {
      const vp = { id: randomUUID(), createdBy: str(v.createdBy || createdBy, 120), createdAt: v.createdAt || now, updatedAt: now, ...sanitize.viewpoints(v), comments: [] };
      for (const c of v.comments || []) {
        try { vp.comments.push({ id: randomUUID(), createdAt: c.createdAt || now, ...sanitize.comment(c) }); } catch { /* skip empty */ }
      }
      if (vp.tag) vp.tag.number = ++project.tagCounter;
      project.viewpoints.push(vp);
    }
    for (const s of sets) project.sets.push({ id: randomUUID(), createdAt: now, ...sanitize.sets(s) });
    await this.#write(project);
    return project;
  }

  /** Apply `mutate(project)` under the project lock and persist. Returns mutate's result. */
  update(id, mutate) {
    return this.#withLock(id, async () => {
      const project = await this.#read(id);
      const result = await mutate(project);
      project.rev = (project.rev || 0) + 1;
      project.updatedAt = new Date().toISOString();
      await this.#write(project);
      return result === undefined ? project : result;
    });
  }

  async remove(id) {
    await this.#withLock(id, async () => {
      await fs.rm(this.#file(id), { force: true });
      await fs.rm(path.join(this.dir, id), { recursive: true, force: true });
    });
  }

  async putSnapshot(id, vpId, buffer) {
    const file = this.snapshotPath(id, vpId);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, buffer);
  }

  async deleteSnapshot(id, vpId) {
    await fs.rm(this.snapshotPath(id, vpId), { force: true });
  }
}
