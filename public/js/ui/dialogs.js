import { esc, el, ic } from '../util.js';

/**
 * Generic modal. `body` is an HTML string or element. Buttons resolve the
 * promise with their `value`; `validate(value, root)` can veto closing.
 */
export function modal({ title, body = '', buttons = [{ label: 'Close', value: null }], width = 480, onOpen, validate, className = '' }) {
  return new Promise((resolve) => {
    const root = el(`
      <div class="modal-backdrop">
        <div class="modal ${className}" role="dialog" aria-modal="true" style="width:min(${width}px, 94vw)">
          <header><h3>${esc(title)}</h3><button class="icon-btn" data-close title="Close">${ic('x')}</button></header>
          <div class="modal-body"></div>
          <footer>${buttons.map((b, i) => `<button class="btn ${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</footer>
        </div>
      </div>`);
    const bodyEl = root.querySelector('.modal-body');
    if (typeof body === 'string') bodyEl.innerHTML = body; else bodyEl.appendChild(body);
    document.getElementById('modalRoot').appendChild(root);

    const close = (value) => {
      root.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(value);
    };
    const press = async (i) => {
      const b = buttons[i];
      const value = typeof b.value === 'function' ? await b.value(root) : b.value;
      if (b.primary && validate) {
        const ok = await validate(value, root);
        if (!ok) return;
      }
      close(value);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(null); }
      if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && !e.target.closest('[data-no-enter]')) {
        const idx = buttons.findIndex((b) => b.primary);
        if (idx >= 0) { e.preventDefault(); press(idx); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    root.querySelector('[data-close]').onclick = () => close(null);
    root.addEventListener('mousedown', (e) => { if (e.target === root) root.dataset.down = '1'; });
    root.addEventListener('mouseup', (e) => { if (e.target === root && root.dataset.down) close(null); delete root.dataset.down; });
    root.querySelectorAll('footer [data-i]').forEach((b) => { b.onclick = () => press(Number(b.dataset.i)); });
    onOpen?.(root, close);
    const first = root.querySelector('input:not([type=hidden]):not([type=checkbox]), textarea, select');
    if (first) setTimeout(() => { first.focus(); first.select?.(); }, 30);
  });
}

export async function promptText(title, { label = '', value = '', placeholder = '', multiline = false, okLabel = 'OK' } = {}) {
  const field = multiline
    ? `<textarea class="input" rows="4" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`
    : `<input class="input" value="${esc(value)}" placeholder="${esc(placeholder)}">`;
  const res = await modal({
    title,
    body: `<label class="field">${label ? `<span>${esc(label)}</span>` : ''}${field}</label>`,
    buttons: [{ label: 'Cancel', value: null }, { label: okLabel, primary: true, value: (r) => r.querySelector('.input').value.trim() }],
    validate: (v) => Boolean(v),
  });
  return res || null;
}

export async function confirmBox(title, message, { okLabel = 'OK', danger = false } = {}) {
  const res = await modal({
    title,
    body: `<p>${message}</p>`,
    buttons: [{ label: 'Cancel', value: false }, { label: okLabel, value: true, primary: true, danger }],
  });
  return res === true;
}

export function toast(message, type = 'info', ms = 3500) {
  const box = document.getElementById('toasts');
  const icon = { info: 'info', success: 'check', error: 'triangle-alert', warn: 'triangle-alert' }[type] || 'info';
  const t = el(`<div class="toast ${type}">${ic(icon)}<span>${esc(message)}</span></div>`);
  box.appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
  return t;
}

/** Persistent progress toast. Returns { update(text, fraction), done(text), fail(text) } */
export function progressToast(text) {
  const box = document.getElementById('toasts');
  const t = el(`<div class="toast info progress">${ic('loader-circle', 'spin')}<div class="pt"><span>${esc(text)}</span><div class="bar"><i></i></div></div></div>`);
  box.appendChild(t);
  const span = t.querySelector('span');
  const bar = t.querySelector('.bar i');
  const remove = (ms) => setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
  return {
    update(msg, frac) {
      if (msg) span.textContent = msg;
      if (frac != null) bar.style.width = `${Math.round(frac * 100)}%`;
    },
    done(msg) {
      t.className = 'toast success';
      t.innerHTML = `${ic('check')}<span>${esc(msg || text)}</span>`;
      remove(2500);
    },
    fail(msg) {
      t.className = 'toast error';
      t.innerHTML = `${ic('triangle-alert')}<span>${esc(msg)}</span>`;
      remove(8000);
    },
  };
}
