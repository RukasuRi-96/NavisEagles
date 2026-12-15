// Progress files (.ecv): what the program shows now (the NWD, the screen, the clash, filters, camera, section,
// selection) and the review viewpoints with their comments and markups, so the work can carry on later or on
// another computer. Kept small: JSON with numbers rounded, compressed with gzip.

export const FORMAT = 'eagles-clash-viewer-progress';
export const EXTENSION = '.ecv';

/** Numbers to 5 decimals at most (a tenth of a millimetre in metres; finer is noise in a camera). */
function round(_key, v) {
  return typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e5) / 1e5 : v;
}

/** The file for a progress object: gzip-compressed JSON. */
export async function encode(progress) {
  const json = JSON.stringify({ format: FORMAT, version: 1, ...progress }, round);
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Blob([await new Response(stream).arrayBuffer()], { type: 'application/octet-stream' });
}

/** Read a progress file (a File or Blob); throws with a plain message when it is not one. */
export async function decode(file) {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  let text;
  if (head[0] === 0x1f && head[1] === 0x8b) {
    text = await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text();
  } else {
    text = await file.text();   // a file someone saved uncompressed
  }
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This is not a progress file of Eagles Clash Viewer.'); }
  if (data?.format !== FORMAT) throw new Error('This is not a progress file of Eagles Clash Viewer.');
  if (data.version > 1) throw new Error('This progress file was saved by a newer version: use Update, then open it again.');
  return data;
}

/** Offer the file for saving (the desktop app asks where). */
export function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** A file name for the progress of an NWD: its name, and the date. */
export function fileName(nwdName) {
  const base = String(nwdName || 'progress').replace(/\.nwd$/i, '').replace(/[\\/:*?"<>|]+/g, '_');
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${base} progress ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}${EXTENSION}`;
}
