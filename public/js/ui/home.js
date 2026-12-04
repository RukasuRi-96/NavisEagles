// Home screen: projects (federations), quick open, model library.
import { api } from '../api.js';
import { state, prefs } from '../state.js';
import { $, esc, ic, timeAgo, fmtBytes, pickFiles, baseName, ext, download, safeName } from '../util.js';
import { modal, promptText, confirmBox, toast } from './dialogs.js';
import { MODEL_ACCEPT, handleFiles } from '../flows.js';

export class Home {
  constructor(el, app) {
    this.el = el;
    this.app = app;
    this.libraryOpen = false;
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('dragover', (e) => { e.preventDefault(); this.el.classList.add('drag'); });
    this.el.addEventListener('dragleave', (e) => { if (e.target === this.el) this.el.classList.remove('drag'); });
    this.el.addEventListener('drop', (e) => {
      e.preventDefault();
      this.el.classList.remove('drag');
      const files = [...(e.dataTransfer?.files || [])];
      if (files.length) this.openFiles(files);
    });
  }

  get configured() { return state.config?.configured; }

  async show() {
    document.title = 'NavisEagles';
    const cfg = state.config;
    this.el.innerHTML = `
      <div class="home-inner">
        <div class="hero">
          <div>
            <h1>${ic('box', 'xl')} NavisEagles</h1>
            <p>View, federate and review Navisworks <b>NWD</b>, <b>NWC</b> and <b>NWF</b> files in the browser - no Navisworks licence needed.
            Comment, redline, tag, measure and section, then share the federation with your team or export BCF / Navisworks viewpoints.</p>
          </div>
          <div class="actions">
            <button class="btn primary lg" data-act="open-files" ${this.configured ? '' : 'disabled'}>${ic('folder-open')}Open NWD / NWC…</button>
            <button class="btn lg" data-act="open-nwf" ${this.configured ? '' : 'disabled'}>${ic('file-box')}Open NWF…</button>
            <button class="btn lg" data-act="new">${ic('plus')}New project</button>
            <button class="btn lg" data-act="import">${ic('file-json')}Import federation…</button>
          </div>
          <div class="drop-hint">${ic('upload')} …or drop NWD / NWC / NWF files anywhere on this page</div>
        </div>
        ${cfg.configured ? '' : `
          <div class="callout warn">${ic('triangle-alert')}<div><b>Autodesk Platform Services is not configured.</b><br>
          NWD / NWC are closed Autodesk formats; this app uses Autodesk's own cloud conversion and viewer to open them.
          Create a free app at <a href="https://aps.autodesk.com/myapps" target="_blank" rel="noopener">aps.autodesk.com/myapps</a>,
          copy its Client ID and Secret into the <code>.env</code> file (see <code>.env.example</code>) and restart the server. Details are in the README.</div></div>`}
        <div class="section-title"><h2>Projects</h2><span class="muted sm">A project is a federation of models plus its viewpoints, comments and sets - like an NWF, shared by everyone on this server.</span></div>
        <div class="project-grid"><div class="muted">Loading…</div></div>
        <div class="section-title clickable" data-act="toggle-lib"><h2>${ic(this.libraryOpen ? 'chevron-down' : 'chevron-right')} Model library</h2><span class="muted sm">All files uploaded to your Autodesk storage bucket${cfg.bucket ? ` (${esc(cfg.bucket)})` : ''}.</span></div>
        <div class="library ${this.libraryOpen ? '' : 'hidden'}"></div>
      </div>`;
    await this.renderProjects();
    if (this.libraryOpen) this.renderLibrary();
  }

