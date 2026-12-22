// Loads the part of the whole model that the camera sees (POST /api/scene), quickly at first and
// then in full, and again whenever the camera stops moving.
import { postBuffer } from './api.js';
import { shapeCache, parseStream, shapeKeys } from './stream.js';

const QUICK = 250000;
const FULL = 1600000;

/** Triangles to load once the camera stops, for each detail level (all: every object in view, a page at a time). */
export const DETAIL = { normal: FULL, high: 4000000, highest: 8000000, all: Infinity };

/** Triangles per page for Detail: All objects: a quick first page, then larger ones. */
const PAGES = [QUICK, 1000000, 3000000, 6000000];

/**
 * Most triangles a view keeps with Detail: All objects (a shape shared by many objects counts once). About
 * 30 bytes each between the program and the graphics card: some 1.3 GB at the higher figure.
 */
export const ALL_LIMIT = navigator.deviceMemory && navigator.deviceMemory <= 4 ? 20e6 : 45e6;

/** The detail level all 3D views use (one setting for all of them, kept between runs). */
export function detailLevel() {
  const v = localStorage.getItem('detail') ?? localStorage.getItem('reviewDetail');
  return v in DETAIL ? v : 'high';
}

export function setDetailLevel(level) {
  if (!(level in DETAIL) || level === detailLevel()) return;
  localStorage.setItem('detail', level);
  for (const s of document.querySelectorAll('select[data-detail]')) s.value = level;
  window.dispatchEvent(new Event('detailchange'));
}

/** A Detail drop-down that shows and sets the shared level. */
export function bindDetailSelect(select) {
  select.dataset.detail = '';
  select.value = detailLevel();
  select.addEventListener('change', () => setDetailLevel(select.value));
}

export class ViewLoader {
  /**
   * viewer: a Viewer3D. channel: a name for this view (a newer request cancels an older one on the
   * same channel). extra(): section planes, box and clash to send with the camera. endpoint: where
   * to ask (the newer file of Compare has its own).
   */
  constructor(viewer, channel, extra, endpoint = '/api/scene') {
    this.viewer = viewer;
    this.budget = () => DETAIL[detailLevel()];   // triangles for the full load (Infinity: every object in view)
    this.channel = channel;
    this.extra = extra;
    this.endpoint = endpoint;
    this.cache = shapeCache(endpoint);   // shapes already sent, shared with the other views of the same file
    this.token = 0;
    this.active = false;
    this.onScene = null;
    this.onBusy = null;
    this.onError = null;
    this.allKey = null;   // with All objects: what the pages drawn were asked for, apart from the camera
    this.selKey = null;
    viewer.on('idle', () => { if (this.active) this.load({ quick: false }); });
    window.addEventListener('detailchange', () => { if (this.active) this.load({ quick: true }); });
    viewer.on('lost', () => {
      if (detailLevel() !== 'all') return;
      setDetailLevel('highest');
      this.onError?.(new Error('The graphics card ran out of memory for All objects, so Detail is back to Highest. A section box keeps All objects to a part of the model.'));
    });
  }

  start() { this.active = true; return this.load({ quick: true }); }

  stop() {
    this.active = false;
    this.token++;
    this.loading = false;
    this.again = false;
    this.onBusy?.(false);
    // a view that shows every object holds a lot: a view that is not shown lets it go (it loads again when shown)
    if (this.viewer.pages) { this.viewer.clearModel(); this.viewer.render(); this.allKey = null; }
  }

  /** Forget the shapes of this view's file (another file was opened in its place). */
  reset() { this.cache.clear(); this.allKey = null; }

  /**
   * Ask for one answer. Returns the scene; undefined when a newer request replaced this one; throws when the
   * view could not be loaded.
   */
  async fetchScene(body, token) {
    // the second try: the answer was for another file, or named a shape another view has let go meanwhile
    for (let attempt = 0; attempt < 2; attempt++) {
      const cache = this.cache;
      cache.pending++;
      let buf;
      try { buf = await postBuffer(this.endpoint, { ...body, format: 3, have: cache.haveBits() }); } finally { cache.pending--; }
      // an empty answer: a newer request for this view replaced this one
      if (token !== this.token || !buf.byteLength) return undefined;
      const scene = parseStream(buf, cache);
      if (scene) return scene;
    }
    throw new Error('The 3D view could not be loaded. Move the view a little to try again.');
  }

  /**
   * The section is being dragged (a face of the box, a plane): with All objects, load what it uncovers as it
   * moves, one request at a time (each page asks with the section as it is by then).
   */
  sectionMoved() {
    if (!this.active || Number.isFinite(this.budget())) return;
    if (this.loading) { this.again = true; return; }
    this.load({ quick: false });
  }

