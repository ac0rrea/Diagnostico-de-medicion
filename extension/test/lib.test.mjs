import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGa4Collect, parseCollect, parseItem } from '../lib/ga4.js';
import { evaluate, eventFromDataLayer, checkParams } from '../lib/baseline.js';
import { parseGtmContainer } from '../lib/gtm.js';

test('reconoce envíos a GA4 y descarta Universal Analytics', () => {
  assert.ok(isGa4Collect('https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123&en=page_view'));
  assert.ok(isGa4Collect('https://sgtm.tienda.com/data?v=2&tid=G-ABC123&en=view_item'));
  assert.ok(!isGa4Collect('https://www.google-analytics.com/collect?v=1&tid=UA-1-1&t=pageview'));
  assert.ok(!isGa4Collect('https://example.com/api?v=2'));
});

test('lee varios eventos de un envío POST con ítems y parámetros', () => {
  const url = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123&cu=ARS&dl=https%3A%2F%2Ftienda.com%2Fp%2F1';
  const body = 'en=view_item&epn.value=1500&pr1=idSKU1~nmRemera~pr1500~qt1\r\nen=add_to_cart&epn.value=1500&pr1=idSKU1~nmRemera~pr1500~qt1&ep.transaction_id=';
  const events = parseCollect(url, body);
  assert.equal(events.length, 2);
  assert.equal(events[0].name, 'view_item');
  assert.equal(events[0].currency, 'ARS');
  assert.equal(events[0].value, 1500);
  assert.deepEqual(events[0].items[0], { item_id: 'SKU1', item_name: 'Remera', price: 1500, quantity: 1 });
  assert.equal(events[1].name, 'add_to_cart');
  assert.equal(events[0].measurementId, 'G-ABC123');
});

test('lee un ítem con categoría y variante', () => {
  assert.deepEqual(parseItem('idA1~nmZapa~caCalzado~vaRojo~k0color~v0rojo'), { item_id: 'A1', item_name: 'Zapa', item_category: 'Calzado', item_variant: 'Rojo' });
});

test('normaliza eventos del dataLayer y de gtag', () => {
  const a = eventFromDataLayer({ event: 'add_to_cart', ecommerce: { currency: 'ARS', value: 10, items: [{ item_id: '1' }] } });
  assert.equal(a.name, 'add_to_cart');
  assert.equal(a.items.length, 1);
  const b = eventFromDataLayer(['event', 'view_item', { currency: 'USD', value: 3, items: [] }]);
  assert.equal(b.name, 'view_item');
  assert.equal(eventFromDataLayer({ event: 'gtm.js' }), null);
  assert.equal(eventFromDataLayer({ event: 'productDetail', ecommerce: { detail: { products: [] } } }).legacy, true);
});

test('valida parámetros clave y formato', () => {
  assert.deepEqual(checkParams({ currency: 'ARS', value: 10, items: [{ item_id: '1' }] }, ['currency', 'value', 'items']), { missing: [], errors: [] });
  const r = checkParams({ currency: 'pesos', value: 'abc', items: [] }, ['currency', 'value', 'items']);
  assert.deepEqual(r.missing, ['items']);
  assert.equal(r.errors.length, 2);
});

test('evalúa contra el parámetro base con los estados del aplicativo', () => {
  const hits = [
    { name: 'view_item', currency: 'ARS', value: 10, items: [{ item_id: '1' }], measurementId: 'G-1', page: '/p', ts: 1 },
    { name: 'add_to_cart', currency: 'ARS', items: [{ item_id: '1' }], measurementId: 'G-1', page: '/p', ts: 2 },
    { name: 'view_search_results', params: { search_term: 'remera' }, items: [], measurementId: 'G-1', page: '/s', ts: 3 },
    { name: 'scroll', items: [], measurementId: 'G-1', ts: 4 }
  ];
  const dl = [{ name: 'view_item_list', items: [] }];
  const covered = new Set(['home', 'search', 'listing', 'product', 'add_to_cart', 'cart', 'checkout']);
  const { rows, others, alert } = evaluate({ hits, dl, configured: new Set(['begin_checkout']), covered });
  const by = Object.fromEntries(rows.map(r => [r.name, r]));
  assert.equal(by.view_item.state, 'Correcto');
  assert.equal(by.add_to_cart.state, 'Parcial');
  assert.match(by.add_to_cart.notes[0], /value/);
  assert.equal(by.begin_checkout.state, 'No detectado');
  assert.match(by.begin_checkout.notes[0], /configurado en GTM/);
  assert.equal(by.purchase.state, 'No verificable');
  assert.equal(by.view_item_list.state, 'Parcial');
  assert.equal(by.search.state, 'Correcto');
  assert.equal(by.add_shipping_info.state, 'No verificable');
  assert.deepEqual(others, ['scroll']);
  assert.equal(alert, 'roja');
  assert.ok(evaluate({ started: false }).rows.every(r => r.state === 'Pendiente'));
});

test('marca posibles duplicados', () => {
  const ev = { name: 'view_item', currency: 'ARS', value: 1, items: [{ item_id: '1' }], measurementId: 'G-1', page: '/p' };
  const { rows } = evaluate({ hits: [{ ...ev, ts: 100 }, { ...ev, ts: 400 }], covered: new Set(['product']) });
  assert.match(rows.find(r => r.name === 'view_item').notes.join(' '), /posible duplicado/);
});

