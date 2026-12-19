// RSSI log of a whole heat, per pilot, and the graph on the results that shows
// it with the passes as vertical markers. The race director drags a marker to
// where the quad really crossed (the peak); the laps are then worked out again
// from the moved pass. No knowledge of laps here: the page says what each
// marker is (label) and what happens when one moves (onMove).

const STEP_S = 0.04;          // 25 values a second, the highest of each step kept (peaks stay)
const MAX_POINTS = 60000;     // 40 minutes per pilot: a practice session left running

export class HeatLog {
  constructor() { this.t = []; this.v = []; }
  push(t, value) {
    if (!Number.isFinite(t) || !Number.isFinite(value)) return;
    const n = this.t.length;
    if (n && t < this.t[n - 1]) return;                 // the C5 clock went back: ignore
    if (n && t - this.t[n - 1] < STEP_S) { if (value > this.v[n - 1]) this.v[n - 1] = value; return; }
    if (n >= MAX_POINTS) return;
    this.t.push(t);
    this.v.push(value);
  }
  get length() { return this.t.length; }
  // Small enough for localStorage: ms from the first point, tenths of a dB.
  pack() {
    const t0 = this.t[0] ?? 0;
    return { t0, t: this.t.map(x => Math.round((x - t0) * 1000)), v: this.v.map(x => Math.round(Math.max(0, x) * 10)) };
  }
  static unpack(d) {
    const log = new HeatLog();
    if (!d || !Array.isArray(d.t) || !Array.isArray(d.v)) return log;
    log.t = d.t.map(x => d.t0 + x / 1000);
    log.v = d.v.map(x => x / 10);
    return log;
  }
}

