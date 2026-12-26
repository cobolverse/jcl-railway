// The converter: statements in, a job out. It does what JES2's converter does
// before anything runs: it reads SET and the symbols, expands the procedures
// (in-stream and from the procedure library), applies the overrides, builds the
// IF/THEN/ELSE structure, and writes the JESJCL listing.

import { readCards, parseOperands, JclError, show, items, unquote } from './parse.js';

const EXEC_PARAMS = new Set(['PGM', 'PROC', 'PARM', 'COND', 'REGION', 'TIME', 'ACCT', 'ADDRSPC', 'DPRTY', 'PERFORM', 'RD', 'MEMLIMIT', 'DYNAMNBR', 'CCSID', 'TVSMSG', 'TVSAMCOM', 'PARMDD']);
const OPS = new Set(['GT', 'GE', 'EQ', 'LT', 'LE', 'NE']);
const IGNORED = new Set(['OUTPUT', 'XMIT', 'CNTL', 'ENDCNTL', 'COMMAND', 'EXPORT', 'SCHEDULE', 'NOTIFY']);
const pad = (n, w) => String(n).padStart(w);

/** Symbols: &NAME or &NAME. replaced, not inside apostrophes, && left for temporary data sets. */
export function substitute(text, symbols) {
  let out = '', quote = false, changed = false;
  const unknown = [], used = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") { quote = !quote; out += c; continue; }
    if (c !== '&' || quote) { out += c; continue; }
    if (text[i + 1] === '&') { out += '&&'; i++; continue; }
    const m = /^[A-Za-z@#$][A-Za-z0-9@#$]{0,7}/.exec(text.slice(i + 1));
    if (!m) { out += c; continue; }
    const name = m[0].toUpperCase();
    if (!(name in symbols)) { unknown.push(name); out += '&' + m[0]; i += m[0].length; continue; }
    out += symbols[name]; used.push(name); changed = true;
    i += m[0].length;
    if (text[i + 1] === '.') i++;
  }
  return { text: out, changed, unknown, used };
}

function symbolValue(v) {
  if (!v) return '';
  if (v.kind === 'str') return v.text;
  return show(v);
}

function parseCond(v, where) {
  if (!v) return null;
  const cond = { tests: [], even: false, only: false };
  const one = list => {
    const [code, op, step] = list.map(x => x ? show(x) : '');
    if (!/^\d{1,4}$/.test(code) || +code > 4095) throw new JclError(`IEFC632I INCORRECT FORMAT FOR THE COND PARAMETER`, where);
    if (!OPS.has(op)) throw new JclError(`IEFC632I INCORRECT FORMAT FOR THE COND PARAMETER`, where);
    cond.tests.push({ code: +code, op, step: step || null });
  };
  const word = x => x?.kind === 'atom' && (x.text === 'EVEN' || x.text === 'ONLY');
  if (word(v)) { cond[v.text.toLowerCase()] = true; return cond; }
  if (v.kind !== 'list') throw new JclError('IEFC632I INCORRECT FORMAT FOR THE COND PARAMETER', where);
  const xs = items(v);
  if (xs.every(x => x?.kind !== 'list') && !xs.some(word)) { one(xs); return cond; }
  for (const x of xs) {
    if (word(x)) { cond[x.text.toLowerCase()] = true; continue; }
    if (x?.kind !== 'list') throw new JclError('IEFC632I INCORRECT FORMAT FOR THE COND PARAMETER', where);
    one(items(x));
  }
  if (cond.tests.length > 8) throw new JclError('IEFC632I TOO MANY COND TESTS (THE MOST IS 8)', where);
  if (cond.even && cond.only) throw new JclError('IEFC632I COND CANNOT HAVE BOTH EVEN AND ONLY', where);
  return cond;
}

/* ---- IF expressions: RC > 4 & STEP1.RC = 0 | ABEND | ¬STEP2.RUN */

