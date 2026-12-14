// Drawing store with undo/redo. Drawings are plain JSON ({id, type, points:[{t,p}], style, locked, hidden, tfs}).
const clone = (x) => JSON.parse(JSON.stringify(x));

// Debounced saver that remembers which session a pending save belongs to, so a save that fires after the
// trader switched sessions still lands in the session the edit was made in. flush() saves now (switch, unload).
export function makeSaver(put, delay = 500) {
  let pending = null, timer = null;
  const flush = () => {
    clearTimeout(timer); timer = null;
    if (!pending) return;
    const { sid, json } = pending;
    pending = null;
    put(sid, json);
  };
  const schedule = (sid, json) => {
    if (!sid) return;
    if (pending && pending.sid !== sid) flush();
    pending = { sid, json };
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  };
  return { schedule, flush };
}

export class DrawingStore {
  constructor(items = []) {
    this.items = clone(items);
    this.past = [];
    this.future = [];
    this.onChange = null;
    this.depth = 100;
  }

  _snap() {
    this.past.push(JSON.stringify(this.items));
    if (this.past.length > this.depth) this.past.shift();
    this.future = [];
  }
  _changed() { if (this.onChange) this.onChange(this.toJSON()); }

  load(items) { this.items = clone(items || []); this.past = []; this.future = []; }
  get(id) { return this.items.find((d) => d.id === id); }
  all() { return this.items; }
  toJSON() { return clone(this.items); }

  add(d) { this._snap(); const c = clone(d); this.items.push(c); this._changed(); return c; }

  // live=true: no undo snapshot (used while dragging; call commit() once at drag start)
  update(id, patch, live = false) {
    const d = this.get(id);
    if (!d) return null;
    if (!live) this._snap();
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'style') d.style = { ...d.style, ...v };
      else d[k] = clone(v);
    }
    this._changed();
    return d;
  }
  commit() { this._snap(); }

  remove(id) {
    if (!this.get(id)) return;
    this._snap();
    this.items = this.items.filter((d) => d.id !== id);
    this._changed();
  }
  clear() { this._snap(); this.items = []; this._changed(); }

  clone(id, dt = 0, dp = 0, newId) {
    const d = this.get(id);
    if (!d) return null;
    const c = clone(d);
    c.id = newId || `${d.id}c${Math.random().toString(36).slice(2, 7)}`;
    c.points = c.points.map((q) => ({ t: q.t + dt, p: q.p + dp }));
    return this.add(c);
  }

  undo() {
    if (!this.past.length) return false;
    this.future.push(JSON.stringify(this.items));
    this.items = JSON.parse(this.past.pop());
    this._changed();
    return true;
  }
  redo() {
    if (!this.future.length) return false;
    this.past.push(JSON.stringify(this.items));
    this.items = JSON.parse(this.future.pop());
    this._changed();
    return true;
  }

  visible(tf) { return this.items.filter((d) => !d.hidden && (!d.tfs || d.tfs.includes(tf))); }
}
