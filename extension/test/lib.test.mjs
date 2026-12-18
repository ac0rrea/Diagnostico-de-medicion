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
  assert.ok(ins.findings.some(f => f.title === 'otro.sitio.com mide en su propia propiedad de GA4'));
  const mixed = buildInsights({ ...session, hits: [...session.hits, { name: 'page_view', page: 'https://otro.sitio.com/', measurementId: 'G-1', ts: 3, items: [] }] }, result);
  assert.ok(mixed.findings.some(f => f.title === 'otro.sitio.com se mide en su propiedad y también en la del sitio principal'));
  assert.ok(mixed.steps.some(s => /^Medir otro\.sitio\.com solo en su propiedad \(G-2\): sacar de ese sitio la etiqueta de G-1/.test(s)));
  assert.ok(!ins.steps.some(s => /generate_lead/.test(s)));
  assert.equal(ins.phases.length, 5);
  assert.match(ins.steps[0], /disparador de la conversión/);

  const shop = { origin: 'https://tienda.com', profile: 'ecommerce', gaIds: ['G-1'], uaIds: [], steps: {}, covered: ['product', 'add_to_cart'],
    hits: [{ name: 'view_item', currency: 'ARS', value: 1, items: [{ item_id: '1' }], measurementId: 'G-1', page: 'https://tienda.com/p', ts: 1 }] };
  const ins2 = buildInsights(shop, evaluate({ hits: shop.hits, covered: new Set(shop.covered) }));
  assert.match(ins2.title, /agregar al carrito/);
  assert.equal(ins2.findings[0].tag, 'Prioridad alta');
});

test('GTM por API: conversión que se activa al cargar la página, pausadas y cambios sin publicar', async () => {
  const { analyzeGtmVersion } = await import('../lib/suite.js');
  const p = (key, value) => ({ type: 'template', key, value });
  const version = {
    containerVersionId: '42', name: 'Lanzamiento',
    trigger: [
      { triggerId: '10', name: 'Paso 1 contratación', type: 'pageview', filter: [{ type: 'contains', parameter: [p('arg0', '{{Page Path}}'), p('arg1', '/contratacion')] }] },
      { triggerId: '11', name: 'Envío OK', type: 'customEvent', customEventFilter: [{ type: 'equals', parameter: [p('arg0', '{{_event}}'), p('arg1', 'form_ok')] }] }
    ],
    tag: [
      { name: 'GA4 config', type: 'googtag', parameter: [p('tagId', 'G-ABC')] },
      { name: 'GA4 venta', type: 'gaawe', parameter: [p('eventName', 'form_submit_venta')], firingTriggerId: ['10'] },
      { name: 'GA4 lead', type: 'gaawe', parameter: [p('eventName', 'generate_lead')], firingTriggerId: ['11'] },
      { name: 'GA4 viejo', type: 'gaawe', parameter: [p('eventName', 'view_item_list')], firingTriggerId: ['2147479553'], paused: true }
    ]
  };
  const pattern = /^purchase$|(generate_lead|lead|venta)/i;
  const out = analyzeGtmVersion(version, { changes: [{ change: 'updated' }], conversionPattern: pattern });
  assert.deepEqual(out.measurementIds, ['G-ABC']);
  assert.equal(out.ga4Events.length, 3);
  assert.equal(out.pendingChanges, 1);
  const kinds = out.issues.map(i => `${i.kind}:${i.event}`);
  assert.ok(kinds.includes('conversion_on_load:form_submit_venta'));
  assert.ok(!kinds.includes('conversion_on_load:generate_lead'));
  assert.ok(kinds.includes('paused:view_item_list'));
  assert.match(out.issues.find(i => i.kind === 'conversion_on_load').text, /Page Path contiene \/contratacion/);

  // Página de gracias: no es una conversión inflada.
  const gracias = analyzeGtmVersion({
    trigger: [{ triggerId: '20', name: 'Página gracias', type: 'pageview', filter: [{ type: 'startsWith', parameter: [p('arg0', '{{Page Path}}'), p('arg1', '/gracias/')] }] },
      { triggerId: '21', name: 'Clic en contratar plan', type: 'click', filter: [{ type: 'contains', parameter: [p('arg0', '{{Click Classes}}'), p('arg1', 'button-plan')] }] }],
    tag: [{ name: 'GA4 venta', type: 'gaawe', parameter: [p('eventName', 'form_submit_venta')], firingTriggerId: ['20'] },
      { name: 'GA4 select', type: 'gaawe', parameter: [p('eventName', 'select_item')], firingTriggerId: ['21'] }]
  }, { conversionPattern: pattern });
  assert.deepEqual(gracias.issues.map(i => i.kind), ['conversion_on_thanks']);
  const triggers = Object.fromEntries(gracias.ga4Events.map(e => [e.eventName, e.triggers]));
  const res = evaluate({ profile: 'leads', hits: [], configured: new Set(['form_submit_venta', 'select_item']), covered: new Set(['plans', 'cta', 'form', 'submit']), testSince: 5,
    suite: { history: { form_submit_venta: 3760, select_item: 32 }, keyEvents: ['form_submit_venta'], gtmIssues: gracias.issues, gtmTriggers: triggers } });
  const conv = res.rows.find(r => r.conversion);
  assert.equal(conv.state, 'Parcial');
  assert.equal(conv.measuredAs, 'form_submit_venta');
  assert.match(conv.notes.join(' '), /página de gracias/);
  assert.ok(!/al cargar la página, no al completar/.test(conv.notes.join(' ')));
  const sel = res.rows.find(r => r.name === 'select_item');
  assert.match(sel.notes.join(' '), /Click Classes contiene button-plan/);
  const { buildInsights } = await import('../lib/insights.js');
  const ins = buildInsights({ origin: 'https://s.com', profile: 'leads', gaIds: ['G-1'], uaIds: [], steps: {}, covered: [], hits: [] }, res);
  assert.ok(!ins.findings.some(f => /infladas/.test(f.title)));
  assert.ok(ins.findings.some(f => f.title === 'El envío de prueba no registró la conversión'));
  assert.ok(!ins.steps.some(s => /generate_lead/.test(s)));
});

