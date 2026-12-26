// The bridge between a batch COBOL program and cobgl.
//
// cobgl compiles COBOL to JavaScript, and its programs have no files: a program
// is called, works on its LINKAGE SECTION and returns. A batch program has
// SELECT, FD, OPEN, READ, WRITE and DISPLAY. The bridge rewrites those into
// what cobgl has, the way an access method does it on the real thing: the
// records of every input data set are loaded into the LINKAGE SECTION before
// the program is called (the freight is put on the train), a READ takes the
// next one, a WRITE puts one in an output table, and the system unloads the
// tables when the program returns. Nothing else in the program changes.
//
// Also rewritten: DISPLAY (to SYSOUT, or UPON CONSOLE to the job log), ACCEPT
// (from SYSIN, or the date and time), RETURN-CODE, STOP RUN, CALL "CEE3ABD"
// (a user abend), and numeric-edited pictures such as ZZ,ZZ9.99- and $$$9.99,
// which cobgl doesn't have.

import { cards, tokens, emit } from './source.js';
import { compile } from '../../vendor/cobgl/cobgl.js';

export class BridgeError extends Error { constructor(msg, line) { super(msg); this.line = line; } }

const VERBS = new Set(['ACCEPT', 'ADD', 'ALTER', 'CALL', 'CANCEL', 'CLOSE', 'COMPUTE', 'CONTINUE', 'DELETE', 'DISPLAY', 'DIVIDE', 'ELSE', 'EVALUATE',
  'EXIT', 'GO', 'GOBACK', 'IF', 'INITIALIZE', 'INSPECT', 'MOVE', 'MULTIPLY', 'OPEN', 'PERFORM', 'READ', 'RELEASE', 'RETURN', 'REWRITE', 'SEARCH',
  'SET', 'SORT', 'START', 'STOP', 'STRING', 'SUBTRACT', 'UNSTRING', 'WHEN', 'WRITE', 'NOT', 'AT', 'INVALID', 'THEN', 'END-OF-PAGE', 'ON']);
const isEnd = t => t && (t.kind === 'period' || (t.kind === 'word' && (VERBS.has(t.up) || t.up.startsWith('END-'))));

/* ---- the data division: items, their pictures, their sizes */

function parsePic(pic) {
  // 9(5)V99 -> 99999V99
  let p = pic.toUpperCase().replace(/(.)\((\d+)\)/g, (_, c, n) => c.repeat(+n));
  if (p.endsWith('.')) p = p.slice(0, -1);
  return p;
}
const EDIT = /[Z*,B0/+\-$.]|CR|DB/;
function describe(item) {
  const usage = item.usage;
  if (usage === 'COMP-1' || usage === 'COMP-2') return { type: 'float', size: usage === 'COMP-1' ? 4 : 8 };
  if (!item.pic) return { type: 'group' };
  const p = parsePic(item.pic);
  if (/^[XA]+$/.test(p)) return { type: 'alnum', size: p.length };
  if (/^S?[9VP]+$/.test(p)) {
    const signed = p.startsWith('S'), body = p.replace('S', ''), [ip, fp = ''] = body.split('V');
    const digits = (ip.match(/9/g) ?? []).length + (fp.match(/9/g) ?? []).length, scale = (fp.match(/9/g) ?? []).length;
    let size = digits;
    if (['COMP', 'COMP-4', 'COMP-5', 'BINARY', 'COMPUTATIONAL', 'COMPUTATIONAL-4', 'COMPUTATIONAL-5'].includes(usage)) size = digits <= 4 ? 2 : digits <= 9 ? 4 : 8;
    else if (usage === 'COMP-3' || usage === 'PACKED-DECIMAL' || usage === 'COMPUTATIONAL-3') size = Math.floor(digits / 2) + 1;
    return { type: 'num', digits, scale, signed, size, usage: usage ?? 'DISPLAY' };
  }
  if (/^[9ZB0/,.+\-$*CRDBV]+$/.test(p) && EDIT.test(p)) return { type: 'edited', pattern: p.replace('V', ''), size: p.replace('V', '').length };
  if (/^[X9AB0/]+$/.test(p)) return { type: 'alnum', size: p.length };
  return { type: 'unknown', size: p.length };
}

function dataItems(cs, from, to) {
  // Entries end at a period. Each knows its cards so a picture can be changed in place.
  const toks = tokens(cs, from, to);
  const entries = [];
  let cur = [];
  for (const t of toks) { cur.push(t); if (t.kind === 'period') { entries.push(cur); cur = []; } }
  if (cur.length) entries.push(cur);
  return entries;
}

function readEntry(e) {
  const t0 = e[0];
  const out = { line: t0.line, lastLine: e.at(-1).line, toks: e };
  if (t0.up === 'FD' || t0.up === 'SD') { out.fd = e[1]?.up; out.kind = t0.up; return out; }
  if (t0.kind !== 'num') { out.header = e.map(x => x.up).join(' '); return out; }
  out.level = +t0.t;
  let i = 1;
  if (e[i] && e[i].kind === 'word' && !['PIC', 'PICTURE', 'REDEFINES', 'OCCURS', 'VALUE', 'USAGE', 'COMP', 'COMP-3', 'COMP-5', 'BINARY'].includes(e[i].up)) { out.name = e[i].up; i++; }
  for (; i < e.length; i++) {
    const t = e[i];
    if (t.up === 'PIC' || t.up === 'PICTURE') {
      let j = i + 1; if (e[j]?.up === 'IS') j++;
      // A picture is one word on the card, but the tokenizer may have split it at parentheses or a comma.
      let pic = '', k = j;
      const start = e[j];
      while (k < e.length && e[k].kind !== 'period' && e[k].line === start.line && (k === j || e[k].adj)) { pic += e[k].t; k++; }
      // "PIC 9(5)." leaves the period as its own token; "PIC ZZ,ZZ9.99." keeps the inner periods.
      out.pic = pic; out.picTok = { line: start.line, col: start.col, len: pic.length };
      i = k - 1; continue;
    }
    if (t.up === 'REDEFINES') { out.redefines = e[++i]?.up; continue; }
    if (t.up === 'OCCURS') { out.occurs = +e[++i]?.t; if (e[i + 1]?.up === 'TO') { i += 2; out.occurs = +e[i].t; } continue; }
    if (t.up === 'VALUE' || t.up === 'VALUES') { out.value = true; out.valueTok = t; continue; }
    if (/^(COMP|COMPUTATIONAL)(-[0-9X]+)?$|^BINARY$|^PACKED-DECIMAL$|^DISPLAY$/.test(t.up)) { out.usage = t.up.replace('COMPUTATIONAL', 'COMP'); if (out.usage === 'COMP') out.usage = 'COMP'; }
  }
  return out;
}

