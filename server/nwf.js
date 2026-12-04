// NWF files do not contain geometry: they are a list of links to the appended
// files (NWC, NWD, RVT, DWG ...) plus review data, stored in an undocumented
// binary format. We cannot decode that format, but the linked file paths are
// stored as plain strings, so we scan the bytes (and any zlib-compressed blocks
// inside) for things that look like paths to model files. The user is then
// asked to provide those files, and the app re-creates the federation.
import zlib from 'node:zlib';

export const LINKABLE_EXTENSIONS = [
  'nwc', 'nwd', 'nwf', 'rvt', 'dwg', 'dxf', 'dgn', 'ifc', 'fbx', '3ds', 'skp', 'stp', 'step',
  'sat', 'ipt', 'iam', 'jt', 'prt', 'sldprt', 'sldasm', 'rcs', 'rcp', 'dwf', 'dwfx', 'obj', 'stl',
  'igs', 'iges', 'x_t', 'catpart', 'catproduct', '3dm', 'model',
];

const extAlt = LINKABLE_EXTENSIONS.slice().sort((a, b) => b.length - a.length).join('|');
// Characters that can appear in a Windows/UNC/posix path (no control chars or <>"|?*).
const PATH_RE = new RegExp(`[^\\u0000-\\u001f"<>|?*\\u007f-\\u009f\\ufffd]{1,300}?\\.(?:${extAlt})(?![A-Za-z0-9_])`, 'gi');
const ROOT_RE = /(?:[A-Za-z]:[\\/]|\\\\[^\\/]|\/(?=[^/]))/;

function cleanCandidate(raw) {
  let s = raw;
  const m = ROOT_RE.exec(s);
  if (m) s = s.slice(m.index);
  const name = s.split(/[\\/]/).pop().trim();
  if (!name || name.length < 5 || name.startsWith('.')) return null;
  // Reject strings that are mostly binary noise.
  const printable = name.replace(/[^\p{L}\p{N}_ .()[\]{}#&@+,=~'-]/gu, '');
  if (printable.length < name.length * 0.9) return null;
  return { name, path: m ? s.trim() : '' };
}

function scanText(text, found) {
  PATH_RE.lastIndex = 0;
  let m;
  while ((m = PATH_RE.exec(text))) {
    const c = cleanCandidate(m[0]);
    if (!c) continue;
    const key = c.name.toLowerCase();
    const prev = found.get(key);
    if (!prev || (c.path && c.path.length > prev.path.length)) found.set(key, c);
  }
}

function scanBuffer(buf, found) {
  scanText(buf.toString('latin1'), found);
  scanText(buf.toString('utf8'), found);
  scanText(buf.toString('utf16le'), found);
  if (buf.length > 1) scanText(buf.subarray(1).toString('utf16le'), found);
}

export function scanNwf(buf, { maxInflateAttempts = 600 } = {}) {
  const found = new Map();
  scanBuffer(buf, found);
  // Look for embedded zlib streams (0x78 0x01 / 0x5E / 0x9C / 0xDA headers).
  let attempts = 0;
  for (let i = 0; i < buf.length - 2 && attempts < maxInflateAttempts; i++) {
    if (buf[i] !== 0x78) continue;
    const b = buf[i + 1];
    if (b !== 0x01 && b !== 0x5e && b !== 0x9c && b !== 0xda) continue;
    attempts++;
    try {
      const out = zlib.inflateSync(buf.subarray(i), {
        finishFlush: zlib.constants.Z_SYNC_FLUSH,
        maxOutputLength: 64 * 1024 * 1024,
      });
      if (out.length > 8) scanBuffer(out, found);
    } catch { /* not a zlib stream */ }
  }
  return [...found.values()]
    .map((r) => ({ ...r, ext: r.name.split('.').pop().toLowerCase() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
