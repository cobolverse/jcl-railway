// Fixed-format COBOL, read as cards: the sequence area (1-6), the indicator (7),
// areas A and B (8-72). A word, a literal or a punctuation mark is a token, and
// each token knows the card and the column it came from.

export function cards(text) {
  return text.replace(/\r/g, '').replace(/\t/g, '    ').split('\n').map((raw, i) => {
    const ind = raw[6] ?? ' ';
    return { raw, n: i + 1, ind, text: raw.length > 7 ? raw.slice(7, 72) : '', comment: ind === '*' || ind === '/' || ind === 'D' || ind === 'd' };
  });
}

const SIGNED_AFTER = new Set(['TO', 'FROM', 'BY', 'GIVING', 'VALUE', 'VALUES', 'THAN', 'IS', 'ADD', 'SUBTRACT', 'MULTIPLY', 'DIVIDE', 'MOVE', 'WHEN', 'THRU', 'THROUGH', 'UNTIL', 'AND', 'OR', 'NOT', 'EQUAL', 'GREATER', 'LESS', 'DISPLAY', 'INTO']);
const PUNCT = ['**', '>=', '<=', '(', ')', ':', '+', '-', '*', '/', '=', '<', '>', ','];

/** Tokens of cards[from..to). A literal continued with '-' in column 7 is joined. */
export function tokens(cs, from = 0, to = cs.length) {
  const out = [];
  const push0 = out.push.bind(out);
  let lastEnd = -1, lastCard = -1;
  out.push = tk => { tk.adj = lastCard === tk.line && lastEnd === tk.col; lastCard = tk.line; lastEnd = tk.col + tk.t.length; return push0(tk); };
  for (let c = from; c < to; c++) {
    const card = cs[c];
    if (card.comment) continue;
    let s = card.text, k = 0;
    if (card.ind === '-') {
      // A continued literal goes on after the first quote on this card.
      const last = out.at(-1);
      const q = s.search(/["']/);
      if (last && last.kind === 'str' && last.open && q >= 0) {
        k = q + 1;
        const quote = last.quote;
        let body = '';
        while (k < s.length && !(s[k] === quote && s[k + 1] !== quote)) { if (s[k] === quote) { body += quote; k += 2; continue; } body += s[k++]; }
        last.value += body; last.open = k >= s.length;
        last.t = last.quote + last.value.replaceAll(quote, quote + quote) + last.quote;
        k++;
      }
    }
    while (k < s.length) {
      const ch = s[k];
      if (ch === ' ' || ch === ';') { k++; continue; }
      const col = k + 8;
      if (ch === '"' || ch === "'") {
        let v = '', j = k + 1, open = true;
        while (j < s.length) { if (s[j] === ch) { if (s[j + 1] === ch) { v += ch; j += 2; continue; } open = false; j++; break; } v += s[j++]; }
        if (open) v = v.replace(/ +$/, '');
        out.push({ t: ch + v.replaceAll(ch, ch + ch) + ch, up: null, kind: 'str', value: v, quote: ch, open, line: card.n, col });
        k = j; continue;
      }
      // X"0D0A" and the like
      if (/[XxZzNn]/.test(ch) && (s[k + 1] === '"' || s[k + 1] === "'")) {
        const q = s[k + 1]; let j = k + 2; while (j < s.length && s[j] !== q) j++;
        out.push({ t: s.slice(k, j + 1), up: s.slice(k, j + 1).toUpperCase(), kind: 'hex', line: card.n, col }); k = j + 1; continue;
      }
      if (ch === '.' && (k + 1 >= s.length || s[k + 1] === ' ')) { out.push({ t: '.', up: '.', kind: 'period', line: card.n, col }); k++; continue; }
      const prev = out.at(-1);
      const signOk = !prev || (prev.kind === 'punct' && prev.t !== ')') || (prev.kind === 'word' && SIGNED_AFTER.has(prev.up));
      if (/\d/.test(ch) || ((ch === '+' || ch === '-' || ch === '.') && /\d/.test(s[k + 1] ?? '') && (ch === '.' || signOk))) {
        const w = /^[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9]|^[A-Za-z0-9]/.exec(s.slice(k));
        if (/\d/.test(ch) && w && /[A-Za-z]/.test(w[0])) { out.push({ t: w[0], up: w[0].toUpperCase(), kind: 'word', line: card.n, col }); k += w[0].length; continue; }
        const m = /^[+-]?(\d+(\.\d+)?|\.\d+)/.exec(s.slice(k));
        out.push({ t: m[0], up: m[0], kind: 'num', line: card.n, col }); k += m[0].length; continue;
      }
      if (/[A-Za-z]/.test(ch)) {
        const w = /^[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9]|^[A-Za-z0-9]/.exec(s.slice(k))[0];
        out.push({ t: w, up: w.toUpperCase(), kind: 'word', line: card.n, col }); k += w.length; continue;
      }
      const p = PUNCT.find(x => s.startsWith(x, k));
      if (p) { out.push({ t: p, up: p, kind: 'punct', line: card.n, col }); k += p.length; continue; }
      if (ch === '.') { out.push({ t: '.', up: '.', kind: 'period', line: card.n, col }); k++; continue; }
      out.push({ t: ch, up: ch, kind: 'punct', line: card.n, col }); k++;
    }
  }
  return out;
}

/** Cards out of tokens: area B from column 12, a paragraph name in area A, long literals continued. */
export function emit(toks, { areaA = false } = {}) {
  const lines = [];
  let cur = '', first = true;
  const flush = () => { if (cur.trim()) lines.push(cur); cur = ''; first = true; };
  const start = () => ' '.repeat(7) + (areaA && first ? '' : '    ');
  for (const tk of toks) {
    let t = tk.t;
    if (first) { cur = start(); }
    if (tk.kind === 'str' && t.length > 60) {
      // A literal too long for one card: break it and continue it with '-' in column 7.
      const q = tk.quote; let body = t.slice(1, -1);
      if (cur.trim()) { lines.push(cur); }
      let piece = body.slice(0, 59); body = body.slice(59);
      lines.push(' '.repeat(11) + q + piece);
      while (body.length) {
        piece = body.slice(0, 58); body = body.slice(58);
        lines.push('      -    ' + q + piece + (body.length ? '' : q));
      }
      cur = ''; first = true; continue;
    }
    const sep = first || tk.adj || t === '.' ? '' : ' ';
    if (cur.length + sep.length + t.length > 72) { lines.push(cur); cur = ' '.repeat(11); }
    cur += (cur.endsWith(' ') ? '' : sep) + t;
    first = false;
  }
  flush();
  return lines;
}
