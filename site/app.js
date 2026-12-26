// The page: the editor, the spool, the yard, and the railway that shows a job running.

import { runJob } from '../src/jcl/run.js';
import { System, makeDataset } from '../src/jcl/system.js';
import { JOBS, loadYard, readJob } from '../samples/index.js';
import { buildScene, KIND } from '../src/railway/scene.js';
import { createPainter } from '../src/railway/draw.js';

const $ = id => document.getElementById(id);
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const read = path => fetch(`samples/${path}`).then(r => { if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.text(); });
const COLOR = { [KIND.READ]: '#4d8ffa', [KIND.NEW]: '#4de085', [KIND.TEMP]: '#b873fa', [KIND.SYSOUT]: '#f5ebc7', [KIND.CARDS]: '#4de0e0', [KIND.DELETED]: '#fa5252', [KIND.LIBRARY]: '#db994d', [KIND.UNCATALOGED]: '#8c8f9e', [KIND.ENGINE]: '#fab333' };

const canvas = $('rail'), panel = $('panel'), labelsBox = $('labels');
const state = { yard: null, scene: null, result: null, t: 0, playing: true, speed: 1, drafts: {}, pick: 'FREIGHT', at: null, view: null };
let painter, shader;

async function freshYard() { state.yard = new System((await loadYard(read)).map(makeDataset)); }

/* ---- the job editor */

function setJob(id, text) {
  if ($('jcl').value) state.drafts[state.pick] = $('jcl').value;
  state.pick = id;
  $('jcl').value = state.drafts[id] ?? text;
  const j = JOBS.find(x => x.id === id);
  $('blurb').textContent = j?.blurb ?? '';
  for (const b of $('picks').children) b.setAttribute('aria-pressed', String(b.dataset.id === id));
  gutter();
}
function gutter(errLine = 0) {
  const n = $('jcl').value.split('\n').length;
  $('gutter').innerHTML = Array.from({ length: n }, (_, i) => i + 1 === errLine ? `<span class="err">${i + 1}</span>` : String(i + 1)).join('\n') + '\n';
  $('gutter').scrollTop = $('jcl').scrollTop;
}
$('jcl').addEventListener('input', () => gutter());
$('jcl').addEventListener('scroll', () => { $('gutter').scrollTop = $('jcl').scrollTop; });

/* ---- running it */

function submit() {
  const text = $('jcl').value;
  let r;
  try { r = runJob(text, state.yard, { now: new Date() }); }
  catch (e) { $('said').textContent = `The system fell over: ${e.message}`; $('said').className = 'said bad'; console.error(e); return; }
  state.result = r;
  $('said').textContent = `${r.name} ${r.jobid}: ${r.result}`;
  $('said').className = 'said' + (r.result === 'JCL ERROR' || r.abend ? ' bad' : '');
  gutter(r.errorLine ?? 0);
  spoolTabs(r);
  yardTable();
  scene();
  state.t = 0; state.playing = true; playButton();
  $('step').hidden = true;
  window.railway.result = r;
}
$('submit').addEventListener('click', submit);
$('jcl').addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submit(); } });

function scene() {
  if (!state.result) return;
  const W = panel.clientWidth;
  state.scene = buildScene(state.result, W);
  canvas.style.height = `${state.scene.layout.H}px`;
  labelsBox.innerHTML = '';
  const L = state.scene.layout;
  const place = (text, x, y) => { const d = document.createElement('div'); d.className = 'place'; d.textContent = text; d.style.left = `${x}px`; d.style.top = `${y}px`; labelsBox.append(d); };
  place('The yard: cataloged data sets', 34, L.yardTop - 30);
  place('Print shed: SYSOUT', 34, L.shedY - 32);
  place('Scrap line: deleted', W / 2 + 30, L.scrapY - 32);
  state.stationEls = state.result.steps.map((rec, i) => {
    const st = L.stationAt[i];
    const d = document.createElement('div');
    d.className = 'st';
    d.style.left = `${st.x}px`; d.style.top = `${st.y - 26}px`;
    d.innerHTML = `<div class="nm">${esc(rec.name)}</div><div class="pg">${esc(rec.pgm)}</div><div class="ch"></div>`;
    d.addEventListener('click', () => stepCard(rec));
    labelsBox.append(d);
    return d;
  });
}