test('GA4 por API: completa lo que no se pudo verificar y marca eventos clave', async () => {
  const { summarizeGa4 } = await import('../lib/suite.js');
  const row = (name, n, extra) => ({ dimensionValues: [{ value: name }], metricValues: [{ value: String(n) }, ...(extra != null ? [{ value: String(extra) }] : [])] });
  const ga4 = summarizeGa4({
    property: { id: 'properties/1', name: 'Tienda' },
    history: { rows: [row('purchase', 120), row('view_item', 9000), row('add_to_cart', 700)] },
    keyEvents: { keyEvents: [{ eventName: 'add_to_cart' }] },
    purchase: { rows: [row('A1', 100, 5000), row('(not set)', 20, 0)] }
  });
  assert.equal(ga4.history.purchase, 120);
  assert.deepEqual(ga4.purchase, { total: 120, withoutId: 20, withoutRevenue: 20 });
  const hits = [{ name: 'view_item', currency: 'ARS', value: 1, items: [{ item_id: '1' }], measurementId: 'G-1', page: 'https://t.com/p', ts: 1 }];
  const result = evaluate({ hits, covered: new Set(['product', 'add_to_cart', 'checkout']), suite: { history: ga4.history, keyEvents: ga4.keyEvents, purchase: ga4.purchase, gtmIssues: [] } });
  const by = Object.fromEntries(result.rows.map(r => [r.name, r]));
  assert.equal(by.purchase.state, 'Parcial'); // verificado por GA4, pero con compras sin transaction_id
  assert.match(by.purchase.notes.join(' '), /20 sin transaction_id/);
  assert.match(by.purchase.notes.join(' '), /evento clave/);
  assert.equal(by.add_to_cart.state, 'Parcial'); // no se disparó en el recorrido, pero GA4 lo recibe
  assert.equal(by.begin_checkout.state, 'No detectado');
  assert.equal(by.add_shipping_info.state, 'No detectado'); // GA4 no lo registró en 28 días
  assert.equal(by.view_item.history, 9000);

  const { buildInsights } = await import('../lib/insights.js');
  const session = { origin: 'https://t.com', profile: 'ecommerce', gaIds: ['G-1'], uaIds: [], steps: {}, covered: [], hits,
    suite: { loadedAt: 1, ga4, gtm: { 'GTM-1': { name: 'Tienda', issues: [{ kind: 'conversion_on_load', event: 'purchase', text: 'x' }], pendingChanges: 2, ga4Events: [] } } } };
  const ins = buildInsights(session, result);
  assert.match(ins.title, /sin que nadie compre/);
  assert.ok(ins.findings.some(f => f.title === 'La conversión no está marcada como evento clave'));
  assert.ok(ins.findings.some(f => /sin publicar/.test(f.title)));
  assert.ok(ins.findings.some(f => /sin número de pedido/.test(f.title)));
});