function layout(entries) {
  // Levels into a tree, sizes from the bottom up.
  const roots = [], stack = [], byName = new Map();
  for (const en of entries) {
    if (!en.level || en.level === 88 || en.level === 66) continue;
    const item = { ...en, kids: [] };
    Object.assign(item, describe(item));
    if (en.level === 1 || en.level === 77) { roots.push(item); stack.length = 0; stack.push(item); }
    else {
      while (stack.length && stack.at(-1).level >= en.level) stack.pop();
      const parent = stack.at(-1);
      if (parent) { parent.kids.push(item); item.parent = parent; } else roots.push(item);
      stack.push(item);
    }
    if (item.name && item.name !== 'FILLER' && !byName.has(item.name)) byName.set(item.name, item);
  }
  const size = it => {
    if (it.kids.length) { let n = 0; for (const k of it.kids) { const s = size(k); if (!k.redefines) n += s; } it.type = 'group'; it.size = n; }
    return (it.size ?? 0) * (it.occurs || 1);
  };
  roots.forEach(size);
  return { roots, byName };
}

/* ---- the rewrite */

/** Turns a batch COBOL program into one cobgl can compile. `caps` sizes the tables: { in: {DD: n}, out: {DD: n}, sysout: n }. */
export function translate(source, { caps = {}, name = 'PROGRAM' } = {}) {
  const cs = cards(source);
  const find = re => cs.findIndex(c => !c.comment && re.test(c.text.trim().toUpperCase()));
  const procAt = find(/^PROCEDURE\s+DIVISION\b/);
  if (procAt < 0) throw new BridgeError('There is no PROCEDURE DIVISION.', 1);
  const envAt = find(/^ENVIRONMENT\s+DIVISION\b/), dataAt = find(/^DATA\s+DIVISION\b/);
  const out = cs.map(c => c.raw);
  const comment = i => { out[i] = (out[i].slice(0, 6).padEnd(6) + '*' + out[i].slice(7)); };

  // FILE-CONTROL: SELECT name ASSIGN TO ddname [FILE STATUS IS x]
  const files = [], fileByName = new Map();
  if (envAt >= 0) {
    const envEnd = dataAt >= 0 ? dataAt : procAt;
    const toks = tokens(cs, envAt + 1, envEnd);
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].up !== 'SELECT') continue;
      let j = i + 1; if (toks[j]?.up === 'OPTIONAL') j++;
      const f = { name: toks[j].up, line: toks[i].line, status: null };
      for (j++; j < toks.length && toks[j].kind !== 'period'; j++) {
        if (toks[j].up === 'ASSIGN') { j++; if (toks[j]?.up === 'TO') j++; const a = toks[j]; let dd = a.kind === 'str' ? a.value.toUpperCase() : a.up; dd = dd.split('-').at(-1); f.dd = dd.slice(0, 8); }
        else if (toks[j].up === 'STATUS') { j++; if (toks[j]?.up === 'IS') j++; f.status = toks[j].up; }
        else if (toks[j].up === 'ORGANIZATION') { let k = j + 1; if (toks[k]?.up === 'IS') k++; if (!['SEQUENTIAL', 'LINE'].includes(toks[k]?.up)) throw new BridgeError(`${f.name} is ${toks[k]?.up}. Only sequential files are here: a VSAM file is a later stop on the line.`, toks[j].line); }
      }
      if (!f.dd) throw new BridgeError(`SELECT ${f.name} has no ASSIGN TO.`, f.line);
      f.index = files.length + 1;
      files.push(f); fileByName.set(f.name, f);
    }
    for (let i = envAt + 1; i < envEnd; i++) if (!cs[i].comment) comment(i);
  }

  // The data division: FD records become WORKING-STORAGE.
  const dataEnd = procAt;
  const entries = dataAt >= 0 ? dataItems(cs, dataAt + 1, dataEnd).map(readEntry) : [];
  const recordOf = new Map();   // record name -> file
  let section = null, currentFd = null, wsHeader = -1, fileHeader = -1, linkHeader = -1, wsLast = -1, lsHeader = -1;
  const sectionEntries = { FILE: [], WS: [], LS: [], LINK: [] };
  for (const en of entries) {
    if (en.header) {
      const h = en.header;
      if (/^FILE SECTION/.test(h)) { section = 'FILE'; fileHeader = en.line - 1; }
      else if (/^WORKING-STORAGE SECTION/.test(h)) { section = 'WS'; wsHeader = en.line - 1; }
      else if (/^LOCAL-STORAGE SECTION/.test(h)) { section = 'LS'; lsHeader = en.line - 1; }
      else if (/^LINKAGE SECTION/.test(h)) { section = 'LINK'; linkHeader = en.line - 1; }
      continue;
    }
    if (en.fd) {
      if (en.kind === 'SD') throw new BridgeError('SD (a sort file) isn\'t here yet. Sort with a SORT step in the JCL, before this one.', en.line);
      currentFd = fileByName.get(en.fd);
      if (!currentFd) throw new BridgeError(`FD ${en.fd} has no SELECT.`, en.line);
      currentFd.records = [];
      for (let l = en.line - 1; l <= en.lastLine - 1; l++) comment(l);
      continue;
    }
    if (section === 'FILE' && en.level === 1 && currentFd) {
      currentFd.records.push(en.name);
      recordOf.set(en.name, currentFd);
      if (currentFd.records.length > 1) {
        // The other 01s of an FD are the same record: on the real thing they share the buffer.
        const l = en.line - 1, at = out[l].toUpperCase().indexOf(en.name);
        out[l] = out[l].slice(0, at + en.name.length) + ' REDEFINES ' + currentFd.records[0] + out[l].slice(at + en.name.length);
      }
    }
    if (section === 'WS') wsLast = en.lastLine - 1;
    if (section) sectionEntries[section].push(en);
  }
  const all = layout([...sectionEntries.FILE, ...sectionEntries.WS, ...sectionEntries.LS, ...sectionEntries.LINK]);
  const items = all.byName;
  for (const f of files) {
    if (!f.records) throw new BridgeError(`${f.name} has a SELECT but no FD.`, f.line);
    const rec = items.get(f.records[0]);
    f.length = Math.max(...f.records.map(r => items.get(r)?.size ?? 0)) || rec?.size || 80;
  }
  if (fileHeader >= 0) {
    out[fileHeader] = '       WORKING-STORAGE SECTION.';
    if (wsHeader >= 0) comment(wsHeader);
  }

  // Numeric-edited items become text, with a number beside them to compute in.
  const edited = new Map();
  for (const en of [...sectionEntries.FILE, ...sectionEntries.WS, ...sectionEntries.LS]) {
    const it = en.name && items.get(en.name);
    if (!it || it.type !== 'edited' || it !== items.get(en.name)) continue;
    const e = editPlan(it.pattern, en.line);
    e.index = edited.size + 1; e.name = en.name;
    edited.set(en.name, e);
    const l = en.picTok.line - 1, c = en.picTok.col - 1;
    out[l] = out[l].slice(0, c) + `X(${it.pattern.length})` + out[l].slice(c + en.picTok.len);
    if (en.value) {
      // VALUE ZERO on an edited item would put zeros in text: start it blank instead.
      const vl = en.valueTok.line - 1, vc = en.valueTok.col - 1;
      out[vl] = out[vl].slice(0, vc) + out[vl].slice(vc).replace(/VALUES?\s+(IS\s+)?(ZEROE?S?|SPACES?|'[^']*'|"[^"]*"|[\d.]+)/i, 'VALUE SPACES');
    }
  }

  // The procedure division.
  const headToks = [];
  let p = procAt;
  const procToks = tokens(cs, procAt, cs.length);
  let k = 0;
  while (k < procToks.length && procToks[k].kind !== 'period') headToks.push(procToks[k++]);
  k++;
  const using = [];
  const ui = headToks.findIndex(t => t.up === 'USING');
  if (ui >= 0) for (const t of headToks.slice(ui + 1)) if (t.kind === 'word' && !['BY', 'REFERENCE', 'VALUE', 'CONTENT'].includes(t.up)) using.push(t.up);
  const body = procToks.slice(k);
  const lineTokens0 = new Map();
  for (const tk of body) { if (!lineTokens0.has(tk.line)) lineTokens0.set(tk.line, []); lineTokens0.get(tk.line).push(tk); }
  // RETURN-CODE is a special register on the real thing; here it is a field the system reads back.
  body.forEach((tk, n) => { if (tk.up === 'RETURN-CODE') body[n] = { ...tk, t: 'RAIL-RC', up: 'RAIL-RC', gen: true }; });
  const lineTokens = lineTokens0;
  const cap = (kind, dd) => kind === 'sysout' ? Math.max(1, caps.sysout ?? 200) : Math.max(1, caps[kind]?.[dd] ?? 1);
  const ctx = { files, fileByName, recordOf, items, edited, using, sysin: false, console: false, line: procAt + 1, name, cardText: cs.map(c => c.raw), lineTokens, readFlags: new Set(), cap };
  const rewritten = rewrite(body, ctx);

  // Generated storage.
  const ws = [], link = [];
  const W = s => ws.push('       ' + s), Lk = s => link.push('       ' + s);
  W('01 RAIL-NUM.'); W('   05 RAIL-NUM-DIG       PIC 9(9) VALUE 0.'); W('   05 FILLER             PIC X VALUE SPACE.');
  W('01 RAIL-TXT.'); W('   05 RAIL-TXT-X         PIC X(9).');
  W('01 RAIL-DLINE             PIC X(132).');
  W('01 RAIL-ST                PIC X VALUE "N".');
  W('01 RAIL-FP                PIC S9(4) COMP-5 VALUE 0.');
  W('01 RAIL-SG                PIC X VALUE SPACE.');
  for (const f of files) if (f.input) W(`01 RAIL-P${f.index}               PIC S9(8) COMP-5 VALUE 0.`);
  if (ctx.sysin) W('01 RAIL-PS               PIC S9(8) COMP-5 VALUE 0.');
  for (const e of edited.values()) {
    W(`01 RAIL-E${e.index}-V             PIC S9(${e.int || 1})${e.dec ? `V9(${e.dec})` : ''}.`);
    W(`01 RAIL-E${e.index}-X             PIC X(${e.len}).`);
  }
  for (const n of ctx.readFlags) W(`01 RAIL-R${n}               PIC X VALUE SPACE.`);
  Lk('01 RAIL-CTL.');
  for (const n of ['RC', 'ABEND', 'HALT', 'WHY', 'WHICH', 'UABEND']) Lk(`   05 RAIL-${n.padEnd(14)} PIC S9(4) COMP-5.`);
  Lk('   05 RAIL-SO-N           PIC S9(8) COMP-5.');
  Lk('   05 RAIL-CON-N          PIC S9(8) COMP-5.');
  Lk('   05 RAIL-D8             PIC 9(8).'); Lk('   05 RAIL-D6             PIC 9(6).');
  Lk('   05 RAIL-J5             PIC 9(5).'); Lk('   05 RAIL-J7             PIC 9(7).');
  Lk('   05 RAIL-TM             PIC 9(8).'); Lk('   05 RAIL-DOW            PIC 9.');
  Lk('   05 FILLER              PIC X.');
  Lk('01 RAIL-SO.'); Lk(`   05 RAIL-SO-R           PIC X(132) OCCURS ${cap('sysout')}.`);
  Lk('01 RAIL-CON.'); Lk('   05 RAIL-CON-R          PIC X(132) OCCURS 50.');
  if (ctx.sysin) { Lk('01 RAIL-IS.'); Lk('   05 RAIL-IS-N           PIC S9(8) COMP-5.'); Lk('   05 RAIL-IS-MISS        PIC S9(4) COMP-5.'); Lk(`   05 RAIL-IS-R           PIC X(80) OCCURS ${cap('in', 'SYSIN')}.`); }
  for (const f of files) {
    if (f.input) {
      Lk(`01 RAIL-I${f.index}.`); Lk(`   05 RAIL-I${f.index}-N           PIC S9(8) COMP-5.`); Lk(`   05 RAIL-I${f.index}-MISS        PIC S9(4) COMP-5.`);
      Lk(`   05 RAIL-I${f.index}-R           PIC X(${f.length}) OCCURS ${cap('in', f.dd)}.`);
    }
    if (f.output) {
      Lk(`01 RAIL-O${f.index}.`); Lk(`   05 RAIL-O${f.index}-N           PIC S9(8) COMP-5.`); Lk(`   05 RAIL-O${f.index}-MISS        PIC S9(4) COMP-5.`);
      Lk(`   05 RAIL-O${f.index}-FULL        PIC S9(4) COMP-5.`); Lk(`   05 RAIL-O${f.index}-MODE        PIC X.`);
      Lk(`   05 RAIL-O${f.index}-R           PIC X(${f.length}) OCCURS ${cap('out', f.dd)}.`);
    }
  }
  // Put it together, and remember where each card came from.
  const lines = [], map = [];
  const put = (text, from) => { lines.push(text); map.push(from); };
  const wsAt = wsLast >= 0 ? wsLast : Math.max(fileHeader, wsHeader);
  for (let i = 0; i < procAt; i++) {
    put(out[i], i + 1);
    if (i === wsAt) ws.forEach(x => put(x, i + 1));
  }
  if (wsAt < 0) {
    // No WORKING-STORAGE: put ours in front of the LINKAGE SECTION, or here.
    const at = linkHeader >= 0 ? map.indexOf(linkHeader + 1) : lines.length;
    const add = [...(dataAt < 0 ? ['       DATA DIVISION.'] : []), '       WORKING-STORAGE SECTION.', ...ws];
    lines.splice(at, 0, ...add); map.splice(at, 0, ...add.map(() => (linkHeader >= 0 ? linkHeader + 1 : procAt + 1)));
  }
  if (linkHeader < 0) put('       LINKAGE SECTION.', procAt + 1);
  link.forEach(x => put(x, procAt + 1));
  const params = [...using, 'RAIL-CTL', 'RAIL-SO', 'RAIL-CON', ...(ctx.sysin ? ['RAIL-IS'] : []), ...files.flatMap(f => [...(f.input ? [`RAIL-I${f.index}`] : []), ...(f.output ? [`RAIL-O${f.index}`] : [])])];
  const head = ['       PROCEDURE DIVISION USING'];
  for (const p of params) { if (head.at(-1).length + p.length > 70) head.push('          '); head[head.length - 1] += ' ' + p; }
  head[head.length - 1] += '.';
  head.forEach(x => put(x, procAt + 1));
  for (const [text, from] of rewritten) put(text, from);
  for (const l of ctx.extra) {
    if (/^RAIL-EDIT-\d+\.$/.test(l)) { put('       ' + l, procAt + 1); continue; }
    for (const c of emit(tokens([{ raw: l, n: 0, ind: ' ', text: '    ' + l, comment: false }]))) put(c, procAt + 1);
  }
  return { text: lines.join('\n') + '\n', map, files, using, sysin: ctx.sysin, console: ctx.console, edited };
}

