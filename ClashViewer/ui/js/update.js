// The Update button: shows what changed in newer versions, downloads one and restarts into it.
import { getJson, postJson, onHostMessage } from './api.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** A small, safe subset of Markdown for release notes: headings, lists, bold, code. Links show their text. */
export function notesHtml(md) {
  const inline = (s) => esc(s)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\*([^*]+)\*/g, '<i>$1</i>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  const out = [];
  let list = false;
  for (const raw of String(md || '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) {
      if (!list) { out.push('<ul>'); list = true; }
      out.push(`<li>${inline(item[1])}</li>`);
      continue;
    }
    if (list) { out.push('</ul>'); list = false; }
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) out.push(`<h4>${inline(h[1])}</h4>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('');
}

function date(d) {
  if (!d) return '';
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? '' : t.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export class UpdateDialog {
  constructor({ toast }) {
    this.toast = toast;
    this.dialog = $('updateDialog');
    this.status = null;
    $('btnUpdate').onclick = () => this.open();
    $('updateClose').onclick = () => this.dialog.close();
    this.dialog.addEventListener('close', () => { clearTimeout(this.timer); });
    $('updateBody').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      if (b.dataset.act === 'check') this.post('check');
      else if (b.dataset.act === 'download') this.post('download');
      else if (b.dataset.act === 'apply') this.apply();
    });
    onHostMessage((msg) => { if (msg?.type === 'updated') this.toast(`Eagles Clash Viewer was updated to version ${msg.version}.`, 6000); });
  }

  /** At start: check once in the background and mark the button if there is something new. */
  async checkQuietly() {
    try {
      let s = await getJson('/api/update');
      if (!s.supported) { $('btnUpdate').hidden = true; return; }
      $('btnUpdate').hidden = false;
      if (s.state === 'idle') s = await postJson('/api/update/check-auto', {});
      for (let i = 0; i < 40 && s.state === 'checking'; i++) {
        await new Promise((r) => setTimeout(r, 500));
        s = await getJson('/api/update');
      }
      this.mark(s);
    } catch { /* offline: the button still works */ }
  }

  mark(s) {
    this.status = s;
    const ready = s.state === 'available' || s.state === 'ready' || s.state === 'downloading';
    $('updateDot').hidden = !ready;
    $('btnUpdate').title = ready && s.releases.length ? `Version ${s.releases[0].version} is available` : `Eagles Clash Viewer ${s.current || ''}: check for a newer version`;
  }

  async open() {
    this.dialog.showModal();
    this.render({ state: 'checking', releases: [], current: this.status?.current || '' });
    let s = await getJson('/api/update');
    if (!['available', 'ready', 'downloading', 'checking'].includes(s.state)) s = await postJson('/api/update/check', {});
    this.follow(s);
  }

  async post(action) {
    try { this.follow(await postJson(`/api/update/${action}`, {})); } catch (e) { this.toast(e.message, 6000); }
  }

  /** Show the state, and keep polling while something is running. */
  follow(s) {
    clearTimeout(this.timer);
    this.mark(s);
    this.render(s);
    if (this.dialog.open && (s.state === 'checking' || s.state === 'downloading')) {
      this.timer = setTimeout(async () => {
        try { this.follow(await getJson('/api/update')); } catch (e) { this.render({ ...s, state: 'error', error: e.message }); }
      }, 400);
    }
  }

  async apply() {
    try {
      const r = await postJson('/api/update/apply', {});
      if (r.restarting) $('updateBody').innerHTML = '<p>Installing the update. Eagles Clash Viewer will close and open again in a few seconds.</p>';
    } catch (e) {
      this.toast(e.message, 6000);
    }
  }

  render(s) {
    const cur = s.current ? `You have version <b>${esc(s.current)}</b>.` : '';
    const latest = s.releases && s.releases[0];
    const notes = (s.releases || []).map((r) => `<section class="release"><h3>Version ${esc(r.version)}${r.name && !r.name.includes(r.version) ? ` · ${esc(r.name)}` : ''} <span class="muted small">${date(r.published)}</span></h3>${notesHtml(r.notes) || '<p class="muted">No notes for this version.</p>'}</section>`).join('');
    let html;
    switch (s.state) {
      case 'checking':
        html = `<p>${cur}</p><p class="muted"><span class="spinner inline"></span> Checking GitHub for a newer version…</p>`;
        break;
      case 'uptodate':
        html = (s.newestPublished
          ? `<p>${cur} It is the latest version.</p>`
          : `<p>${cur}</p><p>No version of Eagles Clash Viewer has been published on the project's GitHub releases page yet, so there is nothing to update to. Once a version is published there, it appears here with its list of changes.</p>`)
          + '<div class="dlg-actions"><button class="btn" data-act="check">Check again</button></div>';
        break;
      case 'available':
        html = `<p>${cur} Version <b>${esc(latest.version)}</b> is available. What changed:</p><div class="notes">${notes}</div>
          <div class="dlg-actions"><button class="btn primary" data-act="download">Download and install</button></div>`;
        break;
      case 'downloading':
        html = `<p>Downloading version <b>${esc(latest?.version || '')}</b>…</p><div class="progress"><div style="width:${Math.round((s.fraction || 0) * 100)}%"></div></div><div class="notes">${notes}</div>`;
        break;
      case 'ready':
        html = `<p>Version <b>${esc(latest?.version || '')}</b> is downloaded and checked.</p>
          ${s.canApply ? '<p class="muted">Eagles Clash Viewer will close, update itself and open again, with the same file.</p>' : '<p class="muted">Restart the desktop app to install it.</p>'}
          <div class="notes">${notes}</div>
          <div class="dlg-actions">${s.canApply ? '<button class="btn primary" data-act="apply">Restart and update</button>' : ''}</div>`;
        break;
      case 'error':
        html = `<p>${cur}</p><p class="error-text">${esc(s.error)}</p><div class="dlg-actions"><button class="btn" data-act="check">Try again</button></div>`;
        break;
      default:
        html = `<p>${cur}</p><div class="dlg-actions"><button class="btn" data-act="check">Check for updates</button></div>`;
    }
    $('updateBody').innerHTML = html;
  }
}
