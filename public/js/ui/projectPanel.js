// Project panel: the appended models (like Navisworks' file list in the
// Selection Tree root), with conversion status, visibility and transform.
import { esc, ic } from '../util.js';

export class ProjectPanel {
  constructor(el, ws) {
    this.el = el;
    this.ws = ws;
    this.el.innerHTML = `
      <div class="pane-toolbar">
        <button class="btn primary sm" data-act="append">${ic('file-plus-2')}Append</button>
        <button class="btn sm" data-act="refresh" title="Reload all models">${ic('refresh-cw')}</button>
        <span class="grow"></span>
      </div>
      <div class="model-list"></div>
      <div class="file-views"></div>`;
    this.listEl = this.el.querySelector('.model-list');
    this.viewsEl = this.el.querySelector('.file-views');
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('change', (e) => {
      if (e.target.dataset.act === 'vis') ws.setModelVisible(e.target.closest('.model-item').dataset.id, e.target.checked);
    });
    ws.host.on('models', () => this.render());
  }

  statusOf(pm) {
    const entry = this.ws.host.entries.get(pm.id);
    const tr = this.ws.models.status.get(pm.urn);
    if (entry?.status === 'loaded') return { cls: 'ok', text: 'Loaded' };
    if (entry?.status === 'error') return { cls: 'err', text: entry.error };
    if (entry?.status === 'loading') return { cls: 'busy', text: 'Loading into viewer…' };
    if (!tr) return { cls: 'busy', text: 'Checking…' };
    if (tr.error) return { cls: 'err', text: tr.error };
    if (tr.status === 'pending' || tr.status === 'inprogress') return { cls: 'busy', text: `Converting on Autodesk cloud… ${tr.progress && tr.progress !== 'complete' ? tr.progress : ''}` };
    if (tr.status === 'failed' || tr.status === 'timeout') return { cls: 'err', text: `Conversion failed. ${tr.messages?.find((m) => m.type === 'error')?.message || ''}`, retry: true };
    if (tr.status === 'none') return { cls: 'err', text: 'Not converted yet.', retry: true };
    return { cls: 'busy', text: tr.status };
  }

  render() {
    const p = this.ws.project;
    if (!p) return;
    if (!p.models.length) {
      this.listEl.innerHTML = `<div class="empty">This project has no models yet.<br><br>
        <button class="btn primary" data-act="append">${ic('file-plus-2')}Append NWD / NWC files</button></div>`;
      this.viewsEl.innerHTML = '';
      return;
    }
    this.listEl.innerHTML = p.models.map((pm) => {
      const s = this.statusOf(pm);
      const t = pm.transform;
      const moved = t && (t.tx || t.ty || t.tz || t.rz || (t.scale && t.scale !== 1));
      return `<div class="model-item" data-id="${pm.id}">
        <input type="checkbox" data-act="vis" title="Show / hide" ${pm.visible !== false ? 'checked' : ''}>
        <div class="grow">
          <div class="nm" title="${esc(pm.fileName || pm.name)}">${esc(pm.name)}${moved ? ` <span class="muted sm" title="Transformed">${ic('move-3d', 'xs')}</span>` : ''}</div>
          <div class="sm status ${s.cls}">${s.cls === 'busy' ? ic('loader-circle', 'xs spin') : ''}${esc(s.text)}</div>
        </div>
        ${s.retry ? `<button class="icon-btn" data-act="retry" title="Convert again">${ic('rotate-ccw')}</button>` : ''}
        <button class="icon-btn" data-act="menu" title="More">${ic('ellipsis-vertical')}</button>
      </div>`;
    }).join('');

    const views = [...this.ws.host.entries.values()].flatMap((e) => (e.views || []).map((v, i) => ({ e, v, i })));
    this.viewsEl.innerHTML = views.length ? `
      <div class="section-head">${ic('images')}<b>Viewpoints saved in the files</b></div>
      ${views.map(({ e, v, i }) => `<div class="file-view" data-pm="${e.pm.id}" data-i="${i}">${ic('camera', 'xs')}<span class="nm">${esc(v.name)}</span><span class="muted sm">${esc(e.pm.name)}</span></div>`).join('')}` : '';
  }

  onClick(e) {
    const actEl = e.target.closest('[data-act]');
    const act = actEl?.dataset.act;
    if (act === 'append') return this.ws.run('append');
    if (act === 'refresh') return this.ws.run('refresh');
    const fv = e.target.closest('.file-view');
    if (fv) {
      const entry = this.ws.host.entries.get(fv.dataset.pm);
      const v = entry?.views?.[Number(fv.dataset.i)];
      if (v) this.ws.showFileView(entry, v);
      return;
    }
    const item = e.target.closest('.model-item');
    if (!item) return;
    const pm = this.ws.project.models.find((m) => m.id === item.dataset.id);
    if (!pm) return;
    if (act === 'retry') return this.ws.models.retranslate(pm);
    if (act === 'menu') {
      return this.ws.contextMenu(actEl, [
        { label: 'Zoom to model', icon: 'focus', run: () => this.ws.host.focusModel(pm.id) },
        { label: 'Select model', icon: 'mouse-pointer-click', run: () => this.ws.selectModel(pm.id) },
        { label: 'Units & Transform…', icon: 'move-3d', run: () => this.ws.transformDialog(pm) },
        { label: 'Reload', icon: 'refresh-cw', run: () => this.ws.models.reload(pm) },
        { label: 'Upload new version…', icon: 'upload', run: () => this.ws.uploadNewVersion(pm) },
        { label: 'Convert again', icon: 'rotate-ccw', run: () => this.ws.models.retranslate(pm) },
        { label: 'Rename…', icon: 'type', run: () => this.ws.renameItem('models', pm) },
        { label: 'Remove from project', icon: 'trash-2', danger: true, run: () => this.ws.removeModel(pm) },
      ]);
    }
    if (!act) this.ws.host.focusModel(pm.id);
  }
}