function stepCard(rec) {
  const box = $('step');
  const rows = (rec.dispositions ?? []).map(d => `<tr><td>${esc(d.dd)}</td><td>${esc(d.dsn)}</td><td>${esc(d.action)}</td></tr>`).join('');
  const what = rec.status === 'ran' ? (rec.abend ? `Abended: ${rec.abend}. ${rec.abendDetail ?? ''}` : `Ran, return code ${rec.rc}.`) : rec.status === 'jcl' ? `JCL error: ${rec.reason}` : `Didn't run: ${rec.reason}`;
  box.innerHTML = `<h3>${esc(rec.name)}: EXEC PGM=${esc(rec.pgm)}${rec.lib ? ` from ${esc(rec.lib)}` : ''}</h3><div>${esc(what)}</div>${rows ? `<table>${rows}</table>` : ''}`;
  box.hidden = false;
  const tab = state.result.spool.findIndex(s => s.step === rec.name);
  if (tab >= 0) showSpool(tab);
}

/* ---- the spool */

function spoolTabs(r) {
  const box = $('tabs');
  box.innerHTML = '';
  r.spool.forEach((s, i) => {
    const b = document.createElement('button');
    b.className = 'tab'; b.type = 'button'; b.setAttribute('role', 'tab');
    b.textContent = s.step ? `${s.step}.${s.dd}` : s.dd;
    b.addEventListener('click', () => showSpool(i));
    box.append(b);
  });
  showSpool(0);
}
function showSpool(i) {
  const s = state.result.spool[i];
  [...$('tabs').children].forEach((b, k) => b.setAttribute('aria-selected', String(k === i)));
  $('spool').innerHTML = s.lines.map(l => {
    const e = esc(l);
    if (/ABEND|JCL ERROR|NOT FOUND|IEF212I|IGD17101I|IEC\d+I|CSV003I|IEFC\d+I .*(ERROR|INCORRECT|UNIDENTIFIED|UNBALANCED)|IGZ\d+S|\bS  /.test(l)) return `<span class="bad">${e}</span>`;
    if (/IEF20[26]I|IEF272I|FLUSH|IEF201I/.test(l)) return `<span class="hl">${e}</span>`;
    if (/IEF142I|\$HASP395 .* RC=0000|CATALOGED/.test(l)) return `<span class="good">${e}</span>`;
    return e;
  }).join('\n');
}

/* ---- the yard */

function kindOf(d) { return d.dsorg === 'PO' ? KIND.LIBRARY : d.temp ? KIND.TEMP : d.cataloged ? KIND.READ : KIND.UNCATALOGED; }
function yardTable() {
  const body = $('yard').querySelector('tbody');
  body.innerHTML = '';
  for (const d of state.yard.list()) {
    const tr = document.createElement('tr');
    const n = d.dsorg === 'PO' ? `${Object.keys(d.members).length} members` : String(d.records.length);
    tr.innerHTML = `<td><span class="sw" style="background:${COLOR[kindOf(d)]}"></span>${esc(d.dsn)}</td><td>${d.dsorg === 'PO' ? 'library' : 'sequential'}${d.cataloged ? '' : ', not cataloged'}</td><td>${n}</td><td>${esc(d.volser)}</td>`;
    tr.addEventListener('click', () => view(d.dsn));
    if (state.view?.dsn === d.dsn) tr.className = 'on';
    body.append(tr);
  }
}
function view(dsn, member) {
  const d = state.yard.sets.get(dsn);
  if (!d) return;
  const sel = $('vmember');
  if (d.dsorg === 'PO') {
    const names = Object.keys(d.members);
    member = member ?? names[0];
    sel.innerHTML = names.map(n => `<option${n === member ? ' selected' : ''}>${esc(n)}</option>`).join('');
    sel.hidden = false;
  } else sel.hidden = true;
  state.view = { dsn, member };
  $('vname').textContent = `${dsn}${member ? `(${member})` : ''}, LRECL=${d.lrecl ?? '?'}`;
  const recs = member ? d.members[member] ?? [] : d.records;
  $('vtext').value = recs.map(r => r.replace(/ +$/, '')).join('\n');
  $('vtext').readOnly = false;
  $('vsave').hidden = false;
  yardTable();
}
$('vmember').addEventListener('change', e => view(state.view.dsn, e.target.value));
$('vsave').addEventListener('click', () => {
  const v = state.view; if (!v) return;
  const d = state.yard.sets.get(v.dsn); if (!d) return;
  const lines = $('vtext').value.replace(/\n$/, '').split('\n').map(l => d.recfm?.startsWith('F') && d.lrecl ? l.padEnd(d.lrecl).slice(0, d.lrecl) : l);
  if (v.member) d.members[v.member] = lines; else d.records = lines;
  $('vname').textContent = `${v.dsn}${v.member ? `(${v.member})` : ''}: saved, ${lines.length} records`;
  yardTable();
});
$('reset').addEventListener('click', async () => { await freshYard(); state.view = null; $('vtext').value = ''; $('vname').textContent = 'Pick a data set'; $('vsave').hidden = true; $('vmember').hidden = true; yardTable(); });

