// The Viewpoints screen: Navisworks saved viewpoints with their section cuts, markups and comments.
import * as api from './api.js';
import { Viewer3D } from './viewer3d.js';
import { ViewLoader, showSceneStatus } from './loader.js';
import { drawMarkups } from './markup.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function date(d) {
  if (!d) return '';
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

export class ViewsScreen {
  constructor({ toast }) {
    this.toast = toast;
    this.tree = [];
    this.order = [];          // viewpoint ids in the order shown
    this.collapsed = new Set();
    this.current = null;      // details of the open viewpoint
    this.moved = false;
    this.viewer = null;
    this.loaded = false;
    this.cache = new Map();
    this.openToken = 0;
    $('viewSearch').oninput = () => this.renderTree();
    $('viewTree').onclick = (e) => {
      const f = e.target.closest('[data-folder]');
      if (f) {
        const k = f.dataset.folder;
        if (this.collapsed.has(k)) this.collapsed.delete(k); else this.collapsed.add(k);
        this.renderTree();
        return;
      }
      const v = e.target.closest('[data-view]');
      if (v) this.open(Number(v.dataset.view), false);
    };
    $('btnViewSaved').onclick = () => this.backToSaved();
    $('showMarkups').onchange = () => this.drawOverlay();
    $('viewGhost').onchange = (e) => this.viewer?.setOptions({ ghost: e.target.checked });
  }

  /** Called when a file has been opened. */
  async reset(count) {
    this.loaded = false;
    this.tree = [];
    this.order = [];
    this.cache.clear();
    this.current = null;
    this.collapsed.clear();
    $('viewSearch').value = '';
    $('viewTree').innerHTML = '';
    $('viewInfo').innerHTML = '<p class="muted pad">Choose a viewpoint.</p>';
    $('viewsEmpty').hidden = count > 0;
    this.loader?.stop();
    this.viewer?.clear();
    this.viewer?.render();
    $('markupLayer').replaceChildren();
  }

  /** Called when the Viewpoints screen is shown. */
  async show() {
    if (!this.viewer) {
      this.viewer = new Viewer3D($('viewCanvas'));
      this.viewer.setOptions({ colours: true, highlight: false });
      this.loader = new ViewLoader(this.viewer, 'views', () => ({ planes: this.current?.planes || [] }));
      this.loader.onScene = (scene, full) => {
        showSceneStatus($('viewStatus'), scene.info);
        if (full && !this.pivotSet && scene.info.focus > 0) { this.viewer.setPivotDistance(scene.info.focus); this.pivotSet = true; }
      };
      this.loader.onBusy = (b) => { $('viewBusy').hidden = !b; };
      this.loader.onError = (e) => this.toast(e.message, 5000);
      this.viewer.on('moved', () => { if (!this.moved) { this.moved = true; this.drawOverlay(); } });
      this.viewer.on('resize', () => {
        // keep the whole saved frame on screen while the camera has not been moved
        if (this.current && !this.moved) this.applySaved();
        this.drawOverlay();
      });
    }
    this.viewer.resize();
    if (!this.loaded) {
      this.loaded = true;
      const data = await api.getJson('/api/views');
      this.tree = data.items;
      const warn = $('viewsWarn');
      warn.hidden = !data.warning;
      warn.innerHTML = data.warning
        ? `<b>⚠ This file's viewpoint list may be incomplete</b>${esc(data.warning)} Check Navisworks for the missing viewpoints, and please report the file.`
        : '';
      $('viewsEmpty').hidden = data.count > 0;
      $('viewsEmpty').textContent = data.warning ? 'The saved viewpoints in this file could not be read.' : 'This file has no saved viewpoints.';
      this.renderTree();
      const r = this.pendingRestore;
      this.pendingRestore = null;
      if (r && this.order.includes(r.id)) await this.restoreNow(r);
      else if (this.order.length) await this.open(this.order[0], false);
    } else if (this.pendingRestore) {
      const r = this.pendingRestore;
      this.pendingRestore = null;
      if (this.order.includes(r.id)) await this.restoreNow(r);
    }
  }

  /** The viewpoint shown, and the camera when it was moved (for a progress file). */
  state() {
    if (!this.current) return null;
    return { id: this.current.id, camera: this.moved && this.viewer ? this.viewer.cameraState() : null };
  }

  /** Show this viewpoint (and camera) from a progress file, now or when the screen is first shown. */
  restore(r) { this.pendingRestore = r && r.id != null ? r : null; }

  async restoreNow(r) {
    await this.open(r.id);
    if (r.camera) {
      this.viewer.restoreCamera(r.camera);
      this.moved = true;
      this.drawOverlay();
      this.loader.load({ quick: false });
    }
  }

  hide() { this.loader?.stop(); }

