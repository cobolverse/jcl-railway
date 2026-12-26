// The system's own programs: IEFBR14, IEBGENER, SORT, IDCAMS, and a COBOL
// compiler and binder so a job can compile, link and go. Each gets `io`:
//   io.has(dd)  io.read(dd)  io.write(dd, record)  io.print(dd, line)  io.parm  io.sys (the catalog)
// and returns a return code, or throws an Abend.

import { Abend, shape, build } from '../cobol/run.js';

const fmtTime = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export const UTILITIES = {
  IEFBR14: { about: 'Does nothing, so the DD statements and their DISP can do the work: allocate, catalog, delete.', run: () => 0 },

  IEBGENER: {
    about: 'Copies SYSUT1 to SYSUT2, a record at a time. SYSIN DUMMY.',
    run(io) {
      io.print('SYSPRINT', '1                                    DATA SET UTILITY - GENERATE');
      for (const dd of ['SYSUT1', 'SYSUT2']) if (!io.has(dd)) { io.print('SYSPRINT', `0IEB306I ${dd} DD STATEMENT MISSING`); return 12; }
      const recs = io.read('SYSUT1');
      io.inherit('SYSUT2', 'SYSUT1');
      for (const r of recs) io.write('SYSUT2', r);
      io.print('SYSPRINT', `0PROCESSING ENDED AT EOD (${recs.length} RECORDS)`);
      return 0;
    },
  },

  SORT: {
    about: 'DFSORT: SORT FIELDS=, INCLUDE/OMIT COND=, SUM FIELDS=, OUTREC FIELDS= or BUILD=, OPTION COPY. SORTIN to SORTOUT, messages on SYSOUT.',
    run(io) { return sort(io); },
  },

  IDCAMS: {
    about: 'Access method services: DELETE, LISTCAT, REPRO, PRINT, SET MAXCC, IF LASTCC.',
    run(io) { return idcams(io); },
  },

  IGYCRCTL: {
    about: 'Compiles the COBOL on SYSIN with cobgl. The object deck goes to SYSLIN, the listing to SYSPRINT.',
    run(io) { return cobolCompile(io); },
  },

  IEWL: {
    about: 'The binder: takes the object deck on SYSLIN and puts the load module in SYSLMOD, a library.',
    run(io) { return bind(io); },
  },
};
UTILITIES.ICEMAN = UTILITIES.DFSORT = UTILITIES.SORT;
UTILITIES.HEWL = UTILITIES.IEWBLINK = UTILITIES.IEWL;
UTILITIES.IGYWCL = UTILITIES.IGYCRCTL;

/* ---- DFSORT */

function firstToken(s) {
  let q = false, i = 0;
  for (; i < s.length; i++) { if (s[i] === "'") q = !q; else if (s[i] === ' ' && !q) break; }
  return s.slice(0, i);
}
function controlCards(records) {
  // Column 1 blank, then the operation and its operands; a trailing comma goes on to the next card.
  const out = [];
  let cur = null;
  for (const r of records) {
    if (r[0] === '*') continue;
    const s = r.slice(1, 71).trim();
    if (!s) continue;
    const first = firstToken(s);
    if (cur !== null) cur += first;
    else { const op = firstToken(s.slice(first.length).trim()); cur = first + (op ? ' ' + op : ''); }
    if (cur.endsWith(',')) continue;
    out.push(cur); cur = null;
  }
  if (cur) out.push(cur);
  return out;
}

