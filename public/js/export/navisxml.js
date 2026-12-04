// Navisworks viewpoint exchange XML (Viewpoints > Export / Import in Navisworks).
// Lets reviewers move viewpoints + comments between this app and Navisworks
// Manage / Simulate. Cameras: position + quaternion rotating the default camera
// (looking down -Z, Y up). All values written in metres (units="m").
import { quatFromCamera, rotate, normalizeQuat, add, scale, len, sub, UNIT_TO_METRES, xmlEsc, f } from './geom.js';

const STATUSES = ['new', 'active', 'approved', 'resolved'];

function dateXml(iso) {
  const d = new Date(iso || Date.now());
  return `<date year="${d.getFullYear()}" month="${d.getMonth() + 1}" day="${d.getDate()}" hour="${d.getHours()}" minute="${d.getMinutes()}" second="${d.getSeconds()}"/>`;
}

export function buildNavisworksXml(viewpoints, { filename = '' } = {}) {
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8" ?>');
  out.push(`<exchange xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://download.autodesk.com/us/navisworks/schemas/nw-exchange-12.0.xsd" units="m" filename="${xmlEsc(filename)}" filepath="">`);
  out.push('  <viewpoints>');
  let commentId = 1;
  for (const vp of viewpoints) {
    const c = vp.camera;
    if (!c?.eye || !c?.target) continue;
    const q = quatFromCamera(c.eye, c.target, c.up);
    const focal = len(sub(c.target, c.eye));
    const height = c.ortho ? (c.orthoHeight || 10) : ((c.fov || 45) * Math.PI) / 180;
    const near = Math.max(0.01, focal / 1000);
    const far = Math.max(1000, focal * 100);
    out.push(`    <view name="${xmlEsc(vp.tag ? `Tag ${vp.tag.number} - ${vp.name}` : vp.name)}" guid="${xmlEsc(vp.id)}">`);
    out.push(`      <viewpoint tool="none" render="shaded" lighting="headlight" focal="${f(focal)}" linear="${f(Math.max(1, focal / 10))}" angular="0.7853981634">`);
    out.push(`        <camera projection="${c.ortho ? 'orthographic' : 'persp'}" near="${f(near)}" far="${f(far)}" aspect="${f(c.aspect || 1.6)}" height="${f(height, 10)}">`);
    out.push(`          <position><pos3f x="${f(c.eye[0])}" y="${f(c.eye[1])}" z="${f(c.eye[2])}"/></position>`);
    out.push(`          <rotation><quaternion a="${f(q[0], 10)}" b="${f(q[1], 10)}" c="${f(q[2], 10)}" d="${f(q[3], 10)}"/></rotation>`);
    out.push('        </camera>');
    out.push('        <viewer radius="0.3000000000" height="1.8000000000" actual_height="1.8000000000" eye_height="0.1500000000" avatar="medium_man" camera_mode="first" first_to_third_angle="0.0000000000" first_to_third_distance="3.0000000000" first_to_third_param="1.0000000000" first_to_third_correction="1" collision_detection="0" auto_crouch="0" gravity="0" gravity_value="9.8000000000" terminal_velocity="50.0000000000"/>');
    out.push('        <up><vec3f x="0.0000000000" y="0.0000000000" z="1.0000000000"/></up>');
    out.push('      </viewpoint>');
    if (vp.comments?.length) {
      out.push('      <comments>');
      for (const cm of vp.comments) {
        out.push(`        <comment id="${commentId++}" status="${STATUSES.includes(cm.status) ? cm.status : 'new'}">`);
        out.push(`          <user>${xmlEsc(cm.author)}</user>`);
        out.push(`          <body>${xmlEsc(cm.body)}</body>`);
        out.push(`          <createddate>${dateXml(cm.createdAt)}</createddate>`);
        out.push('        </comment>');
      }
      out.push('      </comments>');
    }
    out.push('    </view>');
  }
  out.push('  </viewpoints>');
  out.push('</exchange>');
  return out.join('\n');
}

const num = (el, attr, d = 0) => {
  const v = parseFloat(el?.getAttribute(attr));
  return Number.isFinite(v) ? v : d;
};

/** Parse a Navisworks viewpoints XML into app viewpoints (world coordinates, metres). */
export function parseNavisworksXml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('This file is not valid XML');
  const root = doc.documentElement;
  if (root.nodeName !== 'exchange') throw new Error('This is not a Navisworks exchange (viewpoints) XML file');
  const unit = (root.getAttribute('units') || 'm').toLowerCase();
  const k = UNIT_TO_METRES[unit] ?? 1;
  const result = [];
  for (const view of root.getElementsByTagName('view')) {
    const vpEl = view.getElementsByTagName('viewpoint')[0];
    const cam = vpEl?.getElementsByTagName('camera')[0];
    const pos = cam?.getElementsByTagName('pos3f')[0];
    const quat = cam?.getElementsByTagName('quaternion')[0];
    if (!pos || !quat) continue;
    const eye = [num(pos, 'x') * k, num(pos, 'y') * k, num(pos, 'z') * k];
    const q = normalizeQuat([num(quat, 'a'), num(quat, 'b'), num(quat, 'c'), num(quat, 'd', 1)]);
    const dir = rotate(q, [0, 0, -1]);
    const up = rotate(q, [0, 1, 0]);
    const focal = (num(vpEl, 'focal', 10) || 10) * k;
    const ortho = /ortho/i.test(cam.getAttribute('projection') || '');
    const height = num(cam, 'height', ortho ? 10 : Math.PI / 4);
    // Folder path (viewfolder ancestors)
    const folders = [];
    for (let p = view.parentElement; p && p !== root; p = p.parentElement) {
      if (p.nodeName === 'viewfolder') folders.unshift(p.getAttribute('name'));
    }
    const comments = [...view.getElementsByTagName('comment')].map((c) => {
      const d = c.getElementsByTagName('date')[0];
      const created = d
        ? new Date(num(d, 'year', 2000), num(d, 'month', 1) - 1, num(d, 'day', 1), num(d, 'hour'), num(d, 'minute'), num(d, 'second')).toISOString()
        : new Date().toISOString();
      return {
        author: c.getElementsByTagName('user')[0]?.textContent || 'Navisworks',
        body: c.getElementsByTagName('body')[0]?.textContent || '',
        status: STATUSES.includes(c.getAttribute('status')) ? c.getAttribute('status') : 'new',
        createdAt: created,
      };
    }).filter((c) => c.body.trim());
    result.push({
      name: view.getAttribute('name') || 'Viewpoint',
      folder: folders.join(' / '),
      camera: {
        eye,
        target: add(eye, scale(dir, focal)),
        up,
        ortho,
        fov: ortho ? 45 : (height * 180) / Math.PI,
        orthoHeight: ortho ? height * k : null,
        aspect: num(cam, 'aspect', 1.6),
      },
      comments,
      source: 'navisworks-xml',
    });
  }
  return result;
}