  async renderProjects() {
    const grid = this.el.querySelector('.project-grid');
    try {
      this.projects = await api.listProjects();
    } catch (err) {
      grid.innerHTML = `<div class="callout error">${esc(err.message)}</div>`;
      return;
    }
    if (!this.projects.length) {
      grid.innerHTML = `<div class="empty-card">${ic('layers', 'xl')}<div>No projects yet.<br>Open some NWD / NWC files to create your first federation.</div></div>`;
      return;
    }
    grid.innerHTML = this.projects.map((p) => `
      <div class="project-card" data-id="${p.id}">
        <div class="pc-thumb">${p.models[0] && this.configured ? `<img loading="lazy" src="${api.thumbnailUrl(p.models[0].urn)}" alt="" onerror="this.remove()">` : ''}${ic('box', 'xl ph')}</div>
        <div class="pc-body">
          <div class="row"><div class="nm grow">${esc(p.name)}</div><button class="icon-btn" data-act="menu" title="More">${ic('ellipsis-vertical')}</button></div>
          <div class="muted sm">${p.modelCount} model${p.modelCount === 1 ? '' : 's'} · ${p.viewpointCount} viewpoint${p.viewpointCount === 1 ? '' : 's'} · ${p.commentCount} comment${p.commentCount === 1 ? '' : 's'}</div>
          <div class="muted sm ellipsis">${esc(p.models.map((m) => m.name).join(', ') || 'No models')}</div>
          <div class="muted xs">Updated ${timeAgo(p.updatedAt)}${p.createdBy ? ` · by ${esc(p.createdBy)}` : ''}</div>
        </div>
      </div>`).join('');
  }

  async renderLibrary() {
    const box = this.el.querySelector('.library');
    if (!this.configured) { box.innerHTML = '<div class="muted">Not available until APS is configured.</div>'; return; }
    box.innerHTML = '<div class="muted">Loading…</div>';
    let models;
    try { models = await api.listModels(); } catch (err) { box.innerHTML = `<div class="callout error">${esc(err.message)}</div>`; return; }
    if (!models.length) { box.innerHTML = '<div class="muted">No files uploaded yet.</div>'; return; }
    box.innerHTML = `<table class="table"><thead><tr><th>File</th><th>Size</th><th>Conversion</th><th></th></tr></thead><tbody>
      ${models.map((m) => `<tr data-urn="${m.urn}"><td>${esc(m.name)}</td><td>${fmtBytes(m.size)}</td><td class="st-cell muted">…</td>
        <td class="right"><button class="icon-btn" data-act="lib-del" title="Delete from storage">${ic('trash-2')}</button></td></tr>`).join('')}
      </tbody></table>`;
    for (const m of models) {
      api.modelStatus(m.urn).then((s) => {
        const td = box.querySelector(`tr[data-urn="${m.urn}"] .st-cell`);
        if (td) td.textContent = s.status === 'success' ? 'Ready' : s.status === 'none' ? 'Not converted' : `${s.status} ${s.progress || ''}`;
      }).catch(() => {});
    }
    this.libraryModels = models;
  }

  async openFiles(files) {
    if (!this.configured) return toast('Configure Autodesk Platform Services first (see README)', 'error');
    const models = files.filter((f) => ext(f.name) !== 'nwf');
    const nwf = files.filter((f) => ext(f.name) === 'nwf');
    if (models.length) {
      const name = models.length === 1 ? baseName(models[0].name) : `${baseName(models[0].name)} + ${models.length - 1} more`;
      const p = await api.createProject({ name, createdBy: prefs.user });
      location.hash = `#/p/${p.id}`;
      await handleFiles(models, { ws: this.app.ws, projectId: p.id });
    }
    for (const f of nwf) await handleFiles([f], { ws: this.app.ws, projectId: null });
  }