test('formularios: pasos sin medir, conversión al abrir y especificación', async () => {
  const { analyzeForms } = await import('../lib/forms.js');
  const { buildInsights } = await import('../lib/insights.js');
  const forms = [
    { template: 'sitio.com/contratacion/contratacion-datos-personales/#', url: 'https://sitio.com/contratacion/contratacion-datos-personales/1-plan.html', heading: 'Contratación', title: 'Contratación', variants: 4,
      totalSteps: 4, currentStep: 1, steps: [{ label: 'Paso 1', fields: [{ label: 'Nombre' }, { label: 'DNI' }], button: 'Siguiente' }], perStepServer: true, server: 'POST /x', events: ['page_view', 'form_submit_venta'], sentToGa4: ['page_view@G-1', 'form_submit_venta@G-1'] },
    { template: 'app.sitio.com/formulario-nocliente#.html', url: 'https://app.sitio.com/formulario-Nocliente5.html', heading: 'CONTRATACIÓN', title: 'Contratación móvil', variants: 3, totalSteps: 5,
      steps: [{ label: 'Linea', fields: [{ label: 'a' }], options: 2 }, { label: 'Datos Personales', fields: [{ label: 'b' }] }, { label: 'Foto DNI', fields: [{ label: 'c' }] }, { label: 'Firma', fields: [], noFields: true }, { label: 'Confirmación', fields: [], noFields: true }],
      files: true, signature: true, server: 'JavaScript', events: ['page_view', 'scroll'], sentToGa4: ['page_view@G-2'] },
    { template: 'sitio.com/negocios', url: 'https://sitio.com/negocios', heading: 'Negocios', variants: 1, totalSteps: 1, steps: [{ label: 'Formulario', fields: [{ label: 'x' }, { label: 'y' }] }], server: 'POST negocios.php', events: ['page_view'], sentToGa4: ['page_view@G-1'] }
  ];
  const out = analyzeForms({ forms, hits: [], mainIds: ['G-1'] });
  assert.equal(out[0].rows.length, 4);
  assert.equal(out[0].rows[0].state, 'ok');
  assert.equal(out[0].rows[3].state, 'no');
  assert.ok(out[0].issues.some(i => /form_submit_venta se dispara apenas se abre/.test(i.text)));
  assert.equal(out[0].name, 'contratacion_datos_personales');
  assert.equal(out[1].name, 'app_formulario_nocliente');
  assert.ok(out[1].issues.some(i => /propiedad propia/.test(i.text)));
  // Un login no es un formulario de captación: no entra al mapa ni lleva generate_lead.
  const login = { template: 'sitio.com/miflux/auth/signin', url: 'https://sitio.com/miflux/auth/signin', heading: 'Tu cuenta', variants: 1, totalSteps: 1, steps: [{ label: 'Formulario', fields: [{ label: 'E-Mail', type: 'email' }, { label: 'Contraseña', type: 'password' }] }], events: [], sentToGa4: [] };
  assert.equal(analyzeForms({ forms: [...forms, login], hits: [], mainIds: ['G-1'] }).length, 3);
  // Conversión en un paso intermedio.
  const early = analyzeForms({ forms: [{ ...forms[1], walk: { steps: [{ label: 'Linea', events: [] }, { label: 'Datos', events: [] }, { label: 'Confirmación', events: ['purchase'] }], stop: 'final' } }], hits: [], mainIds: ['G-1'] });
  assert.ok(early[0].issues.some(i => /purchase se dispara al llegar a "Confirmación"/.test(i.text)));
  assert.match(out[1].spec.pushes[1].code, /step_number: 2, step_name: 'datos_personales', total_steps: 5/);
  assert.ok(!out[2].multi);
  const withGa4 = analyzeForms({ forms, hits: [], history: { form_step: 40 } });
  assert.equal(withGa4[0].rows[2].state, 'maybe');

  const session = { origin: 'https://sitio.com', profile: 'leads', gaIds: ['G-1'], uaIds: [], steps: {}, covered: ['form'], hits: [{ name: 'page_view', page: 'https://sitio.com/', measurementId: 'G-1', ts: 1, items: [] }], forms };
  const ins = buildInsights(session, evaluate({ profile: 'leads', hits: session.hits, covered: new Set(session.covered) }));
  assert.ok(ins.findings.some(f => f.title === 'No se sabe en qué paso del formulario se va la gente'));
  assert.match(ins.title, /en qué paso/);
  const { htmlReport } = await import('../lib/report.js');
  const html = htmlReport(session, evaluate({ profile: 'leads', hits: session.hits, covered: new Set(session.covered) }));
  assert.match(html, /MAPA DE FORMULARIOS/);
  assert.match(html, /form_step/);
});

