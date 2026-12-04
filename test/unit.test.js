import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { scanNwf } from '../server/nwf.js';
import { ProjectStore, sanitize } from '../server/store.js';
import { createZip, readZip, crc32 } from '../public/js/export/zip.js';
import { quatFromCamera, rotate, norm, sub } from '../public/js/export/geom.js';
import { testValue, matchAll, propFilterFor, paletteColor } from '../public/js/search.js';
import { buildNavisworksXml } from '../public/js/export/navisxml.js';

// ------------------------------------------------------------------ NWF scanning
test('scanNwf finds linked file paths stored as UTF-16 and ASCII', () => {
  const parts = [
    Buffer.from([0, 1, 2, 3, 0x41]),
    Buffer.from('C:\\Projects\\Station A\\ARC_Model.nwc', 'utf16le'),
    Buffer.from([0, 0, 7, 9]),
    Buffer.from('\\\\fileserver\\bim\\MEP Services.nwd\0', 'latin1'),
    Buffer.from([0xff, 0xfe, 0]),
    Buffer.from('Structure_v2.rvt', 'latin1'),
  ];
  const refs = scanNwf(Buffer.concat(parts));
  const names = refs.map((r) => r.name);
  assert.deepEqual(names.sort(), ['ARC_Model.nwc', 'MEP Services.nwd', 'Structure_v2.rvt']);
  assert.equal(refs.find((r) => r.name === 'ARC_Model.nwc').path, 'C:\\Projects\\Station A\\ARC_Model.nwc');
  assert.equal(refs.find((r) => r.name === 'MEP Services.nwd').ext, 'nwd');
});

test('scanNwf also looks inside zlib-compressed blocks', () => {
  const inner = zlib.deflateSync(Buffer.from('D:/models/Plumbing L1.nwc', 'utf16le'));
  const buf = Buffer.concat([Buffer.alloc(40, 1), inner, Buffer.alloc(10, 2)]);
  assert.deepEqual(scanNwf(buf).map((r) => r.name), ['Plumbing L1.nwc']);
});

test('scanNwf returns nothing for random noise', () => {
  const noise = Buffer.alloc(4096);
  for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) % 251;
  assert.equal(scanNwf(noise).length, 0);
});

// ------------------------------------------------------------------ project store
test('ProjectStore: create, nested comments, tag numbering, concurrent updates', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ne-store-'));
  const store = new ProjectStore(dir);
  await store.init();
  const p = await store.create({ name: 'Station A', models: [{ urn: 'abc', name: 'ARC' }] });
  assert.equal(p.models.length, 1);
  assert.equal(p.models[0].visible, true);

  // 20 concurrent writers must not lose updates
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.update(p.id, (proj) => {
    proj.viewpoints.push({ id: `v${i}`, name: `V${i}`, comments: [], tag: { number: ++proj.tagCounter } });
  })));
  const after = await store.get(p.id);
  assert.equal(after.viewpoints.length, 20);
  assert.deepEqual(after.viewpoints.map((v) => v.tag.number).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(after.rev, 21);

  const list = await store.list();
  assert.equal(list[0].viewpointCount, 20);

  await assert.rejects(() => store.get('../etc/passwd'), /not found/i);
  await store.remove(p.id);
  await assert.rejects(() => store.get(p.id), /not found/i);
});

test('sanitize rejects bad input and clamps statuses', () => {
  assert.throws(() => sanitize.models({}), /urn/);
  assert.equal(sanitize.comment({ body: 'x', status: 'bogus' }).status, 'new');
  assert.throws(() => sanitize.comment({ body: '   ' }), /empty/);
  assert.deepEqual(sanitize.models({ urn: 'u', transform: { tx: '2', scale: 0 } }, true).transform, { tx: 2, ty: 0, tz: 0, rz: 0, scale: 1 });
});

// ------------------------------------------------------------------ zip
test('zip round trip (stored) and deflated entries', async () => {
  const blob = createZip([{ name: 'a/b.txt', data: 'héllo' }, { name: 'bin.dat', data: new Uint8Array([1, 2, 3, 255]) }]);
  const files = await readZip(new Uint8Array(await blob.arrayBuffer()));
  assert.equal(new TextDecoder().decode(files.get('a/b.txt')), 'héllo');
  assert.deepEqual([...files.get('bin.dat')], [1, 2, 3, 255]);
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);

  // Hand-made zip with one deflated entry (as written by Windows / BIM tools)
  const content = Buffer.from('<Markup/>'.repeat(50));
  const deflated = zlib.deflateRawSync(content);
  const name = Buffer.from('t/markup.bcf');
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8);
  lh.writeUInt32LE(deflated.length, 18); lh.writeUInt32LE(content.length, 22); lh.writeUInt16LE(name.length, 26);
  const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10);
  ch.writeUInt32LE(deflated.length, 20); ch.writeUInt32LE(content.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(0, 42);
  const local = Buffer.concat([lh, name, deflated]);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(ch.length + name.length, 12); end.writeUInt32LE(local.length, 16);
  const zipped = await readZip(Buffer.concat([local, ch, name, end]));
  assert.equal(Buffer.from(zipped.get('t/markup.bcf')).toString(), content.toString());
});

