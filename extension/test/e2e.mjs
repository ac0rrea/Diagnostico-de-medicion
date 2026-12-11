// Prueba de punta a punta: carga la extensión en Chromium y la corre contra la tienda demo.
// Uso: node test/e2e.mjs  (requiere Playwright y Chromium instalados)
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startDemoStore } from './demo-store/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const extDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { server, port, hits } = await startDemoStore();
// --url https://tienda.com corre contra un sitio real (sin comparar estados).
const realUrl = process.argv.includes('--url') ? process.argv[process.argv.indexOf('--url') + 1] : '';
const base = realUrl ? new URL(realUrl).origin : `http://127.0.0.1:${port}`;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'weare-ext-'));
const context = await chromium.launchPersistentContext(profile, {
  headless: true,
  channel: 'chromium',
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`]
});
try {
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  const extId = new URL(worker.url()).host;

  const store = await context.newPage();
  store.on('dialog', d => d.dismiss());
  await store.goto(base + '/');
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({})).find(t => /^https?:/.test(t.url))?.id);

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  const call = msg => panel.evaluate(m => chrome.runtime.sendMessage(m), { tabId, ...msg });
  await call({ type: 'start', reload: false });
  if (process.argv.includes('--type')) await call({ type: 'option', key: 'typeInForms', value: true });
  await call({ type: 'auto' });

  const deadline = Date.now() + 240000;
  let session;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 2000));
    session = (await call({ type: 'get' })).session;
    if (session && !session.journey.running && session.journey.message) break;
  }
  const { evaluate } = await import('../lib/baseline.js');
  const { configuredEvents, skippedNotes, textSummary, htmlReport } = await import('../lib/report.js');
  const result = evaluate({ hits: session.hits, dl: session.dl, configured: configuredEvents(session), covered: new Set(session.covered), profile: session.profile || 'ecommerce', testSince: session.test?.since || 0, skipped: skippedNotes(session) });
  if (!realUrl) console.log('HITS', session.hits.map(h => h.name).join(','), '\nDL', session.dl.map(h => h.name).join(','), '\nSERVER', hits.map(h => h.body.split('&')[0]).join(','));
  console.log(session.journey.message);
  console.log(session.log.map(l => l.text).join('\n'));
  console.log('\n' + textSummary(session, result));
  if (process.argv.includes('--report')) fs.writeFileSync(process.argv[process.argv.indexOf('--report') + 1], htmlReport(session, result));
  const by = Object.fromEntries(result.rows.map(r => [r.name, r.state]));
  const expected = { view_item: 'Correcto', add_to_cart: 'Parcial', begin_checkout: 'Correcto', purchase: 'No verificable', view_item_list: 'Correcto', select_item: 'Correcto', search: 'Parcial', view_cart: 'No detectado', remove_from_cart: 'Correcto', select_promotion: 'Correcto' };
  const wrong = realUrl ? [] : Object.entries(expected).filter(([k, v]) => by[k] !== v);
  if (process.argv.includes('--shot')) {
    await panel.setViewportSize({ width: 400, height: 900 });
    await panel.goto(`chrome-extension://${extId}/panel.html?tab=${tabId}`);
    await panel.waitForTimeout(1500);
    await panel.screenshot({ path: process.argv[process.argv.indexOf('--shot') + 1], fullPage: true });
  }
  if (wrong.length) { console.error('Estados inesperados:', wrong); process.exitCode = 1; } else console.log('\nOK: estados esperados.');
} finally {
  await context.close();
  server.close();
}
