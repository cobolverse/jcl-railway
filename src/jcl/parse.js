// Reading JCL: cards in, statements out.
//
// A card is 80 columns. Columns 1-2 are //, the name starts in column 3, the
// operands end at the first blank outside apostrophes, and anything after that
// up to column 71 is a comment. Column 72 and on are not read. An operand field
// that ends with a comma goes on in columns 4-16 of the next card. In-stream
// data (DD * or DD DATA) is every card up to the delimiter.

export class JclError extends Error {
  constructor(message, { line = 0, stmt = 0, id = '' } = {}) { super(message); this.line = line; this.stmt = stmt; this.id = id; }
}

const NAME = /^[A-Z@#$][A-Z0-9@#$]{0,7}$/;

/** Cards to statements. Each statement: { kind, line, lines, name, op, operands, comment, data, number }. */
export function readCards(text) {
  const cards = text.replace(/\r/g, '').replace(/\t/g, '    ').split('\n');
  while (cards.length && cards.at(-1).trim() === '') cards.pop();
  const out = [];
  let i = 0, pending = null, number = 0;
  const upper = s => s.toUpperCase();
  while (i < cards.length) {
    const card = cards[i].slice(0, 80), line = i + 1;
    if (pending) {
      const { dlm, star } = pending;
      if (card.startsWith(dlm)) { pending.stmt.dataEnd = line; pending = null; i++; continue; }
      if (star && card.startsWith('//')) { pending = null; continue; }
      if (star && dlm === '/*' && card.startsWith('/*')) { pending = null; i++; continue; }
      pending.stmt.data.push(card.padEnd(80).slice(0, 80));
      i++; continue;
    }
    if (card.startsWith('//*')) { out.push({ kind: 'comment', line, lines: [card], text: card }); i++; continue; }
    if (card.startsWith('/*')) { out.push({ kind: 'jes2', line, lines: [card], text: card }); i++; continue; }
    if (card.startsWith('//') && card.slice(2, 72).trim() === '') { out.push({ kind: 'null', line, lines: [card] }); break; }
    if (!card.startsWith('//')) {
      // Data with no DD * in front of it: JES2 makes one up, as it does on the real thing.
      const stmt = { kind: 'stmt', line, lines: ['//SYSIN    DD *               GENERATED STATEMENT'], name: 'SYSIN', op: 'DD', operands: '*', comment: '', data: [], generated: true, number: ++number };
      out.push(stmt); pending = { stmt, dlm: '/*', star: true };
      continue;
    }
    const stmt = statement(cards, i, upper);
    stmt.number = ++number;
    out.push(stmt);
    i = stmt.next;
    delete stmt.next;
    if (stmt.op === 'DD') {
      const m = /^(\*|DATA)(,|$)/i.exec(stmt.operands);
      if (m) {
        const d = /(?:^|,)DLM=(?:'([^']{2})'|([^,']{2}))/i.exec(stmt.operands);
        stmt.data = [];
        pending = { stmt, dlm: d ? (d[1] ?? d[2]) : '/*', star: m[1] === '*' && !d };
      }
    }
  }
  return out;
}

