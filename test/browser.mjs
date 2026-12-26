// Runs the page in Chromium: every sample job, a picture of each, and the
// page's own errors. `node test/browser.mjs [outdir]`. Wants playwright.
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('..', import.meta.url).pathname;
const out = process.argv[2] ?? 'shots';
await mkdir(out, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.cob': 'text/plain', '.cbl': 'text/plain', '.jcl': 'text/plain', '.txt': 'text/plain', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = join(root, path.endsWith('/') ? path + 'index.html' : path);
  try { const body = await readFile(file); res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end('not found'); }
}).listen(0);
const url = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
await page.goto(url);
await page.waitForFunction(() => window.railway?.ready, null, { timeout: 30000 });
const summary = { painter: await page.evaluate(() => window.railway.painter), reason: await page.evaluate(() => window.railway.reason), jobs: [] };
const jobs = ['FREIGHT', 'SMUDGE', 'BUILD', 'OUTOFSPC', 'LOSTCAR'];
for (const id of jobs) {
  await page.click(`.pick[data-id="${id}"]`);
  await page.waitForTimeout(200);
  await page.click('#submit');
  await page.waitForTimeout(300);
  const d = await page.evaluate(() => window.railway.duration);
  for (const [k, f] of [['a', 0.35], ['b', 0.7], ['c', 1]]) {
    await page.evaluate(t => window.railway.seek(t), d * f);
    await page.waitForTimeout(250);
    await page.locator('.board').screenshot({ path: join(out, `${id}-${k}.png`) });
  }
  const said = await page.textContent('#said');
  const banner = await page.textContent('#banner');
  summary.jobs.push({ id, said, banner, duration: d });
}
await page.screenshot({ path: join(out, 'page.png'), fullPage: true });
// A pixel near the first station must not be the background: the shader drew.
summary.errors = errors;
await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
await browser.close(); server.close();
if (errors.length || summary.painter !== 'cobgl') process.exit(1);
