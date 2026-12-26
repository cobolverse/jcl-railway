// Drawing a moment of the scene. The picture is computed by RAILWAY.cob, a
// COBOL program that cobgl compiles to a shader: this file only packs the
// scene into the tables in its LINKAGE SECTION. Without WebGL 2 there is a
// plain canvas fallback, so the job still shows.

import { createStage } from '../../vendor/cobgl/stage.js';

const MAX = { SEGS: 128, STATIONS: 32, CARS: 96 };

export function createPainter(canvas, shader, { pixelRatio = Math.min(globalThis.devicePixelRatio ?? 1, 2) } = {}) {
  let stage = null, reason = '';
  try {
    stage = createStage(canvas, { pixelRatio });
    const r = stage.edit({ pixel: shader, file: 'RAILWAY' });
    if (!r.ok) { reason = `RAILWAY.cob didn't compile: line ${r.error.line}: ${r.error.message}`; stage = null; }
  } catch (e) { reason = e.message; stage = null; }
  if (stage) return { kind: 'cobgl', draw: (scene, at, clock) => drawGL(stage, scene, at, clock, pixelRatio), stage, reason: '' };
  return { kind: '2d', draw: (scene, at) => draw2D(canvas, scene, at, pixelRatio), reason };
}

function pack(scene, at, ratio) {
  const L = scene.layout, s = at.s;
  const segs = [], lit = [];
  for (const g of L.segs.slice(0, MAX.SEGS)) {
    segs.push(g.x0 * ratio, g.y0 * ratio, g.x1 * ratio, g.y1 * ratio);
    lit.push(g.kind === 1 && g.s0 < s ? 1 : 0, g.kind);
  }
  const stations = [];
  for (const st of at.stations.slice(0, MAX.STATIONS)) stations.push(st.x * ratio, st.y * ratio, st.state, st.signal);
  const cars = [], look = [];
  for (const c of at.cars.slice(0, MAX.CARS)) { cars.push(c.x * ratio, c.y * ratio, c.a, c.kind); look.push(c.alpha, c.light); }
  return { segs, lit, stations, cars, look };
}

function drawGL(stage, scene, at, clock, ratio) {
  const p = pack(scene, at, ratio);
  stage.frame({
    CLOCK: clock, SCALE: ratio,
    'N-SEGS': p.segs.length / 4, 'N-STATIONS': p.stations.length / 4, 'N-CARS': p.cars.length / 4,
    SEGS: p.segs, SEGLIT: p.lit, STATIONS: p.stations, CARS: p.cars, CARLOOK: p.look,
  });
}

/* ---- without a GPU */

const COLORS = { 1: '#fab333', 2: '#4d8ffa', 3: '#4de085', 4: '#b873fa', 5: '#f5ebc7', 6: '#4de0e0', 7: '#fa5252', 8: '#db994d', 9: '#8c8f9e' };
const STATE = ['#333d47', '#f2d966', '#40d98c', '#fab838', '#ff3840', '#4d4f57', '#ff1a99'];
const SIGNAL = ['#1f2126', '#40ff73', '#ff2e2e', '#ffb326'];

function draw2D(canvas, scene, at, ratio) {
  const w = Math.round(canvas.clientWidth * ratio), h = Math.round(canvas.clientHeight * ratio);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const g = canvas.getContext('2d');
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.fillStyle = '#0b0f12'; g.fillRect(0, 0, w, h);
  for (const s of scene.layout.segs) {
    g.strokeStyle = s.kind === 3 ? '#8c574d' : s.kind === 1 && s.s0 < at.s ? '#4df29e' : '#54667a';
    g.lineWidth = s.kind === 1 ? 4 : 3; g.beginPath(); g.moveTo(s.x0, s.y0); g.lineTo(s.x1, s.y1); g.stroke();
  }
  for (const st of at.stations) {
    g.fillStyle = STATE[st.state | 0] ?? STATE[0]; g.fillRect(st.x - 30, st.y + 8, 60, 10);
    g.fillStyle = SIGNAL[st.signal | 0]; g.beginPath(); g.arc(st.x - 42, st.y - 16, 4.5, 0, 7); g.fill();
  }
  for (const c of at.cars) {
    g.save(); g.globalAlpha = c.alpha; g.translate(c.x, c.y); g.rotate(c.a);
    const hw = c.kind === 1 ? 16 : 13;
    g.fillStyle = COLORS[c.kind] ?? '#999'; g.fillRect(-hw, -7, hw * 2, 14);
    g.restore();
  }
}
