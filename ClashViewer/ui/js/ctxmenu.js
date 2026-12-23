// Right-click menus: the program's own (viewpoints, the selection tree), in place of the browser's, which offers
// nothing useful here (Back, Reload, Print...). The browser's menu stays only where text can be typed or is
// selected, for Copy and Paste.

let open = null;

/**
 * Show a menu at the mouse. items: [{ label, hint, run(), disabled, danger }] or '-' for a line between groups.
 */
export function showMenu(e, items, title = '') {
  e.preventDefault();
  e.stopPropagation();
  closeMenu();
  const el = document.createElement('div');
  el.className = 'ctx-menu';
  el.setAttribute('role', 'menu');
  if (title) {
    const h = document.createElement('div');
    h.className = 'ctx-title';
    h.textContent = title;
    el.append(h);
  }
  for (const it of items) {
    if (it === '-') { el.append(Object.assign(document.createElement('hr'), {})); continue; }
    if (!it) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.className = it.danger ? 'danger' : '';
    b.disabled = !!it.disabled;
    b.innerHTML = '<span></span><small></small>';
    b.firstChild.textContent = it.label;
    b.lastChild.textContent = it.hint || '';
    b.onclick = () => { closeMenu(); it.run(); };
    el.append(b);
  }
  document.body.append(el);
  // keep it on screen
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(e.clientX, window.innerWidth - r.width - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(e.clientY, window.innerHeight - r.height - 4))}px`;
  open = el;
  el.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  el.addEventListener('keydown', (k) => {
    const bs = [...el.querySelectorAll('button:not(:disabled)')];
    const i = bs.indexOf(document.activeElement);
    if (k.key === 'ArrowDown') { k.preventDefault(); bs[(i + 1) % bs.length]?.focus(); } else if (k.key === 'ArrowUp') { k.preventDefault(); bs[(i - 1 + bs.length) % bs.length]?.focus(); } else if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); closeMenu(); }
  });
}

export function closeMenu() {
  open?.remove();
  open = null;
}

/** No browser menu outside text boxes and selected text; a click elsewhere or a scroll closes the program's menu. */
export function bindContextMenus() {
  document.addEventListener('contextmenu', (e) => {
    const t = e.target;
    if (t.closest?.('input, textarea, [contenteditable="true"], .ctx-allow')) return;
    if (String(window.getSelection?.() || '').trim()) return;
    e.preventDefault();
    if (!t.closest?.('.ctx-menu')) closeMenu();
  });
  document.addEventListener('pointerdown', (e) => { if (open && !open.contains(e.target)) closeMenu(); }, true);
  window.addEventListener('blur', closeMenu);
  window.addEventListener('resize', closeMenu);
  document.addEventListener('wheel', (e) => { if (open && !open.contains(e.target)) closeMenu(); }, { passive: true, capture: true });
}
