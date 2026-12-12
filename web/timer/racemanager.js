// Adapter: FPVOOE Race Manager timing interface, protocol version 1
// ("Externe Zeitmessung anbinden – Leitfaden für Adapter-Entwickler", 2026-12-06).
//
//   GET  /meta                          handshake: provider, serverTime
//   GET  /assignments/next              the heat to fly (200) or nothing (204);
//                                       polled every few seconds, no query string
//   POST /assignments/{id}/evidence     the measured heat (a candidate; the race
//                                       director confirms it in the app)
//   GET  /assignments/{id}              receipt: candidate, accepted, rejected …
//
// No DOM in here. The page listens for events:
//   "status"     { state: off|connecting|ready|offline|error, key, vars }
//   "assignment" the assignment (or null when there is none)
//   "outbox"     the list of queued / sent evidence

export const PROTOCOL_VERSION = 1;
// Jakob's staging system. Production gets its own address later (setup → server address).
export const DEFAULT_BASE = "https://test-racemanager.fpvooe.com/api/timing/v1";
const OLD_DEFAULTS = ["https://racemanager.fpvooe.com/api/timing/v1"];
// People paste the address from the browser (e.g. …/races/my-race): the API sits on the
// same server under /api/timing/v1, whatever page was open.
export function normalizeBase(text) {
  const s = String(text || "").trim();
  if (!s) return DEFAULT_BASE;
  if (/^sim:/.test(s)) return s;
  let u;
  try { u = new URL(/^[a-z]+:\/\//i.test(s) ? s : "https://" + s); } catch (e) { return s; }
  const i = u.pathname.indexOf("/api/timing/v1");
  return u.origin + (i >= 0 ? u.pathname.slice(0, i) : "") + "/api/timing/v1";
}
const STORE = "c5mk.rm";
const OUTBOX = "c5mk.rm.outbox";
const POLL_MS = 3000;            // guide §4.3: every 2–5 s
const REFRESH_MS = 3000;         // receipt of a sent result, while it waits for the director
const KEEP_REFRESHING_MS = 3 * 3600e3;   // assignments live 2 h; stop asking after that

const sleep = ms => new Promise(r => setTimeout(r, ms));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => ((Math.random() * 16) | (c === "x" ? 0 : 8)).toString(16)));

class ApiError extends Error {
  constructor(status, code, body) { super(code || `HTTP ${status}`); this.status = status; this.code = code; this.body = body; }
}