  async load({ quick }) {
    if (!Number.isFinite(this.budget())) return this.loadAll();
    this.allKey = null;
    const token = ++this.token;
    const extra = this.extra();
    if (extra === null) { this.onBusy?.(false); return; }   // nothing to show yet
    const base = { ...this.viewer.cameraRequest(), ...extra, channel: this.channel };
    this.onBusy?.(true);
    try {
      const full = Math.max(QUICK, this.budget() || FULL);
      for (const budget of quick ? [QUICK, full] : [full]) {
        const scene = await this.fetchScene({ ...base, budget }, token);
        if (!scene) return;
        this.viewer.setStream(scene, this.cache);
        this.cache.use(this.viewer, shapeKeys(scene));
        this.onScene?.(scene, budget === full);
        // done when everything in view fitted in the first pass
        if (scene.info.triangles < budget * 0.9) break;
      }
    } catch (e) {
      if (token === this.token) this.onError?.(e);
    } finally {
      if (token === this.token) this.onBusy?.(false);
    }
  }

  /**
   * Detail: All objects. The view keeps what it has drawn; each load adds, a page at a time, the objects in view
   * it does not draw yet. A change to what is shown (hidden, see-through, clash) starts again; a change of
   * selection only redraws the selection over the model. A change of section does not: what is drawn is cut in
   * the view, so a box made bigger only adds what it now holds, and each page asks with the section as it is then.
   */
  async loadAll() {
    const token = ++this.token;
    const first = this.extra();
    if (first === null) { this.onBusy?.(false); return; }
    const v = this.viewer;
    const keyOf = (extra) => { const { selectNodes, planes, boxMin, boxMax, ...rest } = extra; return JSON.stringify(rest); };
    const key = keyOf(first);
    // start again for a new set of objects, or once the view holds as much as it may
    if (!v.pages || key !== this.allKey || v.pages.stored >= ALL_LIMIT) {
      v.startPages();
      this.allKey = key;
      this.selKey = null;
    }
    this.loading = true;
    this.onBusy?.(true);
    try {
      // the selection, drawn over the model in the selection colour
      const selectNodes = first.selectNodes;
      const selKey = JSON.stringify(selectNodes || []);
      if (selKey !== this.selKey) {
        if (selectNodes?.length) {
          const { selectNodes: _, ...rest } = first;
          const scene = await this.fetchScene({ ...v.cameraRequest(), ...rest, channel: this.channel, all: true, selectNodes, selectedOnly: true, budget: DETAIL.highest }, token);
          if (!scene) return;
          v.setOverlay(scene, this.cache);
        } else v.clearOverlay();
        this.selKey = selKey;
      }
      for (let page = 0; ; page++) {
        // the section as it is now (it may be being dragged); anything else changed: a newer load starts again
        const extra = this.extra();
        if (extra === null || keyOf(extra) !== this.allKey) return;
        const { selectNodes: _, ...rest } = extra;
        const budget = PAGES[Math.min(page, PAGES.length - 1)];
        const scene = await this.fetchScene({ ...v.cameraRequest(), ...rest, channel: this.channel, all: true, budget, skip: v.pages.skipBits() }, token);
        if (!scene) return;
        if (scene.objects.n) v.addPage(scene, this.cache);
        // the view keeps copies of what it draws: the cache may let these shapes go
        this.cache.use(v, new Set());
        const full = scene.info.triangles >= budget * 0.9 && scene.objects.n > 0;
        const limited = full && v.pages.stored >= ALL_LIMIT;
        const all = { inView: scene.info.inView, drawn: scene.info.drawn + scene.info.shown, done: !full || limited, limited };
        this.onScene?.({ ...scene, info: { ...scene.info, all }, objects: { ...scene.objects, role: Uint8Array.from(v.pages.roles) } }, all.done);
        if (all.done) break;
      }
    } catch (e) {
      if (token === this.token) this.onError?.(e);
    } finally {
      if (token === this.token) {
        this.loading = false;
        this.onBusy?.(false);
        // the section moved on while this was loading: what it uncovered since
        if (this.again && this.active) { this.again = false; this.loadAll(); }
      }
    }
  }
}

/** Short status text for a loaded scene. */
export function sceneStatus(info) {
  if (!info || !info.inView) return '';
  const n = (x) => x.toLocaleString('en');
  const a = info.all;
  if (a) {
    if (a.limited) return `Showing ${n(a.drawn)} of ${n(a.inView)} objects in view: All objects has used the memory set aside for it. A section box or a closer view shows the rest`;
    if (!a.done) return `Loading all objects in view: ${n(a.drawn)} of ${n(a.inView)}…`;
    return `All ${n(a.inView)} objects in view`;
  }
  if (info.near && info.shown < info.inView) return `Showing the ${n(info.shown)} nearest of ${n(info.inView)} objects around the clash`;
  return info.shown < info.inView
    ? `Showing the ${n(info.shown)} largest of ${n(info.inView)} objects in view; zoom in for more detail`
    : `${n(info.shown)} objects in view`;
}

/**
 * Put the status of a scene in a view's status line, with a "Show all" link when objects were left out.
 * prefix: text before it.
 */
export function showSceneStatus(el, info, prefix = '') {
  el.textContent = prefix + sceneStatus(info);
  if (info && !info.all && info.inView && info.shown < info.inView && detailLevel() !== 'all') {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'status-link';
    b.textContent = 'Show all';
    b.title = 'Load every object in view, however small (Detail: All objects). It takes longer and needs more memory.';
    b.addEventListener('click', () => setDetailLevel('all'));
    el.append(' · ', b);
  }
}
