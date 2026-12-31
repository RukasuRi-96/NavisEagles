// Talks to the local viewer API. In the desktop app the API is served by the app itself
// (through WebView2); in the preview server it is served over http://127.0.0.1.

export const inHost = !!(window.chrome && window.chrome.webview);

async function check(r) {
  if (r.ok) return r;
  let msg = r.statusText;
  try { msg = (await r.json()).error || msg; } catch { /* not JSON */ }
  throw Object.assign(new Error(msg), { status: r.status });
}

export async function getJson(path) {
  return (await check(await fetch(path, { cache: 'no-store' }))).json();
}

export async function getBuffer(path) {
  return (await check(await fetch(path, { cache: 'no-store' }))).arrayBuffer();
}

export async function postBuffer(path, body) {
  return (await check(await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store',
  }))).arrayBuffer();
}

export async function postJson(path, body) {
  return (await check(await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))).json();
}

/** Ask for a file to open: the desktop app shows the Windows file dialog. */
export async function chooseFile() {
  if (inHost) { window.chrome.webview.postMessage({ type: 'open' }); return; }
  const path = window.prompt('Path of the NWD file on this computer:');
  if (path) await postJson('/api/open', { path: path.replace(/^"|"$/g, '') });
}

/** Ask for the newer file to check the clashes against. */
export async function chooseAfterFile() {
  if (inHost) { window.chrome.webview.postMessage({ type: 'openAfter' }); return; }
  const path = window.prompt('Path of the newer NWD file on this computer:');
  if (path) await postJson('/api/compare/open', { path: path.replace(/^"|"$/g, '') });
}

export async function openAfterPath(path) {
  if (inHost) { window.chrome.webview.postMessage({ type: 'openAfterPath', path }); return; }
  await postJson('/api/compare/open', { path });
}

/** A file dropped on the newer file's slot. */
export function sendDroppedAfter(files) {
  if (inHost && window.chrome.webview.postMessageWithAdditionalObjects) {
    window.chrome.webview.postMessageWithAdditionalObjects({ type: 'dropAfter' }, files);
    return true;
  }
  return false;
}

export async function openPath(path) {
  if (inHost) { window.chrome.webview.postMessage({ type: 'openPath', path }); return; }
  await postJson('/api/open', { path });
}

/** Files dropped on the window: the desktop app can read their full path. */
export function sendDroppedFiles(files) {
  if (inHost && window.chrome.webview.postMessageWithAdditionalObjects) {
    window.chrome.webview.postMessageWithAdditionalObjects({ type: 'drop' }, files);
    return true;
  }
  return false;
}

export function onHostMessage(cb) {
  if (inHost) window.chrome.webview.addEventListener('message', (e) => cb(e.data));
}

/** Build a report and save it. The desktop app asks where to save it. */
export function exportReport(format, request) {
  return download(`/api/export/${format}`, request || {}, `clashes.${format}`);
}

/** POST a request whose answer is a file, and save that file (the desktop app asks where). */
export async function download(path, body, fallbackName) {
  const r = await check(await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  const cd = r.headers.get('Content-Disposition') || '';
  const m = /filename="([^"]+)"/.exec(cd);
  const name = m ? m[1] : fallbackName;
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return name;
}

/**
 * The text of an XML file chosen or dropped, in whichever encoding it was written: UTF-8 (as Navisworks writes it),
 * UTF-16 either way round, or the single-byte encoding its declaration names.
 */
export async function readXmlText(file) {
  const b = new Uint8Array(await file.arrayBuffer());
  let enc = 'utf-8';
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0x3c && b[1] === 0)) enc = 'utf-16le';
  else if ((b[0] === 0xfe && b[1] === 0xff) || (b[0] === 0 && b[1] === 0x3c)) enc = 'utf-16be';
  else {
    const named = /encoding\s*=\s*["']([\w.:-]+)["']/i.exec(new TextDecoder('latin1').decode(b.subarray(0, 300)))?.[1];
    if (named && !/^utf-?(8|16)/i.test(named)) enc = named;
  }
  try { return new TextDecoder(enc).decode(b); } catch { return new TextDecoder('utf-8').decode(b); }
}

/** POST text (such as an XML file) and read the JSON answer. */
export async function postText(path, text) {
  return (await check(await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: text,
  }))).json();
}