test('lee eventos GA4 del contenedor GTM, incluidos los dinámicos', () => {
  const resource = {
    version: '42',
    macros: [{ function: '__e' }, { function: '__v', vtp_name: 'ecommerce' }],
    tags: [
      { function: '__googtag', vtp_tagId: 'G-ABC123' },
      { function: '__gaawe', vtp_eventName: 'add_to_cart' },
      { function: '__gaawe', vtp_eventName: 'purchase', paused: true },
      { function: '__gaawe', vtp_eventName: ['macro', 0] },
      { function: '__html', vtp_html: '<script>"resource"</script>' }
    ],
    predicates: [
      { function: '_eq', arg0: ['macro', 0], arg1: 'view_item' },
      { function: '_re', arg0: ['macro', 0], arg1: '^(begin_checkout|view_cart)$' }
    ],
    rules: [[['if', 0], ['add', 3]], [['if', 1], ['add', 3]]]
  };
  const js = `(function(){var data = {"resource": ${JSON.stringify(resource)}, "runtime": []};})()`;
  const c = parseGtmContainer(js);
  assert.equal(c.version, '42');
  assert.deepEqual(c.measurementIds, ['G-ABC123']);
  assert.deepEqual(c.events.map(e => e.name), ['add_to_cart', 'begin_checkout', 'purchase', 'view_cart', 'view_item']);
  assert.equal(c.events.find(e => e.name === 'purchase').paused, true);
  assert.equal(c.dynamicTags, 1);
  assert.equal(parseGtmContainer('nada'), null);
});

test('perfil leads: conversión propia, disparo sin envío y prueba autorizada', () => {
  const conv = { name: 'form_submit_venta', items: [], params: {}, measurementId: 'G-1', page: 'https://sitio.com/contratacion/paso-1', ts: 100 };
  const base = { profile: 'leads', configured: new Set(['form_submit_venta']), covered: new Set(['home', 'plans', 'cta', 'form']) };
  let rows = evaluate({ ...base, hits: [conv] }).rows;
  let lead = rows.find(r => r.name === 'generate_lead');
  assert.equal(lead.state, 'Con errores');
  assert.match(lead.notes[0], /sin que se enviara el formulario \(en \/contratacion\/paso-1\)/);
  assert.equal(rows.find(r => r.name === 'select_item').state, 'No detectado');

  // Sin hits: queda No verificable y muestra lo configurado en GTM.
  lead = evaluate({ ...base, hits: [] }).rows.find(r => r.name === 'generate_lead');
  assert.equal(lead.state, 'No verificable');
  assert.match(lead.notes.join(' '), /form_submit_venta/);

  // Con prueba autorizada: solo cuenta lo que llegó después de empezarla.
  const covered = new Set([...base.covered, 'submit']);
  lead = evaluate({ ...base, covered, testSince: 50, hits: [{ ...conv, ts: 200 }] }).rows.find(r => r.name === 'generate_lead');
  assert.equal(lead.state, 'Correcto');
  assert.match(lead.notes.join(' '), /Se mide como form_submit_venta/);
});

test('compra de prueba: purchase con transaction_id', () => {
  const purchase = { name: 'purchase', currency: 'ARS', value: 1000, transaction_id: 'T1', items: [{ item_id: '1' }], measurementId: 'G-1', page: '/gracias', ts: 10 };
  const row = evaluate({ hits: [purchase], covered: new Set(['purchase']), testSince: 5 }).rows.find(r => r.name === 'purchase');
  assert.equal(row.state, 'Correcto');
  const sinId = evaluate({ hits: [{ ...purchase, transaction_id: undefined }], covered: new Set(['purchase']) }).rows.find(r => r.name === 'purchase');
  assert.equal(sinId.state, 'Parcial');
});

test('insights: veredicto y hallazgos en lenguaje simple', async () => {
  const { buildInsights } = await import('../lib/insights.js');
  const session = { origin: 'https://sitio.com', profile: 'leads', gaIds: ['G-1', 'G-2'], uaIds: ['UA-1-1'], steps: {}, covered: ['plans', 'cta', 'form'],
    hits: [{ name: 'form_submit_venta', page: 'https://sitio.com/contratar', measurementId: 'G-1', ts: 1, items: [] }, { name: 'page_view', page: 'https://otro.sitio.com/', measurementId: 'G-2', ts: 2, items: [] }] };
  const result = evaluate({ profile: 'leads', hits: session.hits, covered: new Set(session.covered) });
  const ins = buildInsights(session, result);
  assert.match(ins.title, /sin que nadie envíe/);
  assert.equal(ins.findings[0].title, 'Las conversiones están infladas');
  assert.ok(ins.findings.some(f => /Universal Analytics/.test(f.title)));
  assert.ok(ins.findings.some(f => /propiedades separadas/.test(f.title)));
  assert.equal(ins.phases.length, 5);
  assert.match(ins.steps[0], /disparador de la conversión/);

  const shop = { origin: 'https://tienda.com', profile: 'ecommerce', gaIds: ['G-1'], uaIds: [], steps: {}, covered: ['product', 'add_to_cart'],
    hits: [{ name: 'view_item', currency: 'ARS', value: 1, items: [{ item_id: '1' }], measurementId: 'G-1', page: 'https://tienda.com/p', ts: 1 }] };
  const ins2 = buildInsights(shop, evaluate({ hits: shop.hits, covered: new Set(shop.covered) }));
  assert.match(ins2.title, /agregar al carrito/);
  assert.equal(ins2.findings[0].tag, 'Prioridad alta');
});