function statement(cards, i, upper) {
  const first = cards[i].slice(0, 72), line = i + 1, lines = [cards[i]];
  let s = first.slice(2);
  let name = '';
  if (s[0] !== ' ') { name = s.match(/^\S*/)[0]; s = s.slice(name.length); }
  s = s.replace(/^ +/, '');
  const op = s.match(/^\S*/)[0];
  s = s.slice(op.length).replace(/^ +/, '');
  const OP = upper(op);
  let operands = '', comment = '', j = i;
  if (OP === 'IF') {
    // IF takes blanks in its expression, up to THEN.
    let text = s;
    while (!/\bTHEN\b/i.test(text) && j + 1 < cards.length && cards[j + 1].startsWith('//') && !cards[j + 1].startsWith('//*') && cards[j + 1][2] === ' ') {
      j++; lines.push(cards[j]); text += ' ' + cards[j].slice(2, 72).trim();
    }
    const at = text.search(/\bTHEN\b/i);
    if (at < 0) throw new JclError('IEFC013I ERROR IN IF STATEMENT: THEN IS MISSING', { line, id: 'IEFC013I' });
    operands = text.slice(0, at).trim(); comment = text.slice(at + 4).trim();
  } else {
    let quote = false, k = 0, src = s;
    for (;;) {
      for (k = 0; k < src.length; k++) {
        const c = src[k];
        if (c === "'") quote = !quote;
        else if (c === ' ' && !quote) break;
      }
      operands += src.slice(0, k);
      if (quote) {
        // An apostrophe still open at column 71: the string goes on in column 16.
        if (j + 1 >= cards.length || !cards[j + 1].startsWith('//')) throw new JclError('IEFC624I INCORRECT USE OF APOSTROPHE', { line, id: 'IEFC624I' });
        j++; lines.push(cards[j]);
        src = cards[j].slice(15, 71).replace(/ +$/, '');
        continue;
      }
      comment = src.slice(k).trim();
      if (operands.endsWith(',') && j + 1 < cards.length) {
        const next = cards[j + 1].slice(0, 72);
        if (next.startsWith('//*')) { j++; lines.push(cards[j]); src = ''; continue; }
        if (!next.startsWith('//') || next[2] !== ' ') throw new JclError(`IEFC605I EXPECTED CONTINUATION NOT RECEIVED`, { line: j + 2, id: 'IEFC605I' });
        const at = next.slice(2).search(/\S/);
        if (at < 0 || at + 3 > 16) throw new JclError('IEFC607I CONTINUATION MUST BEGIN IN COLUMNS 4-16', { line: j + 2, id: 'IEFC607I' });
        j++; lines.push(cards[j]);
        src = next.slice(2 + at);
        continue;
      }
      break;
    }
  }
  if (name && !NAME.test(upper(name)) && !(OP === 'DD' && /^[A-Z@#$][A-Z0-9@#$]{0,7}\.[A-Z@#$][A-Z0-9@#$]{0,7}$/i.test(name)))
    throw new JclError(`IEFC662I INVALID LABEL ${upper(name)}`, { line, id: 'IEFC662I' });
  return { kind: 'stmt', line, lines, name: upper(name), op: OP, operands, comment, next: j + 1 };
}

/* ---- operands: positional and KEYWORD=value, values nest in parentheses */

export function parseOperands(text, at = {}) {
  let p = 0;
  const err = msg => { throw new JclError(msg, { line: at.line ?? 0, stmt: at.number ?? 0, id: msg.split(' ')[0] }); };
  const peek = () => text[p];
  function value() {
    const c = peek();
    if (c === '(') { p++; const items = list(')'); if (peek() !== ')') err('IEFC006I UNBALANCED PARENTHESES'); p++; return { kind: 'list', items }; }
    if (c === "'") {
      let s = ''; p++;
      for (;;) {
        if (p >= text.length) err('IEFC624I INCORRECT USE OF APOSTROPHE');
        if (text[p] === "'") { if (text[p + 1] === "'") { s += "'"; p += 2; continue; } p++; break; }
        s += text[p++];
      }
      return { kind: 'str', text: s };
    }
    let s = '';
    while (p < text.length && !',)'.includes(text[p])) {
      if (text[p] === '(') {
        // DSN=A.B(MEMBER), DSN=&&T(+1): parentheses straight after a name belong to it.
        let depth = 0;
        do { if (text[p] === '(') depth++; else if (text[p] === ')') depth--; s += text[p++]; } while (p < text.length && depth > 0);
        if (depth) err('IEFC006I UNBALANCED PARENTHESES');
        continue;
      }
      if (text[p] === "'") {
        // A quoted part inside a value, as in PARM=A'B C'
        s += text[p++]; while (p < text.length && text[p] !== "'") s += text[p++]; if (p < text.length) s += text[p++];
        continue;
      }
      s += text[p++];
    }
    return s === '' ? null : { kind: 'atom', text: s.toUpperCase() };
  }
  function list(end) {
    const items = [];
    for (;;) {
      if (p >= text.length || peek() === end) { if (items.length || text[p - 1] === ',') items.push({ key: null, value: null }); break; }
      const m = /^([A-Za-z][A-Za-z0-9#@$]*(?:\.[A-Za-z][A-Za-z0-9#@$]*)?)=/.exec(text.slice(p));
      let key = null;
      if (m) { key = m[1].toUpperCase(); p += m[0].length; }
      items.push({ key, value: value() });
      if (peek() === ',') { p++; continue; }
      break;
    }
    return items;
  }
  const items = text.trim() === '' ? [] : list(undefined);
  if (p < text.length) err(peek() === ')' ? 'IEFC006I UNBALANCED PARENTHESES' : `IEFC019I MISPLACED ${text.slice(p, p + 8)}`);
  const positional = [], keyword = {}, order = [];
  let seenKey = false;
  for (const it of items) {
    if (it.key) { seenKey = true; if (it.key in keyword) err(`IEFC630I DUPLICATE KEYWORD ${it.key}`); keyword[it.key] = it.value; order.push(it.key); }
    else if (it.value !== null || !seenKey) {
      if (seenKey) err('IEFC006I POSITIONAL PARAMETERS MUST BE SPECIFIED BEFORE KEYWORD PARAMETERS');
      positional.push(it.value);
    }
  }
  return { positional, keyword, order };
}

/** A value as plain text: atoms as written, strings without their apostrophes, lists in parentheses. */
export function show(v) {
  if (!v) return '';
  if (v.kind === 'atom') return v.text;
  if (v.kind === 'str') return v.text;
  return '(' + v.items.map(i => (i.key ? i.key + '=' : '') + show(i.value)).join(',') + ')';
}
export const unquote = v => (v ? (v.kind === 'list' ? show(v) : v.text) : '');
/** The items of a value, a single value counting as a list of one. */
export const items = v => (!v ? [] : v.kind === 'list' ? v.items.map(i => i.value) : [v]);
export const sub = (v, key) => v?.kind === 'list' ? v.items.find(i => i.key === key)?.value ?? null : null;
