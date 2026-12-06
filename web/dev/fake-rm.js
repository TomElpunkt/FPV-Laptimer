// Simulated FPVOOE Race Manager timing API (protocol v1, guide of 2026-12-06)
// for testing the lap timer without Jakob's server. Answers fetch() calls to
// SIM_BASE in the page. A little race: 8 pilots, heats of 4 on R1/R3/R6/R8.
// The "race director" decides a few seconds after each candidate:
//   token with "bad"    → 401 (invalid token)
//   token with "reject" → first report of each heat is rejected, the next accepted
//   token with "refly"  → first report of each heat is sent to "re-fly"
//   otherwise           → accepted ("Fertig"), next heat becomes active
// Validation follows guide §4.5 / §4.8 / §4.9.
(() => {
  const SIM_BASE = "sim://racemanager/api/timing/v1";
  window.__rmSimBase = SIM_BASE;
  const CH = [[1, 5658], [3, 5732], [6, 5843], [8, 5917]];
  const PILOTS = ["Tom", "Anna", "Sarah", "Max", "Lena", "Jakob", "Felix", "Mia"]
    .map(n => ({ id: crypto.randomUUID(), name: n }));
  const HEATS = [
    { heatNumber: 1, bracketType: "qualification", lineup: [0, 1, 2, 3] },
    { heatNumber: 2, bracketType: "qualification", lineup: [4, 5, 6, 7] },
    { heatNumber: 3, bracketType: "winner", roundName: "Winner Bracket R1", lineup: [0, 4, 2, 6] },
    { heatNumber: 4, bracketType: "grand_finale", roundName: "Grand Finale", lineup: [1, 5, 3, 7] },
  ];
  const LAPS = 3, DECIDE_MS = 4000;
  const st = { heat: 0, open: null, assignments: new Map(), byKey: new Map(), log: [], tries: new Map() };
  window.__rmSim = st;

  const hash = s => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16).padStart(8, "0").repeat(8); };
  const pub = a => Object.fromEntries(Object.entries(a).filter(([k]) => !k.startsWith("_")));

  function nextAssignment() {
    const h = HEATS[st.heat];
    if (!h) return null;
    if (st.open && st.open._state === "open") return st.open;
    const slots = h.lineup.map((p, k) => ({ slot: k, pilotProfileId: PILOTS[p].id, displayName: PILOTS[p].name, channel: CH[k][0], band: "raceband", frequencyMHz: CH[k][1] }));
    const a = {
      protocolVersion: 1, assignmentId: crypto.randomUUID(), runId: crypto.randomUUID(), providerId: "prov-sim",
      expiresAt: new Date(Date.now() + 2 * 3600e3).toISOString(),
      race: { raceId: "race-sim", communityId: "c-sim", name: "Wintercup Runde 3 (Simulation)" },
      heat: { heatId: `heat-${h.heatNumber}`, heatNumber: h.heatNumber, ...(h.roundName ? { roundName: h.roundName } : {}), bracketType: h.bracketType, format: { lapsPerHeat: LAPS, maxPilots: 4 } },
      lineupHash: "sha256:" + hash(JSON.stringify(slots) + LAPS), slots,
      _state: "open", _evidence: [],
    };
    st.assignments.set(a.assignmentId, a);
    st.open = a;
    return a;
  }

  const ROW_KEYS = new Set(["slot", "pilotProfileId", "lapTimesMs", "totalTimeMs", "holeshotMs", "declaredPosition", "declaredStatus", "reason"]);
  const TOP_KEYS = new Set(["protocolVersion", "assignmentId", "lineupHash", "measuredAt", "rows"]);
  const posInt = (x, max) => Number.isInteger(x) && x >= 1 && x <= max;

  function validate(a, b) {
    const V = code => [400, { code: "VALIDATION_FAILED", status: 400, fields: [{ field: "body", code }] }];
    if (b === null || typeof b !== "object" || Array.isArray(b)) return V("INVALID_FORMAT");
    if (Object.keys(b).some(k => !TOP_KEYS.has(k))) return V("UNKNOWN_FIELD");
    if (b.protocolVersion !== 1) return [422, { code: "UNSUPPORTED_PROTOCOL_VERSION", status: 422, supportedProtocolVersions: [1] }];
    if (!Array.isArray(b.rows) || b.rows.length < 1 || b.rows.length > 4) return V("INVALID_FORMAT");
    const seen = new Set();
    for (const r of b.rows) {
      if (Object.keys(r).some(k => !ROW_KEYS.has(k))) return V("UNKNOWN_FIELD");
      if (Object.values(r).some(v => v === null)) return V("INVALID_FORMAT");
      if (("slot" in r) === ("pilotProfileId" in r)) return [400, { code: "INCONSISTENT_LAPS", status: 400 }];
      if (r.lapTimesMs && (!Array.isArray(r.lapTimesMs) || r.lapTimesMs.length > LAPS + 1)) return [400, { code: "INCONSISTENT_LAPS", status: 400 }];
      for (const t of r.lapTimesMs || []) if (!posInt(t, 600000)) return [400, { code: "EVIDENCE_TOTAL_OUT_OF_RANGE", status: 400 }];
      for (const t of [r.totalTimeMs, r.holeshotMs]) if (t !== undefined && !posInt(t, 1799970)) return [400, { code: "EVIDENCE_TOTAL_OUT_OF_RANGE", status: 400 }];
      if (r.declaredPosition !== undefined && !posInt(r.declaredPosition, 4)) return V("INVALID_FORMAT");
      if (r.declaredStatus !== undefined && !["finished", "dnf", "dns", "dsq"].includes(r.declaredStatus)) return V("INVALID_FORMAT");
      if (r.declaredStatus === "dsq" && !r.reason) return V("INVALID_FORMAT");
      const slot = "slot" in r ? r.slot : a.slots.findIndex(s => s.pilotProfileId === r.pilotProfileId);
      if (seen.has(slot)) return [400, { code: "INCONSISTENT_LAPS", status: 400 }];
      if (!a.slots.some(s => s.slot === slot)) return [400, { code: "LINEUP_INCOMPLETE", status: 400 }];
      seen.add(slot);
      r._slot = slot;
    }
    if (seen.size !== a.slots.length) return [400, { code: "LINEUP_INCOMPLETE", status: 400 }];
    return null;
  }

  // Simplified candidate (guide §4.6): ranks by time when every pilot has a
  // clean time, by declared position when only positions came, else open.
  function candidate(a, rows) {
    const unresolved = [];
    const entries = a.slots.map(s => {
      const r = rows.find(x => x._slot === s.slot), reasons = [];
      const laps = r.lapTimesMs, lapSum = laps ? laps.reduce((x, y) => x + y, 0) : null;
      const derived = r.totalTimeMs ?? (laps && laps.length === LAPS ? lapSum + (r.holeshotMs ?? 0) : null);
      if (r.totalTimeMs && laps && laps.length === LAPS && r.totalTimeMs !== lapSum + (r.holeshotMs ?? 0)) reasons.push("TOTAL_MISMATCH");
      if (laps && laps.length > LAPS) reasons.push("EXCESS_LAPS");
      if (laps && laps.length > 0 && laps.length < LAPS) reasons.push("PARTIAL_LAPS");
      if (laps && laps.length === 0) reasons.push("ZERO_PASS");
      if (r.declaredStatus && r.declaredStatus !== "finished") reasons.push("DECLARED_STATUS_" + r.declaredStatus.toUpperCase());
      if (r.holeshotMs && laps && laps.length === 0) reasons.push("HOLESHOT_WITHOUT_LAP");
      const { _slot, ...raw } = r;
      return { slot: s.slot, pilotProfileId: s.pilotProfileId, raw, measuredTotalMs: r.totalTimeMs ?? null, lapSumMs: lapSum,
               holeshotMs: r.holeshotMs ?? null, derivedTotalMs: derived, rank: null, declaredPosition: r.declaredPosition ?? null,
               declaredStatus: r.declaredStatus ?? null, reasons };
    });
    const onlyPos = rows.every(r => Object.keys(r).filter(k => k !== "slot" && k !== "pilotProfileId" && k !== "_slot").join() === "declaredPosition");
    const times = entries.map(e => e.derivedTotalMs);
    if (onlyPos && new Set(entries.map(e => e.declaredPosition)).size === entries.length && entries.every(e => e.declaredPosition <= entries.length)) {
      entries.forEach(e => { e.rank = e.declaredPosition; });
    } else if (entries.every(e => !e.reasons.length && e.derivedTotalMs !== null)) {
      if (new Set(times).size !== times.length) entries.forEach(e => e.reasons.push("EXACT_TIME_TIE"));
      else {
        const sorted = [...times].sort((x, y) => x - y);
        entries.forEach(e => { e.rank = sorted.indexOf(e.derivedTotalMs) + 1; });
        if (entries.some(e => e.declaredPosition !== null && e.declaredPosition !== e.rank)) {
          entries.forEach(e => { e.reasons.push("DECLARED_POSITION_MISMATCH"); e.rank = null; });
        }
      }
    } else entries.forEach(e => { if (e.derivedTotalMs === null) e.reasons.push("INCOMPLETE_ORDER"); });
    entries.forEach(e => e.reasons.forEach(reason => unresolved.push({ slot: e.slot, reason })));
    if (entries.some(e => e.rank === null) && !unresolved.length) unresolved.push({ slot: null, reason: "INCOMPLETE_ORDER" });
    const reasons = [...new Set(unresolved.map(u => u.reason))].sort();
    return { entries, unmatchedRows: [], unresolved, reasons, needsDecision: unresolved.length > 0 };
  }

  function review(a) {
    const ev = a._evidence[a._evidence.length - 1];
    return ev ? { evidenceId: ev.evidenceId, state: ev.state, needsDecision: ev.candidate.needsDecision, reasons: ev.candidate.reasons,
                  acceptedAt: ev.acceptedAt ?? null, rejectionReason: ev.rejectionReason ?? null } : null;
  }

  function decide(a, ev, token) {
    const n = (st.tries.get(a.heat.heatId) || 0) + 1;
    st.tries.set(a.heat.heatId, n);
    if (/reject/.test(token) && n === 1) { ev.state = "rejected"; ev.rejectionReason = "Simulation: Startgate hat nicht ausgelöst"; return; }
    if (/refly/.test(token) && n === 1) { ev.state = "superseded"; a._state = "superseded"; st.open = null; return; }
    ev.state = "accepted"; ev.acceptedAt = new Date().toISOString();
    a._state = "superseded"; st.open = null; st.heat++;
  }

  const json = (status, body, headers = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
  const realFetch = window.fetch.bind(window);
  const header = (opts, name) => { const h = opts.headers || {}; const k = Object.keys(h).find(x => x.toLowerCase() === name.toLowerCase()); return k ? h[k] : undefined; };

  window.fetch = async (url, opts = {}) => {
    url = String(url);
    if (!url.startsWith(SIM_BASE)) return realFetch(url, opts);
    await new Promise(r => setTimeout(r, 120));                 // a bit of network
    if (st.down) throw new TypeError("Failed to fetch (simulated: no internet)");
    const auth = header(opts, "Authorization") || "";
    if (!/^Bearer tmg_\S+|^Bearer \S+/.test(auth) || /bad/.test(auth)) return json(401, { code: "UNAUTHENTICATED", status: 401 });
    const token = auth.slice(7);
    const full = url.slice(SIM_BASE.length), [path, query] = full.split("?"), method = (opts.method || "GET").toUpperCase();
    st.log.push(`${method} ${full}`);

    if (path === "/meta") return json(200, {
      protocolVersion: 1, supportedProtocolVersions: [1],
      provider: { providerId: "prov-sim", name: "Simulierter Race Manager", system: {},
        capabilities: { maxSlots: 4, laps: true, lapTimes: true, holeshot: true, rssi: false, sectors: false, positions: "computed", minPollIntervalMs: 100, timeResolutionMs: 1, bands: ["raceband"] } },
      serverTime: new Date().toISOString(),
    });

    if (path === "/assignments/next") {
      if (query !== undefined) return json(400, { code: "VALIDATION_FAILED", status: 400, fields: [{ field: "body", code: "UNKNOWN_FIELD" }] });
      const a = nextAssignment();
      return a ? json(200, pub(a)) : json(204, null);
    }

    let m = /^\/assignments\/([^/]+)\/evidence$/.exec(path);
    if (m && method === "POST") {
      const a = st.assignments.get(decodeURIComponent(m[1]));
      if (!a) return json(404, { code: "ASSIGNMENT_NOT_FOUND", status: 404 });
      if (!/json/i.test(header(opts, "Content-Type") || "")) return json(415, { code: "UNSUPPORTED_MEDIA_TYPE", status: 415 });
      const key = header(opts, "Idempotency-Key");
      if (!key || key.length < 8 || key.length > 128) return json(400, { code: "IDEMPOTENCY_KEY_REQUIRED", status: 400 });
      let body;
      try { body = JSON.parse(opts.body); } catch (e) { return json(400, { code: "MALFORMED_JSON", status: 400 }); }
      if (body.assignmentId !== a.assignmentId) return json(404, { code: "ASSIGNMENT_NOT_FOUND", status: 404 });
      const k = a.assignmentId + "|" + key;
      if (st.byKey.has(k)) {
        const prev = st.byKey.get(k);
        return prev.body === opts.body ? json(202, prev.receipt) : json(409, { code: "IDEMPOTENCY_MISMATCH", status: 409 });
      }
      if (body.lineupHash !== a.lineupHash) return json(409, { code: "LINEUP_MISMATCH", status: 409 });
      if (a._state === "superseded") return json(409, { code: "ASSIGNMENT_SUPERSEDED", status: 409 });
      if (a._evidence.some(e => e.state === "candidate")) return json(409, { code: "EVIDENCE_ALREADY_EXISTS", status: 409 });
      const bad = validate(a, body);
      if (bad) return json(bad[0], bad[1]);
      const cand = candidate(a, body.rows);
      const ev = { evidenceId: crypto.randomUUID(), state: "candidate", candidate: cand };
      a._evidence.push(ev);
      const receipt = { protocolVersion: 1, assignmentId: a.assignmentId, evidenceId: ev.evidenceId, state: "candidate", runId: a.runId, candidate: cand };
      st.byKey.set(k, { body: opts.body, receipt });
      setTimeout(() => decide(a, ev, token), DECIDE_MS);
      return json(202, receipt);
    }

    m = /^\/assignments\/([^/]+)$/.exec(path);
    if (m && method === "GET") {
      const a = st.assignments.get(decodeURIComponent(m[1]));
      if (!a) return json(404, { code: "ASSIGNMENT_NOT_FOUND", status: 404 });
      return json(200, { ...pub(a), state: a._state, review: review(a) });
    }
    return json(404, { code: "NOT_FOUND", status: 404 });
  };
})();
