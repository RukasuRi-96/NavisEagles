// Upload, Append, model library and NWF-opening flows (used by the home
// screen and the workspace).
import { api, uploadFile } from './api.js';
import { state, prefs } from './state.js';
import { esc, ic, el, fmtBytes, pickFiles, baseName, ext } from './util.js';
import { modal, progressToast, toast } from './ui/dialogs.js';

export const MODEL_ACCEPT = '.nwd,.nwc,.nwf,.rvt,.ifc,.dwg,.dgn,.fbx,.skp,.stp,.step,.iam,.ipt,.zip';

export function uploadOnly(projectId, file, onProgress) {
  return uploadFile(file, { projectId, onProgress });
}

function attachToWorkspace(ws, projectId, pm, urn, reuploaded) {
  if (!ws || ws.project?.id !== projectId) return;
  if (!ws.project.models.some((m) => m.id === pm.id)) ws.project.models.push(pm);
  if (reuploaded) ws.host.removeModel(pm.id);
  ws.models.markConverting(urn);
  ws.models.sync();
  ws.updateEmptyState();
  ws.projectPanel?.render();
  ws.afterReviewChange();
}

/** Upload files one after another (each file uploads in 3 parallel parts). */
export async function uploadFilesToProject(projectId, files, ws) {
  const added = [];
  for (const file of files) {
    const pt = progressToast(`Uploading ${file.name} (${fmtBytes(file.size)})…`);
    try {
      const res = await uploadOnly(projectId, file, (f) => pt.update(`Uploading ${file.name}… ${Math.round(f * 100)}%`, f));
      pt.update(`Adding ${file.name} to the project…`, 1);
      const current = ws?.project?.id === projectId ? ws.project : await api.getProject(projectId);
      let pm = current.models.find((m) => m.urn === res.urn);
      const reuploaded = Boolean(pm);
      if (!pm) pm = await api.addItem(projectId, 'models', { urn: res.urn, name: baseName(file.name), fileName: file.name, objectKey: res.objectKey });
      attachToWorkspace(ws, projectId, pm, res.urn, reuploaded);
      added.push(pm);
      if (res.translationError) pt.fail(`${file.name} uploaded, but the conversion could not start: ${res.translationError}`);
      else pt.done(`${file.name} uploaded - converting on the Autodesk cloud. It will appear when ready.`);
    } catch (err) {
      pt.fail(`${file.name}: ${err.message}`);
    }
  }
  return added;
}

export async function addLibraryModels(projectId, models, ws) {
  for (const m of models) {
    try {
      const pm = await api.addItem(projectId, 'models', { urn: m.urn, name: baseName(m.name), fileName: m.name, objectKey: m.objectKey });
      if (ws?.project?.id === projectId && !ws.project.models.some((x) => x.id === pm.id)) ws.project.models.push(pm);
    } catch (err) {
      toast(`${m.name}: ${err.message}`, 'error');
    }
  }
  if (ws?.project?.id === projectId) {
    ws.models.sync();
    ws.updateEmptyState();
    ws.projectPanel?.render();
    ws.afterReviewChange();
  }
}

/** Route picked/dropped files: NWF files go through the NWF flow, the rest are uploaded. */
export async function handleFiles(files, { ws, projectId }) {
  const nwf = files.filter((f) => ext(f.name) === 'nwf');
  const models = files.filter((f) => ext(f.name) !== 'nwf');
  const allowed = state.config?.modelExtensions || [];
  const bad = models.filter((f) => !allowed.includes(ext(f.name)));
  if (bad.length) toast(`Skipped unsupported files: ${bad.map((f) => f.name).join(', ')}`, 'warn', 6000);
  const ok = models.filter((f) => allowed.includes(ext(f.name)));
  if (ok.length) await uploadFilesToProject(projectId, ok, ws);
  for (const f of nwf) await nwfFlow(f, { ws, projectId });
}

function wireDropzone(zone, onFiles) {
  zone.addEventListener('click', async () => {
    const files = await pickFiles({ accept: MODEL_ACCEPT, multiple: true });
    if (files.length) onFiles(files);
  });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) onFiles(files);
  });
}

export function appendDialog(ws) {
  const projectId = ws.project.id;
  const body = el(`<div class="append">
      <div class="dropzone" tabindex="0">${ic('upload', 'xl')}<b>Drop NWD / NWC files here</b><span class="muted">or click to browse · several files at once · any size</span></div>
      <div class="row gap">
        <button class="btn" data-act="lib">${ic('library')}From model library</button>
        <button class="btn" data-act="nwf">${ic('file-box')}Open an NWF…</button>
      </div>
      <p class="muted sm">Files are uploaded to your Autodesk Platform Services storage and converted for fast streaming.
      Conversion of a large NWD can take several minutes the first time; after that it opens in seconds for everyone on the team.
      Uploading a file with the same name again replaces it (new version).</p>
    </div>`);
  return modal({
    title: 'Append models',
    width: 560,
    body,
    buttons: [{ label: 'Close', value: null }],
    onOpen: (root, close) => {
      wireDropzone(root.querySelector('.dropzone'), (files) => { close(null); handleFiles(files, { ws, projectId }); });
      root.querySelector('[data-act=lib]').onclick = () => { close(null); libraryDialog(ws); };
      root.querySelector('[data-act=nwf]').onclick = async () => {
        const [f] = await pickFiles({ accept: '.nwf' });
        if (f) { close(null); nwfFlow(f, { ws, projectId }); }
      };
    },
  });
}

