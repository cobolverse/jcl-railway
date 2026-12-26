// Running a job: the initiator. For each step it decides whether the step runs
// (COND, IF/THEN/ELSE, an earlier abend), allocates the DD statements, finds
// the program, runs it, and carries out each DISP. It writes the job log the
// way JES2 does, and an event for each step, which the railway draws.

import { convert, resolveStep, mentionsAbend } from './convert.js';
import { JclError, show, items, unquote, sub } from './parse.js';
import { UTILITIES } from './utilities.js';
import { makeDataset } from './system.js';
import { Abend, build, execute, shape } from '../cobol/run.js';

const TRACK = 56664;          // bytes on a 3390 track
const two = n => String(n).padStart(2, '0');
const DSN = /^[A-Z@#$][A-Z0-9@#$-]{0,7}(\.[A-Z@#$][A-Z0-9@#$-]{0,7})*$/;

class AllocError extends Error { constructor(lines) { super(lines[0]); this.lines = lines; } }

export function runJob(text, system, { now = new Date(), user = 'RAILUSR', jobNumber = 1 + Math.floor(Math.random() * 9999) } = {}) {
  const jobid = `JOB${String(jobNumber).padStart(5, '0')}`;
  const clock = new Date(now);
  const hms = () => `${two(clock.getHours())}.${two(clock.getMinutes())}.${two(clock.getSeconds())}`;
  const yyddd = () => { const s = new Date(clock.getFullYear(), 0, 0); return `${String(clock.getFullYear()).slice(2)}${String(Math.floor((clock - s) / 864e5)).padStart(3, '0')}`; };
  const msglg = [], sysmsg = [], spool = [], events = [];
  const log = s => msglg.push(`${hms()} ${jobid}  ${s}`);
  const before = system.list().map(d => ({ dsn: d.dsn, cataloged: d.cataloged, records: d.records.length, dsorg: d.dsorg }));

  const proclib = (name, order) => {
    for (const lib of [...order, 'SYS1.PROCLIB', 'RAIL.PROCLIB']) {
      const d = system.lookup(lib);
      if (d?.members?.[name]) return d.members[name].join('\n');
    }
    return undefined;
  };
  let job;
  const results = [];           // steps that were reached, in order
  const passed = new Map();     // dsn -> { ds, isNew }
  const temps = new Map();      // &&NAME -> system name
  let jobAbend = null, terminated = null, maxcc = 0, jclFailed = false, unnamed = 0;
  const allocsOf = new Map();   // step name -> allocations, for *.STEP.DD
  const header = name => {
    msglg.push('                    J E S 2  J O B  L O G  --  S Y S T E M  R A I L  --  N O D E  R A I L W A Y');
    msglg.push('');
    msglg.push(`${hms()} ${jobid} ---- ${clock.toLocaleDateString('en-US', { weekday: 'long' }).toUpperCase().padEnd(9)} ${two(clock.getDate())} ${clock.toLocaleDateString('en-US', { month: 'short' }).toUpperCase()} ${clock.getFullYear()} ----`);
    log(`IRR010I  USERID ${user.padEnd(8)} IS ASSIGNED TO THIS JOB.`);
    if (name) log(`$HASP373 ${name.padEnd(8)} STARTED - INIT 1    - CLASS ${job?.params?.CLASS ? show(job.params.CLASS) : 'A'}        - SYS RAIL`);
  };
  try {
    job = convert(text, { proclib, symbols: { SYSUID: user, JOBNAME: '' } });
  } catch (e) {
    if (!(e instanceof JclError)) throw e;
    const name = /^\/\/(\S+)\s+JOB\b/m.exec(text)?.[1]?.toUpperCase() ?? 'NONAME';
    header(null);
    log(`IEFC452I ${name} - JOB NOT RUN - JCL ERROR`);
    log(`$HASP395 ${name.padEnd(8)} ENDED - JCL ERROR`);
    const jcl = [];
    text.split('\n').forEach((c, i) => jcl.push(`${String(i + 1).padStart(9)} ${c}`));
    sysmsg.push(`${String(e.stmt || e.line).padStart(9)} ${e.message}`);
    return { name, jobid, result: 'JCL ERROR', rc: null, abend: null, error: e.message, errorLine: e.line, steps: [], events: [{ k: 'jclerror', message: e.message, line: e.line }], spool: [{ dd: 'JESMSGLG', lines: msglg }, { dd: 'JESJCL', lines: jcl }, { dd: 'JESYSMSG', lines: sysmsg }], before, after: before, items: [] };
  }

  header(job.name);
  job.warnings.forEach(w => sysmsg.push(`          ${w}`));
  if (job.typrun === 'SCAN') {
    log(`$HASP395 ${job.name.padEnd(8)} ENDED - TYPRUN=SCAN, NOTHING RAN`);
    return finish('SCANNED');
  }
  log(`IEF403I ${job.name} - STARTED - TIME=${hms()}`);
  log('-                                         --TIMINGS (MINS.)--');
  log('-JOBNAME  STEPNAME PROCSTEP    RC   EXCP    CPU    SRB  CLOCK   SERV');


  execItems(job.items, { taken: true, abendOk: false, why: null });

  // Passed data sets nobody took: temporary and new ones go, old ones stay.
  const scrapped = [];
  for (const [dsn, p] of passed) {
    if (p.ds.temp || p.isNew) { system.scratch(dsn, 'END'); sysmsg.push(`IEF285I   ${dsn.padEnd(44)} DELETED`); scrapped.push(dsn); }
    else sysmsg.push(`IEF285I   ${dsn.padEnd(44)} KEPT`);
  }
  let result;
  if (jclFailed) { log(`IEF453I ${job.name} - JOB FAILED - JCL ERROR - TIME=${hms()}`); log(`$HASP395 ${job.name.padEnd(8)} ENDED - JCL ERROR`); result = 'JCL ERROR'; }
  else {
    log(`IEF404I ${job.name} - ENDED - TIME=${hms()}`);
    if (jobAbend) { log(`$HASP395 ${job.name.padEnd(8)} ENDED - ABEND=${jobAbend.code}`); result = `ABEND=${jobAbend.code}`; }
    else { log(`$HASP395 ${job.name.padEnd(8)} ENDED - RC=${String(maxcc).padStart(4, '0')}`); result = `RC=${String(maxcc).padStart(4, '0')}`; }
  }
  events.push({ k: 'end', result, rc: maxcc, abend: jobAbend?.code ?? null, scrapped, terminated });
  return finish(result);

  function finish(res) {
    const jcl = [...job.listing];
    const after = system.list().map(d => ({ dsn: d.dsn, cataloged: d.cataloged, records: d.records.length, dsorg: d.dsorg }));
    return {
      name: job.name, jobid, result: res, rc: jclFailed ? null : maxcc, abend: jobAbend?.code ?? null, steps: results, events,
      spool: [{ dd: 'JESMSGLG', lines: msglg }, { dd: 'JESJCL', lines: jcl }, { dd: 'JESYSMSG', lines: sysmsg }, ...spool],
      before, after, items: job.items, job,
    };
  }

  /* ---- what runs */

  function execItems(nodes, ctx) {
    for (const n of nodes) {
      if (n.k === 'step') execStep(n, ctx);
      else {
        const prior = results.filter(r => r.status === 'ran');
        const val = ctx.taken && !jclFailed && !terminated ? evalIf(n.expr) : false;
        const m = mentionsAbend(n.expr);
        events.push({ k: 'if', text: n.text, value: val, taken: ctx.taken });
        execItems(n.then, { taken: ctx.taken && val, abendOk: ctx.abendOk || (m && val), why: ctx.taken && !val ? `IF ${n.text} WAS FALSE` : ctx.why });
        if (n.else) execItems(n.else, { taken: ctx.taken && !val, abendOk: ctx.abendOk || (m && !val), why: ctx.taken && val ? `IF ${n.text} WAS TRUE, SO THE ELSE WAS SKIPPED` : ctx.why });
        void prior;
      }
    }
  }

  function evalIf(e) {
    const ran = results.filter(r => r.status === 'ran');
    const find = ref => { const s = resolveStep(ref, results.map(r => r.step)); return s ? results.find(r => r.step === s) : null; };
    const cmp = (a, op, b) => ({ '>': a > b, '>=': a >= b, '=': a === b, '<': a < b, '<=': a <= b, '¬=': a !== b }[op]);
    switch (e.k) {
      case 'and': return evalIf(e.a) && evalIf(e.b);
      case 'or': return evalIf(e.a) || evalIf(e.b);
      case 'not': return !evalIf(e.a);
      case 'rc': {
        if (e.step) { const r = find(e.step); return !!r && r.status === 'ran' && !r.abend && cmp(r.rc, e.op, e.n); }
        const ok = ran.filter(r => !r.abend);
        return cmp(ok.length ? Math.max(...ok.map(r => r.rc)) : 0, e.op, e.n);
      }
      case 'abend': { const any = e.step ? !!find(e.step)?.abend : ran.some(r => r.abend); return any === e.value; }
      case 'abendcc': { const hit = (e.step ? [find(e.step)].filter(Boolean) : ran).some(r => r.abend === e.code); return e.neg ? !hit : hit; }
      case 'run': { const r = find(e.step); return (!!r && r.status === 'ran') === e.value; }
    }
    return false;
  }

  function condBypass(step) {
    // COND=(code,op[,stepname]): the step is bypassed if the test is true.
    const c = step.cond;
    if (!c) return null;
    const ran = results.filter(r => r.status === 'ran' && !r.abend);
    for (const t of c.tests) {
      const against = t.step ? [results.find(r => r.step === resolveStep(t.step, results.map(x => x.step)))].filter(r => r && r.status === 'ran' && !r.abend) : ran;
      for (const r of against) {
        const hit = { GT: t.code > r.rc, GE: t.code >= r.rc, EQ: t.code === r.rc, LT: t.code < r.rc, LE: t.code <= r.rc, NE: t.code !== r.rc }[t.op];
        if (hit) return `COND=(${t.code},${t.op}${t.step ? ',' + t.step : ''}) WAS TRUE: ${t.code} ${t.op} ${r.rc} FROM ${r.name}`;
      }
    }
    return null;
  }

  function execStep(step, ctx) {
    const rec = { step, name: step.name, stepname: step.stepname, procstep: step.procstep, pgm: step.pgm, status: null, rc: null, abend: null, reason: '', dds: [], inputs: [], outputs: [], messages: [] };
    results.push(rec);
    const label = step.procstep ? `${step.stepname.padEnd(8)} ${step.procstep}` : step.stepname;
    const bypass = (status, reason, msg) => {
      rec.status = status; rec.reason = reason;
      sysmsg.push(msg);
      log(`-${job.name.padEnd(8)} ${(step.stepname ?? '').padEnd(8)} ${(step.procstep ?? '').padEnd(8)} FLUSH      0    .00    .00    .00      0`);
      events.push({ k: 'step', rec });
    };
    if (jclFailed) { rec.status = 'notrun'; rec.reason = 'THE JOB HAD ALREADY FAILED WITH A JCL ERROR'; events.push({ k: 'step', rec }); return; }
    if (terminated) return bypass('jobcond', terminated, `IEF272I ${job.name} ${label} - STEP WAS NOT EXECUTED.`);
    if (!ctx.taken) return bypass('if', ctx.why, `IEF206I ${job.name} ${label} - STEP WAS NOT RUN BECAUSE OF CONDITIONAL STATEMENT`);
    const abended = results.some(r => r.abend);
    if (abended && !step.cond?.even && !step.cond?.only && !ctx.abendOk) return bypass('flush', 'AN EARLIER STEP ABENDED, AND THIS ONE HAS NO COND=EVEN OR COND=ONLY', `IEF272I ${job.name} ${label} - STEP WAS NOT EXECUTED.`);
    if (!abended && step.cond?.only) return bypass('cond', 'COND=ONLY: IT RUNS ONLY AFTER AN ABEND, AND THERE WAS NONE', `IEF202I ${job.name} ${label} - STEP WAS NOT RUN BECAUSE OF CONDITION CODES`);
    const why = condBypass(step);
    if (why) return bypass('cond', why, `IEF202I ${job.name} ${label} - STEP WAS NOT RUN BECAUSE OF CONDITION CODES`);

    // Allocation.
    sysmsg.push(`IEF236I ALLOC. FOR ${job.name} ${label}`);
    const allocs = [];
    try {
      for (const dd of step.dds) allocs.push(allocate(dd, step, allocs));
      if (job.joblib && !allocs.some(a => a.dd === 'STEPLIB')) allocs.push({ ...allocate({ ...job.joblib, name: 'JOBLIB' }, step, allocs), hidden: true });
    } catch (e) {
      if (!(e instanceof AllocError)) throw e;
      e.lines.forEach(l => sysmsg.push(l));
      sysmsg.push(`IEF272I ${job.name} ${label} - STEP WAS NOT EXECUTED.`);
      rec.status = 'jcl'; rec.reason = e.lines[0];
      jclFailed = true;
      events.push({ k: 'step', rec });
      return;
    }
    allocsOf.set(step.name, allocs);
    for (const a of allocs) if (!a.hidden) sysmsg.push(`IEF237I ${a.kind === 'sysout' || a.kind === 'instream' ? 'JES2' : a.kind === 'dummy' ? 'DMY ' : unit(a.ds?.volser)} ALLOCATED TO ${a.dd}`);
    rec.dds = allocs;

    // The program.
    const start = hms();
    rec.status = 'ran';
    let abend = null, rc = 0;
    const consoleLines = [];
    try {
      rc = runProgram(step, allocs, rec, consoleLines);
    } catch (e) {
      if (e instanceof Abend) abend = e; else throw e;
    }
    clock.setSeconds(clock.getSeconds() + 1);
    consoleLines.forEach(l => log(`+${l}`));
    flush(allocs);
    if (abend) {
      rec.abend = abend.code; rec.abendDetail = abend.detail; jobAbend = jobAbend ?? abend;
      (abend.messages ?? []).forEach(m => sysmsg.push(m));
      if (abend.code.startsWith('S')) sysmsg.push(`IEA995I SYMPTOM DUMP OUTPUT  SYSTEM COMPLETION CODE=${abend.code.slice(1)}  REASON CODE=${abend.reason}`);
      else sysmsg.push(`IEA995I SYMPTOM DUMP OUTPUT  USER COMPLETION CODE=${abend.code.slice(1)}  REASON CODE=${abend.reason}`);
      if (abend.detail) sysmsg.push(`         ${abend.detail}`);
      sysmsg.push(`IEF450I ${job.name} ${label} - ABEND=${abend.code.startsWith('S') ? abend.code : 'S000'} ${abend.code.startsWith('U') ? abend.code : 'U0000'} REASON=${abend.reason}`);
      log(`IEF450I ${job.name} ${label} - ABEND=${abend.code.startsWith('S') ? abend.code : 'S000'} ${abend.code.startsWith('U') ? abend.code : 'U0000'} REASON=${abend.reason}`);
      log(`-${job.name.padEnd(8)} ${(step.stepname ?? '').padEnd(8)} ${(step.procstep ?? '').padEnd(8)} *${abend.code.padEnd(4)}     ${String(allocs.length * 3).padStart(2)}    .00    .00    .00     ${String(40 + allocs.length * 7).padStart(3)}`);
    } else {
      rec.rc = rc; maxcc = Math.max(maxcc, rc);
      sysmsg.push(`IEF142I ${job.name} ${label} - STEP WAS EXECUTED - COND CODE ${String(rc).padStart(4, '0')}`);
      log(`-${job.name.padEnd(8)} ${(step.stepname ?? '').padEnd(8)} ${(step.procstep ?? '').padEnd(8)}  ${two(rc)}     ${String(allocs.length * 3).padStart(2)}    .00    .00    .00     ${String(40 + allocs.length * 7).padStart(3)}`);
    }
    dispose(allocs, !!abend, rec);
    sysmsg.push(`IEF373I STEP/${(step.procstep ?? step.stepname).padEnd(8)}/START 20${yyddd()}.${start.slice(0, 5).replace('.', '')}`);
    sysmsg.push(`IEF032I STEP/${(step.procstep ?? step.stepname).padEnd(8)}/STOP  20${yyddd()}.${hms().slice(0, 5).replace('.', '')}`);
    sysmsg.push('        CPU:     0 HR  00 MIN  00.01 SEC    SRB:     0 HR  00 MIN  00.00 SEC');
    // JOB COND: the rest of the job stops if a test is true.
    if (!abend && job.cond) for (const t of job.cond.tests) {
      const hit = { GT: t.code > rc, GE: t.code >= rc, EQ: t.code === rc, LT: t.code < rc, LE: t.code <= rc, NE: t.code !== rc }[t.op];
      if (hit) { terminated = `THE JOB'S COND=(${t.code},${t.op}) WAS TRUE AFTER ${step.name} (RC ${rc})`; sysmsg.push(`IEF201I ${job.name} ${label} - JOB TERMINATED BECAUSE OF CONDITION CODES`); break; }
    }
    events.push({ k: 'step', rec });
  }

  /* ---- DD statements */

  function unit(volser = 'RAIL01') { return (0x0A80 + (parseInt(volser.slice(-1), 36) || 1)).toString(16).toUpperCase().padStart(4, '0'); }

  function tempName(name) {
    if (!temps.has(name)) temps.set(name, `SYS${yyddd()}.T${hms().replace(/\./g, '')}.RA000.${job.name}.${name || 'R' + String(++unnamed).padStart(7, '0')}`);
    return temps.get(name);
  }

  function allocate(dd, step, earlier) {
    const kw = dd.kw, pos = dd.positional;
    const where = `${job.name} ${step.procstep ? step.stepname + ' ' + step.procstep : step.stepname} ${dd.name}`;
    const base = { dd: dd.name, stmt: dd.stmt, concat: [], out: null };
    const one = (d, first) => {
      const k = d.kw, p = d.positional;
      const word = p[0]?.kind === 'atom' ? p[0].text : null;
      if (word === '*' || word === 'DATA') return { kind: 'instream', records: d.data ?? [], lrecl: 80, dsn: `${job.name}.${jobid}.${dd.name}` };
      const dsnv = k.DSN ?? k.DSNAME;
      let dsn = dsnv ? unquote(dsnv).toUpperCase() : null;
      if (word === 'DUMMY' || dsn === 'NULLFILE') return { kind: 'dummy', lrecl: lreclOf(k) ?? 80 };
      if (k.SYSOUT !== undefined) return { kind: 'sysout', class: k.SYSOUT ? show(k.SYSOUT) : '*', lrecl: lreclOf(k) ?? 133 };
      // DISP=(status,normal,abnormal)
      const disp = items(k.DISP).map(x => x ? show(x) : null);
      let [status, normal, abnormal] = [disp[0] || 'NEW', disp[1] || null, disp[2] || null];
      if (!['NEW', 'OLD', 'SHR', 'MOD'].includes(status)) throw new AllocError([`IEFC630I UNIDENTIFIED KEYWORD DISP=${status}: USE NEW, OLD, SHR OR MOD`]);
      let member = null, ref = null, temp = false;
      if (dsn && dsn.startsWith('*.')) {
        // A backward reference: *.DD, *.STEP.DD or *.STEP.PROCSTEP.DD
        const parts = dsn.slice(2).split('.');
        const ddn = parts.pop(), stepRef = parts.join('.');
        const owner = stepRef ? allocsOf.get(resolveStep(stepRef, results.map(r => r.step))?.name) : earlier;
        ref = owner?.find(a => a.dd === ddn);
        if (!ref || !ref.dsn) throw new AllocError([`IEF645I INVALID REFERBACK IN THE DSNAME FIELD: ${dsn}`]);
        dsn = ref.dsn; temp = ref.temp;
      }
      if (dsn) {
        const m = /^([^()]+)\(([^()]+)\)$/.exec(dsn);
        if (m) { dsn = m[1]; member = m[2]; }
        if (dsn.startsWith('&&') || (dsn.startsWith('&') && !dsn.startsWith('&&'))) { temp = true; dsn = tempName(dsn.replace(/^&&?/, '')); }
        else if (!temp && !DSN.test(dsn) || dsn.length > 44) throw new AllocError([`INVALID DATA SET NAME ${dsn}: QUALIFIERS OF 1-8 CHARACTERS, 44 IN ALL`]);
      } else {
        if (status !== 'NEW') throw new AllocError([`IEF210I ${where} - UNIT FIELD SPECIFIES INCORRECT DEVICE NAME: NO DSN, AND DISP=${status} NEEDS ONE`]);
        temp = true; dsn = tempName('');
      }
      const vol = sub(k.VOL ?? k.VOLUME, 'SER') ? show(sub(k.VOL ?? k.VOLUME, 'SER')) : null;
      let ds = null, isNew = false, received = false;
      if (status !== 'NEW') {
        if (passed.has(dsn)) { ds = passed.get(dsn).ds; received = true; }
        else ds = ref?.ds ?? (vol ? system.onVolume(dsn, vol) : system.lookup(dsn));
        if (!ds && status === 'MOD') status = 'NEW';
        else if (!ds) throw new AllocError([`IEF212I ${where} - DATA SET NOT FOUND`]);
        if (ds && member && first && ds.dsorg !== 'PO') throw new AllocError([`${where} - ${dsn} IS NOT A LIBRARY (DSORG=PS), SO MEMBER ${member} CANNOT BE IN IT`]);
      }
      if (status === 'NEW') {
        if (!temp && (system.lookup(dsn) || passed.has(dsn))) throw new AllocError([`IGD17101I DATA SET ${dsn} NOT DEFINED BECAUSE DUPLICATE NAME EXISTS IN CATALOG`, `IEF344I ${where} - ALLOCATION FAILED DUE TO DATA FACILITY SYSTEM ERROR`]);
        const space = parseSpace(k.SPACE);
        const pds = (space?.dir > 0) || /LIBRARY|PDS/.test(k.DSNTYPE ? show(k.DSNTYPE) : '') || sub(k.DCB, 'DSORG')?.text === 'PO' || k.DSORG?.text === 'PO';
        const dcb = ref && k.DCB?.kind === 'atom' && k.DCB.text.startsWith('*.') ? ref.ds : null;
        ds = makeDataset({ dsn, records: [], lrecl: lreclOf(k) ?? dcb?.lrecl ?? null, recfm: recfmOf(k) ?? 'FB', dsorg: pds ? 'PO' : 'PS', cataloged: false, space, temp, origin: step.name });
        ds.unset = ds.lrecl === null;
        isNew = true;
      }
      if (!normal) normal = isNew ? 'DELETE' : received ? 'PASS' : 'KEEP';
      if (!abnormal) abnormal = normal === 'PASS' ? (isNew ? 'DELETE' : 'KEEP') : normal;
      return { kind: 'ds', dsn, member, ds, status, normal, abnormal, isNew, temp, received, lrecl: ds.lrecl };
    };
    const first = one(dd, true);
    const a = { ...base, ...first };
    for (const c of dd.concat ?? []) a.concat.push(one(c, false));
    return a;
  }

  function lreclOf(k) { const l = k.LRECL ?? sub(k.DCB, 'LRECL'); return l ? +show(l) : null; }
  function recfmOf(k) { const r = k.RECFM ?? sub(k.DCB, 'RECFM'); return r ? show(r) : null; }
  function parseSpace(v) {
    if (!v) return null;
    const [u, q] = items(v);
    const unitName = u ? show(u) : 'TRK';
    const qs = items(q).map(x => x ? +show(x) : 0);
    const bytes = unitName === 'TRK' ? TRACK : unitName === 'CYL' ? 15 * TRACK : /^\d+$/.test(unitName) ? +unitName : TRACK;
    return { unit: unitName, primary: qs[0] ?? 1, secondary: qs[1] ?? 0, dir: qs[2] ?? 0, bytes };
  }
  function capacity(a) {
    const s = a.ds?.space;
    if (!s) return 100000;
    const lrecl = a.ds.lrecl || 80;
    return Math.floor((s.primary + 15 * s.secondary) * s.bytes / lrecl);
  }

  /* ---- the program */

  function runProgram(step, allocs, rec, consoleLines) {
    const get = dd => allocs.find(a => a.dd === dd);
    const pgm = step.pgm;
    const recordsOf = a => {
      const one = x => {
        if (x.kind === 'instream') return x.records;
        if (x.kind === 'dummy' || x.kind === 'sysout') return [];
        if (x.member) {
          const m = x.ds.members?.[x.member];
          if (!m) throw Object.assign(new Abend('S013', '00000018', `MEMBER ${x.member} IS NOT IN ${x.dsn}`), { messages: [`IEC141I 013-18,IGG0191B,${job.name},${step.stepname},${a.dd},${unit(x.ds.volser)},${x.ds.volser},${x.dsn}(${x.member})`] });
          return m;
        }
        if (x.ds.dsorg === 'PO') throw Object.assign(new Abend('S013', '00000020', `${x.dsn} IS A LIBRARY. NAME A MEMBER: ${x.dsn}(MEMBER)`), { messages: [`IEC141I 013-20,IGG0191B,${job.name},${step.stepname},${a.dd},${unit(x.ds.volser)},${x.ds.volser},${x.dsn}`] });
        return x.ds.records;
      };
      const all = [one(a), ...a.concat.map(one)].flat();
      rec.inputs.push({ dd: a.dd, dsn: a.dsn, kind: a.kind, records: all.length, temp: a.temp, received: a.received, member: a.member });
      return all;
    };
    const write = (a, r) => {
      if (a.kind === 'dummy') return;
      if (!a.out) a.out = [];
      if (a.kind === 'ds' && a.out.length >= capacity(a)) {
        const s = a.ds.space, code = s && s.secondary ? 'SB37' : 'SD37';
        throw Object.assign(new Abend(code, '00000004', `${a.dsn} IS FULL: SPACE=(${s.unit},(${s.primary}${s.secondary ? ',' + s.secondary : ''})) HOLDS ${capacity(a)} RECORDS OF ${a.ds.lrecl}`), { messages: [`IEC030I ${code.slice(1)}-04,IFG0554A,${job.name},${step.stepname},${a.dd},${unit(a.ds.volser)},${a.ds.volser},${a.dsn}`] });
      }
      a.out.push(r);
    };
    const io = {
      parm: step.parm, now: clock, step: step.name,
      has: dd => !!get(dd),
      read: dd => { const a = get(dd); if (!a) throw new Abend('S013', '00000010', `DD ${dd} IS MISSING`); return recordsOf(a); },
      write: (dd, r) => { const a = get(dd); if (!a) return; if (a.kind === 'ds' && a.ds.unset) { a.ds.lrecl = Math.max(a.ds.lrecl ?? 0, r.length); } write(a, r); },
      print: (dd, l) => { const a = get(dd); if (a) write(a, l); },
      member: dd => get(dd)?.member ?? null,
      // A new data set with no LRECL takes the input's, as DFSORT and IEBGENER do.
      inherit: (to, from) => { const a = get(to), b = get(from); if (a?.kind === 'ds' && a.ds.unset && b) { a.ds.lrecl = b.kind === 'ds' ? b.ds.lrecl : 80; a.ds.recfm = b.kind === 'ds' ? b.ds.recfm : 'FB'; a.ds.unset = false; } },
      writeMember: (dd, name, recs) => { const a = get(dd); if (!a || a.kind !== 'ds' || a.ds.dsorg !== 'PO') throw Object.assign(new Abend('S013', '00000014', `${dd} IS NOT A LIBRARY (DSORG=PO)`), { messages: [] }); a.ds.members[name] = recs; a.wroteMember = name; rec.outputs.push({ dd, dsn: `${a.dsn}(${name})`, records: recs.length, member: name }); },
      sys: {
        lookup: d => system.lookup(d), matching: p => system.matching(p), touch: (d, s) => system.touch(d, s),
        scratch: (d, s) => { system.scratch(d, s); rec.deleted = [...(rec.deleted ?? []), d]; },
      },
    };
    // Which program: STEPLIB, then JOBLIB, then the system's own.
    const libs = get('STEPLIB') ?? get('JOBLIB');
    let module = null;
    if (libs) for (const l of [libs, ...libs.concat]) { if (l.kind === 'ds' && l.ds.dsorg === 'PO' && l.ds.members[pgm]) { module = { lib: l.dsn, recs: l.ds.members[pgm] }; break; } }
    if (!module && UTILITIES[pgm]) { rec.kind = 'utility'; return UTILITIES[pgm].run(io); }
    if (!module) {
      const link = system.lookup('RAIL.LINKLIB');
      if (link?.members?.[pgm]) module = { lib: 'RAIL.LINKLIB', recs: link.members[pgm] };
    }
    if (!module) throw Object.assign(new Abend('S806', '00000004', `${pgm} IS NOT IN ${libs ? libs.dsn + ' (STEPLIB OR JOBLIB)' : 'THE LINK LIST, AND THERE IS NO STEPLIB'}`), { messages: [`CSV003I REQUESTED MODULE ${pgm} NOT FOUND`, `CSV028I ABEND806-04  JOBNAME=${job.name}  STEPNAME=${step.stepname}`] });
    rec.kind = 'cobol'; rec.lib = module.lib;
    const source = module.recs.filter(r => !r.startsWith('*COBGL')).map(r => r.trimEnd()).join('\n');
    const sh = shape(source, pgm);
    if (sh.error) throw Object.assign(new Abend('S106', '0000000F', `${pgm} IN ${module.lib} DIDN'T LOAD: LINE ${sh.line}: ${sh.error}`), { messages: [`CSV031I LIBRARY ACCESS FAILED FOR MODULE ${pgm}`] });
    const caps = { in: {}, out: {}, sysout: 500 }, inputs = {}, outputs = {};
    for (const f of sh.files) {
      const a = get(f.dd);
      if (f.input) {
        if (!a) { inputs[f.dd] = { missing: true }; caps.in[f.dd] = 1; }
        else {
          const recs = recordsOf(a);
          const lrecl = a.kind === 'instream' ? 80 : a.kind === 'ds' ? (a.member ? a.ds.lrecl : a.ds.lrecl) : f.length;
          if (a.kind === 'ds' && lrecl && lrecl !== f.length) throw Object.assign(new Abend('S013', '00000020', `${f.dd}: THE PROGRAM'S RECORD IS ${f.length} BYTES, ${a.dsn} HAS LRECL=${lrecl}`), { messages: [`IEC141I 013-20,IGG0191B,${job.name},${step.stepname},${f.dd},${unit(a.ds.volser)},${a.ds.volser},${a.dsn}`] });
          inputs[f.dd] = { records: recs }; caps.in[f.dd] = Math.max(1, recs.length);
        }
      }
      if (f.output) {
        if (!a) { outputs[f.dd] = { missing: true }; caps.out[f.dd] = 1; continue; }
        if (a.kind === 'ds') {
          if (a.ds.unset || !a.ds.lrecl) { a.ds.lrecl = f.length; a.ds.unset = false; }
          else if (a.ds.lrecl !== f.length) throw Object.assign(new Abend('S013', '00000020', `${f.dd}: THE PROGRAM'S RECORD IS ${f.length} BYTES, ${a.dsn} HAS LRECL=${a.ds.lrecl}`), { messages: [`IEC141I 013-20,IGG0191B,${job.name},${step.stepname},${f.dd},${unit(a.ds.volser)},${a.ds.volser},${a.dsn}`] });
        }
        outputs[f.dd] = {}; caps.out[f.dd] = Math.min(a.kind === 'ds' ? capacity(a) : 100000, 20000);
      }
    }
    const sysin = sh.sysin ? (get('SYSIN') ? recordsOf(get('SYSIN')) : null) : null;
    if (sh.sysin && sysin) caps.in.SYSIN = Math.max(1, sysin.length);
    const mod = build(source, { caps, name: pgm });
    if (mod.error) throw Object.assign(new Abend('S106', '0000000F', `${pgm} DIDN'T LOAD: LINE ${mod.line}: ${mod.error}`), { messages: [`CSV031I LIBRARY ACCESS FAILED FOR MODULE ${pgm}`] });
    const limit = timeLimit(step.time ?? (job.params.TIME ? show(job.params.TIME) : null));
    const r = execute(mod, { parm: step.parm, inputs, outputs, sysin, now: clock, limit });
    // What the program wrote goes back to the DDs.
    for (const [dd, o] of Object.entries(r.outputs)) {
      const a = get(dd); if (!a || !o.opened) continue;
      a.mode = o.mode;
      for (const line of o.records) {
        try { write(a, line); } catch (e) { r.abend = r.abend ?? e; break; }
      }
      if (o.full && !r.abend) {
        // The program's table filled: the data set is out of space.
        try { write(a, ''); } catch (e) { r.abend = e; }
      }
    }
    const so = get('SYSOUT');
    if (r.sysout.length) { if (so) r.sysout.forEach(l => write(so, l)); else spool.push({ dd: 'SYSOUT', step: step.name, lines: r.sysout, implicit: true }); }
    consoleLines.push(...r.console);
    rec.ticks = r.ticks;
    if (r.abend) throw r.abend;
    return r.rc;
  }

  function timeLimit(t) {
    if (!t) return 2e6;
    const [m, s] = t.replace(/[()]/g, '').split(',').map(x => +x || 0);
    if (m >= 1440 || t === 'NOLIMIT' || t === 'MAXIMUM') return 3e7;
    return Math.max(1e4, Math.min(3e7, (m * 60 + s) * 1e6));
  }

  /* ---- after the step: write what came out, then each DISP */

  function flush(allocs) {
    for (const a of allocs) {
      if (!a.out) continue;
      if (a.kind === 'sysout') { spool.push({ dd: a.dd, step: results.at(-1).name, lines: a.out.map(l => l.replace(/ +$/, '')), class: a.class }); continue; }
      if (a.kind !== 'ds') continue;
      const L = a.ds.lrecl ?? Math.max(1, ...a.out.map(r => r.length));
      if (!a.ds.lrecl) a.ds.lrecl = L;
      const fixed = a.out.map(r => (a.ds.recfm ?? 'FB').startsWith('V') ? r.replace(/ +$/, '') : r.padEnd(L).slice(0, L));
      if (a.member) { a.ds.members[a.member] = fixed; }
      else a.ds.records = a.status === 'MOD' || a.mode === 'extend' ? [...a.ds.records, ...fixed] : fixed;
      results.at(-1).outputs.push({ dd: a.dd, dsn: a.dsn + (a.member ? `(${a.member})` : ''), records: fixed.length, isNew: a.isNew, temp: a.temp, mode: a.status === 'MOD' || a.mode === 'extend' ? 'extend' : 'replace' });
    }
  }

  function dispose(allocs, abended, rec) {
    const say = (dsn, what, vol) => { sysmsg.push(`IEF285I   ${dsn.padEnd(44)} ${what}`); if (vol) sysmsg.push(`IEF285I   VOL SER NOS= ${vol}.`); };
    rec.dispositions = [];
    for (const a of allocs) {
      if (a.hidden) continue;
      if (a.kind === 'sysout') { say(`${user}.${job.name}.${jobid}.D${String(spool.length).padStart(7, '0')}.?`, 'SYSOUT'); rec.dispositions.push({ dd: a.dd, dsn: a.dd, action: 'SYSOUT' }); continue; }
      if (a.kind === 'instream') { say(`${user}.${job.name}.${jobid}.D${String(spool.length + 1).padStart(7, '0')}.?`, 'SYSIN'); rec.dispositions.push({ dd: a.dd, dsn: a.dsn, action: 'SYSIN' }); continue; }
      if (a.kind !== 'ds') continue;
      for (const x of [a, ...a.concat]) {
        if (x.kind !== 'ds') continue;
        let d = abended ? x.abnormal : x.normal;
        if (x.temp && (d === 'CATLG' || d === 'KEEP')) d = 'PASS';
        let action;
        switch (d) {
          case 'KEEP':
            if (x.isNew) { x.ds.cataloged = false; system.add(x.ds, rec.name); }
            passed.delete(x.dsn); action = 'KEPT'; break;
          case 'CATLG':
            if (x.isNew || !x.ds.cataloged) { x.ds.cataloged = true; system.add(x.ds, rec.name); action = 'CATALOGED'; }
            else action = 'KEPT';
            passed.delete(x.dsn); break;
          case 'UNCATLG':
            if (x.isNew) system.add({ ...x.ds, cataloged: false }, rec.name); else system.uncatalog(x.dsn, rec.name);
            passed.delete(x.dsn); action = 'UNCATALOGED'; break;
          case 'DELETE':
            system.scratch(x.dsn, rec.name); passed.delete(x.dsn); action = 'DELETED'; break;
          case 'PASS':
            passed.set(x.dsn, { ds: x.ds, isNew: x.isNew || passed.get(x.dsn)?.isNew }); action = 'PASSED'; break;
          default:
            action = `KEPT (DISP ${d} IS NOT KNOWN)`;
        }
        say(x.dsn, action, x.ds.volser);
        rec.dispositions.push({ dd: a.dd, dsn: x.dsn, action, temp: x.temp, isNew: x.isNew, records: x.member ? (x.ds.members[x.member]?.length ?? 0) : x.ds.records.length });
      }
    }
  }
}
