// Tiny global state + event bus shared by the UI modules.
const bus = new EventTarget();

export const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));
export const on = (type, fn) => {
  const h = (e) => fn(e.detail);
  bus.addEventListener(type, h);
  return () => bus.removeEventListener(type, h);
};

const PREFS_KEY = 'naviseagles.prefs';
const defaults = {
  user: '',
  units: 'mm',
  precision: 1,
  ghosting: false,
  edges: true,
  smoothNavigation: true,
  ambientShadows: false,
  lightPreset: null,
  background: '#3b4252',
  background2: '#9aa5b8',
  showTags: true,
  leftTab: 'tree',
  leftOpen: true,
  rightOpen: true,
  redlineColor: '#e5262b',
  redlineWidth: 1,
};

let saved = {};
try { saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); } catch { /* ignore */ }

export const prefs = { ...defaults, ...saved };

export function setPref(key, value) {
  prefs[key] = value;
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  emit('prefs', { key, value });
}

export const state = {
  config: null,
  project: null, // full project document
  activeViewpointId: null,
  mode: null, // null | 'redline' | 'tag'
};