  renderTree() {
    const q = $('viewSearch').value.trim().toLowerCase();
    const order = [];
    const html = [];
    const match = (v, path) => !q || [v.name, v.note, ...path].join(' ').toLowerCase().includes(q);
    const count = (items, path) => items.reduce((n, it) => n + (it.type === 'folder' ? count(it.children, [...path, it.name]) : (match(it, path) ? 1 : 0)), 0);
    const walk = (items, path, depth) => {
      for (const it of items) {
        if (it.type === 'folder') {
          const inner = [...path, it.name];
          const n = count(it.children, inner);
          if (q && !n) continue;
          const key = inner.join('\u0001');
          const closed = this.collapsed.has(key) && !q;
          html.push(`<li class="vt-folder" data-folder="${esc(key)}" style="padding-left:${6 + depth * 14}px"><span class="caret">${closed ? '▸' : '▾'}</span>📁 ${esc(it.name)} <span class="muted">(${n})</span></li>`);
          if (!closed) walk(it.children, inner, depth + 1);
        } else if (it.type === 'view' && match(it, path)) {
          order.push(it.id);
          const badges = [
            it.markups ? `<span title="${it.markups} markups">✎${it.markups}</span>` : '',
            it.comments ? `<span title="${it.comments} comments">💬${it.comments}</span>` : '',
            it.sections ? '<span title="Section cut">✂</span>' : '',
          ].join('');
          html.push(`<li class="vt-view${this.current?.id === it.id ? ' selected' : ''}" data-view="${it.id}" style="padding-left:${20 + depth * 14}px" title="${esc(it.name)}">
            <div class="vt-name">${esc(it.name)}</div>${badges ? `<div class="vt-badges">${badges}</div>` : ''}
            ${it.note ? `<div class="vt-note">${esc(it.note)}</div>` : ''}</li>`);
        }
      }
    };
    walk(this.tree, [], 0);
    this.order = order;
    $('viewTree').innerHTML = html.join('') || '<li class="muted pad">No viewpoints match.</li>';
  }

  async open(id, scroll = true) {
    const token = ++this.openToken;
    let v = this.cache.get(id);
    if (!v) {
      try { v = await api.getJson(`/api/views/${id}`); } catch (e) { this.toast(e.message, 5000); return; }
      this.cache.set(id, v);
    }
    if (token !== this.openToken) return;
    this.current = v;
    for (const li of document.querySelectorAll('#viewTree .vt-view')) {
      const on = Number(li.dataset.view) === id;
      li.classList.toggle('selected', on);
      if (on && scroll) li.scrollIntoView({ block: 'nearest' });
    }
    this.renderInfo();
    this.viewer.clear();
    this.applySaved();
    this.viewer.setSections(v.planes, null);
    this.pivotSet = false;
    $('viewStatus').textContent = '';
    await this.loader.start();
  }

  applySaved() {
    this.viewer.setCamera({ ...this.current.camera, fit: true });
    this.moved = false;
    this.drawOverlay();
  }

  backToSaved() {
    if (!this.current) return;
    this.applySaved();
    this.pivotSet = false;
    this.loader.load({ quick: false });
  }

  drawOverlay() {
    const svg = $('markupLayer');
    const on = $('showMarkups').checked && this.current && !this.moved;
    $('btnViewSaved').classList.toggle('attention', !!(this.current && this.moved && this.current.redlines.length));
    if (!on) { svg.replaceChildren(); return; }
    drawMarkups(svg, this.current.redlines, this.viewer.frame(), this.viewer.width, this.viewer.height);
  }

  renderInfo() {
    const v = this.current;
    const cam = v.camera;
    const kind = cam.orthographic ? `Orthographic, ${cam.height.toFixed(1)} m tall` : `Perspective, ${(cam.fov * 180 / Math.PI).toFixed(0)}° view`;
    let html = `<div class="vi-head"><div class="muted small">${esc(v.folders.join(' › ') || 'Viewpoints')}</div><h3>${esc(v.name)}</h3></div>`;
    if (v.notes.length) {
      html += `<div class="section-title">Markup notes</div><ul class="comments">${v.notes.map((n) => `<li>${esc(n).replace(/\r?\n/g, '<br>')}</li>`).join('')}</ul>`;
    }
    if (v.comments.length) {
      html += `<div class="section-title">Comments</div><ul class="comments">${v.comments.map((c) =>
        `<li><b>${esc(c.author)}</b> <span class="muted small">${date(c.time)}</span><br>${esc(c.body)}</li>`).join('')}</ul>`;
    }
    if (!v.notes.length && !v.comments.length) html += '<p class="muted pad">No comments or markup notes on this viewpoint.</p>';
    html += `<dl class="kv">
      <dt>Camera</dt><dd>${kind}</dd>
      <dt>Section</dt><dd>${v.planes.length ? `${v.planes.length} section plane${v.planes.length > 1 ? 's' : ''}` : 'None'}</dd>
      <dt>Markups</dt><dd>${v.redlines.length || 'None'}</dd></dl>`;
    $('viewInfo').innerHTML = html;
  }

  move(delta) {
    if (!this.order.length) return;
    let i = this.order.indexOf(this.current?.id);
    i = i < 0 ? 0 : Math.min(this.order.length - 1, Math.max(0, i + delta));
    this.open(this.order[i]);
  }

  key(e) {
    const k = e.key.toLowerCase();
    if (e.key === 'ArrowDown') { e.preventDefault(); this.move(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); this.move(-1); } else if (k === 'v') this.backToSaved();
    else if (k === 'm') { $('showMarkups').checked = !$('showMarkups').checked; this.drawOverlay(); }
  }
}
