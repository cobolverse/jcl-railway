// From a finished job to a moving picture. The job has already run; this
// turns what happened into a timetable: where the train is, where each
// freight car is, what each signal and platform shows, at any second.
//
// The yard is along the top: every cataloged data set is a car parked on a
// siding. The main line runs below it, one station for each step. The print
// shed (SYSOUT) and the scrap line (deleted data sets) are at the bottom.

export const KIND = { ENGINE: 1, READ: 2, NEW: 3, TEMP: 4, SYSOUT: 5, CARDS: 6, DELETED: 7, LIBRARY: 8, UNCATALOGED: 9 };

const M = 34, SLOT = 34, ROW_GAP = 124, SPACING = 150, SPEED = 260;
const smooth = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const lerp = (a, b, k) => a + (b - a) * k;
const lerpAngle = (a, b, k) => { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return a + d * k; };

/* ---- the layout */

function path(points) {
  // A polyline with its arc length, and a way to stand at any length along it.
  const segs = [];
  let s = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]], len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 0.01) continue;
    segs.push({ a, b, s0: s, s1: s + len, len, ang: Math.atan2(b.y - a.y, b.x - a.x) });
    s += len;
  }
  const at = q => {
    if (q <= 0) { const g = segs[0]; return { x: g.a.x + Math.cos(g.ang) * q, y: g.a.y + Math.sin(g.ang) * q, a: g.ang }; }
    let lo = 0, hi = segs.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (segs[mid].s0 <= q) lo = mid; else hi = mid - 1; }
    const g = segs[lo], k = Math.min(1, (q - g.s0) / g.len);
    return { x: lerp(g.a.x, g.b.x, k), y: lerp(g.a.y, g.b.y, k), a: g.ang };
  };
  return { segs, length: s, at };
}

export function layout(W, nStations, nYard) {
  const perYardRow = Math.max(4, Math.floor((W - 2 * M - 40) / SLOT));
  const yardRows = Math.max(1, Math.ceil(nYard / perYardRow));
  const yardTop = 46, yardBottom = yardTop + (yardRows - 1) * 30;
  const perRow = Math.max(2, Math.floor((W - 2 * M - 90) / SPACING));
  const rows = Math.max(1, Math.ceil((nStations + 1) / perRow));
  const top = yardBottom + 110;
  const H = top + (rows - 1) * ROW_GAP + 150;
  // The main line: rows that turn at the ends.
  const pts = [], stationAt = [];
  const left = M + 10, right = W - M - 10;
  const r = ROW_GAP / 2;
  for (let row = 0; row < rows; row++) {
    const y = top + row * ROW_GAP, east = row % 2 === 0;
    const xa = east ? (row === 0 ? left - 260 : left) : right, xb = east ? right : left;
    pts.push({ x: xa, y }); pts.push({ x: xb, y });
    if (row < rows - 1) {
      // A half circle down to the next row.
      for (let k = 1; k < 16; k++) { const t = -Math.PI / 2 + Math.PI * k / 16; pts.push({ x: xb + (east ? 1 : -1) * Math.cos(t) * r * 0.9, y: y + r + Math.sin(t) * r }); }
    }
  }
  const main = path(pts);
  const gap = (right - left - 150) / Math.max(1, perRow - 1);
  for (let i = 0; i < nStations; i++) {
    const row = Math.floor(i / perRow), col = i % perRow, east = row % 2 === 0;
    const x = east ? left + 90 + col * gap : right - 60 - col * gap;
    const y = top + row * ROW_GAP;
    // Arc length of this point on the main line.
    const seg = main.segs.find(g => Math.abs(g.a.y - y) < 0.5 && Math.abs(g.b.y - y) < 0.5 && Math.min(g.a.x, g.b.x) - 1 <= x && x <= Math.max(g.a.x, g.b.x) + 1);
    const s = seg.s0 + Math.abs(x - seg.a.x);
    stationAt.push({ x, y, s, east });
  }
  const lastRow = Math.floor(Math.max(0, nStations - 1) / perRow);
  void lastRow;
  const terminus = main.length - 20;
  const yardSlot = i => ({ x: M + 24 + (i % perYardRow) * SLOT, y: yardTop + Math.floor(i / perYardRow) * 30, a: 0 });
  const shedY = H - 40, scrapY = H - 40;
  const shedSlot = i => ({ x: M + 30 + (i % 14) * 30, y: shedY - Math.floor(i / 14) * 18, a: 0 });
  const scrapSlot = i => ({ x: W - M - 30 - (i % 10) * 30, y: scrapY, a: 0 });
  const segs = [];
  for (const g of main.segs) segs.push({ x0: g.a.x, y0: g.a.y, x1: g.b.x, y1: g.b.y, kind: 1, s0: g.s0, s1: g.s1 });
  for (let row = 0; row < yardRows; row++) segs.push({ x0: M, y0: yardTop + row * 30, x1: W - M, y1: yardTop + row * 30, kind: 2, s0: Infinity, s1: Infinity });
  segs.push({ x0: M, y0: shedY, x1: W / 2 - 30, y1: shedY, kind: 2, s0: Infinity, s1: Infinity });
  segs.push({ x0: W / 2 + 30, y0: scrapY, x1: W - M, y1: scrapY, kind: 3, s0: Infinity, s1: Infinity });
  return { W, H, main, stationAt, terminus, yardSlot, shedSlot, scrapSlot, segs, yardTop, shedY, scrapY, perYardRow };
}