/* ---- numeric editing */

function editPlan(pattern, line) {
  // Positions in the picture: digits, insertions, signs. CR and DB are two positions.
  const pos = [];
  let i = 0;
  while (i < pattern.length) {
    if (pattern.startsWith('CR', i) || pattern.startsWith('DB', i)) { pos.push({ c: pattern.slice(i, i + 2), w: 2 }); i += 2; continue; }
    pos.push({ c: pattern[i], w: 1 }); i++;
  }
  // A string of two or more $, + or - at the start floats: the first holds only the symbol.
  let float = null;
  const lead = pos.findIndex(p => '$+-'.includes(p.c));
  if (lead >= 0) {
    let n = 0, j = lead;
    while (j < pos.length && (pos[j].c === pos[lead].c || pos[j].c === ',')) { if (pos[j].c === pos[lead].c) n++; j++; }
    if (n >= 2) { float = pos[lead].c; let seen = 0; for (let q = lead; q < j; q++) if (pos[q].c === float) { pos[q].role = seen++ === 0 ? 'floatsym' : 'float'; } else pos[q].role = 'floatins'; }
  }
  const point = pos.findIndex(p => p.c === '.');
  let int = 0, dec = 0;
  pos.forEach((p, k) => {
    const digit = p.role === 'float' || p.c === '9' || p.c === 'Z' || p.c === '*';
    if (!digit) return;
    if (point >= 0 && k > point) dec++; else int++;
  });
  if (int + dec > 9) throw new BridgeError(`PIC ${pattern} has ${int + dec} digits. Nine is the most a number has here.`, line);
  const len = pos.reduce((n, p) => n + p.w, 0);
  return { pattern, pos, float, int, dec, len, point, any9: pos.some(p => p.c === '9') };
}