// A click selects a pass; the button next to it (or X / Delete) removes it, or
// brings a removed one back (onToggle).
// opts: log (HeatLog), color, goT (or null), passes() → [{ t, kind: counted|nc|off, label, lapAbove }],
// thresholds() → { enterDb, exitDb }, editable() → bool, onMove(index, t), view (kept between renders),
// compact() → bool: a small overview under the pilot's result; a click calls onExpand()
export class HeatLogGraph {
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.o = opts;
    this.view = opts.view || (opts.view = { start: null, end: null, sel: null });
    this.drag = null;
    canvas.tabIndex = 0;
    canvas.addEventListener("pointerdown", e => this.down(e));
    canvas.addEventListener("pointermove", e => this.move(e));
    canvas.addEventListener("pointerup", e => this.up(e));
    canvas.addEventListener("pointercancel", e => this.up(e, true));
    canvas.addEventListener("wheel", e => this.wheel(e), { passive: false });
    canvas.addEventListener("dblclick", () => this.zoomAll());
    canvas.addEventListener("keydown", e => this.key(e));
  }

  // full range: from GO (or the first value) to the last value, a little air either side
  range() {
    const { log, goT } = this.o, ps = this.o.passes();
    let a = log.t[0], b = log.t.at(-1);
    if (goT !== null && goT !== undefined) a = a === undefined ? goT : Math.min(a, goT);
    for (const p of ps) { a = a === undefined ? p.t : Math.min(a, p.t); b = b === undefined ? p.t : Math.max(b, p.t); }
    if (a === undefined) return [0, 1];
    if (b - a < 1) b = a + 1;
    const pad = (b - a) * 0.01;
    return [a - pad, b + pad];
  }
  span() {
    const [a, b] = this.range();
    const v = this.view;
    if (v.start === null || v.end === null) return [a, b];
    return [Math.max(a, v.start), Math.min(b, v.end)];
  }
  setSpan(start, end) {
    const [a, b] = this.range();
    let w = Math.max(1, Math.min(b - a, end - start));
    start = Math.max(a, Math.min(b - w, start));
    this.view.start = start;
    this.view.end = start + w;
    if (Math.abs(this.view.start - a) < 1e-6 && Math.abs(this.view.end - b) < 1e-6) this.view.start = this.view.end = null;
    this.draw();
  }
  zoomAll() { this.view.start = this.view.end = null; this.draw(); }
  zoomTo(t, w = 8) { this.setSpan(t - w / 2, t + w / 2); }

  geom() {
    const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
    const c = this.compact;
    const left = c ? 8 : 30, right = width - (c ? 6 : 8), top = c ? 13 : 16, bottom = height - (c ? 2 : 18);
    const [s, e] = c ? this.range() : this.span();
    return { width, height, left, right, top, bottom, s, e,
      x: t => left + (t - s) / (e - s) * (right - left),
      t: x => s + (x - left) / (right - left) * (e - s) };
  }

  // the ✕ (or ↺) next to the selected pass, or null
  button(g = this.geom()) {
    const k = this.view.sel, p = this.o.passes()[k];
    if (this.compact || !p || !this.o.editable() || p.t < g.s || p.t > g.e) return null;
    const x = g.x(p.t);
    return { k, x: x + 30 > g.right ? x - 16 : x + 16, y: g.top + 14, off: p.kind === "off" };
  }

  onButton(e) {
    const b = this.button(), r = this.canvas.getBoundingClientRect();
    return b && Math.hypot(e.clientX - r.left - b.x, e.clientY - r.top - b.y) <= 13 ? b : null;
  }

  hit(x) {
    const g = this.geom(), ps = this.o.passes();
    let best = -1, d = 8;
    ps.forEach((p, k) => {
      const dx = Math.abs(g.x(p.t) - x);
      if (dx <= d) { d = dx; best = k; }
    });
    return best;
  }

  get compact() { return !!this.o.compact?.(); }

  down(e) {
    if (e.button !== 0) return;
    if (this.compact) { e.preventDefault(); this.o.onExpand?.(); return; }
    const x = e.clientX - this.canvas.getBoundingClientRect().left;
    const b = this.onButton(e);
    if (b) { e.preventDefault(); this.o.onToggle(b.k); return; }
    const k = this.o.editable() ? this.hit(x) : -1;
    this.canvas.setPointerCapture(e.pointerId);
    // a removed pass can be selected (to bring it back), not dragged
    if (k >= 0 && this.o.passes()[k].kind === "off") { this.view.sel = k; this.draw(); e.preventDefault(); return; }
    if (k >= 0) {
      const p = this.o.passes()[k];
      this.drag = { kind: "pass", k, x0: x, t0: p.t, moved: false, pointerId: e.pointerId };
      this.view.sel = k;
    } else {
      const [s, en] = this.span();
      this.drag = { kind: "pan", x0: x, s, e: en, moved: false, pointerId: e.pointerId };
    }
    e.preventDefault();
    this.draw();
  }
  move(e) {
    const x = e.clientX - this.canvas.getBoundingClientRect().left;
    if (this.compact) { this.canvas.style.cursor = "zoom-in"; return; }
    if (!this.drag) {
      const k = this.o.editable() ? this.hit(x) : -1;
      this.canvas.style.cursor = this.onButton(e) ? "pointer" : k >= 0 ? (this.o.passes()[k].kind === "off" ? "pointer" : "ew-resize") : this.view.start !== null ? "grab" : "default";
      return;
    }
    if (this.drag.pointerId !== e.pointerId) return;
    if (Math.abs(x - this.drag.x0) > 3) this.drag.moved = true;
    if (!this.drag.moved) return;
    const g = this.geom();
    if (this.drag.kind === "pass") {
      const [a, b] = this.range();
      this.drag.t = Math.max(a, Math.min(b, this.drag.t0 + (x - this.drag.x0) / (g.right - g.left) * (g.e - g.s)));
      this.draw();
    } else {
      const dt = (x - this.drag.x0) / (g.right - g.left) * (this.drag.e - this.drag.s);
      this.setSpan(this.drag.s - dt, this.drag.e - dt);
    }
  }
  up(e, cancel) {
    const d = this.drag;
    if (!d || d.pointerId !== e.pointerId) return;
    this.drag = null;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (d.kind === "pass") {
      if (d.moved && !cancel && d.t !== undefined) { this.o.onMove(d.k, d.t); return; }
      // a click on a marker: zoom in around it, to place it exactly
      if (!d.moved && this.view.start === null) this.zoomTo(d.t0);
      this.canvas.focus({ preventScroll: true });
    }
    this.draw();
  }
  wheel(e) {
    // pinch (ctrl) or a horizontal swipe on a trackpad: zoom / scroll the time axis.
    // A plain vertical scroll stays with the page.
    if (this.compact || (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaX) <= Math.abs(e.deltaY))) return;
    e.preventDefault();
    const g = this.geom(), x = e.clientX - this.canvas.getBoundingClientRect().left;
    if (e.ctrlKey || e.metaKey) {
      const f = Math.exp(e.deltaY * 0.01), at = g.t(x);
      this.setSpan(at - (at - g.s) * f, at + (g.e - at) * f);
    } else {
      const dt = e.deltaX / (g.right - g.left) * (g.e - g.s);
      this.setSpan(g.s + dt, g.e + dt);
    }
  }
  key(e) {
    if (this.compact) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.o.onExpand?.(); } return; }
    const k = this.view.sel, ps = this.o.passes();
    if (e.key === "Escape" || e.key === "0") { this.zoomAll(); e.preventDefault(); e.stopPropagation(); return; }
    if (k === null || !ps[k] || !this.o.editable()) return;
    if (["x", "X", "Delete", "Backspace"].includes(e.key)) { e.preventDefault(); this.o.onToggle(k); return; }
    if (ps[k].kind === "off") return;
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    this.o.onMove(k, ps[k].t + step * (e.shiftKey ? 0.1 : 0.01));
  }

  draw() {
    const { canvas } = this, { log, color } = this.o;
    const g = this.geom();
    if (!g.width || !g.height) return;
    const ratio = globalThis.devicePixelRatio || 1;
    const pw = Math.round(g.width * ratio), ph = Math.round(g.height * ratio);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, g.width, g.height);
    const th = this.o.thresholds?.() || { enterDb: 10, exitDb: 5 };
    // y: fixed for the whole heat, so zooming doesn't make the peaks jump
    let maxV = 0;
    for (const v of log.v) if (v > maxV) maxV = v;
    const topDb = Math.ceil(Math.max(30, th.enterDb + 5, maxV + 3) / 10) * 10;
    const y = v => g.bottom - Math.max(0, v) / topDb * (g.bottom - g.top);

    ctx.font = '10px "IBM Plex Sans", sans-serif';
    ctx.fillStyle = "#8a919c"; ctx.strokeStyle = "#2a2f37"; ctx.lineWidth = 1;
    const dbStep = topDb > 40 ? 20 : 10, compact = this.compact;
    for (let db = 0; db <= topDb; db += dbStep) {
      if (!compact) ctx.fillText(String(db), 2, y(db) + 3);
      ctx.beginPath(); ctx.moveTo(g.left, y(db)); ctx.lineTo(g.right, y(db)); ctx.stroke();
    }
    // time axis: seconds from GO (or from the start of the log)
    const t0 = this.o.goT ?? log.t[0] ?? g.s, w = g.e - g.s;
    const tick = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60, 120].find(s => w / s <= 12) || 300;
    ctx.textAlign = "center";
    for (let s = Math.ceil((g.s - t0) / tick) * tick; !compact && t0 + s <= g.e; s += tick) {
      const x = g.x(t0 + s);
      ctx.fillText(`${+s.toFixed(1)}s`, x, g.height - 4);
      ctx.strokeStyle = "#1f242b";
      ctx.beginPath(); ctx.moveTo(x, g.top); ctx.lineTo(x, g.bottom); ctx.stroke();
    }

    ctx.save();
    ctx.beginPath(); ctx.rect(g.left, 0, g.right - g.left, g.height); ctx.clip();
    for (const [value, c] of [[th.enterDb, "#d9a33a"], [th.exitDb, "#3dbb7c"]]) {
      ctx.strokeStyle = c; ctx.globalAlpha = .6; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(g.left, y(value)); ctx.lineTo(g.right, y(value)); ctx.stroke();
    }
    ctx.setLineDash([]); ctx.globalAlpha = 1;
    if (this.o.goT !== null && this.o.goT !== undefined) {
      ctx.strokeStyle = "#27c46f"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(g.x(this.o.goT), g.top - 6); ctx.lineTo(g.x(this.o.goT), g.bottom); ctx.stroke();
      ctx.fillStyle = "#27c46f"; ctx.textAlign = "left"; ctx.fillText("GO", g.x(this.o.goT) + 3, g.top - 3);
    }
    // the signal: one line, at most one point per pixel column (highest wins)
    ctx.strokeStyle = color; ctx.lineWidth = 1.25;
    ctx.beginPath();
    let lastX = null, colMax = -1, started = false;
    const flush = () => {
      if (lastX === null) return;
      if (!started) { ctx.moveTo(lastX, y(colMax)); started = true; } else ctx.lineTo(lastX, y(colMax));
    };
    for (let k = 0; k < log.t.length; k++) {
      const t = log.t[k];
      if (t < g.s - 1 || t > g.e + 1) continue;
      const x = Math.round(g.x(t));
      if (x !== lastX) { flush(); lastX = x; colMax = log.v[k]; }
      else if (log.v[k] > colMax) colMax = log.v[k];
    }
    flush();
    ctx.stroke();

    // the passes
    const ps = this.o.passes();
    const drag = this.drag?.kind === "pass" && this.drag.moved ? this.drag : null;
    const placed = ps.map((p, k) => ({ ...p, k, t: drag && drag.k === k ? drag.t : p.t }));
    // lap times between counted markers, at the top
    const counted = placed.filter(p => p.kind === "counted").sort((a, b) => a.t - b.t);
    ctx.textAlign = "center"; ctx.font = '600 10px "IBM Plex Mono", monospace';
    for (let k = 1; k < counted.length; k++) {
      const a = g.x(counted[k - 1].t), b = g.x(counted[k].t);
      if (b - a < 44) continue;
      ctx.fillStyle = "#b4bac4";
      ctx.fillText((counted[k].t - counted[k - 1].t).toFixed(2), (a + b) / 2, g.top - 3);
    }
    for (const p of placed) {
      const x = g.x(p.t), sel = this.view.sel === p.k;
      ctx.setLineDash(p.kind === "counted" ? [] : [3, 3]);
      ctx.strokeStyle = p.kind === "off" ? "rgba(255,77,79,.45)" : p.kind === "nc" ? "#7d8591" : sel ? "#fff" : "#dfe3e8";
      ctx.lineWidth = sel ? 2.5 : p.kind === "counted" ? 1.5 : 1;
      ctx.beginPath(); ctx.moveTo(x, g.top); ctx.lineTo(x, g.bottom); ctx.stroke();
      ctx.setLineDash([]);
      if (p.kind !== "off" && p.label) {
        const label = p.label;
        ctx.font = '700 10px "IBM Plex Sans", sans-serif';
        const tw = ctx.measureText(label).width + (compact ? 6 : 8), bh = compact ? 11 : 14;
        ctx.fillStyle = sel && !compact ? "#fff" : p.kind === "counted" ? color : "#3a3f47";
        ctx.fillRect(x - tw / 2, g.bottom - bh, tw, bh);
        ctx.fillStyle = (sel && !compact) || p.kind === "counted" ? "#0b0d10" : "#c9ced6";
        ctx.fillText(label, x, g.bottom - (compact ? 2 : 3));
      }
      if (drag && drag.k === p.k) {
        ctx.font = '600 11px "IBM Plex Mono", monospace';
        ctx.fillStyle = "#fff";
        ctx.fillText(`${drag.t - drag.t0 >= 0 ? "+" : "−"}${Math.abs(drag.t - drag.t0).toFixed(2)}s`, x, g.top + 12);
      }
    }
    const b = this.button(g);
    if (b && !drag) {
      ctx.fillStyle = b.off ? "#2f6b46" : "#d9363e";
      ctx.beginPath(); ctx.arc(b.x, b.y, 10, 0, 2 * Math.PI); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.font = '700 13px "IBM Plex Sans", sans-serif';
      ctx.fillText(b.off ? "↺" : "✕", b.x, b.y + 4.5);
    }
    ctx.restore();
  }
}
