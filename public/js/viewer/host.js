// Wraps the Autodesk Viewer (v7) and adds federation (several models in one
// scene sharing one coordinate system), plus the helpers the UI needs.
//
// Coordinate conventions used across the app:
//  * "viewer" coordinates: what the viewer renders (metres, minus globalOffset)
//  * "world"  coordinates: viewer + globalOffset = real model coordinates in metres.
//    Everything we store (cameras, tags, section planes) is in world coordinates,
//    so saved viewpoints are independent of which model happened to load first.

const AV = () => window.Autodesk.Viewing;

export class ViewerHost {
  constructor(container) {
    this.container = container;
    this.viewer = null;
    /** projectModelId -> { pm, model, doc, status, error, hidden, basePlacement, views } */
    this.entries = new Map();
    this.globalOffset = null;
    this._firstLoad = null;
    this._handlers = {};
  }

  on(type, fn) { (this._handlers[type] ||= []).push(fn); }
  emit(type, data) { (this._handlers[type] || []).forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } }); }

  async init({ env, api, getToken }) {
    if (!window.Autodesk?.Viewing) throw new Error('The Autodesk Viewer library could not be downloaded. Check your internet connection.');
    // The Initializer waits for a token before calling back, so fetch the first
    // one ourselves: a credential problem then surfaces as an error, not a hang.
    let first = await getToken();
    await new Promise((resolve) => {
      AV().Initializer({
        env,
        api,
        getAccessToken: (cb) => {
          if (first) { const t = first; first = null; cb(t.access_token, t.expires_in); return; }
          getToken().then((t) => cb(t.access_token, t.expires_in)).catch((err) => console.error('Token refresh failed', err));
        },
      }, resolve);
    });
    const v = new (AV().GuiViewer3D)(this.container, { theme: 'dark-theme' });
    const code = v.start();
    if (code > 0) throw new Error('Your browser or graphics driver does not support WebGL, which is required to display 3D models.');
    this.viewer = v;
    v.setTheme?.('dark-theme');

    const E = AV();
    v.addEventListener(E.AGGREGATE_SELECTION_CHANGED_EVENT, () => this.emit('selection'));
    v.addEventListener(E.CAMERA_CHANGE_EVENT, () => this.emit('camera'));
    for (const name of ['HIDE_EVENT', 'SHOW_EVENT', 'ISOLATE_EVENT', 'SHOW_ALL_EVENT', 'AGGREGATE_ISOLATION_CHANGED_EVENT', 'AGGREGATE_HIDDEN_CHANGED_EVENT']) {
      if (E[name]) v.addEventListener(E[name], () => this.emit('visibility'));
    }
    v.addEventListener(E.PROGRESS_UPDATE_EVENT, (e) => this.emit('progress', e));
    v.addEventListener(E.GEOMETRY_LOADED_EVENT, (e) => { this.emit('geometry', e); this.emit('models'); });
    v.addEventListener(E.OBJECT_TREE_CREATED_EVENT, (e) => { this.emit('tree', e); this.emit('models'); });
    v.addEventListener(E.EXTENSION_ACTIVATED_EVENT || 'extensionActivated', (e) => this.emit('extension', e));
    v.addEventListener(E.EXTENSION_DEACTIVATED_EVENT || 'extensionDeactivated', (e) => this.emit('extension', e));
    v.addEventListener(E.VIEWER_RESIZE_EVENT, () => this.emit('camera'));
    return this;
  }

  // ------------------------------------------------------------------ models
  loaded() { return [...this.entries.values()].filter((e) => e.model && e.status === 'loaded'); }
  visibleLoaded() { return this.loaded().filter((e) => !e.hidden); }
  entryOf(model) { return [...this.entries.values()].find((e) => e.model === model); }
  offset() { return this.globalOffset || { x: 0, y: 0, z: 0 }; }

  _loadDocument(urn) {
    return new Promise((resolve, reject) => {
      AV().Document.load(`urn:${urn}`, resolve, (code, message) => {
        const msgs = {
          4: 'The model has not been converted yet, or the conversion failed.',
          5: 'Network failure while downloading the model.',
          7: 'The model is no longer available (deleted or expired).',
          9: 'The model has no viewable 3D content.',
        };
        reject(new Error(msgs[code] || message || `Viewer error ${code}`));
      });
    });
  }

  async addModel(pm) {
    if (this.entries.has(pm.id)) return this.entries.get(pm.id);
    const entry = { pm, model: null, doc: null, status: 'loading', error: null, hidden: pm.visible === false, views: [] };
    this.entries.set(pm.id, entry);
    this.emit('models');
    try {
      // The first model defines the shared global offset, so wait for it.
      if (!this.globalOffset && this._firstLoad) await this._firstLoad.catch(() => {});
      if (!this.entries.has(pm.id)) return entry; // removed while waiting
      const isFirst = !this.globalOffset;
      const p = this._load(entry, isFirst);
      if (isFirst) this._firstLoad = p;
      await p;
    } catch (err) {
      console.error(err);
      entry.status = 'error';
      entry.error = err.message || String(err);
    }
    this.emit('models');
    return entry;
  }

  async _load(entry, isFirst) {
    const doc = await this._loadDocument(entry.pm.urn);
    entry.doc = doc;
    const root = doc.getRoot();
    const node = root.getDefaultGeometry() || root.search({ type: 'geometry', role: '3d' })[0] || root.search({ type: 'geometry' })[0];
    if (!node) throw new Error('This file has no viewable geometry.');
    if (!node.is3D() && this.loaded().some((e) => e.model.is3d())) throw new Error('2D sheets cannot be federated with 3D models.');
    const opts = {
      keepCurrentModels: true,
      applyRefPoint: true,
      applyScaling: 'm', // federate files that use different units (mm, ft, m ...)
      preserveView: !isFirst,
      modelNameOverride: entry.pm.name,
    };
    if (!isFirst && this.globalOffset) opts.globalOffset = { ...this.globalOffset };
    const model = await this.viewer.loadDocumentNode(doc, node, opts);
    if (!this.entries.has(entry.pm.id) || this.entries.get(entry.pm.id) !== entry) {
      this.viewer.unloadModel(model);
      return;
    }
    if (isFirst || !this.globalOffset) {
      const go = model.getData().globalOffset;
      this.globalOffset = go ? { x: go.x, y: go.y, z: go.z } : { x: 0, y: 0, z: 0 };
    }
    entry.model = model;
    entry.status = 'loaded';
    entry.basePlacement = model.getPlacementTransform ? model.getPlacementTransform().clone() : null;
    entry.views = this._fileViews(root);
    this.applyTransform(entry.pm.id, entry.pm.transform);
    if (entry.hidden) this.viewer.hideModel(model);
    this.emit('modelLoaded', entry);
  }

  /** Saved viewpoints that came with the NWD (exposed by the translation as camera views). */
  _fileViews(root) {
    try {
      return root.search({ type: 'view', role: '3d' }).filter((n) => n.data?.camera).map((n) => ({ name: n.name(), node: n }));
    } catch { return []; }
  }

  removeModel(pmId) {
    const entry = this.entries.get(pmId);
    if (!entry) return;
    this.entries.delete(pmId);
    if (entry.model) {
      if (entry.hidden) this.viewer.showModel(entry.model, true);
      this.viewer.unloadModel(entry.model);
    }
    if (!this.loaded().length && ![...this.entries.values()].some((e) => e.status === 'loading')) {
      this.globalOffset = null;
      this._firstLoad = null;
    }
    this.emit('models');
  }

  removeAll() {
    for (const id of [...this.entries.keys()]) this.removeModel(id);
    this.viewer?.setCutPlanes([]);
    this.globalOffset = null;
    this._firstLoad = null;
  }

  setModelVisible(pmId, visible) {
    const entry = this.entries.get(pmId);
    if (!entry) return;
    entry.hidden = !visible;
    entry.pm.visible = visible;
    if (!entry.model) return;
    if (visible) this.viewer.showModel(entry.model, true);
    else this.viewer.hideModel(entry.model);
    this.emit('models');
    this.emit('visibility');
  }

  /** Units & Transform: translation (m), rotation about Z (deg), uniform scale. */
  applyTransform(pmId, t) {
    const entry = this.entries.get(pmId);
    if (!entry?.model?.setPlacementTransform || !entry.basePlacement) return false;
    const THREE = window.THREE;
    const m = new THREE.Matrix4();
    const s = Number(t?.scale) || 1;
    m.makeRotationZ(((Number(t?.rz) || 0) * Math.PI) / 180);
    m.scale(new THREE.Vector3(s, s, s));
    m.setPosition(new THREE.Vector3(Number(t?.tx) || 0, Number(t?.ty) || 0, Number(t?.tz) || 0));
    m.multiply(entry.basePlacement);
    entry.model.setPlacementTransform(m);
    this.viewer.impl.invalidate(true, true, true);
    return true;
  }

  // ------------------------------------------------------------------ extensions
  async ext(name) {
    return this.viewer.getExtension(name) || this.viewer.loadExtension(name);
  }

  // ------------------------------------------------------------------ selection
  getSelection() {
    return (this.viewer.getAggregateSelection() || [])
      .filter((s) => s.selection?.length)
      .map((s) => ({ model: s.model, ids: s.selection.slice(), entry: this.entryOf(s.model) }))
      .filter((s) => s.entry);
  }

  selectionCount() { return this.getSelection().reduce((n, s) => n + s.ids.length, 0); }

  setSelection(list) {
    this.viewer.setAggregateSelection(list.filter((s) => s.model && s.ids.length).map((s) => ({ model: s.model, ids: s.ids })));
  }

  clearSelection() { this.viewer.clearSelection(); }

  toggleInSelection(model, dbId, additive) {
    if (!additive) return this.setSelection([{ model, ids: [dbId] }]);
    const sel = this.getSelection();
    const cur = sel.find((s) => s.model === model);
    if (!cur) sel.push({ model, ids: [dbId] });
    else if (cur.ids.includes(dbId)) cur.ids = cur.ids.filter((i) => i !== dbId);
    else cur.ids.push(dbId);
    this.setSelection(sel);
  }

  allIds(model, { leavesOnly = false } = {}) {
    const tree = model.getInstanceTree();
    if (!tree) return [];
    const ids = [];
    const root = tree.getRootId();
    tree.enumNodeChildren(root, (id) => {
      if (!leavesOnly || tree.getChildCount(id) === 0) ids.push(id);
    }, true);
    return ids.filter((id) => id !== root);
  }

  // ------------------------------------------------------------------ visibility
  hideSelected() {
    const sel = this.getSelection();
    sel.forEach((s) => this.viewer.hide(s.ids, s.model));
    this.viewer.clearSelection();
    return sel.length > 0;
  }

  /** Navisworks "Hide Unselected". */
  isolateSelected() {
    const sel = this.getSelection();
    if (!sel.length) return false;
    for (const e of this.visibleLoaded()) {
      const s = sel.find((x) => x.model === e.model);
      if (s) this.viewer.isolate(s.ids, e.model);
      else this.viewer.hide(e.model.getRootId(), e.model);
    }
    return true;
  }

  unhideAll() {
    this.viewer.showAll();
    for (const e of this.loaded()) if (e.hidden) this.setModelVisible(e.pm.id, true);
  }

  isHidden(model, dbId) {
    const tree = model.getInstanceTree();
    return tree ? tree.isNodeHidden(dbId) : false;
  }

  toggleNode(model, dbId) {
    if (this.isHidden(model, dbId)) this.viewer.show(dbId, model);
    else this.viewer.hide(dbId, model);
  }

  captureVisibility() {
    const out = {};
    for (const e of this.loaded()) {
      if (e.hidden) { out[e.pm.urn] = { mode: 'off' }; continue; }
      const iso = this.viewer.getIsolatedNodes(e.model) || [];
      const hid = this.viewer.getHiddenNodes(e.model) || [];
      if (iso.length) out[e.pm.urn] = { mode: 'isolate', ids: iso.slice(0, 200000) };
      else if (hid.length) out[e.pm.urn] = { mode: 'hide', ids: hid.slice(0, 200000) };
    }
    return out;
  }

  restoreVisibility(vis) {
    if (!vis) return;
    this.viewer.showAll();
    for (const e of this.loaded()) {
      const v = vis[e.pm.urn];
      const shouldHideModel = v?.mode === 'off';
      if (shouldHideModel !== e.hidden) this.setModelVisible(e.pm.id, !shouldHideModel);
      if (!v || shouldHideModel) continue;
      if (v.mode === 'isolate' && v.ids?.length) this.viewer.isolate(v.ids, e.model);
      if (v.mode === 'hide' && v.ids?.length) this.viewer.hide(v.ids, e.model);
    }
  }

  captureSelection() {
    const out = {};
    for (const s of this.getSelection()) out[s.entry.pm.urn] = s.ids.slice(0, 20000);
    return out;
  }

  restoreSelection(sel) {
    if (!sel) return;
    const list = [];
    for (const e of this.loaded()) if (sel[e.pm.urn]?.length) list.push({ model: e.model, ids: sel[e.pm.urn] });
    if (list.length) this.setSelection(list); else this.clearSelection();
  }

  // ------------------------------------------------------------------ appearance
  static vec4(hex, alpha = 1) {
    const n = parseInt(String(hex).replace('#', ''), 16);
    return new window.THREE.Vector4(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha);
  }

  colorize(model, ids, hex, recursive = true) {
    const c = ViewerHost.vec4(hex);
    ids.forEach((id) => this.viewer.setThemingColor(id, c, model, recursive));
  }

  overrideSelectionColor(hex) {
    const sel = this.getSelection();
    sel.forEach((s) => this.colorize(s.model, s.ids, hex));
    return sel.length > 0;
  }

  resetAppearance() {
    for (const e of this.loaded()) this.viewer.clearThemingColors(e.model);
  }

  // ------------------------------------------------------------------ camera
  boundsOf(model, ids) {
    const THREE = window.THREE;
    const box = new THREE.Box3();
    const tmp = new THREE.Box3();
    const tree = model.getInstanceTree();
    const frags = model.getFragmentList();
    if (!tree || !frags) return box;
    for (const id of ids) {
      tree.enumNodeFragments(id, (f) => { frags.getWorldBounds(f, tmp); box.union(tmp); }, true);
    }
    return box;
  }

  selectionBounds() {
    const box = new window.THREE.Box3();
    this.getSelection().forEach((s) => box.union(this.boundsOf(s.model, s.ids)));
    return box;
  }

  focusSelection() {
    const box = this.selectionBounds();
    if (box.isEmpty()) return this.fitAll();
    this.viewer.navigation.fitBounds(false, box);
  }

  focusModel(pmId) {
    const e = this.entries.get(pmId);
    if (!e?.model) return;
    const box = e.model.getVisibleBounds ? e.model.getVisibleBounds() : e.model.getBoundingBox();
    if (box && !box.isEmpty()) this.viewer.navigation.fitBounds(false, box);
  }

  fitAll() { this.viewer.fitToView(); }

  home() {
    if (this.viewer.autocam?.goHome) this.viewer.autocam.goHome();
    else this.fitAll();
  }

  /** Camera in world coordinates (metres). */
  captureCamera() {
    const nav = this.viewer.navigation;
    const o = this.offset();
    const eye = nav.getPosition();
    const target = nav.getTarget();
    const up = nav.getCameraUpVector();
    const cam = nav.getCamera();
    const fov = nav.getVerticalFov();
    const dist = eye.distanceTo(target);
    return {
      eye: [eye.x + o.x, eye.y + o.y, eye.z + o.z],
      target: [target.x + o.x, target.y + o.y, target.z + o.z],
      up: [up.x, up.y, up.z],
      fov,
      ortho: !cam.isPerspective,
      orthoHeight: cam.isPerspective ? null : (cam.orthoScale || 2 * dist * Math.tan((fov * Math.PI) / 360)),
      aspect: cam.aspect,
    };
  }

  applyCamera(c) {
    if (!c?.eye || !c?.target) return;
    const THREE = window.THREE;
    const nav = this.viewer.navigation;
    const o = this.offset();
    const eye = new THREE.Vector3(c.eye[0] - o.x, c.eye[1] - o.y, c.eye[2] - o.z);
    const target = new THREE.Vector3(c.target[0] - o.x, c.target[1] - o.y, c.target[2] - o.z);
    const fov = c.fov || nav.getVerticalFov();
    if (c.ortho && c.orthoHeight) {
      // The viewer derives the orthographic view height from eye distance and fov.
      const dir = target.clone().sub(eye).normalize();
      const d = c.orthoHeight / (2 * Math.tan((fov * Math.PI) / 360));
      eye.copy(target).sub(dir.multiplyScalar(d));
    }
    if (c.ortho) nav.toOrthographic(); else nav.toPerspective();
    nav.setVerticalFov(fov, false);
    nav.setView(eye, target);
    if (c.up) nav.setCameraUpVector(new THREE.Vector3(c.up[0], c.up[1], c.up[2]));
    nav.setPivotPoint?.(target);
  }

  // ------------------------------------------------------------------ section planes
  /** Current cut planes in world coordinates: [nx, ny, nz, d] with n.p + d = 0. */
  captureCutPlanes() {
    const o = this.offset();
    return (this.viewer.getCutPlanes() || []).map((p) => [p.x, p.y, p.z, p.w - (p.x * o.x + p.y * o.y + p.z * o.z)]);
  }

  async applyCutPlanes(planes) {
    const section = this.viewer.getExtension('Autodesk.Section');
    if (section?.isActive?.()) section.deactivate();
    const o = this.offset();
    const THREE = window.THREE;
    this.viewer.setCutPlanes((planes || []).map(([x, y, z, d]) => new THREE.Vector4(x, y, z, d + (x * o.x + y * o.y + z * o.z))));
  }

  // ------------------------------------------------------------------ points
  toWorld(p) { const o = this.offset(); return [p.x + o.x, p.y + o.y, p.z + o.z]; }

  /** Screen position (px, relative to the viewer) of a world point, or null if behind the camera. */
  worldToScreen(w) {
    const THREE = window.THREE;
    const o = this.offset();
    const p = new THREE.Vector3(w[0] - o.x, w[1] - o.y, w[2] - o.z);
    const cam = this.viewer.impl.camera;
    const local = p.clone().applyMatrix4(cam.matrixWorldInverse);
    if (cam.isPerspective !== false && local.z > 0) return null;
    return this.viewer.worldToClient(p);
  }

  hitTest(canvasX, canvasY) {
    const hit = this.viewer.clientToWorld(canvasX, canvasY, true);
    if (!hit?.point) return null;
    const model = hit.model || this.viewer.model;
    return { point: this.toWorld(hit.point), dbId: hit.dbId, model, entry: this.entryOf(model) };
  }

  // ------------------------------------------------------------------ images
  /** PNG blob of the current view (optionally with redlines drawn on top). */
  async snapshot(width, { withMarkup = true } = {}) {
    const canvas = this.viewer.canvas || this.container.querySelector('canvas');
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    const w = Math.round(width || canvas.clientWidth);
    const h = Math.round(w / aspect);
    const url = await new Promise((resolve) => this.viewer.getScreenShot(w, h, resolve));
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    const markup = this.viewer.getExtension('Autodesk.Viewing.MarkupsCore');
    if (withMarkup && markup?.renderToCanvas && (markup.duringViewMode || markup.duringEditMode)) {
      // renderToCanvas never calls back when there are no markups: guard with a timeout.
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 2500);
        try { markup.renderToCanvas(ctx, () => { clearTimeout(t); resolve(); }, true); } catch (e) { console.warn(e); clearTimeout(t); resolve(); }
      });
    }
    return new Promise((resolve) => out.toBlob(resolve, 'image/png'));
  }

  // ------------------------------------------------------------------ properties
  getProperties(model, dbId) {
    return new Promise((resolve, reject) => model.getProperties(dbId, resolve, (err) => reject(err || new Error('No properties available for this object'))));
  }

  bulkProperties(model, ids, propFilter) {
    return new Promise((resolve, reject) => {
      // Models without a property database (e.g. still streaming) simply have no data.
      if (!ids.length || !model?.getPropertyDb?.()) return resolve([]);
      const filter = propFilter?.length ? propFilter : null;
      // getBulkProperties2 takes an options object; the older getBulkProperties expects a bare array.
      model.getBulkProperties2(ids, {
        propFilter: filter,
        ignoreHidden: true,
        needsExternalId: !!filter?.includes('externalId'), // the id table is large: load only when asked
      }, resolve, reject);
    });
  }

  async externalIds(model, ids) {
    const res = await this.bulkProperties(model, ids, ['externalId']);
    return res.map((r) => r.externalId).filter(Boolean);
  }

  // ------------------------------------------------------------------ display
  applyDisplay(p) {
    const v = this.viewer;
    if (!v) return;
    v.setGhosting(!!p.ghosting);
    v.setDisplayEdges(!!p.edges);
    v.setOptimizeNavigation(!!p.smoothNavigation);
    v.setQualityLevel(!!p.ambientShadows, true);
    v.setGroundShadow(false);
    v.setGroundReflection(false);
    if (p.lightPreset != null) v.setLightPreset(Number(p.lightPreset));
    v.setEnvMapBackground(false);
    const a = ViewerHost.vec4(p.background);
    const b = ViewerHost.vec4(p.background2 || p.background);
    v.setBackgroundColor(a.x * 255, a.y * 255, a.z * 255, b.x * 255, b.y * 255, b.z * 255);
  }
}