export function parseIf(text, where) {
  const toks = [];
  const re = /\s*(¬=|¬>|¬<|>=|<=|\^=|\^>|\^<|[()&|¬=<>^!]|[A-Za-z0-9@#$]+(?:\.[A-Za-z0-9@#$]+)*)/y;
  let m;
  while (re.lastIndex < text.length && (m = re.exec(text))) toks.push(m[1].toUpperCase().replace(/^\^|^!/, '¬'));
  if (text.slice(re.lastIndex).trim()) throw new JclError(`IEFC013I ERROR IN IF STATEMENT AT ${text.slice(re.lastIndex).trim().slice(0, 8)}`, where);
  let p = 0;
  const bad = () => { throw new JclError(`IEFC013I ERROR IN IF STATEMENT${toks[p] ? ' AT ' + toks[p] : ''}`, where); };
  const REL = { GT: '>', GE: '>=', EQ: '=', LT: '<', LE: '<=', NE: '¬=', NG: '<=', NL: '>=', '>': '>', '>=': '>=', '=': '=', '<': '<', '<=': '<=', '¬=': '¬=', '¬>': '<=', '¬<': '>=' };
  function or() { let a = and(); while (toks[p] === '|' || toks[p] === 'OR') { p++; a = { k: 'or', a, b: and() }; } return a; }
  function and() { let a = not(); while (toks[p] === '&' || toks[p] === 'AND') { p++; a = { k: 'and', a, b: not() }; } return a; }
  function not() { if (toks[p] === '¬' || toks[p] === 'NOT') { p++; return { k: 'not', a: not() }; } return prim(); }
  function prim() {
    const t = toks[p];
    if (t === undefined) bad();
    if (t === '(') { p++; const e = or(); if (toks[p++] !== ')') bad(); return e; }
    const parts = t.split('.'), kw = parts.at(-1), step = parts.slice(0, -1).join('.') || null;
    if (!['RC', 'ABEND', 'ABENDCC', 'RUN'].includes(kw)) bad();
    p++;
    if (kw === 'RC') {
      const op = REL[toks[p]]; if (!op) bad(); p++;
      const n = toks[p++]; if (!/^\d{1,4}$/.test(n ?? '')) bad();
      return { k: 'rc', step, op, n: +n };
    }
    if (kw === 'ABENDCC') {
      const op = REL[toks[p]]; if (op !== '=' && op !== '¬=') bad(); p++;
      const code = toks[p++]; if (!/^(S[0-9A-F]{3}|U\d{4})$/.test(code ?? '')) bad();
      return { k: 'abendcc', step, code, neg: op === '¬=' };
    }
    let value = true;
    if (REL[toks[p]] === '=' || REL[toks[p]] === '¬=') {
      const neg = REL[toks[p]] === '¬='; p++;
      const v = toks[p++]; if (v !== 'TRUE' && v !== 'FALSE') bad();
      value = (v === 'TRUE') !== neg;
    }
    return { k: kw.toLowerCase(), step, value };
  }
  const e = or();
  if (p < toks.length) bad();
  return e;
}
export const mentionsAbend = e => !e ? false : e.k === 'abend' || e.k === 'abendcc' || e.k === 'run' || mentionsAbend(e.a) || mentionsAbend(e.b);

/* ---- the job */

export function convert(text, { proclib = {}, symbols: system = {} } = {}) {
  // The procedure library: a table of members, or a function that looks in the libraries JCLLIB names.
  const findProc = name => typeof proclib === 'function' ? proclib(name, job?.jcllib ?? []) : proclib[name];
  const listing = [], messages = [], warnings = [];
  let number = 0;
  const list = (kind, card, num = true) => {
    const tag = kind === 'XX' ? 'XX' : kind === '++' ? '++' : kind === 'X/' ? 'X/' : '//';
    const body = card.startsWith('//') ? card.slice(2) : card.slice(2);
    listing.push(num ? `${pad(++number, 9)} ${tag}${body}` : `          ${tag}${body}`);
    return number;
  };
  const fail = (msg, at) => { throw new JclError(msg, at); };

  let stmts;
  stmts = readCards(text);
  const firstReal = stmts.find(s => s.kind === 'stmt');
  if (!firstReal || firstReal.op !== 'JOB') fail('THE FIRST STATEMENT IS NOT A JOB STATEMENT. A JOB STARTS WITH //NAME JOB', { line: firstReal?.line ?? 1 });

  const symbols = { ...system };
  const job = { name: firstReal.name, params: {}, acct: '', programmer: '', items: [], procs: {}, order: [], dsnames: new Set() };
  if (!job.name) fail('IEFC662I THE JOB STATEMENT NEEDS A NAME IN COLUMN 3', { line: firstReal.line });
  const stack = [job.items];
  const blocks = [];
  let step = null, call = null, lastDD = null, ended = false;
  const steps = new Map();      // name -> step, to check references

  const queue = [...stmts];
  const inProcs = {};
  while (queue.length) {
    const s = queue.shift();
    if (ended) break;
    if (s.kind === 'comment') { listing.push(`          ***${s.text.slice(3)}`); continue; }
    if (s.kind === 'jes2') { listing.push(`          ${s.text}`); continue; }
    if (s.kind === 'null') { ended = true; break; }
    // In-stream procedure definitions are kept, not run.
    if (s.op === 'PROC') {
      if (!s.name) fail('IEFC662I AN IN-STREAM PROC NEEDS A NAME', s);
      const body = [s];
      s.lines.forEach((c, i) => list('//', c, i === 0));
      for (;;) {
        const t = queue.shift();
        if (!t) fail(`PROC ${s.name} HAS NO PEND`, s);
        if (t.kind === 'comment') { listing.push(`          ***${t.text.slice(3)}`); continue; }
        if (t.kind !== 'stmt') continue;
        t.lines.forEach((c, i) => list('//', c, i === 0));
        if (t.op === 'PEND') break;
        if (t.op === 'PROC') fail('A PROC CANNOT BE DEFINED INSIDE ANOTHER PROC', t);
        body.push(t);
      }
      inProcs[s.name] = body;
      continue;
    }
    const sub = substitute(s.operands, symbols);
    s.lines.forEach((c, i) => list('//', c, i === 0));
    const here = { line: s.line, stmt: number };
    if (sub.changed) listing.push(`          IEFC653I SUBSTITUTION JCL - ${s.op === 'IF' ? s.operands : sub.text}`.replace(/(.{1,})/, '$1'));
    if (sub.unknown.length && s.op !== 'SET') fail(`IEFC627I INCORRECT USE OF AMPERSAND (&) IN THE ${s.op} STATEMENT: &${sub.unknown[0]} IS NOT DEFINED`, here);
    const ops = s.op === 'IF' ? null : parseOperands(sub.text, { line: s.line, number });
    switch (s.op) {
      case 'JOB': {
        if (job.started) fail('A SECOND JOB STATEMENT. ONE JOB AT A TIME HERE', here);
        job.started = true;
        job.acct = show(ops.positional[0]); job.programmer = ops.positional[1] ? unquote(ops.positional[1]) : '';
        for (const [k, v] of Object.entries(ops.keyword)) job.params[k] = v;
        job.cond = ops.keyword.COND ? parseCond(ops.keyword.COND, here) : null;
        if (job.cond && (job.cond.even || job.cond.only)) fail('IEFC632I EVEN AND ONLY ARE NOT ALLOWED ON THE JOB STATEMENT', here);
        job.typrun = ops.keyword.TYPRUN ? show(ops.keyword.TYPRUN) : '';
        break;
      }
      case 'SET':
        for (const [k, v] of Object.entries(ops.keyword)) symbols[k] = symbolValue(v);
        break;
      case 'JCLLIB': job.jcllib = items(ops.keyword.ORDER).map(show); break;
      case 'INCLUDE': {
        const member = show(ops.keyword.MEMBER);
        const got = findProc(member);
        if (got === undefined) fail(`INCLUDE GROUP ${member} WAS NOT FOUND IN THE PROCLIB`, here);
        queue.unshift(...readCards(got));
        break;
      }
      case 'EXEC': {
        finish();
        if (!s.name) warnings.push(`STATEMENT ${number}: A STEP WITHOUT A NAME CANNOT BE NAMED IN COND OR IF`);
        const pgm = ops.keyword.PGM ? show(ops.keyword.PGM) : null;
        const proc = ops.keyword.PROC ? show(ops.keyword.PROC) : !pgm && ops.positional[0] ? show(ops.positional[0]) : null;
        if (!pgm && !proc) fail('EXEC NEEDS PGM= OR THE NAME OF A PROCEDURE', here);
        if (pgm && proc) fail('EXEC CANNOT HAVE BOTH PGM= AND A PROCEDURE', here);
        if (pgm && pgm.startsWith('*.')) fail('PGM=*.STEP.DD (A PROGRAM FROM A DATA SET) IS NOT SUPPORTED HERE', here);
        if (pgm) {
          step = makeStep(s.name, pgm, ops, here);
          stack.at(-1).push(step);
        } else {
          call = { name: s.name, proc, ops, here, overrides: [], stmt: s };
        }
        lastDD = null;
        break;
      }
      case 'DD': {
        if (!step && !call && (s.name === 'JOBLIB' || s.name === 'JOBCAT')) { job.joblib = makeDD(s, ops, here); lastDD = job.joblib; break; }
        if (!step && !call) fail('A DD STATEMENT BEFORE ANY EXEC. ONLY JOBLIB CAN GO THERE', here);
        const dd = makeDD(s, ops, here);
        if (!s.name) {
          if (!lastDD) fail('A DD WITHOUT A NAME (A CONCATENATION) HAS NOTHING TO FOLLOW', here);
          lastDD.concat.push(dd); break;
        }
        if (call) { call.overrides.push(dd); lastDD = dd; break; }
        if (step.dds.some(d => d.name === dd.name)) fail(`DUPLICATE DDNAME ${dd.name} IN STEP ${step.name}`, here);
        step.dds.push(dd); lastDD = dd;
        break;
      }
      case 'IF': {
        finish();
        const node = { k: 'if', expr: parseIf(sub.text, here), then: [], else: null, name: s.name, text: sub.text.trim(), line: s.line, stmt: number };
        stack.at(-1).push(node); stack.push(node.then); blocks.push(node);
        break;
      }
      case 'ELSE': {
        finish();
        const node = blocks.at(-1);
        if (!node || node.else) fail('ELSE WITHOUT A MATCHING IF', here);
        stack.pop(); node.else = []; stack.push(node.else);
        break;
      }
      case 'ENDIF': {
        finish();
        if (!blocks.length) fail('ENDIF WITHOUT A MATCHING IF', here);
        blocks.pop(); stack.pop();
        break;
      }
      case 'PEND': fail('PEND WITHOUT A PROC', here); break;
      default:
        if (!IGNORED.has(s.op)) fail(`IEFC605I UNIDENTIFIED OPERATION FIELD ${s.op}`, here);
    }
  }
  finish();
  if (blocks.length) fail(`IF STATEMENT ${blocks.at(-1).stmt} HAS NO ENDIF`, { line: blocks.at(-1).line });
  job.steps = [];
  walk(job.items, st => job.steps.push(st));
  if (!job.steps.length) fail('THE JOB HAS NO STEPS (NO EXEC STATEMENTS)', { line: firstReal.line });
  if (job.steps.length > 255) fail('MORE THAN 255 STEPS', {});
  // Names used in COND and IF must be steps that come earlier.
  const seen = [];
  walkAll(job.items, (node) => {
    if (node.k === 'step') {
      for (const t of node.cond?.tests ?? []) if (t.step && !resolveStep(t.step, seen)) warnings.push(`STEP ${node.name}: COND REFERS TO ${t.step}, WHICH IS NOT AN EARLIER STEP. THAT TEST IS IGNORED`);
      seen.push(node);
    } else checkIf(node.expr, seen, warnings, node);
  });
  job.listing = listing; job.warnings = warnings; job.symbols = symbols;
  return job;

  function finish() {
    if (call) {
      const expanded = expand(call, 1);
      stack.at(-1).push(...expanded);
      call = null;
    }
    step = null;
  }

  function makeStep(name, pgm, ops, here, procstep = null, parent = null) {
    const st = { k: 'step', name: parent ? `${parent}.${name}` : name, stepname: parent ?? name, procstep: parent ? name : null, pgm, dds: [], line: here.line, stmt: here.stmt };
    st.parm = ops.keyword.PARM ? (ops.keyword.PARM.kind === 'list' ? items(ops.keyword.PARM).map(x => x ? unquote(x) : '').join(',') : unquote(ops.keyword.PARM)) : '';
    st.cond = parseCond(ops.keyword.COND, here);
    st.time = ops.keyword.TIME ? show(ops.keyword.TIME) : null;
    st.region = ops.keyword.REGION ? show(ops.keyword.REGION) : null;
    if (st.parm.length > 100) throw new JclError('IEFC642I EXCESSIVE PARAMETER LENGTH IN THE PARM FIELD (THE MOST IS 100)', here);
    return st;
  }

  function makeDD(s, ops, here) {
    const name = s.name;
    const dd = { name, ops, positional: ops.positional, kw: { ...ops.keyword }, concat: [], line: s.line, stmt: here.stmt, data: s.data ?? null, generated: !!s.generated };
    return dd;
  }

  function expand(c, depth) {
    if (depth > 15) fail('PROCEDURES NEST MORE THAN 15 DEEP', c.here);
    const instream = inProcs[c.proc], text = instream ? undefined : findProc(c.proc);
    if (!instream && text === undefined) fail(`IEFC612I PROCEDURE ${c.proc} WAS NOT FOUND`, c.here);
    const body = instream ?? readCards(text).filter(s => s.kind === 'stmt' && s.op !== 'PEND');
    const tag = instream ? '++' : 'XX';
    const procStmt = body[0];
    if (!procStmt || procStmt.op !== 'PROC') fail(`${c.proc} DOES NOT START WITH A PROC STATEMENT`, c.here);
    // Symbols: the job's, then the PROC statement's defaults, then the EXEC's overrides.
    const syms = { ...symbols };
    const defaults = parseOperands(procStmt.operands, procStmt);
    for (const [k, v] of Object.entries(defaults.keyword)) syms[k] = symbolValue(v);
    const execParams = {};
    for (const [k, v] of Object.entries(c.ops.keyword)) {
      const base = k.split('.')[0];
      if (EXEC_PARAMS.has(base)) execParams[k] = v;
      else {
        if (!(k in defaults.keyword) && !(k in symbols)) warnings.push(`IEFC657I THE SYMBOL ${k} WAS NOT USED`);
        syms[k] = symbolValue(v);
      }
    }
    if (!instream) procStmt.lines.forEach((card, i) => list(tag, card, i === 0));
    else list(tag, procStmt.lines[0]);
    const made = [], innerStack = [made], innerBlocks = [];
    let st = null;
    const used = new Set();
    for (const s of body.slice(1)) {
      if (s.kind !== 'stmt') continue;
      const r = substitute(s.operands, syms);
      r.used.forEach(u => used.add(u));
      s.lines.forEach((card, i) => list(tag, card, i === 0));
      if (r.changed) listing.push(`          IEFC653I SUBSTITUTION JCL - ${r.text}`);
      if (r.unknown.length) fail(`IEFC627I INCORRECT USE OF AMPERSAND (&) IN PROC ${c.proc}: &${r.unknown[0]} IS NOT DEFINED`, { line: c.here.line, stmt: number });
      const here = { line: c.here.line, stmt: number };
      if (s.op === 'IF') { const n = { k: 'if', expr: parseIf(r.text, here), then: [], else: null, text: r.text.trim(), line: c.here.line, stmt: number }; innerStack.at(-1).push(n); innerStack.push(n.then); innerBlocks.push(n); st = null; continue; }
      if (s.op === 'ELSE') { const n = innerBlocks.at(-1); if (!n) fail('ELSE WITHOUT IF IN A PROC', here); innerStack.pop(); n.else = []; innerStack.push(n.else); st = null; continue; }
      if (s.op === 'ENDIF') { if (!innerBlocks.pop()) fail('ENDIF WITHOUT IF IN A PROC', here); innerStack.pop(); st = null; continue; }
      const ops = parseOperands(r.text, { line: c.here.line, number });
      if (s.op === 'EXEC') {
        const pgm = ops.keyword.PGM ? show(ops.keyword.PGM) : null;
        if (!pgm) {
          const inner = { name: s.name, proc: ops.keyword.PROC ? show(ops.keyword.PROC) : show(ops.positional[0]), ops, here, overrides: [] };
          const nested = expand(inner, depth + 1);
          // A step inside a nested procedure is named by the outer step.
          nested.forEach(n => walk([n], x => { x.name = `${c.name}.${x.name}`; }));
          innerStack.at(-1).push(...nested); st = null; continue;
        }
        st = makeStep(s.name, pgm, ops, here, s.name, c.name);
        st.inProc = c.proc;
        innerStack.at(-1).push(st);
      } else if (s.op === 'DD') {
        if (!st) fail(`DD BEFORE EXEC IN PROC ${c.proc}`, here);
        const dd = makeDD(s, ops, here);
        if (!s.name) { const last = st.dds.at(-1); if (!last) fail('CONCATENATION WITH NOTHING TO FOLLOW', here); last.concat.push(dd); }
        else st.dds.push(dd);
      } else if (!IGNORED.has(s.op) && s.op !== 'SET') fail(`IEFC605I UNIDENTIFIED OPERATION FIELD ${s.op} IN PROC ${c.proc}`, here);
    }
    for (const k of Object.keys(defaults.keyword)) if (!used.has(k)) warnings.push(`IEFC657I THE SYMBOL ${k} WAS NOT USED IN PROC ${c.proc}`);
    const flat = []; walk(made, x => flat.push(x));
    if (!flat.length) fail(`PROC ${c.proc} HAS NO STEPS`, c.here);
    const byProcstep = name => flat.find(x => x.procstep === name);
    // EXEC overrides: PARM= is for the first step only, COND= for every step.
    for (const [k, v] of Object.entries(execParams)) {
      const [base, ps] = k.split('.');
      const targets = ps ? [byProcstep(ps) ?? fail(`IEFC609I PROCSTEP ${ps} WAS NOT FOUND IN PROC ${c.proc}`, c.here)] : base === 'PARM' ? flat : flat;
      for (const t of targets) {
        if (base === 'PARM') t.parm = !ps && t !== flat[0] ? '' : (v ? (v.kind === 'list' ? items(v).map(x => x ? unquote(x) : '').join(',') : unquote(v)) : '');
        else if (base === 'COND') t.cond = parseCond(v, c.here);
        else if (base === 'TIME') t.time = v ? show(v) : null;
        else if (base === 'REGION') t.region = v ? show(v) : null;
      }
    }
    // DD overrides: //PROCSTEP.DDNAME changes the DD of that name, or adds one.
    for (const o of c.overrides) {
      const [ps, ddname] = o.name.includes('.') ? o.name.split('.') : [flat[0].procstep, o.name];
      const t = byProcstep(ps) ?? fail(`IEFC609I PROCSTEP ${ps} WAS NOT FOUND IN PROC ${c.proc}`, { line: o.line, stmt: o.stmt });
      const old = t.dds.find(d => d.name === ddname);
      o.name = ddname;
      if (!old) { t.dds.push(o); continue; }
      // Keywords given replace, a keyword given with no value is taken away, and DD * or DUMMY replace the lot.
      if (o.positional.length) { old.positional = o.positional; if (o.data) old.data = o.data; if (o.positional[0]?.text === '*' || o.positional[0]?.text === 'DATA') { old.kw = {}; } }
      for (const [k, v] of Object.entries(o.kw)) { if (v === null) delete old.kw[k]; else old.kw[k] = v; }
      if (o.data) old.data = o.data;
      if (o.kw.DSN || o.kw.DSNAME || o.kw.SYSOUT) { if (!o.positional.length && old.positional[0]?.text === 'DUMMY') old.positional = []; }
      if (o.kw.SYSOUT) { delete old.kw.DSN; delete old.kw.DSNAME; delete old.kw.DISP; }
      if (o.kw.DSN || o.kw.DSNAME) delete old.kw.SYSOUT;
      if (o.concat.length) old.concat = o.concat;
      old.overridden = true;
    }
    return made;
  }
}

function walk(nodes, fn) {
  for (const n of nodes) {
    if (n.k === 'step') fn(n);
    else { walk(n.then, fn); if (n.else) walk(n.else, fn); }
  }
}
function walkAll(nodes, fn) {
  for (const n of nodes) {
    fn(n);
    if (n.k === 'if') { walkAll(n.then, fn); if (n.else) walkAll(n.else, fn); }
  }
}

/** STEP1, or STEP1.PROCSTEP, or just PROCSTEP inside the same procedure. */
export function resolveStep(ref, earlier) {
  const r = ref.toUpperCase();
  return earlier.findLast(s => s.name === r) ?? earlier.findLast(s => s.procstep && `${s.stepname}.${s.procstep}` === r) ?? earlier.findLast(s => s.procstep === r && !r.includes('.')) ?? null;
}

function checkIf(e, seen, warnings, node) {
  if (!e) return;
  if (e.step && !resolveStep(e.step, seen)) warnings.push(`THE IF AT STATEMENT ${node.stmt} REFERS TO ${e.step}, WHICH IS NOT AN EARLIER STEP`);
  checkIf(e.a, seen, warnings, node); checkIf(e.b, seen, warnings, node);
}
