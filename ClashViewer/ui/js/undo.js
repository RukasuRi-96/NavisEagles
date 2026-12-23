// One list of steps to undo for each screen, in the order they were done: moves of the view, changes to the section
// planes or box, markups, hiding and showing objects, and changes to viewpoints. Ctrl+Z undoes the last of them,
// whatever it was; Ctrl+Y (or Ctrl+Shift+Z) does it again.

const MOST = 150;

export class UndoStack {
  /** flush(): note a change still settling (a move of the view not yet finished) before undoing. */
  constructor({ flush } = {}) {
    this.back = [];
    this.forward = [];
    this.applying = false;
    this.flush = flush || null;
    this.listeners = [];
  }

  /** A step done: { label, undo(), redo() }. Steps made while undoing or redoing one are not kept. */
  push(step) {
    if (this.applying || !step) return;
    step.time = performance.now();
    this.back.push(step);
    if (this.back.length > MOST) this.back.shift();
    this.forward.length = 0;
    this.changed();
  }

  get canUndo() { this.flush?.(); return this.back.length > 0; }
  get canRedo() { return this.forward.length > 0; }

  /** Undo the last step; returns it, or null when there is none. */
  undo() {
    this.flush?.();
    const s = this.back.pop();
    if (!s) return null;
    this.run(() => s.undo());
    this.forward.push(s);
    this.changed();
    return s;
  }

  redo() {
    const s = this.forward.pop();
    if (!s) return null;
    this.run(() => s.redo());
    this.back.push(s);
    this.changed();
    return s;
  }

  run(fn) {
    this.applying = true;
    try { fn(); } finally { this.applying = false; }
  }

  /** Forget every step (another file was opened). */
  clear() {
    this.back.length = 0;
    this.forward.length = 0;
    this.changed();
  }

  /** Forget the steps that touch something gone (test(step) true). */
  drop(test) {
    this.back = this.back.filter((s) => !test(s));
    this.forward = this.forward.filter((s) => !test(s));
    this.changed();
  }

  on(cb) { this.listeners.push(cb); }
  changed() { for (const cb of this.listeners) cb(this); }
}
