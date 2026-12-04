// CSV and printable HTML report builders.
import { STATUS_LABEL } from '../util.js';

const cell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV with a UTF-8 BOM so Excel opens accented / CJK text correctly. */
export const toCsv = (rows) => '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n');

export function commentsCsv(viewpoints) {
  const rows = [['Viewpoint', 'Tag', 'Folder', 'Comment #', 'Status', 'Author', 'Date', 'Comment', 'Object']];
  for (const vp of viewpoints) {
    const comments = vp.comments?.length ? vp.comments : [null];
    comments.forEach((c, i) => rows.push([
      vp.name, vp.tag ? vp.tag.number : '', vp.folder || '', c ? i + 1 : '',
      c ? STATUS_LABEL[c.status] || c.status : '', c?.author || '', c ? new Date(c.createdAt).toLocaleString() : '',
      c?.body || '', vp.tag?.objectName || '',
    ]));
  }
  return toCsv(rows);
}

/** @param {{model: string, dbId: number, name: string, externalId?: string, properties: object[]}[]} items */
export function propertiesCsv(items) {
  const cols = new Map();
  for (const it of items) {
    for (const p of it.properties || []) {
      const key = `${p.displayCategory || 'Other'} > ${p.displayName}`;
      if (!cols.has(key)) cols.set(key, cols.size);
    }
  }
  const header = ['Model', 'Object ID', 'Name', ...cols.keys()];
  const rows = [header];
  for (const it of items) {
    const row = new Array(header.length).fill('');
    row[0] = it.model;
    row[1] = it.dbId;
    row[2] = it.name;
    for (const p of it.properties || []) {
      const idx = cols.get(`${p.displayCategory || 'Other'} > ${p.displayName}`);
      const v = p.units && p.displayValue !== '' ? `${p.displayValue} ${p.units}` : p.displayValue;
      row[3 + idx] = v;
    }
    rows.push(row);
  }
  return toCsv(rows);
}

const h = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Self-contained HTML report (images embedded) that can be emailed or printed to PDF. */
export function reportHtml({ project, viewpoints, images = new Map(), author = '' }) {
  const counts = { new: 0, active: 0, approved: 0, resolved: 0 };
  viewpoints.forEach((vp) => vp.comments?.forEach((c) => { counts[c.status] = (counts[c.status] || 0) + 1; }));
  const items = viewpoints.map((vp, i) => {
    const img = images.get(vp.id);
    const comments = (vp.comments || []).map((c) => `
      <tr><td><span class="st st-${h(c.status)}">${h(STATUS_LABEL[c.status] || c.status)}</span></td>
      <td>${h(c.author)}</td><td class="nowrap">${h(new Date(c.createdAt).toLocaleString())}</td><td>${h(c.body).replace(/\n/g, '<br>')}</td></tr>`).join('');
    return `
    <section class="vp">
      <h2>${i + 1}. ${vp.tag ? `<span class="tag">Tag ${h(vp.tag.number)}</span> ` : ''}${h(vp.name)}</h2>
      <div class="meta">${vp.folder ? `${h(vp.folder)} &middot; ` : ''}Created by ${h(vp.createdBy || '-')} on ${h(new Date(vp.createdAt).toLocaleString())}${vp.tag?.objectName ? ` &middot; Object: ${h(vp.tag.objectName)}` : ''}</div>
      ${img ? `<img src="${img}" alt="${h(vp.name)}">` : '<div class="noimg">No snapshot</div>'}
      ${comments ? `<table><thead><tr><th>Status</th><th>Author</th><th>Date</th><th>Comment</th></tr></thead><tbody>${comments}</tbody></table>` : '<p class="none">No comments.</p>'}
    </section>`;
  }).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${h(project.name)} - Viewpoints report</title>
<style>
  body{font:13px/1.45 "Segoe UI",Roboto,Arial,sans-serif;color:#1d232b;margin:32px auto;max-width:1000px;padding:0 24px}
  h1{font-size:24px;margin:0 0 4px} h2{font-size:17px;margin:0 0 4px}
  .sub{color:#5b6673;margin-bottom:18px}
  .summary{display:flex;gap:10px;margin:14px 0 26px;flex-wrap:wrap}
  .summary div{border:1px solid #d6dbe1;border-radius:6px;padding:8px 14px;min-width:90px}
  .summary b{display:block;font-size:20px}
  .vp{border-top:2px solid #e3e7ec;padding:18px 0;page-break-inside:avoid}
  .meta{color:#5b6673;margin-bottom:10px;font-size:12px}
  img{max-width:100%;border:1px solid #d6dbe1;border-radius:4px}
  .noimg{padding:30px;text-align:center;color:#8a94a0;background:#f3f5f7;border-radius:4px}
  table{border-collapse:collapse;width:100%;margin-top:10px} th,td{border:1px solid #d6dbe1;padding:6px 8px;text-align:left;vertical-align:top}
  th{background:#f3f5f7} .nowrap{white-space:nowrap}
  .st{display:inline-block;padding:1px 8px;border-radius:10px;font-size:11px;font-weight:600;color:#fff}
  .st-new{background:#d64545}.st-active{background:#d88a1f}.st-approved{background:#2f80c8}.st-resolved{background:#2f9e5b}
  .tag{background:#ffcc33;color:#000;border-radius:10px;padding:0 8px;font-size:13px}
  .none{color:#8a94a0}
  @media print{body{margin:0}.vp{page-break-inside:avoid}}
</style></head><body>
<h1>${h(project.name)}</h1>
<div class="sub">Viewpoints &amp; comments report &middot; ${h(new Date().toLocaleString())}${author ? ` &middot; exported by ${h(author)}` : ''}<br>
Models: ${h((project.models || []).map((m) => m.name).join(', ') || '-')}</div>
<div class="summary">
  <div><b>${viewpoints.length}</b>Viewpoints</div>
  <div><b>${counts.new}</b>New</div><div><b>${counts.active}</b>Active</div>
  <div><b>${counts.approved}</b>Approved</div><div><b>${counts.resolved}</b>Resolved</div>
</div>
${items || '<p class="none">No viewpoints.</p>'}
</body></html>`;
}
