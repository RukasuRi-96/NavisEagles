// Loads the part of the whole model that the camera sees (POST /api/scene), quickly at first and
// then in full, and again whenever the camera stops moving.
import { postBuffer } from './api.js';
import { parseScene } from './viewer3d.js';

const QUICK = 250000;
const FULL = 1600000;

export class ViewLoader {
  /**
   * viewer: a Viewer3D. channel: a name for this view (a newer request cancels an older one on the
   * same channel). extra(): section planes, box and clash to send with the camera. endpoint: where
   * to ask (the newer file of Compare has its own).
   */
  constructor(viewer, channel, extra, endpoint = '/api/scene') {
    this.viewer = viewer;
    this.channel = channel;
    this.extra = extra;
    this.endpoint = endpoint;
    this.token = 0;
    this.active = false;
    this.onScene = null;
    this.onBusy = null;
    this.onError = null;
    viewer.on('idle', () => { if (this.active) this.load({ quick: false }); });
  }

  start() { this.active = true; return this.load({ quick: true }); }

  stop() { this.active = false; this.token++; this.onBusy?.(false); }

  async load({ quick }) {
    const token = ++this.token;
    const extra = this.extra();
    if (extra === null) { this.onBusy?.(false); return; }   // nothing to show yet
    const base = { ...this.viewer.cameraRequest(), ...extra, channel: this.channel };
    this.onBusy?.(true);
    try {
      for (const budget of quick ? [QUICK, FULL] : [FULL]) {
        const buf = await postBuffer(this.endpoint, { ...base, budget });
        // an empty answer: a newer request for this view replaced this one
        if (token !== this.token || !buf.byteLength) return;
        const scene = parseScene(buf);
        this.viewer.setScene(scene);
        this.onScene?.(scene, budget === FULL);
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