/* ---- the moving picture */

function playButton() { $('play').textContent = state.playing ? 'Pause' : 'Play'; $('play').setAttribute('aria-pressed', String(state.playing)); }
$('play').addEventListener('click', () => { if (!state.playing && state.scene && state.t >= state.scene.duration) state.t = 0; state.playing = !state.playing; playButton(); });
$('again').addEventListener('click', () => { state.t = 0; state.playing = true; playButton(); });
$('speed').addEventListener('change', e => { state.speed = +e.target.value; });
$('scrub').addEventListener('input', e => { if (state.scene) { state.t = state.scene.duration * e.target.value / 1000; } });
addEventListener('resize', () => { const t = state.t; scene(); state.t = t; });

panel.addEventListener('mousemove', e => {
  const at = state.at; if (!at) return;
  const r = panel.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  let best = null, bd = 18;
  for (const c of at.cars) { const d = Math.hypot(c.x - x, c.y - y); if (d < bd) { bd = d; best = c; } }
  const tip = $('tip');
  if (!best) { tip.hidden = true; return; }
  tip.innerHTML = `<b>${esc(best.label ?? best.id)}</b><br><span>${esc(best.info ?? '')}</span>`;
  tip.style.left = `${Math.min(x + 14, r.width - 260)}px`; tip.style.top = `${y + 14}px`;
  tip.hidden = false;
});
panel.addEventListener('mouseleave', () => { $('tip').hidden = true; });

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  const sc = state.scene;
  if (sc) {
    if (state.playing) { state.t += dt * state.speed; if (state.t >= sc.duration) { state.t = sc.duration; state.playing = false; playButton(); } }
    $('scrub').value = String(Math.round(1000 * state.t / sc.duration));
    const at = sc.sample(state.t);
    state.at = at;
    painter.draw(sc, at, now / 1000);
    at.stations.forEach((st, i) => {
      const el = state.stationEls?.[i]; if (!el) return;
      const ch = el.querySelector('.ch');
      const l = st.label ?? {};
      if (ch.textContent !== (l.text ?? '')) { ch.textContent = l.text ?? ''; ch.className = `ch ${l.tone ?? ''}`; el.title = l.detail ?? ''; }
    });
    const b = $('banner');
    if (b.textContent !== at.banner.text) { b.textContent = at.banner.text; b.className = `banner ${at.banner.tone}`; }
  }
  requestAnimationFrame(frame);
}

/* ---- start */

async function start() {
  shader = await fetch('src/railway/RAILWAY.cob').then(r => r.text());
  painter = createPainter(canvas, shader);
  $('painter').textContent = painter.kind === 'cobgl' ? 'drawn by RAILWAY.cob on your GPU' : `drawn without a GPU (${painter.reason})`;
  await freshYard();
  for (const j of JOBS) {
    const b = document.createElement('button');
    b.className = 'pick'; b.type = 'button'; b.dataset.id = j.id; b.textContent = j.title; b.title = j.blurb;
    b.addEventListener('click', async () => setJob(j.id, await readJob(read, j.id)));
    $('picks').append(b);
  }
  setJob('FREIGHT', await readJob(read, 'FREIGHT'));
  yardTable();
  submit();
  requestAnimationFrame(frame);
  window.railway.ready = true;
}
window.railway = { ready: false, submit: () => submit(), setText: t => { $('jcl').value = t; gutter(); }, seek: t => { state.t = t; state.playing = false; playButton(); }, get duration() { return state.scene?.duration ?? 0; }, get painter() { return painter?.kind; }, get reason() { return painter?.reason; } };
start().catch(e => { $('said').textContent = `The page didn't start: ${e.message}`; $('said').className = 'said bad'; console.error(e); });
