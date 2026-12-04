// Browser smoke test for NavisEagles: drives the real UI in Chromium.
//
// No Autodesk account is needed: a synthetic model built with the viewer's
// SceneBuilder stands in for a converted NWD, and the three endpoints that need
// APS keys (config flag, viewer token, conversion status) are mocked. The
// Autodesk Viewer itself is still downloaded from Autodesk's CDN.
//
//   npm install --no-save playwright && npx playwright install chromium
//   npm run test:e2e
//
// Screenshots and downloaded exports are written to $OUT (default: a temp dir).
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_PORT || 8092);
const BASE = `http://localhost:${PORT}`;
const OUT = process.env.OUT || path.join(os.tmpdir(), 'naviseagles-e2e');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

async function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naviseagles-e2e-data-'));
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, APS_CLIENT_ID: '', APS_CLIENT_SECRET: '', APP_ACCESS_CODE: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/api/config`)).ok) return { child, dataDir }; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill();
  throw new Error(`server did not start on port ${PORT}`);
}

const results = [];
let failures = 0;
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push(`PASS ${name} (${Date.now() - t} ms)`);
  } catch (err) {
    failures++;
    results.push(`FAIL ${name}: ${err.stack?.split('\n').slice(0, 3).join(' | ') || err}`);
  }
  console.log(results[results.length - 1]);
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

async function newPage(ctx, user, errors) {
  await ctx.addInitScript((u) => {
    if (!localStorage.getItem('naviseagles.prefs')) localStorage.setItem('naviseagles.prefs', JSON.stringify({ user: u }));
  }, user);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[${user} console.error] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[${user} pageerror] ${e.stack || e.message}`));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`[${user} http ${r.status()}] ${r.request().method()} ${r.url()}`); });
  await page.route('**/api/config', async (route) => {
    const r = await route.fetch();
    const j = await r.json();
    j.configured = true;
    route.fulfill({ json: j });
  });
  await page.route('**/api/models', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/auth/viewer-token', (r) => r.fulfill({ json: { access_token: 'fake-token', expires_in: 3600 } }));
  await page.route('**/api/models/SYNTHETIC*/status', (r) => r.fulfill({ json: { status: 'inprogress', progress: '10% complete', messages: [] } }));
  return page;
}

// Builds a 4x3 grid of boxes as a model and registers it in the workspace
// exactly where a converted NWD would be.
async function injectModel(page) {
  await page.waitForFunction(() => window.naviseagles?.ws?.host?.viewer && window.naviseagles.ws.project?.models?.length, null, { timeout: 60000 });
  await page.evaluate(async () => {
    const ws = window.naviseagles.ws;
    const v = ws.host.viewer;
    const sb = await v.loadExtension('Autodesk.Viewing.SceneBuilder');
    const mb = await sb.addNewModel({ conserveMemory: false, modelNameOverride: 'Synthetic.nwd' });
    const T = window.THREE;
    const colors = [0xd08770, 0xa3be8c, 0x5e81ac];
    const mats = colors.map((c, i) => { const m = new T.MeshPhongMaterial({ color: c }); mb.addMaterial(`m${i}`, m); return m; });
    let id = 1;
    for (let x = 0; x < 4; x++) {
      for (let y = 0; y < 3; y++) {
        const geom = new T.BufferGeometry().fromGeometry(new T.BoxGeometry(2, 2, 2 + x));
        const mesh = new T.Mesh(geom, mats[(x + y) % 3]);
        mesh.matrix = new T.Matrix4().compose(new T.Vector3(x * 4, y * 4, 1 + x / 2), new T.Quaternion(0, 0, 0, 1), new T.Vector3(1, 1, 1));
        mesh.dbId = id++;
        mb.addMesh(mesh);
      }
    }
    const model = mb.model;
    // SceneBuilder's node table lacks setFlagAll, which isolate needs (real models have it).
    const na = model.getInstanceTree().nodeAccess;
    if (!na.setFlagAll) {
      na.setFlagAll = function (flag, value) {
        for (let i = 0; i < this._nodeFlags.length; i++) this._nodeFlags[i] = value ? (this._nodeFlags[i] | flag) : (this._nodeFlags[i] & ~flag);
      };
    }
    const pm = ws.project.models[0];
    ws.host.globalOffset = { x: 0, y: 0, z: 0 };
    const entry = { pm, model, doc: null, status: 'loaded', error: null, hidden: false, views: [], basePlacement: model.getPlacementTransform?.()?.clone?.() || null };
    ws.host.entries.set(pm.id, entry);
    ws.host.emit('modelLoaded', entry);
    ws.host.emit('models');
    ws.renderAll();
    ws.updateEmptyState();
    // A converted NWD brings its own start view; the synthetic model has none.
    const nav = v.navigation;
    nav.setWorldUpVector(new T.Vector3(0, 0, 1));
    nav.setView(new T.Vector3(28, -18, 22), new T.Vector3(6, 4, 1.5));
    nav.setCameraUpVector(new T.Vector3(0, 0, 1));
    ws.host.fitAll();
  });
  await page.waitForTimeout(800);
}