function editCode(e) {
  // A paragraph that edits RAIL-E<n>-V into RAIL-E<n>-X, as COBOL edits a number.
  const V = `RAIL-E${e.index}-V`, X = `RAIL-E${e.index}-X`, D = e.int + e.dec;
  const s = [];
  const digitAt = k => `RAIL-NUM(${9 - D + k}:1)`;
  s.push(`RAIL-EDIT-${e.index}.`);
  s.push(e.dec ? `COMPUTE RAIL-NUM-DIG = FUNCTION ABS(${V}) * ${10 ** e.dec}` : `COMPUTE RAIL-NUM-DIG = FUNCTION ABS(${V})`);
  s.push(`MOVE SPACES TO ${X}`, `MOVE "N" TO RAIL-ST`, `MOVE 0 TO RAIL-FP`);
  if (e.float === '$') s.push('MOVE "$" TO RAIL-SG');
  else if (e.float === '-') s.push(`IF ${V} < 0 MOVE "-" TO RAIL-SG ELSE MOVE SPACE TO RAIL-SG END-IF`);
  else if (e.float === '+') s.push(`IF ${V} < 0 MOVE "-" TO RAIL-SG ELSE MOVE "+" TO RAIL-SG END-IF`);
  const fill = e.pos.some(p => p.c === '*') ? '"*"' : 'SPACE';
  const start = () => e.float ? `IF RAIL-ST = "N" AND RAIL-FP > 0 MOVE RAIL-SG TO ${X}(RAIL-FP:1) END-IF MOVE "Y" TO RAIL-ST` : 'MOVE "Y" TO RAIL-ST';
  let at = 1, digit = 0;
  e.pos.forEach((p, k) => {
    const here = `${X}(${at}:${p.w})`;
    const afterPoint = e.point >= 0 && k > e.point;
    if (p.role === 'floatsym') { s.push(`MOVE ${at} TO RAIL-FP`); }
    else if (p.role === 'float') {
      const d = digitAt(++digit);
      s.push(`IF RAIL-ST = "Y" OR ${d} NOT = "0" ${start()} MOVE ${d} TO ${here} ELSE MOVE ${at} TO RAIL-FP END-IF`);
    } else if (p.role === 'floatins') {
      s.push(`IF RAIL-ST = "Y" MOVE "," TO ${here} ELSE MOVE ${at} TO RAIL-FP END-IF`);
    } else if (p.c === '9' || ((p.c === 'Z' || p.c === '*') && afterPoint)) {
      s.push(`${start()} MOVE ${digitAt(++digit)} TO ${here}`);
    } else if (p.c === 'Z' || p.c === '*') {
      const d = digitAt(++digit);
      s.push(`IF RAIL-ST = "Y" OR ${d} NOT = "0" ${start()} MOVE ${d} TO ${here} ELSE MOVE ${fill} TO ${here} END-IF`);
    } else if (p.c === '.') {
      s.push(e.float ? `${start()} MOVE "." TO ${here}` : `MOVE "." TO ${here}`);
    } else if (p.c === ',' || p.c === '/' || p.c === '0') {
      s.push(`IF RAIL-ST = "Y" MOVE "${p.c}" TO ${here} ELSE MOVE ${fill} TO ${here} END-IF`);
    } else if (p.c === 'B') {
      s.push(`MOVE SPACE TO ${here}`);
    } else if (p.c === '$') s.push(`MOVE "$" TO ${here}`);
    else if (p.c === '-') s.push(`IF ${V} < 0 MOVE "-" TO ${here} END-IF`);
    else if (p.c === '+') s.push(`IF ${V} < 0 MOVE "-" TO ${here} ELSE MOVE "+" TO ${here} END-IF`);
    else if (p.c === 'CR' || p.c === 'DB') s.push(`IF ${V} < 0 MOVE "${p.c}" TO ${here} END-IF`);
    at += p.w;
  });
  if (!e.any9) s.push(`IF ${V} = 0 MOVE SPACES TO ${X} END-IF`);
  s[s.length - 1] += '.';
  return s;
}

