// A small QR code generator (byte mode, error correction M, versions 1-6: up to
// 106 bytes), enough for the live view's address and the Wi-Fi login. No
// dependencies: the timer has to work offline.

// per version: data codewords, error correction codewords per block, blocks
const VERSIONS = [[16, 10, 1], [28, 16, 1], [44, 26, 1], [64, 18, 2], [86, 24, 2], [108, 16, 4]];

// GF(256), polynomial 0x11D
const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11D; }
const mul = (a, b) => a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0;

function reedSolomon(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = [...gen, 0];
    for (let k = 0; k < gen.length; k++) next[k + 1] ^= mul(gen[k], EXP[i]);
    gen = next;
  }
  const rem = new Array(n).fill(0);
  for (const d of data) {
    const f = d ^ rem.shift();
    rem.push(0);
    for (let k = 0; k < n; k++) rem[k] ^= mul(gen[k + 1], f);
  }
  return rem;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0, r => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => (r * c) % 2 + (r * c) % 3 === 0,
  (r, c) => ((r * c) % 2 + (r * c) % 3) % 2 === 0, (r, c) => ((r + c) % 2 + (r * c) % 3) % 2 === 0,
];

// penalty of a finished matrix: the mask with the lowest one scans best
function penalty(m) {
  const n = m.length;
  let score = 0, dark = 0;
  for (const line of [...m, ...m.map((_, c) => m.map(row => row[c]))]) {
    let run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && line[i] === line[i - 1]) run++;
      else { if (run >= 5) score += run - 2; run = 1; }
    }
    const s = line.map(v => v ? "1" : "0").join("");
    for (let i = s.indexOf("1011101"); i >= 0; i = s.indexOf("1011101", i + 1)) {
      if (s.slice(Math.max(0, i - 4), i) === "0000" || s.slice(i + 7, i + 11) === "0000") score += 40;
    }
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (m[r][c]) dark++;
    if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) score += 3;
  }
  return score + Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
}

// The modules of a text, as rows of 0/1 (without the quiet zone), or null if too long.
export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const v = VERSIONS.findIndex(([data]) => bytes.length <= data - 2);
  if (v < 0) return null;
  const [dataLen, eccLen, blocks] = VERSIONS[v];

  const bits = [];
  const put = (value, len) => { for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(4, 4); put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, dataLen * 8 - bits.length));
  put(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xEC; bits.length < dataLen * 8; pad ^= 0xEC ^ 0x11) put(pad, 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));

  const size = dataLen / blocks;
  const parts = Array.from({ length: blocks }, (_, i) => data.slice(i * size, (i + 1) * size));
  const eccs = parts.map(p => reedSolomon(p, eccLen));
  const words = [];
  for (let i = 0; i < size; i++) for (const p of parts) words.push(p[i]);
  for (let i = 0; i < eccLen; i++) for (const e of eccs) words.push(e[i]);

  const n = 21 + 4 * v;
  const grid = () => Array.from({ length: n }, () => new Array(n).fill(0));
  const base = grid(), fixed = grid();
  const set = (r, c, val) => { if (r >= 0 && c >= 0 && r < n && c < n) { base[r][c] = val ? 1 : 0; fixed[r][c] = 1; } };
  // finder patterns with their separators
  for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const d = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      set(r0 + r, c0 + c, d !== 2 && d !== 4);
    }
  }
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  if (v > 0) {   // one alignment pattern up to version 6
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(n - 7 + r, n - 7 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  }
  // format information: reserved now, written per mask
  const format = (m, mask) => {
    let d = mask, rem = d;   // error correction M is 00
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const f = ((d << 10) | rem) ^ 0x5412;
    const bit = i => (f >>> i) & 1;
    const put2 = (r, c, val) => { m[r][c] = val; fixed[r][c] = 1; };
    for (let i = 0; i <= 5; i++) put2(i, 8, bit(i));
    put2(7, 8, bit(6)); put2(8, 8, bit(7)); put2(8, 7, bit(8));
    for (let i = 9; i < 15; i++) put2(8, 14 - i, bit(i));
    for (let i = 0; i < 8; i++) put2(8, n - 1 - i, bit(i));
    for (let i = 8; i < 15; i++) put2(n - 15 + i, 8, bit(i));
    put2(n - 8, 8, 1);
  };
  format(base, 0);

  // data, in two-module columns from the right, up and down
  const spots = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let i = 0; i < n; i++) {
      const r = up ? n - 1 - i : i;
      for (const c of [right, right - 1]) if (!fixed[r][c]) spots.push([r, c]);
    }
  }

  let best = null, bestScore = Infinity;
  MASKS.forEach((mask, k) => {
    const m = base.map(row => [...row]);
    spots.forEach(([r, c], i) => {
      const bit = i < words.length * 8 ? (words[i >> 3] >>> (7 - (i & 7))) & 1 : 0;
      m[r][c] = bit ^ (mask(r, c) ? 1 : 0);
    });
    format(m, k);
    const s = penalty(m);
    if (s < bestScore) { best = m; bestScore = s; }
  });
  return best;
}

// As an SVG (black on white, with the quiet zone), or "" if the text is too long.
export function qrSvg(text) {
  const m = qrMatrix(text);
  if (!m) return "";
  const n = m.length + 8;
  let d = "";
  m.forEach((row, r) => row.forEach((v, c) => { if (v) d += `M${c + 4} ${r + 4}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