// ------------------------------------------------------------------ camera maths
test('quaternion from camera reproduces view direction and up vector', () => {
  const cases = [
    { eye: [10, 5, 3], target: [0, 0, 0], up: [0, 0, 1] },
    { eye: [0, 0, 50], target: [0, 0, 0], up: [0, 1, 0] }, // looking straight down
    { eye: [1, 2, 3], target: [4, -2, 3.5], up: [0, 0, 1] },
    { eye: [-3, 8, -2], target: [5, 1, 9], up: [0.2, 0.1, 0.97] },
  ];
  for (const c of cases) {
    const q = quatFromCamera(c.eye, c.target, c.up);
    const dir = rotate(q, [0, 0, -1]);
    const up = rotate(q, [0, 1, 0]);
    const want = norm(sub(c.target, c.eye));
    dir.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-9, `dir ${dir} vs ${want}`));
    // up must be perpendicular to dir and on the same side as the requested up
    assert.ok(Math.abs(up[0] * dir[0] + up[1] * dir[1] + up[2] * dir[2]) < 1e-9);
    assert.ok(up[0] * c.up[0] + up[1] * c.up[1] + up[2] * c.up[2] > 0);
  }
});

test('Navisworks XML contains camera, rotation and comments', () => {
  const xml = buildNavisworksXml([{
    id: 'v1', name: 'Clash <A&B>', camera: { eye: [10, 0, 0], target: [0, 0, 0], up: [0, 0, 1], fov: 45 },
    comments: [{ author: 'Jane', body: 'Duct hits beam', status: 'active', createdAt: '2026-01-02T03:04:05Z' }],
  }]);
  assert.match(xml, /<exchange [^>]*units="m"/);
  assert.match(xml, /<view name="Clash &lt;A&amp;B&gt;"/);
  assert.match(xml, /<pos3f x="10" y="0" z="0"\/>/);
  assert.match(xml, /<quaternion a="[-\d.e]+" b="[-\d.e]+" c="[-\d.e]+" d="[-\d.e]+"\/>/);
  assert.match(xml, /projection="persp"/);
  assert.match(xml, /<comment id="1" status="active">/);
  assert.match(xml, /<body>Duct hits beam<\/body>/);
});

// ------------------------------------------------------------------ find items
test('find-items criteria', () => {
  const item = {
    dbId: 5, name: 'Duct 300x200',
    properties: [
      { displayCategory: 'Item', displayName: 'Layer', displayValue: 'M-DUCT' },
      { displayCategory: 'Element', displayName: 'Length', displayValue: 2450.5, units: 'mm' },
      { displayCategory: 'Element', displayName: 'System Type', displayValue: 'Supply Air' },
    ],
  };
  assert.ok(matchAll(item, [{ category: 'Item', property: 'Name', op: 'contains', value: 'duct' }]));
  assert.ok(matchAll(item, [{ category: 'Element', property: 'Length', op: 'gt', value: '2000' }]));
  assert.ok(!matchAll(item, [{ category: 'Element', property: 'Length', op: 'lt', value: '2000' }]));
  assert.ok(matchAll(item, [{ property: 'System Type', op: 'equals', value: 'supply air' }]));
  assert.ok(matchAll(item, [{ property: 'Layer', op: 'wildcard', value: 'M-*' }]));
  assert.ok(matchAll(item, [{ property: 'Fire Rating', op: 'undefined' }]));
  assert.ok(!matchAll(item, [{ property: 'Layer', op: 'equals', value: 'A-WALL' }, { property: 'Layer', op: 'defined' }]));
  assert.ok(matchAll(item, [{ property: 'Layer', op: 'equals', value: 'A-WALL' }, { property: 'Layer', op: 'defined' }], true));
  assert.ok(testValue('2,450.5 mm', 'gte', '2450'));
  assert.deepEqual(propFilterFor([{ property: 'Layer' }, { property: 'Name' }]), ['Layer', 'Name']);
  assert.equal(propFilterFor([{ category: 'Item' }]), null);
  assert.match(paletteColor(3), /^#[0-9a-f]{6}$/);
});
