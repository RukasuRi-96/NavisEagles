// Saved Viewpoints + Comments (Navisworks' "Saved Viewpoints" and "Comments"
// windows combined). Comments use the Navisworks statuses New / Active /
// Approved / Resolved and are shared with everyone who opens the project.
import { esc, ic, timeAgo, fmtDate, STATUS_LABEL, debounce } from '../util.js';
import { api } from '../api.js';

const STATUSES = ['new', 'active', 'approved', 'resolved'];

export function latestStatus(vp) {
  return vp.comments?.length ? vp.comments[vp.comments.length - 1].status : null;
}

export class ViewpointsPanel {
  constructor(el, ws) {
    this.el = el;
    this.ws = ws;
    this.filterStatus = 'all';
    this.search = '';
    this.el.innerHTML = `
      <div class="pane-toolbar">
        <button class="btn primary sm" data-act="save">${ic('camera')}Save Viewpoint</button>
        <span class="grow"></span>
        <button class="icon-btn" data-act="more" title="Import / export">${ic('ellipsis-vertical')}</button>
      </div>
      <div class="pane-toolbar">
        <input class="input sm" placeholder="Search viewpoints & comments…" id="vpSearch">
        <select class="input sm" id="vpStatus" style="max-width:110px">
          <option value="all">All</option>
          ${STATUSES.map((s) => `<option value="${s}">${STATUS_LABEL[s]}</option>`).join('')}
          <option value="none">No comments</option>
          <option value="tags">Tags only</option>
        </select>
      </div>
      <div class="vp-list"></div>
      <div class="vp-detail"></div>`;
    this.listEl = this.el.querySelector('.vp-list');
    this.detailEl = this.el.querySelector('.vp-detail');
    this.el.querySelector('#vpSearch').addEventListener('input', debounce((e) => { this.search = e.target.value.trim().toLowerCase(); this.render(); }, 150));
    this.el.querySelector('#vpStatus').addEventListener('change', (e) => { this.filterStatus = e.target.value; this.render(); });
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('change', (e) => this.onChange(e));
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'newComment') { e.preventDefault(); this.postComment(); }
    });
    this.render();
  }

  get project() { return this.ws.project; }

  visible() {
    let vps = this.project?.viewpoints || [];
    if (this.filterStatus === 'none') vps = vps.filter((v) => !v.comments?.length);
    else if (this.filterStatus === 'tags') vps = vps.filter((v) => v.tag);
    else if (this.filterStatus !== 'all') vps = vps.filter((v) => latestStatus(v) === this.filterStatus);
    if (this.search) {
      vps = vps.filter((v) => `${v.name} ${v.folder || ''} ${v.tag ? `tag ${v.tag.number}` : ''} ${(v.comments || []).map((c) => `${c.author} ${c.body}`).join(' ')}`.toLowerCase().includes(this.search));
    }
    return vps;
  }

  render() {
    const p = this.project;
    if (!p) return;
    const vps = this.visible();
    const active = this.ws.state.activeViewpointId;
    if (!p.viewpoints.length) {
      this.listEl.innerHTML = `<div class="empty">No saved viewpoints yet.<br><br>
        ${ic('camera')} <b>Save Viewpoint</b> stores the camera, section planes and hidden objects.<br>
        ${ic('pencil')} <b>Redline</b> and ${ic('map-pin')} <b>Add Tag</b> (Review tab) create viewpoints with markups and comments.</div>`;
    } else if (!vps.length) {
      this.listEl.innerHTML = '<div class="empty">No viewpoints match the filter.</div>';
    } else {
      let folder = null;
      this.listEl.innerHTML = vps.map((vp) => {
        const st = latestStatus(vp);
        const head = vp.folder && vp.folder !== folder ? `<div class="vp-folder">${ic('folder')}${esc(vp.folder)}</div>` : '';
        folder = vp.folder || null;
        return `${head}<div class="vp-item ${vp.id === active ? 'on' : ''}" data-id="${vp.id}">
          <div class="thumb">${vp.snapshot ? `<img loading="lazy" src="${api.snapshotUrl(p.id, vp)}" alt="">` : ic('camera')}</div>
          <div class="vp-meta">
            <div class="nm">${vp.tag ? `<span class="tagno">${vp.tag.number}</span>` : ''}${vp.markupSvg ? ic('pencil', 'xs') : ''}${esc(vp.name)}</div>
            <div class="muted sm">${esc(vp.createdBy || '')} · ${timeAgo(vp.createdAt)}</div>
            <div class="sm">${st ? `<span class="st st-${st}">${STATUS_LABEL[st]}</span>` : ''} ${vp.comments?.length ? `<span class="muted">${ic('message-square', 'xs')}${vp.comments.length}</span>` : ''}</div>
          </div>
        </div>`;
      }).join('');
    }
    this.renderDetail();
  }

  renderDetail() {
    const vp = this.project?.viewpoints.find((v) => v.id === this.ws.state.activeViewpointId);
    if (!vp) { this.detailEl.innerHTML = ''; this.detailEl.classList.remove('open'); return; }
    this.detailEl.classList.add('open');
    const comments = vp.comments || [];
    const lastStatus = latestStatus(vp) || 'new';
    this.detailEl.innerHTML = `
      <div class="vpd-head">
        <div class="grow">
          <div class="nm">${vp.tag ? `<span class="tagno">${vp.tag.number}</span>` : ''}${esc(vp.name)}</div>
          <div class="muted sm">${esc(vp.createdBy || '')} · ${fmtDate(vp.createdAt)}${vp.tag?.objectName ? ` · ${esc(vp.tag.objectName)}` : ''}</div>
        </div>
        <button class="icon-btn" data-act="vp-menu" data-id="${vp.id}" title="Viewpoint actions">${ic('ellipsis-vertical')}</button>
        <button class="icon-btn" data-act="vp-close" title="Close">${ic('x')}</button>
      </div>
      <div class="comments">
        ${comments.length ? comments.map((c) => `
          <div class="comment" data-cid="${c.id}">
            <div class="row gap"><b>${esc(c.author)}</b><span class="muted sm">${fmtDate(c.createdAt)}${c.editedAt ? ' (edited)' : ''}</span><span class="grow"></span>
              <select class="status-select st-${c.status}" data-act="status">${STATUSES.map((s) => `<option value="${s}" ${s === c.status ? 'selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}</select>
              <button class="icon-btn xs" data-act="c-menu" title="More">${ic('ellipsis-vertical')}</button>
            </div>
            <div class="body">${esc(c.body).replace(/\n/g, '<br>')}</div>
          </div>`).join('') : '<div class="empty sm">No comments yet.</div>'}
      </div>
      <div class="comment-new">
        <textarea class="input" id="newComment" rows="2" placeholder="Add a comment… (Ctrl+Enter to post)"></textarea>
        <div class="row gap">
          <select class="input sm" id="newCommentStatus" style="max-width:120px">${STATUSES.map((s) => `<option value="${s}" ${s === lastStatus ? 'selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}</select>
          <span class="grow"></span>
          <button class="btn primary sm" data-act="post">${ic('send')}Post</button>
        </div>
      </div>`;
  }

  async postComment() {
    const vp = this.project.viewpoints.find((v) => v.id === this.ws.state.activeViewpointId);
    const ta = this.el.querySelector('#newComment');
    const body = ta?.value.trim();
    if (!vp || !body) return;
    const status = this.el.querySelector('#newCommentStatus').value;
    const author = await this.ws.userName();
    if (!author) return;
    try {
      const c = await api.addComment(this.project.id, vp.id, { body, status, author });
      vp.comments.push(c);
      this.render();
      this.ws.afterReviewChange();
    } catch (err) { this.ws.toast(err.message, 'error'); }
  }

  async onChange(e) {
    if (e.target.dataset.act !== 'status') return;
    const vp = this.project.viewpoints.find((v) => v.id === this.ws.state.activeViewpointId);
    const cid = e.target.closest('.comment')?.dataset.cid;
    const c = vp?.comments.find((x) => x.id === cid);
    if (!c) return;
    try {
      Object.assign(c, await api.updateComment(this.project.id, vp.id, cid, { status: e.target.value }));
      this.render();
      this.ws.afterReviewChange();
    } catch (err) { this.ws.toast(err.message, 'error'); }
  }

  async onClick(e) {
    const actEl = e.target.closest('[data-act]');
    const act = actEl?.dataset.act;
    if (act === 'save') return this.ws.run('saveViewpoint');
    if (act === 'more') {
      return this.ws.contextMenu(actEl, [
        { label: 'Import Navisworks viewpoints XML…', icon: 'file-input', run: () => this.ws.run('importNavisXml') },
        { label: 'Export Navisworks viewpoints XML', icon: 'file-output', run: () => this.ws.run('exportNavisXml') },
        { label: 'Import BCF…', icon: 'package-open', run: () => this.ws.run('importBcf') },
        { label: 'Export BCF', icon: 'package', run: () => this.ws.run('exportBcf') },
        { label: 'Viewpoints report (HTML/PDF)', icon: 'file-text', run: () => this.ws.run('exportReport') },
        { label: 'Comments CSV', icon: 'file-spreadsheet', run: () => this.ws.run('exportCommentsCsv') },
      ]);
    }
    if (act === 'post') return this.postComment();
    if (act === 'vp-close') { this.ws.state.activeViewpointId = null; this.ws.redline.clearView(); this.render(); this.ws.tags.render(); return; }
    if (act === 'vp-menu') {
      const vp = this.project.viewpoints.find((v) => v.id === actEl.dataset.id);
      return this.ws.contextMenu(actEl, [
        { label: 'Update to current view', icon: 'refresh-cw', run: () => this.ws.updateViewpoint(vp) },
        { label: vp.markupSvg ? 'Edit redline' : 'Add redline', icon: 'pencil', run: () => this.ws.editRedline(vp) },
        { label: 'Copy link', icon: 'link', run: () => this.ws.copyViewpointLink(vp) },
        { label: 'Rename…', icon: 'type', run: () => this.ws.renameItem('viewpoints', vp) },
        { label: 'Move to folder…', icon: 'folder', run: () => this.ws.moveToFolder(vp) },
        { label: 'Delete viewpoint', icon: 'trash-2', danger: true, run: () => this.ws.deleteItem('viewpoints', vp) },
      ]);
    }
    if (act === 'c-menu') {
      const vp = this.project.viewpoints.find((v) => v.id === this.ws.state.activeViewpointId);
      const c = vp?.comments.find((x) => x.id === actEl.closest('.comment').dataset.cid);
      if (!c) return;
      return this.ws.contextMenu(actEl, [
        { label: 'Edit…', icon: 'pencil', run: () => this.ws.editComment(vp, c) },
        { label: 'Delete', icon: 'trash-2', danger: true, run: () => this.ws.deleteComment(vp, c) },
      ]);
    }
    const item = e.target.closest('.vp-item');
    if (item) {
      const vp = this.project.viewpoints.find((v) => v.id === item.dataset.id);
      if (vp) this.ws.restoreViewpoint(vp);
    }
  }
}