test('GTM publicado: disparadores leídos desde gtm.js', async () => {
  const { parseGtmContainer } = await import('../lib/gtm.js');
  const { gtmEntries } = await import('../lib/suite.js');
  const resource = { version: '6',
    macros: [{ function: '__u', vtp_component: 'PATH' }, { function: '__e' }, { function: '__v', vtp_name: 'gtm.elementClasses' }, { function: '__v', vtp_name: 'gtm.triggers' }],
    predicates: [{ function: '_sw', arg0: ['macro', 0], arg1: '/gracias/' }, { function: '_eq', arg0: ['macro', 1], arg1: 'gtm.js' },
      { function: '_cn', arg0: ['macro', 2], arg1: 'button-plan' }, { function: '_eq', arg0: ['macro', 1], arg1: 'gtm.click' },
      { function: '_eq', arg0: ['macro', 1], arg1: 'gtm.elementVisibility' }, { function: '_re', arg0: ['macro', 3], arg1: '(^$|((^|,)9_11($|,)))' }],
    rules: [[['if', 0, 1], ['add', 0]], [['if', 2, 3], ['add', 1]], [['if', 4, 5], ['add', 2]]],
    tags: [{ function: '__gaawe', vtp_eventName: 'form_submit_venta' }, { function: '__gaawe', vtp_eventName: 'select_item' }, { function: '__gaawe', vtp_eventName: 'view_item_list' },
      { function: '__evl', vtp_elementSelector: '#planes', vtp_onScreenRatio: '50', vtp_uniqueTriggerId: '9_11' }] };
  const parsed = parseGtmContainer(`var data = {"resource": ${JSON.stringify(resource)}}`);
  const by = Object.fromEntries(parsed.ga4Events.map(e => [e.eventName, e.triggers[0]]));
  assert.equal(by.form_submit_venta.thanks, true);
  assert.deepEqual(by.select_item.conditions, ['Click Classes contiene button-plan']);
  assert.match(by.view_item_list.conditions[0], /#planes visible al 50%/);
  const entries = gtmEntries({ gtm: { 'GTM-X': { status: 'ok', ...parsed } } });
  assert.deepEqual(entries['GTM-X'].issues.map(i => i.kind), ['conversion_on_thanks']);
});
