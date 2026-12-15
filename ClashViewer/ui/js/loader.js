// Loads the part of the whole model that the camera sees (POST /api/scene), quickly at first and
// then in full, and again whenever the camera stops moving.
import { postBuffer } from './api.js';
import { shapeCache, parseStream, shapeKeys } from './stream.js';

const QUICK = 250000;
const FULL = 1600000;

/** Triangles to load once the camera stops, for each detail level a view can offer. */
export const DETAIL = { normal: FULL, high: 4000000, highest: 8000000 };

export class ViewLoader {
  /**
   * viewer: a Viewer3D. channel: a name for this view (a newer request cancels an older one on the
   * same channel). extra(): section planes, box and clash to send with the camera. endpoint: where
   * to ask (the newer file of Compare has its own).
   */
  constructor(viewer, channel, extra, endpoint = '/api/scene') {
    this.viewer = viewer;
    this.budget = () => FULL;   // triangles for the full load; a view with a detail setting replaces this
    this.channel = channel;
    this.extra = extra;
    this.endpoint = endpoint;
    this.cache = shapeCache(endpoint);   // shapes already sent, shared with the other views of the same file
    this.token = 0;
    this.active = false;
    this.onScene = null;
    this.onBusy = null;
    this.onError = null;
    viewer.on('idle', () => { if (this.active) this.load({ quick: false }); });
  }

  start() { this.active = true; return this.load({ quick: true }); }

  stop() { this.active = false; this.token++; this.onBusy?.(false); }

  /** Forget the shapes of this view's file (another file was opened in its place). */
  reset() { this.cache.clear(); }

  async load({ quick }) {
    const token = ++this.token;
    const extra = this.extra();
    if (extra === null) { this.onBusy?.(false); return; }   // nothing to show yet
    const base = { ...this.viewer.cameraRequest(), ...extra, channel: this.channel };
    this.onBusy?.(true);
    try {
      const full = Math.max(QUICK, this.budget() || FULL);
      for (const budget of quick ? [QUICK, full] : [full]) {
        let scene = null;
        // the second try: the answer was for another file, or named a shape another view has let go meanwhile
        for (let attempt = 0; attempt < 2 && !scene; attempt++) {
          const cache = this.cache;
          cache.pending++;
          let buf;
          try { buf = await postBuffer(this.endpoint, { ...base, budget, format: 3, have: cache.haveBits() }); } finally { cache.pending--; }
          // an empty answer: a newer request for this view replaced this one
          if (token !== this.token || !buf.byteLength) return;
          scene = parseStream(buf, cache);
        }
        if (!scene) throw new Error('The 3D view could not be loaded. Move the view a little to try again.');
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
}

/** Short status text for a loaded scene. */
export function sceneStatus(info) {
  if (!info || !info.inView) return '';
  const n = (x) => x.toLocaleString('en');
  return info.shown < info.inView
    ? `Showing the ${n(info.shown)} largest of ${n(info.inView)} objects in view; zoom in for more detail`
    : `${n(info.shown)} objects in view`;
}
