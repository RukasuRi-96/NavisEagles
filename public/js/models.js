// Keeps the viewer in sync with the project's model list and tracks the cloud
// conversion (NWD/NWC -> SVF2) status of each model.
import { api } from './api.js';
import { emit } from './state.js';

const BUSY = new Set(['pending', 'inprogress']);

export class ModelManager {
  constructor(ws) {
    this.ws = ws;
    this.status = new Map(); // urn -> { status, progress, messages, error }
    this.timer = null;
  }

  get host() { return this.ws.host; }

  /** Reconcile viewer contents with ws.project.models. */
  sync() {
    const p = this.ws.project;
    if (!p) return;
    const ids = new Set(p.models.map((m) => m.id));
    for (const id of [...this.host.entries.keys()]) if (!ids.has(id)) this.host.removeModel(id);
    for (const pm of p.models) {
      const entry = this.host.entries.get(pm.id);
      if (entry) {
        const prev = entry.pm;
        entry.pm = pm;
        if (entry.status === 'loaded') {
          const wantVisible = pm.visible !== false;
          if (wantVisible === entry.hidden) this.host.setModelVisible(pm.id, wantVisible);
          if (JSON.stringify(prev.transform || null) !== JSON.stringify(pm.transform || null)) this.host.applyTransform(pm.id, pm.transform);
        }
        continue;
      }
      const s = this.status.get(pm.urn);
      if (s?.status === 'success') this.host.addModel(pm);
      else if (!s || !BUSY.has(s.status)) this.check(pm);
    }
    this.schedule();
    emit('models');
  }

  async check(pm) {
    try {
      const s = await api.modelStatus(pm.urn);
      this.status.set(pm.urn, s);
      if (s.status === 'success' && this.ws.project?.models.some((m) => m.id === pm.id) && !this.host.entries.has(pm.id)) {
        this.host.addModel(pm);
      }
    } catch (err) {
      this.status.set(pm.urn, { status: 'error', error: err.message });
    }
    emit('models');
    this.host.emit('models');
    this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    const p = this.ws.project;
    if (!p) return;
    const pending = p.models.filter((m) => {
      const s = this.status.get(m.urn);
      return !this.host.entries.has(m.id) && (!s || BUSY.has(s.status));
    });
    if (!pending.length) return;
    this.timer = setTimeout(() => pending.forEach((m) => this.check(m)), 6000);
  }

  markConverting(urn) {
    this.status.set(urn, { status: 'pending', progress: '0% complete', messages: [] });
  }

  async retranslate(pm) {
    try {
      await api.translate(pm.urn);
      this.host.removeModel(pm.id);
      this.markConverting(pm.urn);
      this.host.emit('models');
      this.ws.toast(`Converting ${pm.name} again…`);
      this.schedule();
    } catch (err) {
      this.ws.toast(err.message, 'error');
    }
  }

  reload(pm) {
    this.host.removeModel(pm.id);
    this.status.delete(pm.urn);
    this.sync();
  }

  reloadAll() {
    this.host.removeAll();
    this.status.clear();
    this.sync();
  }

  stop() {
    clearTimeout(this.timer);
    this.status.clear();
  }
}
