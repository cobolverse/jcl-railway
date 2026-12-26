// Running a translated program: load the freight into its LINKAGE SECTION, call
// it, unload what it wrote. The checks a mainframe makes in hardware are added
// to cobgl's JavaScript here: a digit that isn't a digit is a data exception
// (S0C7), and a program that runs too long is cancelled (S322).

import { translate, BridgeError } from './bridge.js';
import { compile } from '../../vendor/cobgl/cobgl.js';

export class Abend extends Error {
  constructor(code, reason = '00000000', detail = '') { super(`ABEND=${code}`); this.code = code; this.reason = reason; this.detail = detail; }
}

const enc = s => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[i] = c < 256 ? c : 63; } return b; };
const dec = b => { let s = ''; for (const c of b) s += String.fromCharCode(c === 0 ? 32 : c); return s; };
const key = name => name.replace(/-/g, '_');

/** Patch cobgl's generated code with the checks a 370 makes. */
function harden(code) {
  // DISPLAY numbers: every byte must be a zoned digit; the last may carry the sign.
  code = code.replace(/v = v \* 10 \+ \((\w+)_b\(at \+ k\) & 15\);/g, 'v = v * 10 + $zoned($1_b(at + k), k === n - 1 && sg != 0);');
  // Packed decimal: every nibble but the sign must be 0-9.
  code = code.replace(/v = v \* 10 \+ \(\((\w+)_b\(at \+ \(q >> 1\)\) >> \(\(q & 1\) == 0 \? 4 : 0\)\) & 15\);/g, 'v = v * 10 + $nibble(($1_b(at + (q >> 1)) >> ((q & 1) == 0 ? 4 : 0)) & 15);');
  // Loops: count the turns, as a TIME= limit counts CPU seconds.
  code = code.split('\n').map(l => /^\s*(for|while) \(.*\) \{$|^\s*do \{$/.test(l) ? l + ' $tick();' : l).join('\n');
  return code;
}

const cache = new Map();
/** Translate and compile. A COBOL mistake comes back as { error, line } with the line in the program as written. */
export function build(source, { caps = {}, name = 'PROGRAM', programs = {} } = {}) {
  const k = JSON.stringify([source, caps, Object.keys(programs)]);
  if (cache.has(k)) return cache.get(k);
  let t, made;
  try {
    t = translate(source, { caps, name });
  } catch (e) {
    if (e instanceof BridgeError) return { error: e.message, line: e.line };
    throw e;
  }
  try {
    made = compile(t.text, { target: 'js', file: name, programs });
  } catch (e) {
    const line = e.line ? t.map[e.line - 1] ?? 0 : 0;
    return { error: e.message, line, translated: t.text, generatedLine: e.line };
  }
  const mod = { t, code: harden(made.code), program: made.program, linkage: made.linkage };
  if (cache.size > 64) cache.delete(cache.keys().next().value);
  cache.set(k, mod);
  return mod;
}

/** Only what the program needs: which DDs it reads and writes, and how long their records are. */
export function shape(source, name) {
  try {
    const t = translate(source, { name });
    return { files: t.files.map(f => ({ name: f.name, dd: f.dd, length: f.length, input: !!f.input, output: !!f.output })), sysin: t.sysin, using: t.using };
  } catch (e) {
    if (e instanceof BridgeError) return { error: e.message, line: e.line };
    throw e;
  }
}

/**
 * Call the program once. io: { parm, inputs: {DD: {records, missing}}, outputs: {DD: {missing, cap}}, sysin: records|null,
 * now: Date, limit: loop turns }. Returns { rc, sysout, console, outputs: {DD: {records, mode, full}}, abend }.
 */
export function execute(mod, io) {
  const { t } = mod;
  let ticks = 0;
  const limit = io.limit ?? 2e6;
  const S0C7 = new Abend('S0C7', '00000007', 'A DECIMAL FIELD HELD SOMETHING THAT ISN\'T A NUMBER');
  const $zoned = (b, last) => { const z = b & 0xF0, d = b & 15; if (d <= 9 && (z === 0x30 || (last && z === 0x70))) return d; throw S0C7; };
  const $nibble = d => { if (d > 9) throw S0C7; return d; };
  const $tick = () => { if (++ticks > limit) throw new Abend('S322', '00000000', 'THE STEP USED ALL ITS TIME'); };
  const { L, RUN } = new Function('$zoned', '$nibble', '$tick', mod.code)($zoned, $nibble, $tick);

  const now = io.now ?? new Date();
  const two = n => String(n).padStart(2, '0');
  const start = new Date(now.getFullYear(), 0, 0), day = Math.floor((now - start) / 864e5);
  const ctl = L.RAIL_CTL;
  ctl.fill(32);
  for (let i = 0; i < 20; i++) ctl[i] = 0;
  const date8 = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`;
  ctl.set(enc(date8), 20); ctl.set(enc(date8.slice(2)), 28);
  ctl.set(enc(`${String(now.getFullYear()).slice(2)}${String(day).padStart(3, '0')}`), 34);
  ctl.set(enc(`${now.getFullYear()}${String(day).padStart(3, '0')}`), 39);
  ctl.set(enc(`${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}00`), 46);
  ctl.set(enc(String(((now.getDay() + 6) % 7) + 1)), 54);
  const dv = b => new DataView(b.buffer, b.byteOffset, b.byteLength);

  // The PARM: a halfword length and the text, as the system passes it.
  if (t.using.length && L[key(t.using[0])] instanceof Uint8Array) {
    const p = L[key(t.using[0])], text = enc((io.parm ?? '').slice(0, 100));
    p.fill(32); dv(p).setInt16(0, text.length, false); p.set(text.slice(0, Math.max(0, p.length - 2)), 2);
  }
  const load = (rec, records, len, missing) => {
    rec.fill(32);
    dv(rec).setInt32(0, missing ? 0 : records.length, true); dv(rec).setInt16(4, missing ? 1 : 0, true);
    records.forEach((r, i) => rec.set(enc(r.padEnd(len).slice(0, len)), 6 + i * len));
  };
  for (const f of t.files) {
    if (f.input) { const d = io.inputs?.[f.dd]; load(L[key(`RAIL-I${f.index}`)], d?.records ?? [], f.length, !d || d.missing); }
    if (f.output) { const o = L[key(`RAIL-O${f.index}`)]; o.fill(32); const d = io.outputs?.[f.dd]; dv(o).setInt32(0, 0, true); dv(o).setInt16(4, !d || d.missing ? 1 : 0, true); dv(o).setInt16(6, 0, true); }
  }
  if (t.sysin) load(L.RAIL_IS, io.sysin ?? [], 80, !io.sysin);

  let abend = null;
  try { RUN(); }
  catch (e) {
    if (e instanceof Abend) abend = e;
    else abend = new Abend('S0C4', '00000004', `PROTECTION EXCEPTION (${e.message})`);
  }
  const c = dv(ctl);
  const rc = c.getInt16(0, true), uabend = c.getInt16(10, true), why = c.getInt16(6, true), which = c.getInt16(8, true);
  const lines = (rec, n, len) => Array.from({ length: Math.max(0, Math.min(n, Math.floor(rec.length / len))) }, (_, i) => dec(rec.slice(i * len, (i + 1) * len)));
  const sysout = lines(L.RAIL_SO, c.getInt32(12, true), 132).map(s => s.replace(/ +$/, ''));
  const consoleLines = lines(L.RAIL_CON, c.getInt32(16, true), 132).map(s => s.replace(/ +$/, ''));
  const outputs = {};
  for (const f of t.files) if (f.output) {
    const o = L[key(`RAIL-O${f.index}`)], d = dv(o);
    const n = d.getInt32(0, true), mode = String.fromCharCode(o[8]);
    outputs[f.dd] = { records: lines(o.slice(9), n, f.length), mode: mode === 'E' ? 'extend' : mode === 'O' ? 'output' : 'closed', full: d.getInt16(6, true) === 1, length: f.length, opened: mode === 'E' || mode === 'O' };
  }
  if (!abend && uabend) abend = new Abend(`U${String(c.getInt16(2, true)).padStart(4, '0')}`, '00000000', 'THE PROGRAM ASKED FOR IT (CEE3ABD)');
  if (!abend && why === 35) {
    const f = t.files.find(x => x.index === which);
    abend = new Abend('U4038', '00000001', `IGZ0035S THERE WAS AN UNSUCCESSFUL OPEN OF FILE ${f?.name} IN PROGRAM ${mod.program}. THE DD STATEMENT ${f?.dd} IS MISSING. NEITHER FILE STATUS NOR AN ERROR DECLARATIVE WERE SPECIFIED. THE STATUS CODE WAS 35.`);
  }
  return { rc: abend ? null : rc, abend, sysout, console: consoleLines, outputs, ticks };
}