function sort(io) {
  const P = l => io.print('SYSOUT', l);
  const now = io.now;
  P('1ICE143I 0 BLOCKSET     SORT  TECHNIQUE SELECTED');
  P(` ICE000I 1 - CONTROL STATEMENTS FOR DFSORT ON JCL RAILWAY - ${fmtTime(now)} ON ${now.toDateString().toUpperCase()} -`);
  if (!io.has('SYSIN')) { P(' ICE010A 0 NO SORT OR MERGE CONTROL STATEMENT: ADD A SYSIN DD'); return 16; }
  const stmts = controlCards(io.read('SYSIN'));
  stmts.forEach(s => P(`            ${s}`));
  let fields = null, copy = false, include = null, omit = null, sum = null, outrec = null, inrec = null;
  const err = (msg) => { P(` ICE007A 1 SYNTAX ERROR: ${msg}`); return 16; };
  for (const s of stmts) {
    const m = /^(\S+)\s+(.*)$/.exec(s);
    if (!m) { if (s === 'END') continue; return err(s); }
    const [, verb, rest] = m;
    const kw = k => { const r = new RegExp(`(?:^|,)${k}=`); const at = rest.search(r); if (at < 0) return null; let i = rest.indexOf('=', at) + 1; if (rest[i] !== '(') { const e = rest.slice(i).search(/,|$/); return rest.slice(i, i + e); } let d = 0, j = i; do { if (rest[j] === '(') d++; else if (rest[j] === ')') d--; else if (rest[j] === "'") { j++; while (rest[j] !== "'" && j < rest.length) j++; } j++; } while (d > 0 && j < rest.length); return rest.slice(i + 1, j - 1); };
    try {
      switch (verb) {
        case 'SORT': case 'MERGE': {
          const f = kw('FIELDS');
          if (!f) return err('SORT NEEDS FIELDS=');
          if (f === 'COPY') { copy = true; break; }
          const parts = f.split(',');
          const format = kw('FORMAT');
          fields = [];
          const step = format ? 3 : 4;
          for (let i = 0; i < parts.length; i += step) {
            const [p, l, a, b] = parts.slice(i, i + step);
            const type = format ? format : a, order = format ? a : b;
            if (!/^\d+$/.test(p) || !/^\d+$/.test(l) || !['CH', 'ZD', 'PD', 'BI', 'FI'].includes(type) || !['A', 'D'].includes(order)) return err(`FIELDS=(${f})`);
            fields.push({ p: +p, l: +l, type, order });
          }
          break;
        }
        case 'INCLUDE': case 'OMIT': {
          const c = kw('COND'); if (!c) return err(`${verb} NEEDS COND=`);
          const cond = parseCond(c);
          if (verb === 'INCLUDE') include = cond; else omit = cond;
          break;
        }
        case 'SUM': { const f = kw('FIELDS'); if (f === 'NONE') sum = []; else { const ps = f.split(','); sum = []; for (let i = 0; i < ps.length; i += 3) sum.push({ p: +ps[i], l: +ps[i + 1], type: ps[i + 2] }); } break; }
        case 'OUTREC': case 'INREC': case 'OUTFIL': {
          const f = kw('FIELDS') ?? kw('BUILD'); if (!f) return err(`${verb} NEEDS FIELDS= OR BUILD=`);
          const b = parseBuild(f); if (verb === 'INREC') inrec = b; else outrec = b;
          break;
        }
        case 'OPTION': if (/COPY/.test(rest)) copy = true; break;
        case 'RECORD': case 'ALTSEQ': break;
        default: return err(`${verb} IS NOT A DFSORT STATEMENT HERE`);
      }
    } catch (e) { return err(e.message); }
  }
  if (!fields && !copy) return err('NO SORT FIELDS AND NO OPTION COPY');
  for (const dd of ['SORTIN', 'SORTOUT']) if (!io.has(dd)) { P(` ICE056A 0 ${dd} NOT DEFINED`); return 16; }
  let recs = io.read('SORTIN');
  if (!outrec) io.inherit('SORTOUT', 'SORTIN');
  const inCount = recs.length;
  P(` ICE201I H RECORD TYPE IS F - DATA STARTS IN POSITION 1`);
  if (inrec) recs = recs.map(r => reshape(r, inrec));
  if (include) recs = recs.filter(r => test(r, include));
  if (omit) recs = recs.filter(r => !test(r, omit));
  if (fields) {
    const keyed = recs.map((r, i) => ({ r, i }));
    keyed.sort((x, y) => { for (const f of fields) { const a = keyOf(x.r, f), b = keyOf(y.r, f); const c = a < b ? -1 : a > b ? 1 : 0; if (c) return f.order === 'A' ? c : -c; } return x.i - y.i; });
    recs = keyed.map(k => k.r);
    if (sum) {
      const out = [];
      for (const r of recs) {
        const last = out.at(-1);
        if (last && fields.every(f => keyOf(last, f) === keyOf(r, f))) {
          let s = last;
          for (const f of sum) { const v = zd(s.slice(f.p - 1, f.p - 1 + f.l)) + zd(r.slice(f.p - 1, f.p - 1 + f.l)); s = s.slice(0, f.p - 1) + String(Math.abs(v)).padStart(f.l, '0').slice(-f.l) + s.slice(f.p - 1 + f.l); }
          out[out.length - 1] = s;
        } else out.push(r);
      }
      recs = out;
    }
  }
  if (outrec) recs = recs.map(r => reshape(r, outrec));
  for (const r of recs) io.write('SORTOUT', r);
  P(` ICE054I 0 RECORDS - IN: ${inCount}, OUT: ${recs.length}`);
  P(' ICE052I 0 END OF DFSORT');
  return 0;
}
const zd = s => { const t = s.trim(); if (!/^[+-]?\d+$/.test(t || '0')) throw new Abend('S0C7', '00000007', 'A ZD SORT FIELD HELD SOMETHING THAT ISN\'T A NUMBER'); return +(t || 0); };
function keyOf(r, f) {
  const s = r.padEnd(f.p - 1 + f.l).slice(f.p - 1, f.p - 1 + f.l);
  if (f.type === 'ZD') return zd(s);
  return s;
}
function parseCond(c) {
  // (p,l,f,op,const) joined by AND/OR, or the short form p,l,f,op,const
  const toks = [];
  let i = 0;
  while (i < c.length) {
    if (c[i] === ',' || c[i] === ' ') { i++; continue; }
    if (c[i] === '(' || c[i] === ')') { toks.push(c[i++]); continue; }
    if ((c[i] === 'C' || c[i] === 'X') && c[i + 1] === "'") { let j = i + 2; while (j < c.length && c[j] !== "'") j++; toks.push({ lit: c.slice(i + 2, j), hex: c[i] === 'X' }); i = j + 1; continue; }
    let j = i; while (j < c.length && !',() '.includes(c[j])) j++; toks.push(c.slice(i, j)); i = j;
  }
  let p = 0;
  const OPS = ['EQ', 'NE', 'GT', 'GE', 'LT', 'LE'];
  function prim() {
    if (toks[p] === '(') { p++; const e = expr(); if (toks[p++] !== ')') throw new Error('UNBALANCED PARENTHESES IN COND'); return e; }
    const [pos, len, type, op, val] = toks.slice(p, p + 5); p += 5;
    if (!/^\d+$/.test(pos) || !/^\d+$/.test(len) || !OPS.includes(op)) throw new Error(`COND=(${c})`);
    return { k: 'cmp', p: +pos, l: +len, type, op, val };
  }
  function expr() { let a = prim(); while (toks[p] === 'AND' || toks[p] === 'OR' || toks[p] === '&' || toks[p] === '|') { const o = toks[p++]; const b = prim(); a = { k: o === 'AND' || o === '&' ? 'and' : 'or', a, b }; } return a; }
  const e = expr();
  if (p < toks.length) throw new Error(`COND=(${c})`);
  return e;
}
function test(r, e) {
  if (e.k === 'and') return test(r, e.a) && test(r, e.b);
  if (e.k === 'or') return test(r, e.a) || test(r, e.b);
  const s = r.padEnd(e.p - 1 + e.l).slice(e.p - 1, e.p - 1 + e.l);
  let a, b;
  if (typeof e.val === 'object') { a = s; b = e.val.hex ? e.val.lit.match(/../g).map(h => String.fromCharCode(parseInt(h, 16))).join('') : e.val.lit; b = b.padEnd(e.l).slice(0, e.l); }
  else if (e.type === 'ZD') { a = zd(s); b = +e.val; }
  else { a = s; b = String(e.val).padEnd(e.l).slice(0, e.l); }
  return { EQ: a === b, NE: a !== b, GT: a > b, GE: a >= b, LT: a < b, LE: a <= b }[e.op];
}
function parseBuild(f) {
  const items = [];
  let i = 0;
  while (i < f.length) {
    if (f[i] === ',') { i++; continue; }
    let m;
    if ((m = /^(\d*)C'([^']*)'/.exec(f.slice(i)))) { items.push({ lit: m[2].repeat(+(m[1] || 1)) }); i += m[0].length; continue; }
    if ((m = /^(\d+)X/.exec(f.slice(i)))) { items.push({ lit: ' '.repeat(+m[1]) }); i += m[0].length; continue; }
    if ((m = /^X(?![A-Z'])/.exec(f.slice(i)))) { items.push({ lit: ' ' }); i += 1; continue; }
    if ((m = /^(\d+):/.exec(f.slice(i)))) { items.push({ col: +m[1] }); i += m[0].length; continue; }
    if ((m = /^(\d+),(\d+)/.exec(f.slice(i)))) { items.push({ p: +m[1], l: +m[2] }); i += m[0].length; continue; }
    throw new Error(`BUILD=(${f})`);
  }
  return items;
}
function reshape(r, items) {
  let out = '';
  for (const it of items) {
    if (it.col) out = out.padEnd(it.col - 1).slice(0, it.col - 1);
    else if ('lit' in it) out += it.lit;
    else out += r.padEnd(it.p - 1 + it.l).slice(it.p - 1, it.p - 1 + it.l);
  }
  return out;
}

/* ---- IDCAMS */

function idcams(io) {
  const P = l => io.print('SYSPRINT', l);
  P(`1IDCAMS  SYSTEM SERVICES                                           TIME: ${fmtTime(io.now)}`);
  if (!io.has('SYSIN')) { P(' IDC3300I ERROR OPENING SYSIN'); return 12; }
  // Free form: - or + at the end carries on, /* comments */ are dropped.
  let text = '';
  for (const r of io.read('SYSIN')) {
    let s = r.slice(0, 72).replace(/\/\*.*?\*\//g, '').trimEnd();
    if (s.endsWith('-') || s.endsWith('+')) text += s.slice(0, -1) + ' ';
    else text += s + '\n';
  }
  const cmds = text.split('\n').map(s => s.trim()).filter(Boolean);
  let maxcc = 0, lastcc = 0;
  const sys = io.sys;
  const run = cmd => {
    const words = cmd.match(/[A-Z0-9@#$.*&-]+\([^)]*\)|'[^']*'|\S+/gi) ?? [];
    const verb = (words[0] ?? '').toUpperCase();
    const arg = name => { const w = words.find(x => new RegExp(`^${name}\\(`, 'i').test(x)); return w ? w.slice(w.indexOf('(') + 1, -1).trim().toUpperCase() : null; };
    switch (verb) {
      case 'DELETE': case 'DEL': {
        let names = words[1]?.startsWith('(') ? words[1].slice(1, -1).split(/[\s,]+/) : [words[1]];
        names = names.filter(Boolean).map(n => n.replace(/'/g, '').toUpperCase());
        let cc = 0;
        for (const n of names) {
          const found = n.includes('*') ? sys.matching(n) : sys.lookup(n) ? [n] : [];
          if (!found.length) { P(` IDC3012I ENTRY ${n} NOT FOUND`); P(' IDC3009I ** VSAM CATALOG RETURN CODE IS 8 - REASON CODE IS IGG0CLEG-42'); P(' IDC0551I ** ENTRY ' + n + ' NOT DELETED'); cc = Math.max(cc, 8); continue; }
          for (const f of found) { sys.scratch(f, io.step); P(` IDC0550I ENTRY (A) ${f} DELETED`); }
        }
        return cc;
      }
      case 'SET': {
        const m = /^SET\s+(MAXCC|LASTCC)\s*=\s*(\d+)$/i.exec(cmd);
        if (!m) { P(` IDC3211I KEYWORD ${words[1] ?? ''} IS IMPROPER`); return 12; }
        if (m[1].toUpperCase() === 'MAXCC') { maxcc = +m[2]; return null; }
        lastcc = +m[2]; maxcc = Math.max(maxcc, lastcc); return null;
      }
      case 'IF': {
        const m = /^IF\s+(MAXCC|LASTCC)\s*(=|¬=|\^=|>=|<=|>|<|EQ|NE|GT|GE|LT|LE)\s*(\d+)\s+THEN\s+(.*?)(?:\s+ELSE\s+(.*))?$/i.exec(cmd);
        if (!m) { P(' IDC3203I ITEM IN THE IF COMMAND IS IMPROPER'); return 12; }
        const v = m[1].toUpperCase() === 'MAXCC' ? maxcc : lastcc, n = +m[3], op = m[2].toUpperCase();
        const ok = { '=': v === n, EQ: v === n, '¬=': v !== n, '^=': v !== n, NE: v !== n, '>': v > n, GT: v > n, '<': v < n, LT: v < n, '>=': v >= n, GE: v >= n, '<=': v <= n, LE: v <= n }[op];
        const branch = ok ? m[4] : m[5];
        return branch ? run(branch.trim()) : null;
      }
      case 'LISTCAT': case 'LISTC': {
        const ent = arg('ENTRIES') ?? arg('ENT'), lvl = arg('LEVEL') ?? arg('LVL');
        const list = ent ? (sys.lookup(ent) ? [ent] : []) : sys.matching(lvl ? `${lvl}.**` : '**');
        if (ent && !list.length) { P(` IDC3012I ENTRY ${ent} NOT FOUND`); return 4; }
        P('0LISTING FROM CATALOG -- CATALOG.RAILWAY');
        for (const n of list) { const d = sys.lookup(n); P(`0${d.dsorg === 'PO' ? 'NONVSAM' : 'NONVSAM'} ------- ${n}`); P(`      IN-CAT --- CATALOG.RAILWAY`); P(`      VOLSER------------${d.volser}  DSORG---------${d.dsorg}  LRECL---------${String(d.lrecl).padStart(5)}  RECORDS------${String(d.dsorg === 'PO' ? Object.keys(d.members).length : d.records.length).padStart(7)}`); }
        P(`0THE NUMBER OF ENTRIES PROCESSED WAS: ${list.length}`);
        return 0;
      }
      case 'REPRO': case 'PRINT': {
        const inDD = arg('INFILE') ?? arg('IFILE'), inDS = arg('INDATASET') ?? arg('IDS');
        let recs;
        if (inDD) { if (!io.has(inDD)) { P(` IDC3311I ** OPEN FAILED: DD ${inDD} IS MISSING`); return 12; } recs = io.read(inDD); }
        else if (inDS) { const d = sys.lookup(inDS); if (!d) { P(` IDC3012I ENTRY ${inDS} NOT FOUND`); return 8; } recs = d.records; }
        else { P(` IDC3201I ${verb} NEEDS INFILE OR INDATASET`); return 12; }
        const skip = +(arg('SKIP') ?? 0), count = arg('COUNT') ? +arg('COUNT') : Infinity;
        recs = recs.slice(skip, skip + count);
        if (verb === 'PRINT') {
          P(`0LISTING OF DATA SET -${inDD ?? inDS}`);
          recs.forEach((r, i) => { P(`0RECORD SEQUENCE NUMBER - ${i + 1 + skip}`); P(` ${r.trimEnd()}`); });
          P(`0IDC0005I NUMBER OF RECORDS PROCESSED WAS ${recs.length}`);
          return 0;
        }
        const outDD = arg('OUTFILE') ?? arg('OFILE'), outDS = arg('OUTDATASET') ?? arg('ODS');
        if (outDD) { if (!io.has(outDD)) { P(` IDC3311I ** OPEN FAILED: DD ${outDD} IS MISSING`); return 12; } if (inDD) io.inherit(outDD, inDD); recs.forEach(r => io.write(outDD, r)); }
        else if (outDS) { const d = sys.lookup(outDS); if (!d) { P(` IDC3012I ENTRY ${outDS} NOT FOUND`); return 8; } d.records = [...recs]; sys.touch(outDS, io.step); }
        else { P(' IDC3201I REPRO NEEDS OUTFILE OR OUTDATASET'); return 12; }
        P(` IDC0005I NUMBER OF RECORDS PROCESSED WAS ${recs.length}`);
        return 0;
      }
      case 'DEFINE': case 'DEF': case 'ALTER': case 'VERIFY':
        P(` IDC3211I ${verb} IS FOR VSAM AND GDGS, WHICH AREN'T ON THIS LINE YET`); return 12;
      default:
        P(` IDC3211I KEYWORD ${verb} IS IMPROPER`); return 12;
    }
  };
  for (const cmd of cmds) {
    P(`0  ${cmd}`);
    const cc = run(cmd);
    if (cc === null) continue;
    lastcc = cc; maxcc = Math.max(maxcc, cc);
    P(`0IDC0001I FUNCTION COMPLETED, HIGHEST CONDITION CODE WAS ${cc}`);
  }
  P(`0IDC0002I IDCAMS PROCESSING COMPLETE. MAXIMUM CONDITION CODE WAS ${maxcc}`);
  return maxcc;
}

/* ---- compile, link and go */

function cobolCompile(io) {
  const P = l => io.print('SYSPRINT', l);
  P('1COBOL COMPILER FOR JCL RAILWAY, BY COBGL (STANDS IN FOR IGYCRCTL)');
  if (!io.has('SYSIN')) { P(' IGY0001-U SYSIN IS MISSING: THERE IS NOTHING TO COMPILE'); return 16; }
  const recs = io.read('SYSIN');
  const source = recs.map(r => r.slice(0, 80).trimEnd()).join('\n');
  recs.forEach((r, i) => P(`  ${String(i + 1).padStart(6, '0')} ${r.slice(6, 72).trimEnd()}`));
  const s = shape(source);
  const fail = (msg, line) => { P(`0==${String(line ?? 0).padStart(6, '0')}==> S  ${msg}`); P(`0END OF COMPILATION, HIGHEST SEVERITY 12`); return 12; };
  if (s.error) return fail(s.error, s.line);
  const caps = { in: {}, out: {}, sysout: 10 };
  for (const f of s.files) { if (f.input) caps.in[f.dd] = 1; if (f.output) caps.out[f.dd] = 1; }
  const m = build(source, { caps });
  if (m.error) return fail(m.error, m.line);
  P(`0PROGRAM-ID ${m.program}: ${recs.length} CARDS, ${s.files.length} FILES (${s.files.map(f => f.dd).join(', ') || 'NONE'})`);
  P('0END OF COMPILATION, HIGHEST SEVERITY 0');
  if (io.has('SYSLIN')) {
    io.write('SYSLIN', `*COBGL OBJECT PROGRAM=${m.program}`);
    for (const r of recs) io.write('SYSLIN', r);
  }
  return 0;
}

function bind(io) {
  const P = l => io.print('SYSPRINT', l);
  P(`1BINDER FOR JCL RAILWAY                                  ${io.now.toDateString().toUpperCase()}`);
  if (!io.has('SYSLIN')) { P(' IEW2302E 1031 SYSLIN IS MISSING'); return 12; }
  if (!io.has('SYSLMOD')) { P(' IEW2302E 1031 SYSLMOD IS MISSING'); return 12; }
  const recs = io.read('SYSLIN');
  const at = recs.findIndex(r => r.startsWith('*COBGL OBJECT'));
  if (at < 0) { P(' IEW2610E 5401 SYSLIN HOLDS NO OBJECT DECK'); return 12; }
  const program = /PROGRAM=(\S+)/.exec(recs[at])[1];
  const member = io.member('SYSLMOD') ?? program;
  io.writeMember('SYSLMOD', member, [`*COBGL MODULE NAME=${member}`, ...recs.slice(at + 1).filter(r => !r.startsWith('*COBGL'))]);
  P(` IEW2278I B352 INVOCATION PARAMETERS - ${io.parm || 'LIST,MAP'}`);
  P(` IEW2650I 5102 MODULE ENTRY NOT PROVIDED.  ENTRY DEFAULTS TO SECTION ${program}.`);
  P(` IEW2008I 0F03 PROCESSING COMPLETED.  RETURN CODE =  0.`);
  P(`0SAVE OPERATION SUMMARY: MEMBER NAME ${member}`);
  return 0;
}
