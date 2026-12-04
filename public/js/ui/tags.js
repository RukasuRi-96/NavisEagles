// Tags: numbered pins attached to a point on an object, each one a viewpoint
// with a comment thread (like Navisworks' Review > Add Tag).
import { esc } from '../util.js';
import { latestStatus } from './viewpoints.js';

export class Tags {
  constructor(ws, layerEl) {
    this.ws = ws;
    this.layer = layerEl;
    this.tool = null;
    this.raf = 0;
    ws.host.on('camera', () => this.schedule());
    this.layer.addEventListener('click', (e) => {
      const pin = e.target.closest('.pin');
      if (!pin) return;
      const vp = ws.project?.viewpoints.find((v) => v.id === pin.dataset.id);
      if (vp) ws.restoreViewpoint(vp, { openComments: true });
    });
  }

  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.position(); });
  }

  render() {
    const p = this.ws.project;
    const show = this.ws.prefs.showTags && p && this.ws.host.loaded().length;
    if (!show) { this.layer.innerHTML = ''; return; }
    const active = this.ws.state.activeViewpointId;
    this.layer.innerHTML = p.viewpoints.filter((v) => v.tag?.point).map((v) => {
      const st = latestStatus(v) || 'new';
      return `<div class="pin st-${st} ${v.id === active ? 'on' : ''}" data-id="${v.id}" title="${esc(`Tag ${v.tag.number}: ${v.name}`)}">${v.tag.number}</div>`;
    }).join('');
    this.position();
  }

  position() {
    const p = this.ws.project;
    if (!p) return;
    for (const pin of this.layer.children) {
      const vp = p.viewpoints.find((v) => v.id === pin.dataset.id);
      const s = vp?.tag?.point ? this.ws.host.worldToScreen(vp.tag.point) : null;
      if (!s || !Number.isFinite(s.x)) { pin.style.display = 'none'; continue; }
      pin.style.display = '';
      pin.style.transform = `translate(${s.x}px, ${s.y}px)`;
    }
  }

  // ------------------------------------------------------------ "Add Tag" tool
  activate(onPick) {
    const viewer = this.ws.host.viewer;
    if (!this.tool) {
      const self = this;
      this.tool = {
        names: ['naviseagles-tag'],
        getNames() { return this.names; },
        getName() { return this.names[0]; },
        getPriority() { return 100; },
        register() {}, deregister() {}, activate() {}, deactivate() {},
        handleSingleClick(event, button) {
          if (button !== 0) return false;
          self.onPick?.(event);
          return true;
        },
        handleDoubleClick() { return true; },
        getCursor() { return 'crosshair'; },
      };
      viewer.toolController.registerTool(this.tool);
    }
    this.onPick = onPick;
    viewer.toolController.activateTool('naviseagles-tag');
  }

  deactivate() {
    if (this.tool) this.ws.host.viewer.toolController.deactivateTool('naviseagles-tag');
    this.onPick = null;
  }
}
