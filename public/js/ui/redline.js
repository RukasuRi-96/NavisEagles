// Redline (markup) mode built on the viewer's MarkupsCore extension:
// cloud, arrow, rectangle, ellipse, freehand, polyline, text, highlighter.
// Redlines belong to a viewpoint (as in Navisworks) and disappear when the
// camera moves.
import { ic, esc } from '../util.js';
import { prefs, setPref } from '../state.js';

const TOOLS = [
  ['cloud', 'cloud', 'Cloud'],
  ['arrow', 'arrow-up-right', 'Arrow'],
  ['rectangle', 'square', 'Rectangle'],
  ['circle', 'circle', 'Ellipse'],
  ['freehand', 'pen-line', 'Freehand'],
  ['polyline', 'spline', 'Line string'],
  ['text', 'type', 'Text'],
  ['highlight', 'highlighter', 'Highlighter'],
];
const COLORS = ['#e5262b', '#f5a623', '#ffe14d', '#2fbf71', '#2f80ed', '#9b51e0', '#ffffff', '#111111'];
const WIDTHS = [[0.5, 'Thin'], [1, 'Normal'], [2, 'Thick'], [3.5, 'Heavy']];

export class Redline {
  constructor(ws, barEl) {
    this.ws = ws;
    this.bar = barEl;
    this.tool = 'cloud';
    this.editing = false;
    this.viewing = false;
    this.baseStyle = null;
    this.ignoreCameraUntil = 0;
    this.bar.addEventListener('click', (e) => this.onClick(e));
    ws.host.on('camera', () => {
      if (this.viewing && !this.editing && performance.now() > this.ignoreCameraUntil) this.clearView();
    });
  }

  get host() { return this.ws.host; }

  async ext() {
    return this.host.ext('Autodesk.Viewing.MarkupsCore');
  }

  /** Start drawing. `vp` = existing viewpoint whose redline is being edited. */
  async start(vp = null) {
    const m = await this.ext();
    this.target = vp;
    this.clearView();
    m.show();
    if (vp?.markupSvg) {
      m.loadMarkups(vp.markupSvg, 'edit');
      m.enterEditMode('edit');
    } else {
      m.enterEditMode();
    }
    if (!this.baseStyle) {
      const s = m.getStyle?.() || {};
      this.baseStyle = { width: s['stroke-width'] || 0, font: s['font-size'] || 0 };
    }
    this.editing = true;
    this.setTool(this.tool);
    this.renderBar();
    this.bar.classList.remove('hidden');
  }

  setTool(name) {
    const m = this.host.viewer.getExtension('Autodesk.Viewing.MarkupsCore');
    if (!m || !this.editing) return;
    const Core = window.Autodesk.Viewing.Extensions.Markups.Core;
    const modes = {
      cloud: Core.EditModeCloud, arrow: Core.EditModeArrow, rectangle: Core.EditModeRectangle,
      circle: Core.EditModeCircle, freehand: Core.EditModeFreehand, polyline: Core.EditModePolyline,
      text: Core.EditModeText, highlight: Core.EditModeHighlight,
    };
    const Mode = modes[name] || Core.EditModeCloud;
    this.tool = name;
    m.changeEditMode(new Mode(m));
    this.applyStyle();
    this.renderBar();
  }

  applyStyle() {
    const m = this.host.viewer.getExtension('Autodesk.Viewing.MarkupsCore');
    if (!m?.getStyle) return;
    const s = m.getStyle();
    if ('stroke-color' in s) s['stroke-color'] = prefs.redlineColor;
    if ('fill-color' in s && this.tool === 'highlight') s['fill-color'] = prefs.redlineColor;
    if ('stroke-width' in s && this.baseStyle?.width) s['stroke-width'] = this.baseStyle.width * prefs.redlineWidth;
    if ('font-size' in s && this.baseStyle?.font) s['font-size'] = this.baseStyle.font * Math.max(1, prefs.redlineWidth);
    m.setStyle(s);
  }

  renderBar() {
    this.bar.innerHTML = `
      <div class="rl-group">${TOOLS.map(([k, icon, label]) => `<button class="rl-btn ${k === this.tool ? 'on' : ''}" data-tool="${k}" title="${label}">${ic(icon)}</button>`).join('')}</div>
      <div class="rl-group">${COLORS.map((c) => `<button class="rl-color ${c === prefs.redlineColor ? 'on' : ''}" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('')}</div>
      <div class="rl-group"><select class="input sm" data-width>${WIDTHS.map(([v, l]) => `<option value="${v}" ${Number(v) === Number(prefs.redlineWidth) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
      <div class="rl-group">
        <button class="rl-btn" data-act="undo" title="Undo">${ic('undo-2')}</button>
        <button class="rl-btn" data-act="redo" title="Redo">${ic('redo-2')}</button>
        <button class="rl-btn" data-act="clear" title="Erase all">${ic('eraser')}</button>
      </div>
      <div class="rl-group">
        <button class="btn sm" data-act="cancel">Cancel</button>
        <button class="btn primary sm" data-act="save">${ic('save')}${this.target ? 'Update viewpoint' : 'Save as viewpoint'}</button>
      </div>`;
    const sel = this.bar.querySelector('[data-width]');
    sel.onchange = () => { setPref('redlineWidth', Number(sel.value)); this.applyStyle(); };
  }

  onClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    const m = this.host.viewer.getExtension('Autodesk.Viewing.MarkupsCore');
    if (b.dataset.tool) return this.setTool(b.dataset.tool);
    if (b.dataset.color) { setPref('redlineColor', b.dataset.color); this.applyStyle(); this.renderBar(); return; }
    const act = b.dataset.act;
    if (act === 'undo') m?.undo();
    if (act === 'redo') m?.redo();
    if (act === 'clear') m?.clear();
    if (act === 'cancel') this.ws.endRedline(false);
    if (act === 'save') this.ws.endRedline(true);
  }

  /** Leave edit mode. Returns the SVG (or null if nothing was drawn). */
  finish() {
    const m = this.host.viewer.getExtension('Autodesk.Viewing.MarkupsCore');
    this.bar.classList.add('hidden');
    if (!m || !this.editing) return null;
    m.selectMarkup?.(null);
    const svg = m.generateData();
    m.leaveEditMode();
    m.unloadMarkupsAllLayers?.();
    this.editing = false;
    const hasContent = /<(path|polyline|polygon|ellipse|rect|text|line|circle)\b/i.test(svg || '');
    if (hasContent) this.show(svg); else m.hide();
    return hasContent ? svg : null;
  }

  cancel() {
    const m = this.host.viewer.getExtension('Autodesk.Viewing.MarkupsCore');
    this.bar.classList.add('hidden');
    if (!m) return;
    if (this.editing) { m.leaveEditMode(); this.editing = false; }
    m.unloadMarkupsAllLayers?.();
    m.hide();
    this.viewing = false;
  }

  /** Display a saved redline (read-only). */
  async show(svg) {
    if (!svg) return this.clearView();
    const m = await this.ext();
    this.ignoreCameraUntil = performance.now() + 600;
    m.unloadMarkupsAllLayers?.();
    m.show();
    m.loadMarkups(svg, 'view');
    this.viewing = true;
  }

  clearView() {
    const m = this.host.viewer?.getExtension('Autodesk.Viewing.MarkupsCore');
    if (!m || this.editing) return;
    if (this.viewing) {
      m.unloadMarkupsAllLayers?.();
      m.hide();
    }
    this.viewing = false;
  }
}
