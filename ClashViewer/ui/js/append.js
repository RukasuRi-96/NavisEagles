// Files appended to the one open, as Navisworks' Append: for example the latest NWC exported from Revit next to the
// consultant's NWD, to check the export. They are drawn with the open file in Review, Viewpoints and the Clashes
// tab's Navisworks view, listed at the end of the selection tree, and their objects can be selected, hidden and
// measured like the file's own. A model file of the NWD that an appended file holds a newer copy of is left out.
import * as api from './api.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const UNITS = [[0, 'As found'], [1, 'Metres'], [1 / 0.3048, 'Feet'], [1000, 'Millimetres'], [100, 'Centimetres'], [1 / 0.0254, 'Inches']];

/** Ask for a file to append: the desktop app shows the Windows file dialog. */
export async function chooseAppendFile() {
  if (api.inHost) { window.chrome.webview.postMessage({ type: 'append' }); return false; }
  const path = window.prompt('Path of the NWC or NWD file to append:');
  if (!path) return false;
  await api.postJson('/api/append/open', { path: path.replace(/^"|"$/g, '') });
  return true;
}

export class AppendPanel {
  /** toast(text, ms); onChange(list): what is drawn changed (a file became ready, was taken away, or its units or older copy changed). */
  constructor({ toast, onChange }) {
    Object.assign(this, { toast, onChange });
    this.list = [];
    this.drawnKey = '';
    $('btnAppendAdd').onclick = () => this.add();
    $('appendItems').addEventListener('click', (e) => {
      const x = e.target.closest('[data-remove]');
      if (x) this.post('close', { id: Number(x.dataset.remove) });
    });
    $('appendItems').addEventListener('change', (e) => {
      const id = Number(e.target.closest('[data-id]')?.dataset.id);
      if (e.target.matches('select[data-units]')) this.post('units', { id, unitsPerMetre: Number(e.target.value) });
      else if (e.target.matches('input[data-older]')) this.post('older', { id, hide: e.target.checked });
    });
  }

  /** A file was opened in place of the last: whatever was appended to that one is gone. */
  reset() {
    this.list = [];
    this.drawnKey = '';
    this.render();
  }

  get ready() { return this.list.filter((a) => a.state === 'ready'); }

  /** Per model file of the open file that an appended file replaces in the views: that file's name. */
  replaced() {
    const m = new Map();
    for (const a of this.ready) if (a.hideOlder) for (const n of a.older) if (!m.has(n)) m.set(n, a.name);
    return m;
  }

  async add() {
    try {
      if (await chooseAppendFile()) this.poll();
    } catch (e) { this.toast(e.message, 6000); }
  }

  /** Append a file by its path (a progress file names the files that were appended). */
  async addPath(path, { unitsPerMetre = 0, hideOlder = true } = {}) {
    try {
      await api.postJson('/api/append/open', { path });
      this.pending = [...(this.pending || []), { path, unitsPerMetre, hideOlder }];
      this.poll();
    } catch (e) { this.toast(`${path.split(/[\\/]/).pop()} could not be appended: ${e.message}`, 6000); }
  }

  async post(action, body) {
    try {
      this.apply(await api.postJson(`/api/append/${action}`, body));
    } catch (e) { this.toast(e.message, 6000); }
  }

  /** Follow the files opening until none is left. */
  async poll() {
    if (this.polling) return;
    this.polling = true;
    try {
      for (;;) {
        let list;
        try { list = await api.getJson('/api/append'); } catch { return; }
        await this.apply(list);
        if (!list.some((a) => a.state === 'loading')) return;
        await new Promise((r) => setTimeout(r, 300));
      }
    } finally {
      this.polling = false;
    }
  }

