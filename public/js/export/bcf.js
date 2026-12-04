// BCF 2.1 (BIM Collaboration Format) export / import. BCF is the open standard
// for issues: it is read by Revit, Navisworks (with BCF plugins), Solibri,
// BIMcollab, ACC, Tekla, ArchiCAD ... All coordinates are in metres.
import { createZip, readZip } from './zip.js';
import { sub, norm, scale, add, dot, xmlEsc, f } from './geom.js';

const STATUS_TO_BCF = { new: 'Open', active: 'Active', approved: 'Approved', resolved: 'Resolved' };

function bcfStatusToApp(s) {
  s = String(s || '').toLowerCase();
  if (/resolv|closed|done|fixed/.test(s)) return 'resolved';
  if (/approv/.test(s)) return 'approved';
  if (/activ|progress|assigned|review/.test(s)) return 'active';
  return 'new';
}

const uuid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`.replace(/\./g, ''));
const xyz = (tag, v) => `<${tag}><X>${f(v[0])}</X><Y>${f(v[1])}</Y><Z>${f(v[2])}</Z></${tag}>`;

function visualizationInfo(vpGuid, vp, components) {
  const c = vp.camera;
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', `<VisualizationInfo Guid="${vpGuid}">`];
  if (components?.selected?.length) {
    lines.push('  <Components>');
    lines.push('    <Selection>');
    for (const id of components.selected) {
      lines.push(`      <Component><OriginatingSystem>NavisEagles</OriginatingSystem><AuthoringToolId>${xmlEsc(id)}</AuthoringToolId></Component>`);
    }
    lines.push('    </Selection>');
    lines.push('    <Visibility DefaultVisibility="true"/>');
    lines.push('  </Components>');
  }
  if (c?.eye && c?.target) {
    const dir = norm(sub(c.target, c.eye));
    const up = norm(c.up || [0, 0, 1]);
    if (c.ortho) {
      lines.push(`  <OrthogonalCamera>${xyz('CameraViewPoint', c.eye)}${xyz('CameraDirection', dir)}${xyz('CameraUpVector', up)}<ViewToWorldScale>${f(c.orthoHeight || 10)}</ViewToWorldScale></OrthogonalCamera>`);
    } else {
      lines.push(`  <PerspectiveCamera>${xyz('CameraViewPoint', c.eye)}${xyz('CameraDirection', dir)}${xyz('CameraUpVector', up)}<FieldOfView>${f(c.fov || 45)}</FieldOfView></PerspectiveCamera>`);
    }
  }
  if (vp.cutplanes?.length) {
    lines.push('  <ClippingPlanes>');
    for (const [x, y, z, d] of vp.cutplanes) {
      // Plane n.p + d = 0; the normal points to the clipped (hidden) side.
      const n = norm([x, y, z]);
      const location = scale(n, -d / (Math.hypot(x, y, z) || 1));
      lines.push(`    <ClippingPlane>${xyz('Location', location)}${xyz('Direction', n)}</ClippingPlane>`);
    }
    lines.push('  </ClippingPlanes>');
  }
  lines.push('</VisualizationInfo>');
  return lines.join('\n');
}

function markup(topicGuid, vpGuid, vp, hasSnapshot, projectName) {
  const comments = vp.comments || [];
  const last = comments[comments.length - 1];
  const created = vp.createdAt || new Date().toISOString();
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<Markup>'];
  lines.push(`  <Topic Guid="${topicGuid}" TopicType="Issue" TopicStatus="${STATUS_TO_BCF[last?.status] || 'Open'}">`);
  lines.push(`    <Title>${xmlEsc(vp.tag ? `Tag ${vp.tag.number}: ${vp.name}` : vp.name)}</Title>`);
  if (vp.tag) lines.push(`    <Labels>${xmlEsc(`Tag ${vp.tag.number}`)}</Labels>`);
  lines.push(`    <CreationDate>${new Date(created).toISOString()}</CreationDate>`);
  lines.push(`    <CreationAuthor>${xmlEsc(vp.createdBy || 'NavisEagles')}</CreationAuthor>`);
  if (vp.updatedAt) lines.push(`    <ModifiedDate>${new Date(vp.updatedAt).toISOString()}</ModifiedDate>`);
  const desc = [comments[0]?.body, vp.tag?.objectName ? `Object: ${vp.tag.objectName}` : '', projectName ? `Project: ${projectName}` : ''].filter(Boolean).join('\n');
  if (desc) lines.push(`    <Description>${xmlEsc(desc)}</Description>`);
  lines.push('  </Topic>');
  for (const c of comments) {
    lines.push(`  <Comment Guid="${uuid()}"><Date>${new Date(c.createdAt || created).toISOString()}</Date><Author>${xmlEsc(c.author)}</Author><Comment>${xmlEsc(`[${STATUS_TO_BCF[c.status] || 'Open'}] ${c.body}`)}</Comment><Viewpoint Guid="${vpGuid}"/></Comment>`);
  }
  lines.push(`  <Viewpoints Guid="${vpGuid}"><Viewpoint>viewpoint.bcfv</Viewpoint>${hasSnapshot ? '<Snapshot>snapshot.png</Snapshot>' : ''}</Viewpoints>`);
  lines.push('</Markup>');
  return lines.join('\n');
}

/**
 * @param {object} p
 * @param {string} p.projectName
 * @param {object[]} p.viewpoints
 * @param {Map<string, Uint8Array>} [p.snapshots]  viewpoint id -> PNG bytes
 * @param {Map<string, {selected: string[]}>} [p.components] viewpoint id -> external ids
 * @returns {Blob} .bcfzip
 */
export function buildBcf({ projectName = 'Project', viewpoints, snapshots = new Map(), components = new Map() }) {
  const files = [
    { name: 'bcf.version', data: '<?xml version="1.0" encoding="UTF-8"?>\n<Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>' },
    { name: 'project.bcfp', data: `<?xml version="1.0" encoding="UTF-8"?>\n<ProjectExtension><Project ProjectId="${uuid()}"><Name>${xmlEsc(projectName)}</Name></Project><ExtensionSchema></ExtensionSchema></ProjectExtension>` },
  ];
  for (const vp of viewpoints) {
    const topicGuid = uuid();
    const vpGuid = uuid();
    const snap = snapshots.get(vp.id);
    files.push({ name: `${topicGuid}/markup.bcf`, data: markup(topicGuid, vpGuid, vp, !!snap, projectName) });
    files.push({ name: `${topicGuid}/viewpoint.bcfv`, data: visualizationInfo(vpGuid, vp, components.get(vp.id)) });
    if (snap) files.push({ name: `${topicGuid}/snapshot.png`, data: snap });
  }
  return createZip(files);
}

// ------------------------------------------------------------------ import
const txt = (el, tag) => el?.getElementsByTagName(tag)[0]?.textContent?.trim() || '';
const vec = (el, tag) => {
  const e = el?.getElementsByTagName(tag)[0];
  if (!e) return null;
  return ['X', 'Y', 'Z'].map((k) => parseFloat(txt(e, k)) || 0);
};

function parseVisInfo(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const persp = doc.getElementsByTagName('PerspectiveCamera')[0];
  const ortho = doc.getElementsByTagName('OrthogonalCamera')[0];
  const camEl = persp || ortho;
  let camera = null;
  if (camEl) {
    const eye = vec(camEl, 'CameraViewPoint');
    const dir = norm(vec(camEl, 'CameraDirection') || [0, 1, 0]);
    const up = vec(camEl, 'CameraUpVector') || [0, 0, 1];
    const fov = parseFloat(txt(camEl, 'FieldOfView')) || 60;
    const h = parseFloat(txt(camEl, 'ViewToWorldScale')) || 10;
    // BCF has no target; pick one at a sensible distance in front of the eye.
    const dist = ortho ? h : 10;
    camera = { eye, target: add(eye, scale(dir, dist)), up, fov: ortho ? 45 : fov, ortho: !!ortho, orthoHeight: ortho ? h : null };
  }
  const cutplanes = [...doc.getElementsByTagName('ClippingPlane')].map((cp) => {
    const loc = vec(cp, 'Location') || [0, 0, 0];
    const n = norm(vec(cp, 'Direction') || [0, 0, 1]);
    return [n[0], n[1], n[2], -dot(n, loc)];
  });
  const selected = [...doc.getElementsByTagName('Selection')].flatMap((s) => [...s.getElementsByTagName('Component')])
    .map((c) => txt(c, 'AuthoringToolId') || c.getAttribute('IfcGuid')).filter(Boolean);
  return { camera, cutplanes, selected };
}

/** @returns {Promise<{name, camera, cutplanes, comments, snapshot: Uint8Array|null, selectedExternalIds: string[]}[]>} */
export async function parseBcf(buffer) {
  const files = await readZip(buffer);
  const dec = new TextDecoder();
  const topics = [];
  for (const [name, data] of files) {
    if (!/(^|\/)markup\.bcf$/i.test(name)) continue;
    const folder = name.slice(0, name.length - 'markup.bcf'.length);
    const doc = new DOMParser().parseFromString(dec.decode(data), 'application/xml');
    const topic = doc.getElementsByTagName('Topic')[0];
    if (!topic) continue;
    const status = bcfStatusToApp(topic.getAttribute('TopicStatus'));
    const vpEl = doc.getElementsByTagName('Viewpoints')[0];
    const vpFile = txt(vpEl, 'Viewpoint') || 'viewpoint.bcfv';
    const snapFile = txt(vpEl, 'Snapshot') || 'snapshot.png';
    const vis = files.has(folder + vpFile) ? parseVisInfo(dec.decode(files.get(folder + vpFile))) : { camera: null, cutplanes: [], selected: [] };
    const comments = [...doc.getElementsByTagName('Comment')]
      .filter((c) => c.parentElement?.nodeName === 'Markup')
      .map((c) => {
        let body = (c.getElementsByTagName('Comment')[0]?.textContent || '').trim();
        // Comments exported by this app carry their status as a "[Status]" prefix.
        const m = body.match(/^\[(Open|Active|Approved|Resolved)\]\s*/);
        if (m) body = body.slice(m[0].length);
        return {
          author: txt(c, 'Author') || 'BCF',
          body,
          createdAt: txt(c, 'Date') || new Date().toISOString(),
          status: m ? bcfStatusToApp(m[1]) : status,
        };
      })
      .filter((c) => c.body);
    const description = txt(topic, 'Description');
    if (description && !comments.length) comments.push({ author: txt(topic, 'CreationAuthor') || 'BCF', body: description, createdAt: txt(topic, 'CreationDate') || new Date().toISOString(), status });
    topics.push({
      name: txt(topic, 'Title') || 'BCF topic',
      createdBy: txt(topic, 'CreationAuthor'),
      camera: vis.camera,
      cutplanes: vis.cutplanes,
      selectedExternalIds: vis.selected,
      comments,
      snapshot: files.get(folder + snapFile) || null,
      source: 'bcf',
    });
  }
  if (!topics.length) throw new Error('No BCF topics found in this file');
  return topics;
}