/* ---- the procedure division */

// Where an identifier ends: its subscripts, its reference modification, OF/IN qualifiers.
function refEnd(toks, i) {
  let j = i + 1;
  for (;;) {
    if (toks[j]?.t === '(' && toks[j].adj) { let d = 0; do { if (toks[j].t === '(') d++; if (toks[j].t === ')') d--; j++; } while (j < toks.length && d > 0); continue; }
    if ((toks[j]?.up === 'OF' || toks[j]?.up === 'IN') && toks[j + 1]?.kind === 'word') { j += 2; continue; }
    return j;
  }
}
const joinRef = ts => ts.map((t, k) => (k && !t.adj ? ' ' : '') + t.t).join('');

function rewrite(toks, ctx) {
  const out = [];
  const { recordOf, items, edited } = ctx;
  const gen = (text, line) => tokens([{ raw: text, n: 0, ind: ' ', text: '    ' + text, comment: false }]).map(t => ({ ...t, line, gen: true }));
  const emitGen = (text, line) => out.push(...gen(text, line));
  ctx.extra = [];
  const stack = [];             // IF, EVALUATE, PERFORM (inline), and READ (an AT END we opened)
  let firstPara = null, para = null;
  const fileOf = (tok) => { const f = ctx.fileByName.get(tok?.up); if (!f) throw new BridgeError(`${tok?.t ?? 'That'} is not a file: there is no SELECT for it.`, tok?.line ?? ctx.line); return f; };
  const halt = 'MOVE 1 TO RAIL-HALT';
  const usedEdits = new Set();

  // Close the AT END branches we opened, and any IF left open inside them.
  function closeReads(line, upTo = null) {
    while (stack.length) {
      const top = stack.at(-1);
      if (top.k === 'READ') { emitGen('END-IF', line); stack.pop(); if (upTo === 'READ') return true; continue; }
      if (top.k === 'IF' && stack.some(s => s.k === 'READ')) { emitGen('END-IF', line); stack.pop(); continue; }
      return false;
    }
    return false;
  }
  const notAtEnd = x => toks[x]?.up === 'NOT' && (toks[x + 1]?.up === 'AT' ? toks[x + 2]?.up === 'END' : toks[x + 1]?.up === 'END');

  function editedTarget(refToks) {
    const e = edited.get(refToks[0]?.up);
    if (e) usedEdits.add(e);
    return e;
  }
  const afterEdit = (e, target) => `PERFORM RAIL-EDIT-${e.index} MOVE RAIL-E${e.index}-X TO ${target}`;

  function displayCode(parts, line) {
    // Every item's length is known here, so each goes in at a fixed column.
    const code = ['MOVE SPACES TO RAIL-DLINE'];
    let at = 1;
    const room = n => Math.max(0, Math.min(n, 133 - at));
    for (const p of parts) {
      if (at > 132) break;
      if (p.kind === 'lit') {
        let v = p.value;
        while (v.length && at <= 132) { const n = room(Math.min(v.length, 40)); if (!n) break; code.push(`MOVE "${v.slice(0, n).replaceAll('"', '""')}" TO RAIL-DLINE(${at}:${n})`); at += n; v = v.slice(n); }
        continue;
      }
      const it = items.get(p.toks[0].up);
      if (!it) throw new BridgeError(`DISPLAY ${p.toks[0].t}: there is no item of that name.`, line);
      const target = joinRef(p.toks);
      const rm = /\((\d+):(\d+)\)$/.exec(target);
      if (rm) { const n = room(+rm[2]); if (n) code.push(`MOVE ${target} TO RAIL-DLINE(${at}:${n})`); at += n; continue; }
      if (it.type === 'num') {
        const D = it.digits;
        if (D > 9) throw new BridgeError(`DISPLAY ${it.name}: ${D} digits, and nine is the most a number has here.`, line);
        if (it.signed) { code.push(`IF ${target} < 0 MOVE "-" TO RAIL-DLINE(${at}:1) ELSE MOVE "+" TO RAIL-DLINE(${at}:1) END-IF`); at++; }
        code.push(it.scale ? `COMPUTE RAIL-NUM-DIG = FUNCTION ABS(${target}) * ${10 ** it.scale}` : `COMPUTE RAIL-NUM-DIG = FUNCTION ABS(${target})`);
        const ip = D - it.scale;
        if (ip) { const n = room(ip); if (n) code.push(`MOVE RAIL-NUM(${10 - D}:${n}) TO RAIL-DLINE(${at}:${n})`); at += n; }
        if (it.scale) {
          if (at <= 132) { code.push(`MOVE "." TO RAIL-DLINE(${at}:1)`); at++; }
          const n = room(it.scale); if (n) code.push(`MOVE RAIL-NUM(${10 - it.scale}:${n}) TO RAIL-DLINE(${at}:${n})`); at += n;
        }
        continue;
      }
      if (it.type === 'float') throw new BridgeError(`DISPLAY ${it.name}: a COMP-1 or COMP-2 can't be displayed here. Move it to a PIC S9(n)V9(n) first.`, line);
      const size = it.type === 'edited' ? it.pattern.length : it.size;
      const n = room(size);
      if (n) code.push(`MOVE ${target} TO RAIL-DLINE(${at}:${n})`);
      at += n;
    }
    return code;
  }

  let i = 0;
  const statementEnd = from => { let j = from; while (j < toks.length && !isEnd(toks[j])) j++; return j; };
  while (i < toks.length) {
    const t = toks[i], prev = toks[i - 1];
    const line = t.line;
    if (t.kind === 'period') { stack.length = 0; out.push(t); i++; continue; }
    if (t.kind === 'word' && (!prev || prev.kind === 'period') && toks[i + 1]?.kind === 'period' && t.col < 12) {
      para = t.up; if (!firstPara) firstPara = para;
      out.push(t); i++; continue;
    }
    if (t.kind !== 'word') { out.push(t); i++; continue; }
    const u = t.up;
    // Structure, to know where an AT END body stops.
    if (stack.at(-1)?.k === 'READ' && stack.at(-1).phase === 'at' && notAtEnd(i)) {
      emitGen('ELSE', line); stack.at(-1).phase = 'not';
      i += toks[i + 1].up === 'AT' ? 3 : 2; continue;
    }
    if (u === 'END-READ') {
      if (stack.some(s => s.k === 'READ')) { closeReads(line, 'READ'); i++; continue; }
      i++; continue;     // END-READ of a READ with no AT END: we closed it already
    }
    if (u.startsWith('END-') || u === 'ELSE' || u === 'WHEN') {
      const want = u === 'ELSE' ? 'IF' : u === 'WHEN' ? 'EVALUATE' : u.slice(4);
      // An AT END body ends where its enclosing statement goes on.
      while (stack.length && stack.at(-1).k === 'READ') { emitGen('END-IF', line); stack.pop(); }
      if (u.startsWith('END-')) {
        while (stack.length && stack.at(-1).k !== want && stack.at(-1).k === 'IF' && stack.some(s => s.k === want)) stack.pop();
        if (stack.at(-1)?.k === want) stack.pop();
      }
      out.push(t); i++; continue;
    }
    if (u === 'IF' || u === 'EVALUATE') { stack.push({ k: u }); out.push(t); i++; continue; }
    if (u === 'PERFORM') {
      const n1 = toks[i + 1], n2 = toks[i + 2];
      if (['UNTIL', 'VARYING', 'WITH', 'TEST'].includes(n1?.up) || n1?.kind === 'num' || (n1?.kind === 'word' && n2?.up === 'TIMES')) stack.push({ k: 'PERFORM' });
      out.push(t); i++; continue;
    }
    if (u === 'RETURN-CODE') { out.push({ ...t, t: 'RAIL-RC', up: 'RAIL-RC', gen: true }); i++; continue; }

    switch (u) {
      case 'OPEN': {
        let j = i + 1, mode = null;
        const code = [];
        while (j < toks.length && !isEnd(toks[j])) {
          const w = toks[j].up;
          if (['INPUT', 'OUTPUT', 'EXTEND', 'I-O'].includes(w)) { mode = w; j++; continue; }
          const f = fileOf(toks[j]);
          if (!mode) throw new BridgeError(`OPEN ${w}: say INPUT, OUTPUT or EXTEND.`, toks[j].line);
          if (mode === 'I-O') throw new BridgeError(`OPEN I-O ${w}: updating a data set in place isn't here yet. Read it and write a new one.`, toks[j].line);
          const st = f.status, miss = mode === 'INPUT' ? `RAIL-I${f.index}-MISS` : `RAIL-O${f.index}-MISS`;
          if (mode === 'INPUT') { f.input = true; code.push(`MOVE 0 TO RAIL-P${f.index}`); }
          else { f.output = true; code.push(`MOVE 0 TO RAIL-O${f.index}-N`, `MOVE "${mode === 'EXTEND' ? 'E' : 'O'}" TO RAIL-O${f.index}-MODE`); }
          code.push(st ? `IF ${miss} = 1 MOVE "35" TO ${st} ELSE MOVE "00" TO ${st} END-IF` : `IF ${miss} = 1 MOVE 35 TO RAIL-WHY MOVE ${f.index} TO RAIL-WHICH ${halt} END-IF`);
          j++;
        }
        code.forEach(c => emitGen(c, line));
        i = j; continue;
      }
      case 'CLOSE': {
        let j = i + 1;
        const code = [];
        while (j < toks.length && !isEnd(toks[j])) { const w = toks[j].up; if (!['WITH', 'LOCK', 'NO', 'REWIND', 'REEL', 'UNIT'].includes(w)) { const f = fileOf(toks[j]); if (f.status) code.push(`MOVE "00" TO ${f.status}`); } j++; }
        emitGen(code.length ? code.join(' ') : 'CONTINUE', line);
        i = j; continue;
      }
      case 'READ': {
        const f = fileOf(toks[i + 1]);
        f.input = true;
        let j = i + 2, into = null;
        while (['NEXT', 'RECORD'].includes(toks[j]?.up)) j++;
        if (toks[j]?.up === 'INTO') { const e = refEnd(toks, j + 1); into = joinRef(toks.slice(j + 1, e)); j = e; }
        if (toks[j]?.up === 'KEY') throw new BridgeError('READ ... KEY is for VSAM, which isn\'t here yet.', line);
        const n = f.index, rec = f.records[0], st = f.status;
        emitGen(`IF RAIL-P${n} >= RAIL-I${n}-N OR RAIL-HALT = 1 MOVE "E" TO RAIL-R${n}${st ? ` MOVE "10" TO ${st}` : ''}`
          + ` ELSE MOVE "R" TO RAIL-R${n} ADD 1 TO RAIL-P${n} MOVE RAIL-I${n}-R(RAIL-P${n}) TO ${rec}${into ? ` MOVE ${rec} TO ${into}` : ''}${st ? ` MOVE "00" TO ${st}` : ''} END-IF`, line);
        ctx.readFlags.add(n);
        if (toks[j]?.up === 'AT' && toks[j + 1]?.up === 'END') { emitGen(`IF RAIL-R${n} = "E"`, line); stack.push({ k: 'READ', phase: 'at' }); j += 2; }
        else if (toks[j]?.up === 'END' ) { emitGen(`IF RAIL-R${n} = "E"`, line); stack.push({ k: 'READ', phase: 'at' }); j += 1; }
        else if (notAtEnd(j)) { emitGen(`IF RAIL-R${n} = "R"`, line); stack.push({ k: 'READ', phase: 'not' }); j += toks[j + 1].up === 'AT' ? 3 : 2; }
        else if (toks[j]?.up === 'END-READ') j++;
        i = j; continue;
      }
      case 'WRITE': {
        let j = refEnd(toks, i + 1);
        const recTok = toks[i + 1], f = recordOf.get(recTok.up);
        if (!f) throw new BridgeError(`WRITE ${recTok.t}: that isn't the record of a file (write the 01 under the FD).`, line);
        f.output = true;
        const code = [];
        if (toks[j]?.up === 'FROM') { const e = refEnd(toks, j + 1); code.push(`MOVE ${joinRef(toks.slice(j + 1, e))} TO ${f.records[0]}`); j = e; }
        if (toks[j]?.up === 'AFTER' || toks[j]?.up === 'BEFORE') {
          j++; if (toks[j]?.up === 'ADVANCING') j++;
          if (toks[j]?.up === 'PAGE') j++; else { j = toks[j]?.kind === 'num' ? j + 1 : refEnd(toks, j); if (['LINE', 'LINES'].includes(toks[j]?.up)) j++; }
        }
        if (toks[j]?.up === 'AT' || toks[j]?.up === 'INVALID' || toks[j]?.up === 'END-OF-PAGE' || toks[j]?.up === 'EOP') throw new BridgeError('WRITE ... END-OF-PAGE and INVALID KEY aren\'t here yet.', line);
        if (toks[j]?.up === 'END-WRITE') j++;
        const n = f.index;
        code.push(`IF RAIL-HALT = 0 IF RAIL-O${n}-N < ${ctx.cap('out', f.dd)} ADD 1 TO RAIL-O${n}-N MOVE ${f.records[0]} TO RAIL-O${n}-R(RAIL-O${n}-N) ELSE MOVE 1 TO RAIL-O${n}-FULL ${halt} END-IF END-IF`);
        code.forEach(c => emitGen(c, line));
        i = j; continue;
      }
      case 'DISPLAY': {
        let j = i + 1;
        const parts = [];
        let upon = 'SYSOUT';
        while (j < toks.length && !isEnd(toks[j])) {
          const x = toks[j];
          if (x.up === 'UPON') { upon = toks[j + 1]?.up; j += 2; continue; }
          if (x.up === 'WITH' && toks[j + 1]?.up === 'NO') { j += 3; continue; }
          if (x.up === 'NO' && toks[j + 1]?.up === 'ADVANCING') { j += 2; continue; }
          if (x.kind === 'str') { parts.push({ kind: 'lit', value: x.value }); j++; continue; }
          if (x.kind === 'num') { parts.push({ kind: 'lit', value: x.t }); j++; continue; }
          if (['SPACE', 'SPACES'].includes(x.up)) { parts.push({ kind: 'lit', value: ' ' }); j++; continue; }
          if (['ZERO', 'ZEROS', 'ZEROES'].includes(x.up)) { parts.push({ kind: 'lit', value: '0' }); j++; continue; }
          if (x.up === 'FUNCTION') throw new BridgeError('DISPLAY FUNCTION ... isn\'t here. Move the function\'s answer to an item, and DISPLAY that.', x.line);
          if (x.kind === 'word') { const e = refEnd(toks, j); parts.push({ kind: 'ref', toks: toks.slice(j, e) }); j = e; continue; }
          throw new BridgeError(`DISPLAY can't show ${x.t}.`, x.line);
        }
        if (toks[j]?.up === 'END-DISPLAY') j++;
        const code = displayCode(parts, line);
        if (upon === 'CONSOLE') { ctx.console = true; code.push(`IF RAIL-HALT = 0 AND RAIL-CON-N < 50 ADD 1 TO RAIL-CON-N MOVE RAIL-DLINE TO RAIL-CON-R(RAIL-CON-N) END-IF`); }
        else code.push(`IF RAIL-HALT = 0 AND RAIL-SO-N < ${ctx.cap('sysout')} ADD 1 TO RAIL-SO-N MOVE RAIL-DLINE TO RAIL-SO-R(RAIL-SO-N) END-IF`);
        code.forEach(c => emitGen(c, line));
        i = j; continue;
      }
      case 'ACCEPT': {
        const e = refEnd(toks, i + 1), target = joinRef(toks.slice(i + 1, e));
        const it = items.get(toks[i + 1].up);
        if (!it) throw new BridgeError(`ACCEPT ${toks[i + 1].t}: there is no item of that name.`, line);
        let j = e, from = 'SYSIN';
        if (toks[j]?.up === 'FROM') { from = toks[j + 1]?.up; j += 2; if (['YYYYMMDD', 'YYYYDDD'].includes(toks[j]?.up)) { from += ' ' + toks[j].up; j++; } }
        const CTL = { 'DATE': [29, 6, 'RAIL-D6'], 'DATE YYYYMMDD': [21, 8, 'RAIL-D8'], 'DAY': [35, 5, 'RAIL-J5'], 'DAY YYYYDDD': [40, 7, 'RAIL-J7'], 'TIME': [47, 8, 'RAIL-TM'], 'DAY-OF-WEEK': [55, 1, 'RAIL-DOW'] };
        if (from === 'SYSIN' || from === 'CONSOLE') {
          ctx.sysin = true;
          const len = it.type === 'num' ? it.digits : Math.min(it.size, 80);
          if (it.type === 'num') {
            if (len > 9) throw new BridgeError(`ACCEPT ${it.name}: nine digits is the most here.`, line);
            emitGen(`IF RAIL-PS < RAIL-IS-N ADD 1 TO RAIL-PS MOVE 0 TO RAIL-NUM-DIG MOVE RAIL-IS-R(RAIL-PS)(1:${len}) TO RAIL-NUM(${10 - len}:${len}) MOVE RAIL-NUM-DIG TO ${target} END-IF`, line);
          } else emitGen(`IF RAIL-PS < RAIL-IS-N ADD 1 TO RAIL-PS MOVE RAIL-IS-R(RAIL-PS) TO ${target} END-IF`, line);
        } else if (CTL[from]) {
          const [at, len, num] = CTL[from];
          emitGen(it.type === 'num' ? `MOVE ${num} TO ${target}` : `MOVE RAIL-CTL(${at}:${len}) TO ${target}`, line);
        } else throw new BridgeError(`ACCEPT ... FROM ${from} isn't here. DATE, DAY, TIME and DAY-OF-WEEK are.`, line);
        if (toks[j]?.up === 'END-ACCEPT') j++;
        i = j; continue;
      }
      case 'STOP': {
        if (toks[i + 1]?.up !== 'RUN') { out.push(t); i++; continue; }
        emitGen(para === firstPara ? 'GOBACK' : halt, line);
        i += 2; continue;
      }
      case 'GOBACK':
        emitGen(para === firstPara ? 'GOBACK' : halt, line); i++; continue;
      case 'EXIT':
        if (toks[i + 1]?.up === 'PROGRAM') { emitGen(para === firstPara ? 'GOBACK' : halt, line); i += 2; continue; }
        out.push(t); i++; continue;
      case 'CALL': {
        const who = toks[i + 1];
        const name = who?.kind === 'str' ? who.value.toUpperCase().trim() : who?.up;
        if (name === 'CEE3ABD' || name === 'ILBOABN0') {
          let j = i + 2; if (toks[j]?.up === 'USING') j++;
          if (toks[j]?.up === 'BY') j += 2;
          const e = refEnd(toks, j);
          let k = e; while (k < toks.length && !isEnd(toks[k])) k++;
          if (toks[k]?.up === 'END-CALL') k++;
          emitGen(`MOVE ${joinRef(toks.slice(j, e))} TO RAIL-ABEND MOVE 1 TO RAIL-UABEND ${halt}`, line);
          i = k; continue;
        }
        out.push(t); i++; continue;
      }
      case 'MOVE': {
        if (toks[i + 1]?.up === 'CORRESPONDING' || toks[i + 1]?.up === 'CORR') { out.push(t); i++; continue; }
        let s = i + 1, se;
        if (toks[s]?.up === 'ALL') se = s + 2; else se = toks[s]?.kind === 'word' && !['SPACE', 'SPACES', 'ZERO', 'ZEROS', 'ZEROES', 'LOW-VALUE', 'LOW-VALUES', 'HIGH-VALUE', 'HIGH-VALUES', 'QUOTE', 'QUOTES'].includes(toks[s].up) ? refEnd(toks, s) : s + 1;
        if (toks[se]?.up !== 'TO') { out.push(t); i++; continue; }
        const src = joinRef(toks.slice(s, se));
        let j = se + 1;
        const plain = [], eds = [];
        while (j < toks.length && !isEnd(toks[j]) && toks[j].kind === 'word') { const e = refEnd(toks, j); const r = toks.slice(j, e); const ed = editedTarget(r); (ed ? eds : plain).push({ r, ed }); j = e; }
        if (!eds.length) { out.push(...toks.slice(i, j)); i = j; continue; }
        if (plain.length) emitGen(`MOVE ${src} TO ${plain.map(x => joinRef(x.r)).join(' ')}`, line);
        const figur = /^(ZEROS?|ZEROES)$/i.test(src) ? '0' : src;
        for (const x of eds) emitGen(`MOVE ${figur} TO RAIL-E${x.ed.index}-V ${afterEdit(x.ed, joinRef(x.r))}`, line);
        i = j; continue;
      }
      case 'COMPUTE': case 'ADD': case 'SUBTRACT': case 'MULTIPLY': case 'DIVIDE': {
        const j = statementEnd(i + 1);
        const seg = toks.slice(i, j), eds = [];
        const fixed = [];
        for (let q = 0; q < seg.length; q++) {
          const x = seg[q];
          const ed = x.kind === 'word' ? edited.get(x.up) : null;
          if (ed) {
            const e = refEnd(seg, q);
            usedEdits.add(ed); eds.push({ ed, target: joinRef(seg.slice(q, e)) });
            fixed.push(...gen(`RAIL-E${ed.index}-V`, x.line)); q = e - 1; continue;
          }
          fixed.push(x.up === 'RETURN-CODE' ? { ...x, t: 'RAIL-RC', up: 'RAIL-RC' } : x);
        }
        out.push(...fixed);
        for (const x of eds) emitGen(afterEdit(x.ed, x.target), line);
        i = j; continue;
      }
      default: out.push(t); i++;
    }
  }
  if (stack.some(s => s.k === 'READ')) closeReads(toks.at(-1)?.line ?? ctx.line);
  for (const e of usedEdits) for (const l of editCode(e)) ctx.extra.push(l);
  ctx.usedEdits = usedEdits;

  // Out to cards: a card that nothing changed is copied as it was.
  const runs = [];
  for (const tk of out) { if (!runs.length || runs.at(-1).line !== tk.line) runs.push({ line: tk.line, ts: [] }); runs.at(-1).ts.push(tk); }
  const result = [];
  for (const { line: ln, ts } of runs) {
    if (!ts.some(t => t.gen) && sameTokens(ts, ln, ctx)) { result.push([ctx.cardText[ln - 1], ln]); continue; }
    const para = ts[0] && !ts[0].gen && ts[0].col < 12 && ts[1]?.kind === 'period';
    for (const text of emit(ts, { areaA: para })) result.push([text, ln]);
  }
  return result;
}

// A card can be copied as it was if every token on it is still there, in order.
function sameTokens(ts, ln, ctx) {
  const orig = ctx.lineTokens.get(ln) ?? [];
  if (orig.length !== ts.length) return false;
  return orig.every((t, k) => t === ts[k]);
}