  async apply(list) {
    const was = new Map(this.list.map((a) => [a.id, a.state]));
    this.list = list;
    for (const a of list) {
      if (a.state === 'error' && was.get(a.id) !== 'error') this.toast(`${a.name} could not be appended: ${a.error}`, 8000);
      if (a.state === 'ready' && was.get(a.id) !== 'ready') {
        // a file named by a progress file: its units and older copy as they were kept
        const want = this.pending?.find((p) => p.path.toLowerCase() === a.file.toLowerCase());
        if (want) {
          this.pending = this.pending.filter((p) => p !== want);
          if (want.unitsPerMetre > 0) { await this.post('units', { id: a.id, unitsPerMetre: want.unitsPerMetre }); return; }
          if (!want.hideOlder && a.older.length) { await this.post('older', { id: a.id, hide: false }); return; }
        }
        const older = a.older.length ? ` Its newer cop${a.older.length === 1 ? 'y replaces' : 'ies replace'} ${a.older.length === 1 ? `"${a.olderNames[0]}"` : `${a.older.length} model files`} of the open file.` : '';
        this.toast(`Appended ${a.name}.${older}${a.note ? ` ${a.note}` : ''}`, a.note ? 9000 : 5000);
      }
    }
    this.render();
    // the views draw again when what they show has changed
    const key = JSON.stringify(this.ready.map((a) => [a.id, a.unitsPerMetre, a.hideOlder]));
    if (key !== this.drawnKey) {
      this.drawnKey = key;
      this.onChange?.(this.list);
    }
  }

  render() {
    const n = this.list.length;
    $('appendCount').textContent = n ? String(n) : '';
    $('btnAppend').classList.toggle('has-append', n > 0);
    const loading = this.list.some((a) => a.state === 'loading');
    $('btnAppend').title = n
      ? `${n} file${n === 1 ? '' : 's'} appended to the open one${loading ? ' (opening…)' : ''}`
      : 'Add NWC or NWD files to the model shown, as Navisworks\' Append: for example your latest NWC export next to the consultant\'s NWD, to check it';
    $('appendItems').innerHTML = this.list.map((a) => {
      const state = a.state === 'loading' ? `<span class="muted">${esc(a.stage)} ${Math.round((a.fraction || 0) * 100)}%</span>`
        : a.state === 'error' ? `<span class="error-text">${esc(a.error)}</span>`
          : `<span class="muted">${a.models.length} model file${a.models.length === 1 ? '' : 's'}${a.warnings.length ? ` · <span title="${esc(a.warnings.join('\n'))}">⚠ ${a.warnings.length === 1 ? '1 note' : `${a.warnings.length} notes`}</span>` : ''}</span>`;
      const ready = a.state === 'ready';
      const unitSel = ready ? `<label class="ap-row" title="The length units the appended file is in, when it does not line up with the open file">Units
        <select data-units>${UNITS.map(([u, t]) => {
          const on = u === 0 ? !a.chosen : a.chosen && Math.abs(u - a.unitsPerMetre) < 1e-6 * u;
          return `<option value="${u}"${on ? ' selected' : ''}>${t}${u === 0 ? ` (${unitName(a.unitsPerMetre)})` : ''}</option>`;
        }).join('')}</select></label>` : '';
      const older = ready && a.older.length ? `<label class="ap-row ap-check" title="${esc(a.olderNames.join('\n'))}"><input type="checkbox" data-older ${a.hideOlder ? 'checked' : ''}>
        Hide the open file's older cop${a.older.length === 1 ? 'y' : 'ies'} (${a.older.length === 1 ? esc(a.olderNames[0]) : `${a.older.length} model files`})</label>` : '';
      return `<div class="ap-item" data-id="${a.id}">
        <div class="ap-head"><b title="${esc(a.file)}">${esc(a.name)}</b><button class="rv-x" data-remove="${a.id}" title="Take this file away">×</button></div>
        <div class="ap-state">${state}</div>${a.note ? `<div class="ap-note">${esc(a.note)}</div>` : ''}${unitSel}${older}</div>`;
    }).join('') || '<p class="muted small ap-empty">Nothing appended. An NWC or NWD added here is drawn with the open file, so you can check a new export in place.</p>';
  }

  /** What a progress file keeps: the files appended, with their units and older copies. */
  state() {
    return this.ready.map((a) => ({ path: a.file, unitsPerMetre: a.chosen ? a.unitsPerMetre : 0, hideOlder: a.hideOlder }));
  }
}

function unitName(u) {
  for (const [v, t] of UNITS) if (v > 0 && Math.abs(v - u) < 1e-6 * v) return t.toLowerCase();
  return `${u.toPrecision(4)} per metre`;
}