export async function libraryDialog(ws) {
  const pt = progressToast('Loading model library…');
  let models;
  try { models = await api.listModels(); pt.done('Library loaded'); } catch (err) { pt.fail(err.message); return; }
  const existing = new Set(ws.project.models.map((m) => m.urn));
  const avail = models.filter((m) => !existing.has(m.urn));
  const body = el(`<div>
      <input class="input" placeholder="Filter…" data-k="filter">
      <div class="lib-list">${avail.length ? avail.map((m, i) => `
        <label class="lib-row" data-name="${esc(m.name.toLowerCase())}"><input type="checkbox" data-i="${i}"><span class="grow">${esc(m.name)}</span><span class="muted sm">${fmtBytes(m.size)}</span></label>`).join('')
        : '<div class="empty">Every uploaded model is already in this project.</div>'}</div>
    </div>`);
  body.querySelector('[data-k=filter]').oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    body.querySelectorAll('.lib-row').forEach((r) => { r.style.display = r.dataset.name.includes(q) ? '' : 'none'; });
  };
  const picked = await modal({
    title: 'Add from model library',
    width: 560,
    body,
    buttons: [{ label: 'Cancel', value: null }, { label: 'Add selected', primary: true, value: (r) => [...r.querySelectorAll('[data-i]:checked')].map((c) => avail[Number(c.dataset.i)]) }],
  });
  if (picked?.length) await addLibraryModels(ws.project.id, picked, ws);
}

/**
 * Open an NWF: read the list of appended files from it, re-use the ones that are
 * already in the library and ask for the rest. Creates a new project unless
 * `projectId` is given.
 */
export async function nwfFlow(file, { ws, projectId = null } = {}) {
  const pt = progressToast(`Reading ${file.name}…`);
  let refs = [];
  let library = [];
  try {
    refs = (await api.scanNwf(file)).references.filter((r) => r.ext !== 'nwf');
    library = await api.listModels().catch(() => []);
    pt.done(`${file.name}: ${refs.length} linked file(s) found`);
  } catch (err) {
    pt.fail(`${file.name}: ${err.message}`);
    return;
  }
  const allowed = state.config?.modelExtensions || [];
  const byName = new Map(library.map((m) => [m.name.toLowerCase(), m]));
  const provided = new Map(); // lower-case name -> File
  const rows = () => refs.map((r) => {
    const key = r.name.toLowerCase();
    const lib = byName.get(key);
    const file2 = provided.get(key);
    const supported = allowed.includes(r.ext);
    const status = file2 ? `<span class="ok">${ic('check', 'xs')}will upload (${fmtBytes(file2.size)})</span>`
      : lib ? `<span class="ok">${ic('check', 'xs')}already uploaded</span>`
        : supported ? `<span class="err">${ic('triangle-alert', 'xs')}missing - add it below</span>`
          : `<span class="muted">.${esc(r.ext)} not supported</span>`;
    return `<div class="nwf-row"><div class="grow"><div class="nm">${esc(r.name)}</div>${r.path ? `<div class="muted xs path">${esc(r.path)}</div>` : ''}</div><div class="sm">${status}</div></div>`;
  }).join('');
  const extras = () => [...provided.values()].filter((f) => !refs.some((r) => r.name.toLowerCase() === f.name.toLowerCase()));
  const body = el(`<div>
      <p class="muted sm">An NWF only stores links to other files. ${refs.length
    ? `This NWF links to <b>${refs.length}</b> file(s). Files already uploaded are re-used; drop the missing ones below (matched by file name).`
    : '<b>No linked files could be read from this NWF.</b> Add the NWC / NWD files it uses below.'}</p>
      <div class="nwf-list">${rows()}</div>
      <div class="extra muted sm"></div>
      <div class="dropzone small">${ic('upload')}<b>Add files</b><span class="muted">drop or click - NWC / NWD / RVT …</span></div>
      ${projectId ? '' : `<label class="field"><span>New project name</span><input class="input" data-k="name" value="${esc(baseName(file.name))}"></label>`}
    </div>`);
  const refresh = () => {
    body.querySelector('.nwf-list').innerHTML = rows();
    const ex = extras();
    body.querySelector('.extra').textContent = ex.length ? `Also uploading: ${ex.map((f) => f.name).join(', ')}` : '';
  };
  wireDropzone(body.querySelector('.dropzone'), (files) => {
    files.filter((f) => allowed.includes(ext(f.name))).forEach((f) => provided.set(f.name.toLowerCase(), f));
    refresh();
  });
  const res = await modal({
    title: `Open ${file.name}`,
    width: 640,
    body,
    buttons: [{ label: 'Cancel', value: null }, { label: projectId ? 'Add to project' : 'Create project', primary: true, value: (r) => ({ name: r.querySelector('[data-k=name]')?.value.trim() }) }],
    validate: () => {
      const n = refs.filter((r) => byName.has(r.name.toLowerCase())).length + provided.size;
      if (!n) { toast('Add at least one model file', 'warn'); return false; }
      return true;
    },
  });
  if (!res) return;

  let pid = projectId;
  if (!pid) pid = (await api.createProject({ name: res.name || baseName(file.name), createdBy: prefs.user || '' })).id;
  const fromLibrary = refs.map((r) => byName.get(r.name.toLowerCase())).filter((m) => m && !provided.has(m.name.toLowerCase()));
  if (fromLibrary.length) await addLibraryModels(pid, fromLibrary, ws);
  if (!projectId) location.hash = `#/p/${pid}`;
  if (provided.size) await uploadFilesToProject(pid, [...provided.values()], ws);
}
