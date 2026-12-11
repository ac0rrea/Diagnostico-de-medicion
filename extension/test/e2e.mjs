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
  if (process.argv.includes('--no-advance')) await call({ type: 'option', key: 'advanceForms', value: false });
  if (process.argv.includes('--purchase')) await call({ type: 'option', key: 'purchaseTest', value: true });
  if (process.argv.includes('--submit')) await call({ type: 'option', key: 'submitForms', value: true });
  await call({ type: 'auto' });

  const deadline = Date.now() + 600000;
  let session;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 2000));
    session = (await call({ type: 'get' })).session;
    if (session && !session.journey.running && session.journey.message) break;
  }
  // --google simula las API de GA4 y GTM (sin cuenta real) para probar la conexión.
  const mockGoogle = process.argv.includes('--google');
  if (mockGoogle) {
    await worker.evaluate(async ({ ga, gtm }) => {
      await chrome.storage.session.set({ googleToken: { value: 'prueba', expires: Date.now() + 3600000 } });
      const t = (key, value) => ({ type: 'template', key, value });
      const row = (v, ...m) => ({ dimensionValues: [{ value: v }], metricValues: m.map(x => ({ value: String(x) })) });
      const routes = [
        [/accountSummaries/, { accountSummaries: [{ displayName: 'Demo', propertySummaries: [{ property: 'properties/9', displayName: 'Tienda demo' }] }] }],
        [/properties\/9\/dataStreams/, { dataStreams: [{ displayName: 'Web', webStreamData: { measurementId: ga, defaultUri: 'http://127.0.0.1' } }] }],
        [/keyEvents/, { keyEvents: [{ eventName: 'begin_checkout' }] }],
        [/runRealtimeReport/, { rows: [row('view_item', 3), row('page_view', 8)] }],
        [/runReport/, body => /transactionId/.test(body) ? { rows: [row('A-1', 50, 90000), row('(not set)', 4, 0)] }
          : { rows: [row('page_view', 50000), row('view_item', 12000), row('purchase', 54), row('view_cart', 800), row('add_shipping_info', 300)] }],
        [/containers:lookup/, { path: 'accounts/1/containers/2', name: 'Tienda demo', publicId: gtm }],
        [/versions:live/, { containerVersionId: '17', name: 'Black Friday', trigger: [{ triggerId: '5', name: 'Gracias', type: 'pageview' }],
          tag: [{ name: 'GA4 purchase', type: 'gaawe', parameter: [t('eventName', 'purchase')], firingTriggerId: ['5'] },
            { name: 'GA4 wishlist', type: 'gaawe', parameter: [t('eventName', 'add_to_wishlist')], firingTriggerId: ['2147479553'], paused: true }] }],
        [/workspaces\/3\/status/, { workspaceChange: [{ changeStatus: 'updated', tag: { name: 'GA4 purchase' } }] }],
        [/\/workspaces$/, { workspace: [{ path: 'accounts/1/containers/2/workspaces/3', name: 'Default' }] }]
      ];
      const real = globalThis.fetch;
      globalThis.fetch = async (url, opts = {}) => {
        if (!/googleapis\.com/.test(url)) return real(url, opts);
        const hit = routes.find(([re]) => re.test(url));
        const data = hit ? (typeof hit[1] === 'function' ? hit[1](opts.body || '') : hit[1]) : { error: { message: 'no mock' } };
        return new Response(JSON.stringify(data), { status: hit ? 200 : 404, headers: { 'Content-Type': 'application/json' } });
      };
    }, { ga: session.gaIds.find(id => /^G-/.test(id)), gtm: session.gtmIds[0] || 'GTM-DEMO' });
    if (!session.gtmIds.length) console.log('(sin GTM detectado)');
    const res = await call({ type: 'google:load' });
    session = (await call({ type: 'get' })).session;
    console.log('GOOGLE', JSON.stringify(res), JSON.stringify({ ga4: session.suite.ga4?.property, gtm: Object.keys(session.suite.gtm) }));
  }
  const { configuredEvents, skippedNotes, textSummary, htmlReport, analyze } = await import('../lib/report.js');
  const result = analyze(session);
  if (!realUrl) console.log('HITS', session.hits.map(h => h.name).join(','), '\nDL', session.dl.map(h => h.name).join(','), '\nSERVER', hits.map(h => h.body.split('&')[0]).join(','));
  console.log(session.journey.message);
  console.log(session.log.map(l => l.text).join('\n'));
  console.log('\n' + textSummary(session, result));
  if (process.argv.includes('--dump')) fs.writeFileSync(process.argv[process.argv.indexOf('--dump') + 1], JSON.stringify(session, null, 1));
  if (process.argv.includes('--report')) fs.writeFileSync(process.argv[process.argv.indexOf('--report') + 1], htmlReport(session, result));
  const by = Object.fromEntries(result.rows.map(r => [r.name, r.state]));
  const expected = { view_item: 'Correcto', add_to_cart: 'Parcial', begin_checkout: 'Correcto', purchase: 'No verificable', view_item_list: 'Correcto', select_item: 'Correcto', search: 'Parcial', view_cart: 'No detectado', remove_from_cart: 'Correcto', select_promotion: 'Correcto', add_shipping_info: 'Correcto', add_payment_info: 'Correcto' };
  if (process.argv.includes('--purchase')) expected.purchase = 'Correcto';
  // Con GA4: purchase pasa a verificado (con compras sin pedido = Parcial), view_cart aparece en 28 días.
  if (mockGoogle) Object.assign(expected, { purchase: 'Con errores', view_cart: 'Parcial', add_shipping_info: 'Correcto', sign_up: 'No detectado' });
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
