import { api, setUnauthorizedHandler } from './api.js';
import { state, prefs, setPref } from './state.js';
import { $, esc, ic } from './util.js';
import { Workspace } from './workspace.js';
import { Home, loginScreen } from './ui/home.js';
import { modal, promptText, toast } from './ui/dialogs.js';

class App {
  constructor() {
    this.home = new Home($('#home'), this);
    this.ws = new Workspace(this);
    window.addEventListener('hashchange', () => this.route());
    $('#userBtn').onclick = () => this.settingsDialog();
    $('#helpBtn').onclick = () => this.helpDialog();
    $('#projectName').onclick = async () => {
      const p = state.project;
      if (!p) return;
      const name = await promptText('Rename project', { value: p.name });
      if (!name) return;
      await api.updateProject(p.id, { name });
      p.name = name;
      $('#projectName').textContent = name;
    };
    $('#logo').onclick = () => { location.hash = '#/'; };
  }

  async start() {
    try {
      state.config = await api.config();
    } catch (err) {
      $('#home').innerHTML = `<div class="callout error">${esc(err.message)}</div>`;
      this.showScreen('home');
      return;
    }
    if (state.config.accessRequired && !state.config.authenticated) {
      this.showScreen('login');
      await loginScreen($('#login'));
      state.config = await api.config();
    }
    setUnauthorizedHandler(() => location.reload());
    this.updateUser();
    this.route();
  }

  showScreen(name) {
    for (const s of ['home', 'workspace', 'login']) $(`#${s}`).classList.toggle('hidden', s !== name);
    document.body.dataset.screen = name;
  }

  async route() {
    const m = location.hash.match(/^#\/p\/([\w-]+)(?:\/v\/([\w-]+))?/);
    if (!m) {
      if (state.project) this.ws.close();
      this.showScreen('home');
      $('#projectName').textContent = '';
      this.home.show();
      return;
    }
    if (!state.config.configured) {
      toast('Configure Autodesk Platform Services first (see README)', 'error');
      location.hash = '#/';
      return;
    }
    this.showScreen('workspace');
    try {
      if (state.project?.id === m[1]) {
        if (m[2]) {
          const vp = state.project.viewpoints.find((v) => v.id === m[2]);
          if (vp) this.ws.restoreViewpoint(vp, { openComments: true });
        }
        return;
      }
      await this.ws.open(m[1], { viewpointId: m[2] });
    } catch (err) {
      console.error(err);
      toast(err.status === 404 ? 'This project no longer exists' : err.message, 'error', 6000);
      location.hash = '#/';
    }
  }

  updateUser() {
    $('#userBtn').innerHTML = `${ic('user')}<span>${esc(prefs.user || 'Set your name')}</span>`;
  }

  async settingsDialog() {
    const res = await modal({
      title: 'Settings',
      width: 440,
      body: `
        <label class="field"><span>Your name (shown on comments, viewpoints and tags)</span><input class="input" data-k="user" value="${esc(prefs.user)}" placeholder="e.g. Jane Tan (MEP)"></label>
        <label class="check"><input type="checkbox" data-k="smoothNavigation" ${prefs.smoothNavigation ? 'checked' : ''}> Smooth navigation (lower detail while moving - recommended for heavy models)</label>
        <label class="check"><input type="checkbox" data-k="ambientShadows" ${prefs.ambientShadows ? 'checked' : ''}> Ambient shadows (nicer, slower)</label>
        <label class="check"><input type="checkbox" data-k="edges" ${prefs.edges ? 'checked' : ''}> Show edges</label>
        <label class="check"><input type="checkbox" data-k="ghosting" ${prefs.ghosting ? 'checked' : ''}> Ghost hidden objects</label>
        <p class="muted sm">Settings are stored in this browser only.${state.config?.accessRequired ? ' <a href="#" data-act="logout">Sign out</a>' : ''}</p>`,
      onOpen: (r) => {
        r.querySelector('[data-act=logout]')?.addEventListener('click', async (e) => {
          e.preventDefault();
          await fetch('/api/logout', { method: 'POST' });
          location.reload();
        });
      },
      buttons: [{ label: 'Cancel', value: null }, {
        label: 'Save',
        primary: true,
        value: (r) => Object.fromEntries([...r.querySelectorAll('[data-k]')].map((i) => [i.dataset.k, i.type === 'checkbox' ? i.checked : i.value.trim()])),
      }],
    });
    if (!res) return;
    for (const [k, v] of Object.entries(res)) setPref(k, v);
    this.updateUser();
    if (this.ws.host.viewer) this.ws.host.applyDisplay(prefs);
    this.ws.updateStatus?.();
  }

  helpDialog() {
    const keys = [
      ['Left drag', 'Orbit'], ['Right drag / Shift + left drag', 'Pan'], ['Wheel', 'Zoom'], ['Double-click', 'Set pivot / zoom to point'],
      ['Click', 'Select'], ['Ctrl + click', 'Add to / remove from selection'], ['Esc', 'Clear selection / cancel tool'],
      ['H', 'Hide selected'], ['I', 'Hide unselected'], ['Shift + H', 'Unhide all'], ['F', 'Zoom to selection'], ['Home', 'Home view'],
      ['V', 'Save viewpoint'], ['T', 'Add tag'], ['R', 'Redline'], ['M', 'Measure distance'], ['Ctrl + F', 'Quick find'],
      ['W A S D / arrows', 'Move in Walk mode'],
    ];
    return modal({
      title: 'Shortcuts & help',
      width: 620,
      body: `
        <table class="table keys">${keys.map(([k, d]) => `<tr><td><kbd>${esc(k)}</kbd></td><td>${esc(d)}</td></tr>`).join('')}</table>
        <h4>How it works</h4>
        <ul class="help-list">
          <li><b>Opening files</b>: NWD / NWC are uploaded (in parts, any size) to your Autodesk Platform Services storage and converted once to a streamable format. Afterwards the model opens in seconds and streams progressively, so even very heavy NWDs stay smooth.</li>
          <li><b>NWF</b>: an NWF only contains links. The app reads the linked file names and re-creates the federation from the NWC / NWD files.</li>
          <li><b>Federation</b>: all models of a project are loaded into one scene in shared coordinates (metres). Use <i>Units &amp; Transform</i> on a model to shift it.</li>
          <li><b>Team review</b>: viewpoints, comments, tags, redlines and sets are saved on this server; share the project link and everyone sees the same data (refreshes automatically).</li>
          <li><b>Exchange</b>: BCF 2.1 for any BIM tool, Navisworks viewpoints XML (import in Navisworks via Saved Viewpoints &gt; Import), HTML/PDF reports, CSV.</li>
          <li><b>Not possible</b>: writing NWD / NWF files - only Autodesk Navisworks can create them.</li>
        </ul>`,
    });
  }
}

const app = new App();
window.naviseagles = app; // handy for debugging from the console
app.start();