/* ---- the timetable */

export function buildScene(result, W) {
  const steps = result.steps;
  const before = result.before ?? [];
  // Every data set that will ever sit in the yard gets a slot.
  const yardOrder = before.map(d => d.dsn);
  for (const st of steps) for (const d of st.dispositions ?? []) if (['CATALOGED', 'KEPT', 'UNCATALOGED'].includes(d.action) && !d.temp && !yardOrder.includes(d.dsn)) yardOrder.push(d.dsn);
  const L = layout(W, Math.max(1, steps.length), yardOrder.length);
  const slotOf = dsn => L.yardSlot(Math.max(0, yardOrder.indexOf(dsn)));
  const dsorg = new Map(before.map(d => [d.dsn, d.dsorg]));

  const cars = new Map();          // id -> { id, kind, label, info, moves: [{t0, t1, to, kind, alpha}], start }
  const consist = [];              // { id, t0, t1 }  on the train between t0 and t1
  const trainKeys = [{ t: 0, s: -40 }];
  const stationKeys = steps.map(() => [{ t: 0, state: 0, signal: 0 }]);
  const labels = steps.map(() => [{ t: 0, text: '' }]);
  const banners = [{ t: 0, text: `${result.name ?? 'JOB'} ${result.jobid ?? ''}`.trim(), tone: 'quiet' }];
  let T = 0.6, sNow = -40, shed = 0, scrap = 0;

  const car = (id, kind, label, info, start = null) => {
    if (!cars.has(id)) cars.set(id, { id, kind, label, info, moves: [], start });
    return cars.get(id);
  };
  const move = (id, t0, dur, to, opts = {}) => { const c = cars.get(id); c.moves.push({ t0, t1: t0 + dur, to, kind: opts.kind, alpha: opts.alpha ?? 1, info: opts.info }); };
  const onTrain = (id, t) => consist.some(x => x.id === id && x.t0 <= t && t < x.t1);
  const leaveTrain = (id, t) => { const x = consist.find(c => c.id === id && c.t1 === Infinity); if (x) x.t1 = t; };
  const tempLabel = dsn => /^SYS\d{5}\.T\d{6}\.RA000\./.test(dsn) ? '&&' + dsn.split('.').at(-1) : dsn;
  const kindOf = (dsn, d) => d?.temp ? KIND.TEMP : dsorg.get(dsn) === 'PO' ? KIND.LIBRARY : KIND.READ;

  for (const d of before) car(d.dsn, d.dsorg === 'PO' ? KIND.LIBRARY : d.cataloged ? KIND.READ : KIND.UNCATALOGED, d.dsn, `${d.dsorg === 'PO' ? 'library' : d.records + ' records'}${d.cataloged ? '' : ', not cataloged'}`, { ...slotOf(d.dsn) });

  const go = (s, minDur = 0.5) => {
    const dur = Math.max(minDur, Math.abs(s - sNow) / SPEED);
    trainKeys.push({ t: T + dur, s }); T += dur; sNow = s;
  };
  const dock = (i, k) => { const st = L.stationAt[i]; return { x: st.x - 46 + (k % 4) * 30, y: st.y + 50 + Math.floor(k / 4) * 18, a: 0 }; };
  const ended = { at: null };

  steps.forEach((rec, i) => {
    const st = L.stationAt[i];
    const status = rec.status;
    if (status === 'notrun') {
      stationKeys[i].push({ t: T, state: 5, signal: 0 });
      labels[i].push({ t: T, text: 'NOT RUN', tone: 'quiet' });
      return;
    }
    if (status === 'jcl') {
      go(st.s - 70, 0.6);
      stationKeys[i].push({ t: T - 0.6, state: 0, signal: 2 }, { t: T + 0.2, state: 6, signal: 2 });
      labels[i].push({ t: T + 0.2, text: 'JCL ERROR', tone: 'bad', detail: rec.reason });
      banners.push({ t: T + 0.2, text: `${rec.name}: ${rec.reason}`, tone: 'bad' });
      T += 1.2; ended.at = T;
      return;
    }
    if (status !== 'ran') {
      // Bypassed: a red signal, and the train runs through without stopping.
      stationKeys[i].push({ t: Math.max(0, T + Math.abs(st.s - sNow) / SPEED - 0.7), state: 0, signal: 2 });
      go(st.s + 1, 0.4);
      stationKeys[i].push({ t: T, state: 5, signal: 2 });
      const word = status === 'cond' ? 'BYPASSED' : status === 'if' ? 'NOT TAKEN' : status === 'flush' ? 'FLUSHED' : 'STOPPED';
      labels[i].push({ t: T, text: word, tone: 'quiet', detail: rec.reason });
      return;
    }
    stationKeys[i].push({ t: Math.max(0, T + Math.abs(st.s - sNow) / SPEED - 0.8), state: 0, signal: 1 });
    go(st.s, 0.6);
    // Load: the cars this step uses come to the platform.
    let k = 0, t = T + 0.15;
    const used = new Set();
    for (const a of rec.dds ?? []) {
      if (a.hidden) continue;
      if (a.kind === 'sysout') { const id = `${rec.name}.${a.dd}`; car(id, KIND.SYSOUT, `${a.dd} (SYSOUT)`, `printed for ${rec.name}`, { ...dock(i, k), alpha: 0 }); move(id, t, 0.3, dock(i, k++), { alpha: 1 }); t += 0.08; continue; }
      if (a.kind === 'instream') { const id = `${rec.name}.${a.dd}.CARDS`; car(id, KIND.CARDS, `${a.dd} DD *`, `${a.records.length} cards in the JCL`, { ...dock(i, k), alpha: 0 }); move(id, t, 0.3, dock(i, k++), { alpha: 1 }); t += 0.08; continue; }
      if (a.kind !== 'ds') continue;
      for (const x of [a, ...(a.concat ?? [])]) {
        if (x.kind !== 'ds' || used.has(x.dsn)) continue;
        used.add(x.dsn);
        const id = x.dsn, exists = cars.has(id) && cars.get(id).alive !== false;
        if (!exists) {
          const c = car(id, x.temp ? KIND.TEMP : KIND.NEW, tempLabel(id), x.temp ? 'temporary' : 'new', { ...dock(i, k), alpha: 0 });
          c.alive = true; c.kind = x.temp ? KIND.TEMP : KIND.NEW;
          move(id, t, 0.35, dock(i, k++), { alpha: 1, kind: x.temp ? KIND.TEMP : KIND.NEW });
        } else {
          if (onTrain(id, t)) leaveTrain(id, t);
          move(id, t, 0.55, dock(i, k++), { kind: undefined });
        }
        t += 0.12;
      }
    }
    T = t + 0.35;
    // Run.
    stationKeys[i].push({ t: T, state: 1, signal: 1 });
    labels[i].push({ t: T, text: 'RUNNING', tone: 'run' });
    T += 0.9;
    const done = rec.abend ? 4 : rec.rc ? 3 : 2;
    stationKeys[i].push({ t: T, state: done, signal: 1 });
    labels[i].push({ t: T, text: rec.abend ? `ABEND ${rec.abend}` : `RC ${String(rec.rc).padStart(4, '0')}`, tone: rec.abend ? 'bad' : rec.rc ? 'warn' : 'ok', detail: rec.abendDetail ?? '' });
    // A data set IDCAMS deleted goes to the scrap line.
    for (const dsn of rec.deleted ?? []) if (cars.has(dsn)) { const to = L.scrapSlot(scrap++); move(dsn, T, 0.7, to, { kind: KIND.DELETED }); move(dsn, T + 1.1, 0.5, to, { alpha: 0 }); cars.get(dsn).alive = false; }
    // Unload: each DISP sends its car somewhere.
    t = T + 0.2;
    for (const d of rec.dispositions ?? []) {
      const id = d.action === 'SYSOUT' ? `${rec.name}.${d.dd}` : d.action === 'SYSIN' ? `${rec.name}.${d.dd}.CARDS` : d.dsn;
      const c = cars.get(id);
      if (!c) continue;
      if (d.action === 'SYSOUT') { move(id, t, 0.7, L.shedSlot(shed++)); }
      else if (d.action === 'SYSIN') { move(id, t, 0.4, { ...dock(i, 0) }, { alpha: 0 }); }
      else if (d.action === 'PASSED') { consist.push({ id, t0: t + 0.6, t1: Infinity }); move(id, t, 0.6, { train: true }); }
      else if (d.action === 'DELETED') { const to = L.scrapSlot(scrap++); move(id, t, 0.7, to, { kind: KIND.DELETED }); move(id, t + 1.2, 0.5, to, { alpha: 0 }); c.alive = false; }
      else if (d.action === 'CATALOGED') { move(id, t, 0.75, slotOf(id), { kind: c.kind === KIND.LIBRARY || dsorg.get(id) === 'PO' ? KIND.LIBRARY : d.isNew ? KIND.NEW : c.kind }); c.info = `${d.records} records, cataloged by ${rec.name}`; }
      else if (d.action === 'UNCATALOGED' || (d.action === 'KEPT' && d.isNew)) { move(id, t, 0.75, slotOf(id), { kind: KIND.UNCATALOGED }); c.info = `${d.records} records, kept but not cataloged`; }
      else move(id, t, 0.75, slotOf(id));
      t += 0.12;
    }
    T = t + 0.5;
  });
  if (ended.at === null) {
    const end = result.events?.find(e => e.k === 'end');
    go(L.terminus, 0.8);
    for (const dsn of end?.scrapped ?? []) if (cars.has(dsn)) { leaveTrain(dsn, T); const to = L.scrapSlot(scrap++); move(dsn, T, 0.8, to, { kind: KIND.DELETED }); move(dsn, T + 1.2, 0.5, to, { alpha: 0 }); T += 0.1; }
    T += 0.6;
  }
  banners.push({ t: T, text: `${result.name}: ${result.result}`, tone: result.abend || result.result === 'JCL ERROR' ? 'bad' : result.rc ? 'warn' : 'ok', final: true });
  const duration = T + 1;

  /* ---- sampling a moment */

  const trainS = t => {
    for (let k = 1; k < trainKeys.length; k++) {
      const a = trainKeys[k - 1], b = trainKeys[k];
      if (t <= b.t) return lerp(a.s, b.s, smooth((t - a.t) / Math.max(0.001, b.t - a.t)));
    }
    return trainKeys.at(-1).s;
  };
  const trainPos = (t, index) => L.main.at(trainS(t) - 30 - 29 * index);
  const consistIndex = (id, t) => { let n = 0; for (const x of consist) { if (x.id === id) return n; if (x.t0 <= t && t < x.t1) n++; } return n; };
  const anchor = (to, id, t) => to.train ? trainPos(t, consistIndex(id, t)) : to;

  function sampleCar(c, t) {
    let pos = c.start ? { x: c.start.x, y: c.start.y, a: c.start.a ?? 0 } : null;
    let alpha = c.start ? (c.start.alpha ?? 1) : 0, kind = c.kind, light = 0;
    for (const m of c.moves) {
      if (t < m.t0) break;
      const target = anchor(m.to, c.id, t), k = smooth((t - m.t0) / Math.max(0.001, m.t1 - m.t0));
      const from = pos ?? target, a0 = alpha;
      if (t >= m.t1) { pos = { x: target.x, y: target.y, a: target.a ?? 0 }; alpha = m.alpha; }
      else { pos = { x: lerp(from.x, target.x, k), y: lerp(from.y, target.y, k), a: lerpAngle(from.a ?? 0, target.a ?? 0, k) }; alpha = lerp(a0, m.alpha, k); light = 1; }
      if (m.kind) kind = m.kind;
    }
    if (!pos) return null;
    return { x: pos.x, y: pos.y, a: pos.a, kind, alpha, light };
  }
  const keyAt = (keys, t) => { let v = keys[0]; for (const k of keys) { if (k.t <= t) v = k; else break; } return v; };

  function sample(t) {
    const s = trainS(t);
    const out = [];
    const head = L.main.at(s);
    out.push({ id: 'ENGINE', x: head.x, y: head.y, a: head.a, kind: KIND.ENGINE, alpha: 1, light: 0, label: result.name, info: 'the job' });
    for (const c of cars.values()) {
      const p = sampleCar(c, t);
      if (p && p.alpha > 0.01) out.push({ ...p, id: c.id, label: c.label, info: c.info });
    }
    const stations = steps.map((rec, i) => ({ ...L.stationAt[i], ...keyAt(stationKeys[i], t), label: keyAt(labels[i], t), rec }));
    return { cars: out, stations, s, banner: keyAt(banners, t) };
  }

  return { layout: L, duration, sample, yardOrder };
}