export class RaceManager extends EventTarget {
  constructor() {
    super();
    const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; } })();
    this.cfg = Object.assign({ enabled: false, base: DEFAULT_BASE, token: "" }, saved);
    if (OLD_DEFAULTS.includes(this.cfg.base)) this.cfg.base = DEFAULT_BASE;
    this.cfg.base = normalizeBase(this.cfg.base);
    this.outbox = (() => { try { return JSON.parse(localStorage.getItem(OUTBOX)) || []; } catch (e) { return []; } })();
    // Results queued by the old adapter (spec of 2026-12-04) can't be sent any more.
    for (const x of this.outbox) {
      x.sending = false;
      if (x.state === "queued" && typeof x.bodyText !== "string") { x.state = "failed"; x.error = "rm.oldFormat"; }
    }
    this.assignment = null;
    this.meta = null;
    this.serverSkewMs = 0;      // serverTime − local clock (guide §2.3)
    this.state = "off";
    this.paused = false;        // no polling while a heat is being flown
    this._loop = 0;             // bumps to stop an old loop
    this._pollMs = POLL_MS;
  }

  saveCfg() { try { localStorage.setItem(STORE, JSON.stringify(this.cfg)); } catch (e) {} }
  saveOutbox() {
    try { localStorage.setItem(OUTBOX, JSON.stringify(this.outbox.slice(-30))); } catch (e) {}
    this.dispatchEvent(new CustomEvent("outbox", { detail: this.outbox }));
  }
  status(state, key, vars) {
    this.state = state;
    this.statusInfo = { state, key, vars };
    this.dispatchEvent(new CustomEvent("status", { detail: this.statusInfo }));
  }
  setAssignment(a) {
    this.assignment = a;
    this.dispatchEvent(new CustomEvent("assignment", { detail: a }));
  }

  // bodyText: the exact bytes to send (a retry must send the very same string).
  async request(method, path, { bodyText, headers = {}, signal } = {}) {
    const res = await fetch(this.cfg.base.replace(/\/+$/, "") + path, {
      method, signal, cache: "no-store",
      headers: { Authorization: `Bearer ${this.cfg.token}`,
                 ...(bodyText !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      body: bodyText,
    });
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = { raw: text }; }
    if (!res.ok) {
      const err = new ApiError(res.status, data?.code, data);
      err.retryAfter = Number(res.headers.get("Retry-After")) || 0;
      throw err;
    }
    return { status: res.status, data };
  }

  // ---- connection -------------------------------------------------------------------
  start() {
    this.stop();
    if (!this.cfg.enabled) return;
    if (!this.cfg.token.trim()) { this.status("error", "rm.noToken"); return; }
    // The token travels in every request: never over plain http.
    if (!/^https:\/\/[^/\s]+/i.test(this.cfg.base) && this.cfg.base !== window.__rmSimBase) { this.status("error", "rm.needHttps"); return; }
    const loop = ++this._loop;
    this.run(loop);
  }

  stop() {
    this._loop++;
    this.abort?.abort();
    this.setAssignment(null);
    this.meta = null;
    this.status("off");
  }

  readyStatus() { this.status("ready", "rm.ready", { name: this.meta?.provider?.name || "Race Manager" }); }

  async run(loop) {
    this.status("connecting");
    let backoff = 2000;
    while (loop === this._loop) {
      try {
        if (!this.meta) {
          const { data } = await this.request("GET", "/meta");
          if (!data?.supportedProtocolVersions?.includes(PROTOCOL_VERSION)) {
            this.status("error", "rm.version", { v: (data?.supportedProtocolVersions || []).join(", ") || "?" });
            return;
          }
          this.meta = data;
          if (data.serverTime) this.serverSkewMs = Date.parse(data.serverTime) - Date.now();
          // The provider's own setting is only a hint (default 100 ms); stay within 2–5 s.
          this._pollMs = Math.min(5000, Math.max(2000, data.provider?.capabilities?.minPollIntervalMs ?? POLL_MS, POLL_MS));
          this.readyStatus();
        }
        if (this.paused) { await sleep(1000); continue; }

        this.abort = new AbortController();
        const r = await this.request("GET", "/assignments/next", { signal: this.abort.signal });
        if (loop !== this._loop) return;
        if (r.status === 204 || !r.data) {
          if (this.assignment) this.setAssignment(null);
        } else if (r.data.assignmentId !== this.assignment?.assignmentId || r.data.runId !== this.assignment?.runId) {
          // A new run: next heat, "re-fly" or a changed lineup (guide §4.3).
          this.setAssignment(r.data);
        }
        if (this.state !== "ready") this.readyStatus();
        backoff = 2000;
        await this.housekeeping();
        await sleep(this._pollMs);
      } catch (e) {
        if (loop !== this._loop) return;
        if (e.name === "AbortError") continue;
        if (e.status === 401) { this.status("error", "rm.badToken"); return; }
        if (e.status === 403) {
          this.status("error", e.code === "TIMING_MODE_DISABLED" ? "rm.modeOff" : "rm.origin", { origin: location.origin });
          return;
        }
        if (e.status === 422) { this.status("error", "rm.version", { v: (e.body?.supportedProtocolVersions || []).join(", ") || "?" }); return; }
        if (e.status === 400) { this.status("error", "rm.protocol", { code: e.code || "400" }); return; }
        if (e.status === 429) { await sleep(Math.max(1, e.retryAfter || 60) * 1000); continue; }
        // Network gone, server trouble – or, in the browser, a 401/403/429 without
        // CORS headers, which looks just like a network error (guide §3.6).
        this.status("offline", "rm.offline");
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 30000);
      }
    }
  }

  pause(on) {
    this.paused = on;
    if (on) this.abort?.abort();
  }

  // Send what is due, ask for receipts of what waits for the director.
  async housekeeping() {
    const now = Date.now();
    for (const item of this.outbox) {
      if (item.state === "queued" && !item.sending && now >= (item.nextTry || 0)) await this.send(item);
    }
    for (const item of this.outbox) {
      if (item.state !== "candidate" || now - item.createdAt > KEEP_REFRESHING_MS) continue;
      if (now - (item.refreshedAt || 0) >= REFRESH_MS) await this.refresh(item);
    }
  }

  // ---- evidence ------------------------------------------------------------------------
  // Queue a measured heat and send it. The body is serialised once and stored with
  // its idempotency key: a retry sends the very same bytes (guide §4.8).
  report(assignment, { measuredAt, rows }) {
    const bodyText = JSON.stringify({
      protocolVersion: PROTOCOL_VERSION,
      assignmentId: assignment.assignmentId,
      lineupHash: assignment.lineupHash,
      ...(measuredAt ? { measuredAt } : {}),
      rows,
    });
    const item = {
      id: uuid(), idempotencyKey: `fpvgate-${uuid()}`, assignmentId: assignment.assignmentId, runId: assignment.runId,
      heat: { heatNumber: assignment.heat?.heatNumber, roundName: assignment.heat?.roundName, raceName: assignment.race?.name },
      bodyText, state: "queued", tries: 0, createdAt: Date.now(),
    };
    this.outbox.push(item);
    this.saveOutbox();
    this.send(item);
    return item;
  }

  retryLater(item, ms, error = "rm.later") {
    item.state = "queued";
    item.error = error;
    item.nextTry = Date.now() + ms;
  }

  async send(item) {
    if (item.sending) return;
    item.sending = true;
    item.tries = (item.tries || 0) + 1;
    try {
      const r = await this.request("POST", `/assignments/${encodeURIComponent(item.assignmentId)}/evidence`,
        { bodyText: item.bodyText, headers: { "Idempotency-Key": item.idempotencyKey } });
      item.state = r.data?.state || "candidate";
      item.evidenceId = r.data?.evidenceId || null;
      item.needsDecision = r.data?.candidate?.needsDecision ?? null;
      item.reasons = r.data?.candidate?.reasons || [];
      item.error = null;
      item.refreshedAt = Date.now();
    } catch (e) {
      const c = e.code;
      if (e.status === 401) { this.retryLater(item, 30000, "rm.badToken"); this.status("error", "rm.badToken"); }
      else if (e.status === 403) this.retryLater(item, 30000, c === "TIMING_MODE_DISABLED" ? "rm.modeOff" : "rm.origin");
      else if (e.status === 429) this.retryLater(item, Math.max(1, e.retryAfter || 60) * 1000);
      else if (c === "EVIDENCE_ALREADY_EXISTS") { item.state = "candidate"; item.error = null; }   // already there
      else if (c === "ASSIGNMENT_SUPERSEDED") { item.state = "superseded"; item.error = null; }
      else if (e.status === 410) { item.state = "expired"; item.error = null; }
      else if (c === "LINEUP_MISMATCH") { item.state = "failed"; item.error = "rm.lineupChanged"; }
      else if (c === "IDEMPOTENCY_MISMATCH") { item.state = "failed"; item.error = "rm.idempotency"; }
      else if (e.status >= 400 && e.status < 500) {
        // Rule broken – nothing was stored. A person has to look (guide §6.3).
        item.state = "failed"; item.error = "rm.rejected";
        item.detail = [c || `HTTP ${e.status}`, ...(e.body?.fields || []).map(f => `${f.field}:${f.code}`)].join(" ");
      }
      else this.retryLater(item, Math.min(60000, 5000 * 2 ** Math.min(4, item.tries - 1)));   // offline / 5xx
    } finally {
      item.sending = false;
      this.saveOutbox();
    }
  }

  // The receipt shows the evidence that counts for this assignment (guide §4.7).
  async refresh(item) {
    item.refreshedAt = Date.now();
    try {
      const { data } = await this.request("GET", `/assignments/${encodeURIComponent(item.assignmentId)}`);
      const review = data?.review;
      if (review && (!item.evidenceId || review.evidenceId === item.evidenceId)) {
        item.evidenceId = review.evidenceId;
        item.review = review;
        item.needsDecision = review.needsDecision;
        item.reasons = review.reasons || [];
        item.state = review.state;
      } else if (data?.state === "superseded" || data?.state === "expired") {
        item.state = data.state;
      }
    } catch (e) {
      if (e.status === 410) item.state = "expired";   // expired, or the director typed the result in by hand
      else return;                                    // try again next round
    }
    this.saveOutbox();
  }
}

