// Fake C5MK receiver for GUI development without hardware.
// Replaces navigator.serial with a simulated port that speaks the C5MK frame
// protocol (A5 5A | type | len16 | payload | crc16-x25) and flies simulated
// quads past the gate on whatever channels the page asks for ("pilots ...").
(() => {
  function crc16x25(b, start, end) {
    let c = 0xFFFF;
    for (let i = start; i < end; i++) {
      c ^= b[i];
      for (let k = 0; k < 8; k++) c = (c & 1) ? (c >>> 1) ^ 0x8408 : c >>> 1;
    }
    return (~c) & 0xFFFF;
  }
  function frame(type, payload) {
    const b = new Uint8Array(7 + payload.length);
    b[0] = 0xA5; b[1] = 0x5A; b[2] = type.charCodeAt(0);
    b[3] = payload.length & 0xFF; b[4] = payload.length >> 8;
    b.set(payload, 5);
    const c = crc16x25(b, 2, 5 + payload.length);
    b[5 + payload.length] = c & 0xFF; b[6 + payload.length] = c >> 8;
    return b;
  }

  const t0 = performance.now();
  let channels = [];
  const quads = new Map();            // mhz -> { next, lap }
  let seq = 0, simUs = 0;

  function quadFor(mhz, k) {
    if (!quads.has(mhz)) quads.set(mhz, { lap: 6 + k * 0.8 + Math.random() * 1.5, next: 2 + k * 1.3, base: 18 + k });
    return quads.get(mhz);
  }

  function level(mhz, k, s) {
    const q = quadFor(mhz, k);
    if (s > q.next + 0.6) q.next += q.lap * (0.92 + Math.random() * 0.16);
    const d = s - q.next;
    return q.base + 28 * Math.exp(-(d * d) / (2 * 0.08 * 0.08)) + (Math.random() - 0.5) * 1.6;
  }

  function record() {
    const pilots = channels.filter(m => m > 0).slice(0, 8);
    const per = 20;                     // 1 ms steps, 20 ms per frame
    const n = pilots.length * per;
    const p = new Uint8Array(12 + 14 * n);
    const dv = new DataView(p.buffer);
    dv.setUint16(0, seq++ & 0xFFFF, true); dv.setUint8(2, n); dv.setUint32(4, 0, true); dv.setUint32(8, 1000, true);
    let o = 12;
    for (let s = 0; s < per; s++) {
      simUs += 1000;
      pilots.forEach((mhz, k) => {
        const db = level(mhz, k, simUs / 1e6);
        dv.setUint32(o, simUs >>> 0, true);
        dv.setInt16(o + 4, Math.round(db * 100), true);
        dv.setInt16(o + 6, Math.round(db * 100), true);
        dv.setUint16(o + 8, mhz, true);
        dv.setUint8(o + 10, 60); dv.setUint8(o + 11, 0); dv.setUint8(o + 12, 0);
        o += 14;
      });
    }
    return frame("R", p);
  }

  class FakePort {
    constructor() {
      let ctrl;
      this.readable = new ReadableStream({ start: c => { ctrl = c; } });
      this._push = b => { try { ctrl.enqueue(b); } catch (e) {} };
      this.writable = new WritableStream({
        write: chunk => {
          const line = new TextDecoder().decode(chunk).trim();
          if (line.startsWith("pilots ")) channels = line.slice(7).split(",").map(Number);
          if (line === "status") this._push(frame("T", new TextEncoder().encode("C5MK firmware 1.3.0 (simulated)\n")));
        },
      });
    }
    getInfo() { return { usbVendorId: 0x303A, usbProductId: 0x1001 }; }
    async open() {
      // By real time, not by tick: a browser slows the timers of a covered window
      // down to one a second, and the quads must keep flying (a real C5 does).
      let last = performance.now();
      this._timer = setInterval(() => {
        const due = Math.floor((performance.now() - last) / 20);
        last += due * 20;
        if (channels.length) for (let k = Math.min(due, 3000); k > 0; k--) this._push(record());
      }, 20);
    }
    async setSignals() {}
    async close() { clearInterval(this._timer); }
  }

  const port = new FakePort();
  const fake = {
    requestPort: async () => port,
    getPorts: async () => (window.__simAutoConnect ? [port] : []),
    addEventListener() {},
  };
  Object.defineProperty(navigator, "serial", { value: fake, configurable: true });
})();
