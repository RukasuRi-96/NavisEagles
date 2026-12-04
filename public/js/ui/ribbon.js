// Navisworks-style ribbon: tabs > groups > buttons. Buttons call workspace
// commands by name; toggle buttons reflect their state via `active()`.
import { esc, ic } from '../util.js';

export function ribbonSpec(ws) {
  const p = ws.prefs;
  return [
    {
      tab: 'Home',
      groups: [
        { name: 'Project', items: [
          { cmd: 'goHome', icon: 'layout-grid', label: 'Projects', tip: 'Back to the project list' },
          { cmd: 'append', icon: 'file-plus-2', label: 'Append', tip: 'Add NWD / NWC files to this federation' },
          { cmd: 'refresh', icon: 'refresh-cw', label: 'Refresh', tip: 'Reload models and review data' },
          { cmd: 'share', icon: 'link', label: 'Share', tip: 'Copy a link to this project for your team' },
        ] },
        { name: 'Select & Search', items: [
          { cmd: 'selectNone', icon: 'square-dashed', label: 'Select None', tip: 'Clear selection (Esc)' },
          { cmd: 'findItems', icon: 'scan-search', label: 'Find Items', tip: 'Search objects by property' },
          { cmd: 'saveSelection', icon: 'bookmark-plus', label: 'Save Selection', tip: 'Save the selection as a selection set' },
        ] },
        { name: 'Visibility', items: [
          { cmd: 'hide', icon: 'eye-off', label: 'Hide', tip: 'Hide selected (H)' },
          { cmd: 'isolate', icon: 'scan-eye', label: 'Hide Unselected', tip: 'Hide everything except the selection (I)' },
          { cmd: 'unhideAll', icon: 'eye', label: 'Unhide All', tip: 'Show everything (Shift+H)' },
          { cmd: 'toggleGhost', icon: 'ghost', label: 'Ghost Hidden', toggle: true, active: () => p.ghosting, tip: 'Show hidden objects as transparent ghosts' },
        ] },
        { name: 'Display', items: [
          { cmd: 'showTree', icon: 'list-tree', label: 'Selection Tree', toggle: true, active: () => p.leftOpen && p.leftTab === 'tree' },
          { cmd: 'showSets', icon: 'boxes', label: 'Sets', toggle: true, active: () => p.leftOpen && p.leftTab === 'sets' },
          { cmd: 'showProperties', icon: 'sliders-horizontal', label: 'Properties', toggle: true, active: () => p.rightOpen },
        ] },
      ],
    },
    {
      tab: 'Viewpoint',
      groups: [
        { name: 'Save, Load & Playback', items: [
          { cmd: 'saveViewpoint', icon: 'camera', label: 'Save Viewpoint', tip: 'Save the current view (V)' },
          { cmd: 'showViewpoints', icon: 'images', label: 'Saved Viewpoints', toggle: true, active: () => p.leftOpen && p.leftTab === 'viewpoints' },
        ] },
        { name: 'Navigate', items: [
          { cmd: 'homeView', icon: 'house', label: 'Home', tip: 'Home view' },
          { cmd: 'zoomAll', icon: 'maximize', label: 'Zoom All' },
          { cmd: 'focusSelection', icon: 'focus', label: 'Zoom Selected', tip: 'Zoom to selection (F)' },
          { cmd: 'navOrbit', icon: 'rotate-3d', label: 'Orbit', toggle: true, active: () => ws.navTool() === 'orbit' },
          { cmd: 'navFreeOrbit', icon: 'orbit', label: 'Free Orbit', toggle: true, active: () => ws.navTool() === 'freeorbit' },
          { cmd: 'navPan', icon: 'hand', label: 'Pan', toggle: true, active: () => ws.navTool() === 'pan' },
          { cmd: 'navZoom', icon: 'zoom-in', label: 'Zoom', toggle: true, active: () => ws.navTool() === 'dolly' },
          { cmd: 'navWalk', icon: 'footprints', label: 'Walk', toggle: true, active: () => ws.isExtActive('Autodesk.BimWalk'), tip: 'First-person walk (W A S D / arrow keys)' },
        ] },
        { name: 'Camera', items: [
          { cmd: 'togglePerspective', icon: 'view', label: () => (ws.isOrtho() ? 'Orthographic' : 'Perspective'), tip: 'Switch perspective / orthographic' },
          { cmd: 'fieldOfView', icon: 'scan', label: 'Field of View' },
        ] },
        { name: 'Render Style', items: [
          { cmd: 'toggleEdges', icon: 'shapes', label: 'Edges', toggle: true, active: () => p.edges },
          { cmd: 'toggleShadows', icon: 'sun', label: 'Ambient Shadows', toggle: true, active: () => p.ambientShadows },
          { cmd: 'lighting', icon: 'lamp', label: 'Lighting' },
          { cmd: 'background', icon: 'paint-bucket', label: 'Background' },
          { cmd: 'toggleSmooth', icon: 'gauge', label: 'Smooth Navigation', toggle: true, active: () => p.smoothNavigation, tip: 'Lower quality while moving for fluid navigation in heavy models' },
        ] },
        { name: 'Sectioning', items: [
          { cmd: 'sectionX', icon: 'scissors', label: 'Plane X' },
          { cmd: 'sectionY', icon: 'scissors', label: 'Plane Y' },
          { cmd: 'sectionZ', icon: 'scissors', label: 'Plane Z' },
          { cmd: 'sectionBox', icon: 'box', label: 'Box' },
          { cmd: 'sectionBoxSelection', icon: 'box-select', label: 'Box Selection', tip: 'Section box around the selected objects' },
          { cmd: 'sectionClear', icon: 'x', label: 'Clear' },
        ] },
      ],
    },
    {
      tab: 'Review',
      groups: [
        { name: 'Measure', items: [
          { cmd: 'measureDistance', icon: 'ruler', label: 'Distance', toggle: true, active: () => ws.measureMode() === 'distance' },
          { cmd: 'measureAngle', icon: 'triangle-right', label: 'Angle', toggle: true, active: () => ws.measureMode() === 'angle' },
          { cmd: 'measureArea', icon: 'square', label: 'Area', toggle: true, active: () => ws.measureMode() === 'area' },
          { cmd: 'measureShortest', icon: 'move-horizontal', label: 'Shortest', toggle: true, active: () => ws.measureMode() === 'shortest-distance', tip: 'Shortest distance between two objects' },
          { cmd: 'measureLocation', icon: 'crosshair', label: 'Point', toggle: true, active: () => ws.measureMode() === 'spot', tip: 'XYZ coordinate of a point' },
          { cmd: 'measureClear', icon: 'eraser', label: 'Clear' },
          { cmd: 'measureUnits', icon: 'settings', label: () => `Units: ${p.units}` },
        ] },
        { name: 'Redline', items: [
          { cmd: 'redline', icon: 'pencil', label: 'Draw Redline', toggle: true, active: () => ws.state.mode === 'redline', tip: 'Draw clouds, arrows, text ... (R)' },
        ] },
        { name: 'Tags & Comments', items: [
          { cmd: 'addTag', icon: 'map-pin', label: 'Add Tag', toggle: true, active: () => ws.state.mode === 'tag', tip: 'Pin a numbered comment to an object (T)' },
          { cmd: 'toggleTags', icon: 'tag', label: 'Show Tags', toggle: true, active: () => p.showTags },
          { cmd: 'showComments', icon: 'message-square', label: 'Comments', toggle: true, active: () => p.leftOpen && p.leftTab === 'viewpoints' },
          { cmd: 'addComment', icon: 'message-square-plus', label: 'Add Comment', tip: 'Comment on the current view' },
        ] },
        { name: 'Appearance', items: [
          { cmd: 'overrideColor', icon: 'palette', label: 'Override Color' },
          { cmd: 'appearanceProfiler', icon: 'paintbrush', label: 'Profiler', tip: 'Colour objects by property value' },
          { cmd: 'resetAppearance', icon: 'rotate-ccw', label: 'Reset' },
        ] },
      ],
    },
    {
      tab: 'Output',
      groups: [
        { name: 'Visuals', items: [
          { cmd: 'exportImage', icon: 'image', label: 'Image', tip: 'High-resolution PNG of the view' },
          { cmd: 'print', icon: 'printer', label: 'Print' },
        ] },
        { name: 'Review Data', items: [
          { cmd: 'exportReport', icon: 'file-text', label: 'Viewpoints Report', tip: 'HTML report with snapshots and comments (print to PDF)' },
          { cmd: 'exportCommentsCsv', icon: 'file-spreadsheet', label: 'Comments CSV' },
          { cmd: 'exportBcf', icon: 'package', label: 'BCF Export', tip: 'BCF 2.1 issues for Revit, Navisworks, Solibri, BIMcollab, ACC ...' },
          { cmd: 'importBcf', icon: 'package-open', label: 'BCF Import' },
        ] },
        { name: 'Navisworks', items: [
          { cmd: 'exportNavisXml', icon: 'file-output', label: 'Viewpoints XML', tip: 'Navisworks viewpoints XML (import in Navisworks: Viewpoints > Import)' },
          { cmd: 'importNavisXml', icon: 'file-input', label: 'Import XML', tip: 'Import viewpoints exported from Navisworks' },
        ] },
        { name: 'Data', items: [
          { cmd: 'exportProperties', icon: 'table', label: 'Properties CSV', tip: 'Properties of the selected objects' },
          { cmd: 'exportFederation', icon: 'file-json', label: 'Save Federation', tip: 'Download this federation as a file (like an NWF)' },
        ] },
      ],
    },
    {
      tab: 'View',
      groups: [
        { name: 'Navigation Aids', items: [
          { cmd: 'toggleViewCube', icon: 'box', label: 'ViewCube', toggle: true, active: () => ws.viewCubeVisible() },
          { cmd: 'toggleViewerToolbar', icon: 'wrench', label: 'Viewer Toolbar', toggle: true, active: () => ws.viewerToolbarVisible() },
        ] },
        { name: 'Workspace', items: [
          { cmd: 'showProject', icon: 'layers', label: 'Models', toggle: true, active: () => p.leftOpen && p.leftTab === 'project' },
          { cmd: 'toggleLeft', icon: 'panel-left', label: 'Left Panel', toggle: true, active: () => p.leftOpen },
          { cmd: 'toggleRight', icon: 'panel-right', label: 'Right Panel', toggle: true, active: () => p.rightOpen },
          { cmd: 'fullscreen', icon: 'maximize-2', label: 'Full Screen' },
        ] },
        { name: 'Help', items: [
          { cmd: 'settings', icon: 'settings', label: 'Settings' },
          { cmd: 'help', icon: 'circle-help', label: 'Shortcuts & Help' },
        ] },
      ],
    },
  ];
}