  async onClick(e) {
    const actEl = e.target.closest('[data-act]');
    const act = actEl?.dataset.act;
    const card = e.target.closest('.project-card');
    if (act === 'open-files') {
      const files = await pickFiles({ accept: MODEL_ACCEPT, multiple: true });
      if (files.length) this.openFiles(files);
      return;
    }
    if (act === 'open-nwf') {
      const files = await pickFiles({ accept: '.nwf' });
      if (files.length) this.openFiles(files);
      return;
    }
    if (act === 'new') {
      const name = await promptText('New project', { label: 'Project name', placeholder: 'e.g. Station A - MEP coordination' });
      if (!name) return;
      const p = await api.createProject({ name, createdBy: prefs.user });
      location.hash = `#/p/${p.id}`;
      return;
    }
    if (act === 'import') return this.importFederation();
    if (act === 'toggle-lib') {
      this.libraryOpen = !this.libraryOpen;
      this.el.querySelector('.library').classList.toggle('hidden', !this.libraryOpen);
      actEl.querySelector('h2').innerHTML = `${ic(this.libraryOpen ? 'chevron-down' : 'chevron-right')} Model library`;
      if (this.libraryOpen) this.renderLibrary();
      return;
    }
    if (act === 'lib-del') {
      const urn = actEl.closest('tr').dataset.urn;
      const m = this.libraryModels.find((x) => x.urn === urn);
      const used = (this.projects || []).filter((p) => p.models.some((x) => x.urn === urn)).map((p) => p.name);
      const ok = await confirmBox('Delete file', `Permanently delete <b>${esc(m.name)}</b> from your Autodesk storage?${used.length ? `<br><br>It is used by: <b>${esc(used.join(', '))}</b>. Those projects will no longer be able to display it.` : ''}`, { okLabel: 'Delete', danger: true });
      if (!ok) return;
      try { await api.deleteModel(urn); toast('Deleted', 'success'); this.renderLibrary(); } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (!card) return;
    const p = this.projects.find((x) => x.id === card.dataset.id);
    if (act === 'menu') {
      return this.app.ws.contextMenu(actEl, [
        { label: 'Open', icon: 'folder-open', run: () => { location.hash = `#/p/${p.id}`; } },
        { label: 'Rename…', icon: 'type', run: async () => {
          const name = await promptText('Rename project', { value: p.name });
          if (name) { await api.updateProject(p.id, { name }); this.renderProjects(); }
        } },
        { label: 'Save federation file', icon: 'file-json', run: () => this.exportFederation(p.id) },
        { label: 'Delete project', icon: 'trash-2', danger: true, run: async () => {
          if (!(await confirmBox('Delete project', `Delete <b>${esc(p.name)}</b> with all its viewpoints and comments? Uploaded model files are kept in the library.`, { okLabel: 'Delete', danger: true }))) return;
          await api.deleteProject(p.id);
          this.renderProjects();
        } },
      ]);
    }
    location.hash = `#/p/${p.id}`;
  }

  async exportFederation(id) {
    const p = await api.getProject(id);
    const data = {
      format: 'naviseagles-federation', version: 1, exportedAt: new Date().toISOString(), name: p.name,
      models: p.models.map(({ urn, name, fileName, objectKey, visible, transform }) => ({ urn, name, fileName, objectKey, visible, transform })),
      viewpoints: p.viewpoints.map(({ id: _id, snapshot, ...v }) => v),
      sets: p.sets.map(({ id: _id, ...s }) => s),
    };
    download(JSON.stringify(data, null, 1), `${safeName(p.name)}.nefed.json`, 'application/json');
  }

  async importFederation() {
    const [file] = await pickFiles({ accept: '.json' });
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch { return toast('This is not a valid federation file', 'error'); }
    if (data.format !== 'naviseagles-federation') return toast('This is not a NavisEagles federation file', 'error');
    const name = await promptText('Import federation', { label: 'Project name', value: data.name || baseName(file.name) });
    if (!name) return;
    const p = await api.createProject({ name, createdBy: prefs.user, models: data.models || [], viewpoints: data.viewpoints || [], sets: data.sets || [] });
    toast('Federation imported', 'success');
    location.hash = `#/p/${p.id}`;
  }
}

export async function loginScreen(el) {
  return new Promise((resolve) => {
    el.innerHTML = `<div class="login"><div class="login-card">
      <h1>${ic('box', 'xl')} NavisEagles</h1>
      <p class="muted">Enter the team access code to continue.</p>
      <input class="input lg" type="password" placeholder="Access code" autocomplete="current-password">
      <button class="btn primary lg">Continue</button>
      <div class="err sm"></div></div></div>`;
    const input = el.querySelector('input');
    const go = async () => {
      try {
        await api.login(input.value);
        resolve();
      } catch (err) {
        el.querySelector('.err').textContent = err.message;
      }
    };
    el.querySelector('button').onclick = go;
    input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    input.focus();
  });
}

export { modal };