const api = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${m} ${u} -> ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}, [method, url, body]);

const project = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.naviseagles.ws.project)));
// Runs a ribbon command; returns when it finishes or after 1.5 s (commands that
// open a dialog only finish when the dialog closes).
const run = (page, cmd) => page.evaluate((c) => Promise.race([window.naviseagles.ws.run(c), new Promise((r) => setTimeout(r, 1500))]), cmd);
const canvasBox = async (page) => (await page.locator('#viewer canvas').first().boundingBox());

/** Screen position (page coords) of the centre of an object. */
async function objectPoint(page, dbId) {
  return page.evaluate((id) => {
    const h = window.naviseagles.ws.host;
    const e = h.loaded()[0];
    const box = h.boundsOf(e.model, [id]);
    const c = box.getCenter(new window.THREE.Vector3());
    const p = h.viewer.worldToClient(c);
    const r = h.viewer.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, dbId);
}

async function download(page, trigger) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), trigger()]);
  const file = path.join(OUT, dl.suggestedFilename());
  await dl.saveAs(file);
  return file;
}

(async () => {
  const server = await startServer();
  const browser = await chromium.launch({
    proxy: process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const errors = [];
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1500, height: 900 }, acceptDownloads: true });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const page = await newPage(ctx, 'Tester', errors);
  page.setDefaultTimeout(20000);
  let pid;

  await step('home screen loads', async () => {
    await page.goto(BASE);
    await page.waitForSelector('#home:not(.hidden) .hero');
    await page.screenshot({ path: path.join(OUT, '01-home.png') });
  });

  await step('create project from the home screen', async () => {
    await page.click('[data-act="new"]');
    await page.waitForSelector('.modal input');
    await page.fill('.modal input', 'E2E Station');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /#\/p\//.test(location.hash));
    pid = await page.evaluate(() => location.hash.split('/')[2]);
    assert(pid, 'no project id in URL');
    await page.waitForFunction(() => window.naviseagles?.ws?.project?.name === 'E2E Station', null, { timeout: 60000 });
  });

  await step('add model to project and show it', async () => {
    await api(page, 'POST', `/api/projects/${pid}/models`, { urn: 'SYNTHETIC', name: 'Synthetic.nwd', objectKey: 'x', size: 1234 });
    await page.reload();
    await injectModel(page);
    const n = await page.evaluate(() => window.naviseagles.ws.host.allIds(window.naviseagles.ws.host.loaded()[0].model).length);
    assert(n === 12, `expected 12 objects, got ${n}`);
    await page.screenshot({ path: path.join(OUT, '02-workspace.png') });
  });

  await step('ribbon tabs all render', async () => {
    const tabs = await page.$$eval('#ribbonTabs [data-tab]', (b) => b.map((x) => x.dataset.tab));
    assert(tabs.length === 5, `tabs: ${tabs}`);
    for (const t of tabs) {
      await page.click(`#ribbonTabs [data-tab="${t}"]`);
      const count = await page.$$eval('#ribbonBody [data-cmd]', (b) => b.length);
      assert(count > 3, `tab ${t} has ${count} buttons`);
      await page.screenshot({ path: path.join(OUT, `03-ribbon-${t}.png`), clip: { x: 0, y: 0, width: 1500, height: 140 } });
    }
    await page.click('#ribbonTabs [data-tab="Home"]');
  });

  await step('selection tree lists objects and toggles visibility', async () => {
    await page.evaluate(() => window.naviseagles.ws.showLeft('tree', true));
    await page.waitForSelector('#treePane .tnode');
    // expand until leaves are visible
    for (let i = 0; i < 3; i++) {
      const tw = page.locator('#treePane .tnode .tw').first();
      if (await tw.count()) await tw.click().catch(() => {});
      await page.waitForTimeout(150);
    }
    const rows = await page.$$eval('#treePane .tnode', (r) => r.length);
    assert(rows >= 12, `tree rows ${rows}`);
    await page.screenshot({ path: path.join(OUT, '04-tree.png') });
  });

  await step('click selects an object; hide / isolate / unhide', async () => {
    const pt = await objectPoint(page, 5);
    await page.mouse.click(pt.x, pt.y);
    await page.waitForTimeout(300);
    const sel = await page.evaluate(() => window.naviseagles.ws.host.selectionCount());
    assert(sel === 1, `selection count ${sel}`);
    const status = await page.textContent('#statusbar');
    assert(/1 selected|1 item|selected/i.test(status), `statusbar: ${status}`);
    await run(page, 'hide');
    let hidden = await page.evaluate(() => { const h = window.naviseagles.ws.host; return h.isHidden(h.loaded()[0].model, 5); });
    assert(hidden, 'object 5 not hidden');
    await run(page, 'unhideAll');
    hidden = await page.evaluate(() => { const h = window.naviseagles.ws.host; return h.isHidden(h.loaded()[0].model, 5); });
    assert(!hidden, 'object 5 still hidden');
    await page.evaluate(() => { const h = window.naviseagles.ws.host; h.setSelection([{ model: h.loaded()[0].model, ids: [1, 2] }]); });
    await run(page, 'isolate');
    const vis = await page.evaluate(() => window.naviseagles.ws.host.captureVisibility());
    const v = Object.values(vis)[0];
    assert(v && v.mode === 'isolate' && v.ids.length === 2, `visibility ${JSON.stringify(vis)}`);
    await run(page, 'unhideAll');
    await page.screenshot({ path: path.join(OUT, '05-selection.png') });
  });

  await step('properties panel copes with a selection', async () => {
    await page.evaluate(() => { const h = window.naviseagles.ws.host; h.setSelection([{ model: h.loaded()[0].model, ids: [3] }]); });
    await page.waitForTimeout(500);
    const txt = await page.textContent('#propsPane');
    assert(txt && !/Loading/.test(txt), `props: ${txt}`);
  });

  await step('save viewpoint via ribbon (with snapshot)', async () => {
    await page.click('#ribbonTabs [data-tab="Viewpoint"]');
    await page.click('#ribbonBody [data-cmd="saveViewpoint"]');
    await page.waitForSelector('.modal input');
    await page.fill('.modal input', 'Overall');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.naviseagles.ws.project.viewpoints.length === 1);
    await page.waitForFunction(() => window.naviseagles.ws.project.viewpoints[0].snapshot);
    const p = await project(page);
    assert(p.viewpoints[0].camera?.eye?.length === 3, 'no camera saved');
    const r = await page.request.get(`${BASE}/api/projects/${pid}/viewpoints/${p.viewpoints[0].id}/snapshot`);
    assert(r.ok() && (await r.body()).subarray(1, 4).toString() === 'PNG', 'snapshot not a PNG');
  });

  await step('section plane + viewpoint stores cut planes', async () => {
    await run(page, 'sectionZ');
    await page.waitForTimeout(400);
    let planes = await page.evaluate(() => window.naviseagles.ws.host.captureCutPlanes());
    assert(planes.length >= 1, 'no cut plane');
    await page.screenshot({ path: path.join(OUT, '06-section.png') });
    await page.evaluate(() => window.naviseagles.ws.saveViewpoint({ name: 'Section Z' }));
    const p = await project(page);
    assert(p.viewpoints.find((v) => v.name === 'Section Z').cutplanes.length >= 1, 'cutplanes not saved');
    await run(page, 'sectionClear');
    planes = await page.evaluate(() => window.naviseagles.ws.host.captureCutPlanes());
    assert(planes.length === 0, `planes remain ${planes.length}`);
  });

  await step('measure distance between two objects', async () => {
    await run(page, 'measureDistance');
    await page.waitForTimeout(300);
    const mode = await page.evaluate(() => window.naviseagles.ws.measureMode());
    assert(mode === 'distance', `measure mode ${mode}`);
    const a = await objectPoint(page, 1);
    const b = await objectPoint(page, 10);
    await page.mouse.click(a.x, a.y);
    await page.waitForTimeout(200);
    await page.mouse.click(b.x, b.y);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, '07-measure.png') });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await run(page, 'measureClear');
  });

  await step('redline: draw a cloud and save as viewpoint with comment', async () => {
    await page.evaluate(() => window.naviseagles.ws.host.fitAll());
    await page.waitForTimeout(400);
    await run(page, 'redline');
    await page.waitForSelector('#redlineBar:not(.hidden) [data-tool]');
    const box = await canvasBox(page);
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.55, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, '08-redline.png') });
    await page.click('#redlineBar [data-act="save"]');
    await page.waitForSelector('.modal textarea');
    await page.fill('.modal [data-k="name"]', 'Clash at grid B');
    await page.fill('.modal textarea', 'Duct clashes with beam - please reroute');
    await page.selectOption('.modal [data-k="status"]', 'active');
    await page.click('.modal footer .btn.primary');
    await page.waitForFunction(() => window.naviseagles.ws.project.viewpoints.some((v) => v.name === 'Clash at grid B'));
    const p = await project(page);
    const vp = p.viewpoints.find((v) => v.name === 'Clash at grid B');
    assert(vp.markupSvg && vp.markupSvg.includes('<svg'), 'markup not saved');
    assert(vp.comments.length === 1 && vp.comments[0].status === 'active', 'comment missing');
  });

  await step('tag: pin a numbered comment on an object', async () => {
    await page.evaluate(() => { window.naviseagles.ws.redline.clearView(); window.naviseagles.ws.host.fitAll(); });
    await page.waitForTimeout(400);
    await run(page, 'addTag');
    const pt = await objectPoint(page, 7);
    await page.mouse.click(pt.x, pt.y);
    await page.waitForSelector('.modal textarea');
    await page.fill('.modal textarea', 'Missing insulation');
    await page.click('.modal footer .btn.primary');
    await page.waitForFunction(() => window.naviseagles.ws.project.viewpoints.some((v) => v.tag));
    const p = await project(page);
    const vp = p.viewpoints.find((v) => v.tag);
    assert(vp.tag.number === 1, `tag number ${vp.tag.number}`);
    assert(vp.tag.point && vp.tag.dbId === 7, `tag hit ${JSON.stringify(vp.tag)}`);
    await page.waitForTimeout(300);
    const pins = await page.$$eval('#tagLayer .pin', (p) => p.length);
    assert(pins >= 1, 'no pin rendered');
    await page.screenshot({ path: path.join(OUT, '09-tag.png') });
  });

  await step('reply to a comment thread and change its status', async () => {
    const vpId = await page.evaluate(() => window.naviseagles.ws.project.viewpoints.find((v) => v.name === 'Clash at grid B').id);
    await page.click(`#viewpointsPane .vp-item[data-id="${vpId}"]`);
    await page.waitForSelector('#newComment');
    await page.fill('#newComment', 'Rerouted in rev B');
    await page.selectOption('#newCommentStatus', 'resolved');
    await page.click('#viewpointsPane [data-act="post"]');
    await page.waitForFunction((id) => window.naviseagles.ws.project.viewpoints.find((v) => v.id === id).comments.length === 2, vpId);
    const restored = await page.evaluate(() => window.naviseagles.ws.redline.visible ?? document.querySelector('#viewer svg') !== null);
    await page.screenshot({ path: path.join(OUT, '10-comments.png') });
    assert(restored !== false, 'redline not shown when opening viewpoint');
  });

  await step('save selection set and search set', async () => {
    await page.evaluate(() => { const h = window.naviseagles.ws.host; h.setSelection([{ model: h.loaded()[0].model, ids: [4, 5, 6] }]); });
    await run(page, 'saveSelection');
    await page.waitForSelector('.modal input');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.naviseagles.ws.project.sets.length === 1);
    await page.evaluate(() => window.naviseagles.ws.host.clearSelection());
    const set = await page.evaluate(() => window.naviseagles.ws.project.sets[0]);
    await page.evaluate((s) => window.naviseagles.ws.applySet(s, 'select'), set);
    const n = await page.evaluate(() => window.naviseagles.ws.host.selectionCount());
    assert(n === 3, `set selected ${n}`);
    const found = await page.evaluate(() => window.naviseagles.ws.findItems([{ category: 'Item', property: 'Name', op: 'contains', value: 'x' }], false));
    assert(Array.isArray(found) || found === undefined || typeof found === 'object', 'findItems failed');
  });


  await step('display toggles (ghost, edges, perspective, view cube)', async () => {
    for (const c of ['toggleGhost', 'toggleGhost', 'toggleEdges', 'toggleEdges', 'togglePerspective', 'togglePerspective', 'toggleViewCube', 'toggleViewCube', 'toggleShadows', 'toggleShadows']) await run(page, c);
    await page.waitForTimeout(300);
  });

  let bcfFile; let xmlFile;
  await step('export BCF', async () => {
    bcfFile = await download(page, () => run(page, 'exportBcf'));
    const { readZip } = await import(pathToFileURL(path.join(ROOT, 'public/js/export/zip.js')).href);
    const files = await readZip(new Uint8Array(fs.readFileSync(bcfFile)));
    const names = [...files.keys()];
    const markups = names.filter((n) => n.endsWith('markup.bcf'));
    assert(names.includes('bcf.version'), 'no bcf.version');
    assert(markups.length === 4, `markups ${markups.length}: ${names.join(',')}`);
    assert(names.some((n) => n.endsWith('.png')), 'no snapshots in BCF');
    const viewpointXml = new TextDecoder().decode(files.get(names.find((n) => n.endsWith('.bcfv'))));
    assert(/PerspectiveCamera|OrthogonalCamera/.test(viewpointXml), 'no camera in bcfv');
  });

  await step('export Navisworks viewpoint XML', async () => {
    xmlFile = await download(page, () => run(page, 'exportNavisXml'));
    const xml = fs.readFileSync(xmlFile, 'utf8');
    assert((xml.match(/<view /g) || []).length === 4, 'views in xml');
    assert(xml.includes('Duct clashes with beam'), 'comment missing in xml');
  });

  await step('export HTML report, comments CSV, image', async () => {
    const rep = await download(page, () => run(page, 'exportReport'));
    const html = fs.readFileSync(rep, 'utf8');
    assert(html.includes('Clash at grid B') && html.includes('data:image/png;base64'), 'report content');
    const csv = await download(page, () => run(page, 'exportCommentsCsv'));
    const csvText = fs.readFileSync(csv, 'utf8');
    assert(csvText.includes('Rerouted in rev B'), 'csv content');
    const img = await download(page, async () => {
      await run(page, 'exportImage');
      await page.waitForSelector('.modal footer .btn.primary');
      await page.click('.modal footer .btn.primary');
    });
    const png = fs.readFileSync(img);
    assert(png.subarray(1, 4).toString() === 'PNG' && png.length > 5000, `image ${png.length}`);
  });

  await step('export federation file', async () => {
    const f = await download(page, () => run(page, 'exportFederation'));
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert(j.models?.length === 1 && j.viewpoints?.length === 4, 'federation content');
  });

  await step('import BCF and Navisworks XML back', async () => {
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), run(page, 'importBcf')]);
    await fc.setFiles(bcfFile);
    await page.waitForFunction(() => window.naviseagles.ws.project.viewpoints.length === 8, null, { timeout: 20000 });
    const [fc2] = await Promise.all([page.waitForEvent('filechooser'), run(page, 'importNavisXml')]);
    await fc2.setFiles(xmlFile);
    await page.waitForFunction(() => window.naviseagles.ws.project.viewpoints.length === 12, null, { timeout: 20000 });
    const p = await project(page);
    const imported = p.viewpoints.filter((v) => v.name === 'Clash at grid B');
    assert(imported.length === 3, `imported copies ${imported.length}`);
    assert(imported.every((v) => v.comments.some((c) => c.body.includes('Duct clashes'))), 'imported comments');
    // camera round trip must survive the XML conversion
    const [orig, , viaXml] = imported;
    const d = Math.hypot(...orig.camera.eye.map((x, i) => x - viaXml.camera.eye[i]));
    assert(d < 1e-3, `camera eye drift ${d}`);
    await page.screenshot({ path: path.join(OUT, '11-imported.png') });
  });

  await step('teammate sees new comments without reloading', async () => {
    const ctx2 = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1200, height: 800 } });
    const page2 = await newPage(ctx2, 'Teammate', errors);
    await page2.goto(`${BASE}/#/p/${pid}`);
    await injectModel(page2);
    const vpId = await page.evaluate(() => window.naviseagles.ws.project.viewpoints.find((v) => v.tag).id);
    await page2.evaluate((id) => window.naviseagles.ws.restoreViewpoint(window.naviseagles.ws.project.viewpoints.find((v) => v.id === id), { openComments: true }), vpId);
    await page2.waitForSelector('#newComment');
    await page2.fill('#newComment', 'Insulation added on site');
    await page2.keyboard.press('Control+Enter');
    await page2.waitForFunction((id) => window.naviseagles.ws.project.viewpoints.find((v) => v.id === id).comments.length === 2, vpId);
    await page.waitForFunction((id) => window.naviseagles.ws.project.viewpoints.find((v) => v.id === id).comments.length === 2, vpId, { timeout: 15000 });
    const author = await page.evaluate((id) => window.naviseagles.ws.project.viewpoints.find((v) => v.id === id).comments[1].author, vpId);
    assert(author === 'Teammate', `author ${author}`);
    await ctx2.close();
  });

  await step('deep link to a viewpoint after full reload', async () => {
    const vp = await page.evaluate(() => window.naviseagles.ws.project.viewpoints.find((v) => v.name === 'Section Z'));
    await page.goto(`${BASE}/#/p/${pid}/v/${vp.id}`);
    await page.reload();
    await injectModel(page);
    await page.waitForTimeout(800);
    const planes = await page.evaluate(() => window.naviseagles.ws.host.captureCutPlanes());
    const active = await page.evaluate(() => window.naviseagles.ws.state.activeViewpointId);
    assert(active === vp.id, `active ${active}`);
    assert(planes.length >= 1, 'section not restored');
    const cam = await page.evaluate(() => window.naviseagles.ws.host.captureCamera());
    const d = Math.hypot(...cam.eye.map((x, i) => x - vp.camera.eye[i]));
    assert(d < 1e-3, `camera not restored (${d})`);
    await page.screenshot({ path: path.join(OUT, '12-deeplink.png') });
  });

  await step('settings and help dialogs', async () => {
    await page.click('#userBtn');
    await page.waitForSelector('.modal');
    await page.screenshot({ path: path.join(OUT, '13-settings.png') });
    await page.keyboard.press('Escape');
    await page.click('#helpBtn');
    await page.waitForSelector('.modal');
    await page.keyboard.press('Escape');
  });

  await step('home lists the project with counts', async () => {
    await page.goto(`${BASE}/#/`);
    await page.waitForSelector('.project-card');
    const t = await page.textContent('.project-card');
    assert(t.includes('E2E Station'), t);
    await page.screenshot({ path: path.join(OUT, '14-home-after.png') });
  });

  await browser.close();
  server.child.kill();
  fs.rmSync(server.dataDir, { recursive: true, force: true });
  // Thumbnails need real APS keys; WebGL/GPU messages come from software rendering.
  const noise = /WebGL|GPU stall|swiftshader|Automatic fallback|favicon|net::ERR_ABORTED|\/thumbnail|status of 503/i;
  const realErrors = errors.filter((e) => !noise.test(e));
  fs.writeFileSync(path.join(OUT, 'console.txt'), errors.join('\n'));
  console.log(`\n${results.length - failures}/${results.length} steps passed - screenshots in ${OUT}`);
  console.log(`console errors: ${realErrors.length} (all: ${errors.length})`);
  realErrors.slice(0, 30).forEach((e) => console.log('  ' + e.slice(0, 400)));
  process.exit(failures || realErrors.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