export class Ribbon {
  constructor(tabsEl, bodyEl, ws) {
    this.tabsEl = tabsEl;
    this.bodyEl = bodyEl;
    this.ws = ws;
    this.spec = ribbonSpec(ws);
    this.current = sessionStorage.getItem('ne.ribbonTab') || 'Home';
    this.tabsEl.addEventListener('click', (e) => {
      const t = e.target.closest('[data-tab]');
      if (t) this.select(t.dataset.tab);
    });
    this.bodyEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cmd]');
      if (b && !b.disabled) ws.run(b.dataset.cmd, b);
    });
    // On narrow screens the ribbon scrolls sideways; let the mouse wheel do that.
    this.bodyEl.addEventListener('wheel', (e) => {
      const el = this.bodyEl;
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
    this.render();
  }

  select(tab) {
    this.current = tab;
    sessionStorage.setItem('ne.ribbonTab', tab);
    this.render();
  }

  render() {
    this.tabsEl.innerHTML = this.spec.map((t) => `<button class="rtab ${t.tab === this.current ? 'on' : ''}" data-tab="${esc(t.tab)}">${esc(t.tab)}</button>`).join('');
    const tab = this.spec.find((t) => t.tab === this.current) || this.spec[0];
    this.bodyEl.innerHTML = tab.groups.map((g) => `
      <div class="rgroup">
        <div class="ritems">${g.items.map((it) => {
          const label = typeof it.label === 'function' ? it.label() : it.label;
          return `<button class="rbtn" data-cmd="${it.cmd}" title="${esc(it.tip || label)}">${ic(it.icon)}<span>${esc(label)}</span></button>`;
        }).join('')}</div>
        <div class="rlabel">${esc(g.name)}</div>
      </div>`).join('');
    this.update();
  }

  /** Refresh toggle states and dynamic labels without rebuilding. */
  update() {
    const tab = this.spec.find((t) => t.tab === this.current) || this.spec[0];
    for (const g of tab.groups) {
      for (const it of g.items) {
        const b = this.bodyEl.querySelector(`[data-cmd="${it.cmd}"]`);
        if (!b) continue;
        if (it.toggle) {
          let on = false;
          try { on = !!it.active(); } catch { /* viewer not ready */ }
          b.classList.toggle('on', on);
        }
        if (typeof it.label === 'function') {
          try { b.querySelector('span').textContent = it.label(); } catch { /* ignore */ }
        }
      }
    }
  }
}