// ---- building the evidence from a finished heat ------------------------------------
// session: laps.js Session; passTimes[i]: C5 times of every counted crossing
// (in a race the first one after GO is the holeshot); slot i of the timer is
// slot assignment.slots[i].slot. Fields we don't have are left out – never null
// or 0 (guide §4.5).
// status[i]: "dnf" | "dns" set by the race director on the results. Reported as
// an observation with every pilot's position (DNF/DNS at the back) as a
// proposal: the director confirms it in the app (guide §4.6 – any status
// leaves the ranks open on the server).
export function buildEvidence({ assignment, session, passTimes, order, endedAt, status = [] }) {
  const lapsPerHeat = assignment.heat?.format?.lapsPerHeat ?? 3;
  const place = new Map(order.map((i, k) => [i, k + 1]));
  const ms = s => Math.round(s * 1000);
  const rows = assignment.slots.map((slot, i) => {
    const s = session.pilots[i], crossings = passTimes[i] || [], st = status[i];
    const row = { slot: slot.slot };
    const anyStatus = status.some(Boolean);
    if (st === "dns") {
      // not started: no times at all (a holeshot with dns is a contradiction, guide §4.6)
      return { slot: slot.slot, declaredStatus: "dns", declaredPosition: place.get(i) };
    }
    if (st === "dnf") row.declaredStatus = "dnf";
    else if (s.finished) row.declaredStatus = "finished";   // anything else is the race director's call
    if (crossings.length || anyStatus) row.declaredPosition = place.get(i);
    // Laps never include the holeshot; total = holeshot + Σ laps, from the same
    // rounded numbers, so the server sees no TOTAL_MISMATCH.
    row.lapTimesMs = s.laps.slice(0, lapsPerHeat + 1).map(ms).filter(x => x > 0 && x <= 600000);
    const hs = crossings.length && session.goT !== null ? ms(crossings[0] - session.goT) : 0;
    if (hs > 0 && hs <= 1799970) row.holeshotMs = hs;
    if (s.finished && st !== "dnf" && row.holeshotMs && row.lapTimesMs.length === lapsPerHeat) {
      row.totalTimeMs = row.holeshotMs + row.lapTimesMs.reduce((a, b) => a + b, 0);
    }
    return row;
  });
  return { measuredAt: new Date(endedAt || Date.now()).toISOString(), rows };
}
