// Parámetro base de eventos GA4 para e-commerce y evaluación de lo observado.
// Los estados son los mismos del aplicativo de diagnóstico.

export const TIERS = {
  critico: { label: 'Críticos', alert: 'Alerta roja' },
  recomendado: { label: 'Recomendados', alert: 'Alerta naranja' },
  buena_practica: { label: 'Buenas prácticas', alert: 'Sugerencia' },
  // No todas las tiendas tienen cuentas, favoritos o banners: no suman ni restan al diagnóstico.
  sugerencia: { label: 'Sugerencias opcionales', alert: 'Sin peso en el diagnóstico' }
};

// Pasos del recorrido. auto: el recorrido automático lo intenta.
export const STEPS_ECOMMERCE = [
  { id: 'home', label: 'Home', auto: true, hint: 'Abrir la home de la tienda.' },
  { id: 'promo', label: 'Banner de promoción', auto: true, hint: 'Tocar un banner de la home.' },
  { id: 'search', label: 'Búsqueda', auto: true, hint: 'Buscar un producto con el buscador del sitio.' },
  { id: 'listing', label: 'Categoría', auto: true, hint: 'Entrar a una categoría o listado de productos.' },
  { id: 'product', label: 'Producto', auto: true, hint: 'Hacer clic en un producto del listado.' },
  { id: 'add_to_cart', label: 'Agregar al carrito', auto: true, hint: 'Elegir variante si hace falta y agregar al carrito.' },
  { id: 'cart', label: 'Carrito', auto: true, hint: 'Abrir el carrito.' },
  { id: 'checkout', label: 'Inicio del checkout', auto: true, hint: 'Tocar "Iniciar compra" o "Finalizar compra" desde el carrito.' },
  { id: 'shipping', label: 'Envío en el checkout', auto: true, hint: 'Completar contacto y dirección con datos de prueba y elegir un envío.' },
  { id: 'payment', label: 'Pago en el checkout', auto: true, hint: 'Elegir un medio de pago (transferencia o efectivo), sin pagar.' },
  { id: 'remove', label: 'Quitar del carrito', auto: true, hint: 'Quitar el producto del carrito (después del checkout).' },
  { id: 'purchase', label: 'Compra de prueba', auto: false, hint: 'Solo con una compra de prueba autorizada.' },
  { id: 'account', label: 'Registro o login', auto: false, hint: 'Opcional: crear cuenta o iniciar sesión.' },
  { id: 'wishlist', label: 'Favoritos', auto: false, hint: 'Opcional: agregar un producto a favoritos.' },
];

const ECOM = ['currency', 'value', 'items'];

export const BASELINE_ECOMMERCE = [
  { name: 'view_item', tier: 'critico', step: 'product', params: ECOM },
  { name: 'add_to_cart', tier: 'critico', step: 'add_to_cart', params: ECOM },
  { name: 'begin_checkout', tier: 'critico', step: 'checkout', params: ECOM },
  { name: 'purchase', tier: 'critico', step: 'purchase', params: ['transaction_id', ...ECOM] },
  { name: 'view_item_list', tier: 'recomendado', step: 'listing', params: ['items'] },
  { name: 'select_item', tier: 'recomendado', step: 'product', params: ['items'] },
  { name: 'view_cart', tier: 'recomendado', step: 'cart', params: ECOM },
  { name: 'remove_from_cart', tier: 'recomendado', step: 'remove', params: ECOM },
  { name: 'add_shipping_info', tier: 'recomendado', step: 'shipping', params: ECOM },
  { name: 'add_payment_info', tier: 'recomendado', step: 'payment', params: ECOM },
  { name: 'search', tier: 'buena_practica', step: 'search', params: ['search_term'], aliases: ['view_search_results'] },
  { name: 'sign_up', tier: 'sugerencia', step: 'account', params: [] },
  { name: 'login', tier: 'sugerencia', step: 'account', params: [] },
  { name: 'add_to_wishlist', tier: 'sugerencia', step: 'wishlist', params: ECOM },
  { name: 'view_promotion', tier: 'sugerencia', step: 'promo', params: ['items'] },
  { name: 'select_promotion', tier: 'sugerencia', step: 'promo', params: ['items'] }
];

// Sitios de contratación o captación por formulario (servicios, telefonía, educación, etc.).
export const STEPS_LEADS = [
  { id: 'home', label: 'Home', auto: true, hint: 'Abrir la home del sitio.' },
  { id: 'gate', label: 'Localidad o zona', auto: true, hint: 'Si el sitio pide elegir localidad, elegir una.' },
  { id: 'plans', label: 'Planes o servicios', auto: true, hint: 'Ver la página donde se muestran los planes con precio.' },
  { id: 'cta', label: 'Clic en contratar', auto: true, hint: 'Tocar "Contratar", "Lo quiero" o el botón equivalente.' },
  { id: 'form', label: 'Formulario abierto', auto: true, hint: 'Llegar al formulario de contratación. No enviarlo.' },
  { id: 'form_interact', label: 'Empezar a completar', auto: false, hint: 'Opcional: escribir en un campo, sin enviar, para probar form_start.' },
  { id: 'forms', label: 'Mapa de formularios', auto: true, hint: 'Encontrar todos los formularios del sitio y sus pasos, sin completarlos.' },
  { id: 'contact', label: 'WhatsApp o teléfono', auto: true, hint: 'Tocar el botón de WhatsApp o el teléfono (la extensión no abre la conversación).' },
  { id: 'submit', label: 'Envío de prueba', auto: false, hint: 'Solo con un envío de prueba autorizado por el cliente.' }
];

// Nombres propios frecuentes para la conversión y los clics de un sitio de leads.
export const LEAD_CONVERSION = /(generate_lead|lead|venta|contrat|conversion|solicitud|enviado|registro_ok|form_submit_)/i;
const CTA_CLICK = /(select_item|select_promotion|begin_checkout|click.*(contrat|quiero|cta|plan)|(contrat|cta|plan).*click|lo_quiero)/i;
const CONTACT_CLICK = /(whatsapp|wpp|wa_|click_to_call|call|telefono|phone|contact)/i;

export const BASELINE_LEADS = [
  { name: 'generate_lead', label: 'Conversión del formulario', tier: 'critico', step: 'submit', params: [], pattern: LEAD_CONVERSION, conversion: true, aliases: ['purchase'] },
  { name: 'view_item_list', label: 'Vista de planes', tier: 'recomendado', step: 'plans', params: ['items'] },
  { name: 'select_item', label: 'Clic en contratar', tier: 'recomendado', step: 'cta', params: [], pattern: CTA_CLICK },
  { name: 'form_start', label: 'Inicio del formulario', tier: 'recomendado', step: 'form_interact', params: [] },
  { name: 'contact', label: 'Clic a WhatsApp o teléfono', tier: 'buena_practica', step: 'contact', params: [], pattern: CONTACT_CLICK },
  { name: 'form_submit', label: 'Envío del formulario (medición mejorada)', tier: 'buena_practica', step: 'submit', params: [] }
];

export const PROFILES = {
  ecommerce: { label: 'E-commerce', steps: STEPS_ECOMMERCE, baseline: BASELINE_ECOMMERCE },
  leads: { label: 'Leads y contratación', steps: STEPS_LEADS, baseline: BASELINE_LEADS }
};
export const STEPS = STEPS_ECOMMERCE;
export const BASELINE = BASELINE_ECOMMERCE;

export const STATES = ['Correcto', 'Parcial', 'Con errores', 'No detectado', 'No verificable', 'No aplica', 'Pendiente'];

function present(event, key) {
  if (key === 'items') return Array.isArray(event.items) && event.items.length > 0;
  const v = key === 'search_term' ? (event.search_term ?? event.params?.search_term) : (event[key] ?? event.params?.[key]);
  return v !== undefined && v !== null && v !== '';
}

// Problemas de formato que hacen que GA4 no registre bien el evento.
function formatErrors(event, required) {
  const errors = [];
  if (required.includes('value') && present(event, 'value') && !Number.isFinite(Number(event.value))) errors.push(`value no es numérico ("${event.value}")`);
  if (required.includes('currency') && present(event, 'currency') && !/^[A-Z]{3}$/.test(String(event.currency))) errors.push(`currency no es un código ISO de 3 letras ("${event.currency}")`);
  if (required.includes('items') && present(event, 'items')) {
    const bad = event.items.filter(i => !i.item_id && !i.item_name).length;
    if (bad) errors.push(`${bad} ítem(s) sin item_id ni item_name`);
  }
  return errors;
}

export function checkParams(event, required) {
  const missing = required.filter(k => !present(event, k));
  return { missing, errors: formatErrors(event, required) };
}

// Normaliza un evento del dataLayer ({event, ecommerce}) o de gtag('event', ...).
export function eventFromDataLayer(entry) {
  if (!entry || typeof entry !== 'object') return null;
  let name, data;
  if (entry[0] === 'event' && typeof entry[1] === 'string') { name = entry[1]; data = entry[2] || {}; }
  else if (typeof entry.event === 'string') { name = entry.event; data = entry.ecommerce || entry; }
  else return null;
  if (/^gtm\./.test(name)) return null;
  const legacy = entry.ecommerce && !Array.isArray(entry.ecommerce.items) && ['detail', 'add', 'checkout', 'purchase', 'impressions', 'remove', 'click'].some(k => k in entry.ecommerce);
  return {
    name,
    currency: data.currency ?? data.currencyCode,
    value: data.value,
    transaction_id: data.transaction_id ?? data.transactionId,
    items: Array.isArray(data.items) ? data.items : [],
    search_term: data.search_term,
    params: data,
    legacy
  };
}

/**
 * hits: eventos enviados a GA4 (parseCollect). dl: eventos del dataLayer (eventFromDataLayer).
 * configured: Set de nombres de eventos configurados en GTM.
 * covered: Set de pasos del recorrido hechos. started: si el diagnóstico arrancó.
 */
export function evaluate({ hits = [], dl = [], configured = new Set(), covered = new Set(), started = true, profile = 'ecommerce', testSince = 0, skipped = {}, suite = null }) {
  const baseline = (PROFILES[profile] || PROFILES.ecommerce).baseline;
  const allNames = [...new Set([...hits, ...dl].map(e => e.name).concat([...configured]))];
  const usedByPattern = new Set();
  const rows = baseline.map(def => {
    const custom = def.pattern ? allNames.filter(n => n !== def.name && def.pattern.test(n) && !/^(page_view|user_engagement|scroll|session_start|first_visit)$/.test(n)) : [];
    // La conversión no toma form_start ni form_submit como propia.
    const names = [def.name, ...(def.aliases || []), ...custom.filter(n => !(def.conversion && /^form_(start|submit)$/.test(n)))];
    names.forEach(n => n !== def.name && usedByPattern.add(n));
    let sent = hits.filter(h => names.includes(h.name));
    // Conversión antes de la prueba autorizada: se disparó sin que nadie enviara el formulario.
    const early = def.conversion ? sent.filter(h => !testSince || (h.ts || 0) < testSince) : [];
    if (def.conversion) sent = sent.filter(h => !early.includes(h));
    const pushed = dl.filter(d => names.includes(d.name));
    const inGtm = names.some(n => configured.has(n));
    const notes = [];
    let state;
    if (!started) state = 'Pendiente';
    else if (early.length) {
      // La conversión no puede aparecer si nadie envió el formulario.
      state = 'Con errores';
      const where = [...new Set(early.map(h => { try { return new URL(h.page).pathname; } catch { return h.page || ''; } }))].slice(0, 2).join(', ');
      notes.push(`${early[0].name} se disparó sin que se enviara el formulario${where ? ` (en ${where})` : ''}. Infla las conversiones: revisar el disparador en GTM.`);
      if (sent.length) notes.push(`En el envío de prueba también llegó (${sent.length} vez/veces).`);
      else if (covered.has(def.step)) notes.push('En el envío de prueba no llegó.');
    } else if (sent.length) {
      const checks = sent.map(h => ({ h, ...checkParams(h, def.params) }));
      const best = checks.find(c => !c.missing.length && !c.errors.length) || checks.find(c => !c.errors.length) || checks[0];
      if (!best.missing.length && !best.errors.length) state = 'Correcto';
      else if (best.errors.length) { state = 'Con errores'; notes.push(...best.errors); }
      else { state = 'Parcial'; notes.push(`Llega a GA4 sin: ${best.missing.join(', ')}.`); }
      if (best.missing.length && best.errors.length) notes.push(`Llega a GA4 sin: ${best.missing.join(', ')}.`);
      const shownAs = [...new Set(sent.map(h => h.name))].filter(n => n !== def.name);
      if (shownAs.length) notes.push(`Se mide como ${shownAs.join(', ')}.`);
      if (def.conversion && !present(best.h, 'value')) notes.push('Sugerencia: sumar value y currency para valorizar el lead.');
      const ids = [...new Set(sent.map(h => h.measurementId).filter(Boolean))];
      if (ids.length > 1) notes.push(`Llega a ${ids.length} propiedades: ${ids.join(', ')}.`);
      const dup = duplicates(sent);
      if (dup) notes.push(`Se envió ${dup} veces seguidas en la misma página: posible duplicado.`);
    } else if (pushed.length) {
      state = 'Parcial';
      notes.push('Está en el dataLayer pero no llegó a GA4. Revisar la etiqueta en GTM o el consentimiento de cookies.');
      if (pushed.some(p => p.legacy)) notes.push('El dataLayer usa el formato de Universal Analytics (ecommerce.detail, add, etc.).');
    } else if (covered.has(def.step)) {
      state = 'No detectado';
      if (inGtm) notes.push('Está configurado en GTM, pero no se disparó en el recorrido.');
      if (def.step === 'submit' && testSince) {
        const pages = [...new Set(hits.filter(h => (h.ts || 0) >= testSince).map(h => { try { const u = new URL(h.page); return `${u.host.replace(/^www\./, '')}${u.pathname}`; } catch { return ''; } }).filter(Boolean))].slice(0, 3);
        notes.push(pages.length ? `Durante el envío de prueba llegaron datos desde ${pages.join(', ')}.` : 'Durante el envío de prueba no llegó ningún dato a GA4.');
      }
    } else if (skipped[def.step]) {
      // El sitio no tiene ese paso (ej.: sin botón de WhatsApp o sin banners): no se exige el evento.
      state = 'No aplica';
      notes.push(skipped[def.step]);
    } else {
      state = 'No verificable';
      notes.push(def.step === 'purchase' ? 'Requiere una compra de prueba autorizada: usá "Registrar compra de prueba".'
        : def.step === 'submit' ? 'Requiere un envío de prueba autorizado: usá "Registrar envío de prueba".'
        : skipped[def.step] || 'El recorrido no llegó a este paso.');
      if (inGtm) notes.push(`Está configurado en GTM${custom.length ? ` (${names.filter(n => configured.has(n)).join(', ')})` : ''}.`);
    }
    let history = null;
    if (suite) ({ state, history } = applySuite({ def, names, state, notes, suite, sentNames: sent.map(h => h.name), tested: covered.has(def.step) }));
    // Con qué nombre se mide de verdad (ej.: form_submit_venta en lugar de generate_lead).
    const fromHistory = Object.keys(suite?.history || {}).filter(n => suite.history[n] > 0 && (names.includes(n) || (def.pattern && def.conversion && def.pattern.test(n) && !/^form_(start|submit)$/.test(n))));
    const real = [...sent.map(h => h.name), ...early.map(h => h.name), ...fromHistory, ...names.filter(n => configured.has(n))].find(n => n !== def.name);
    return { ...def, label: def.label || def.name, state, notes, sentCount: sent.length, inDataLayer: pushed.length > 0, inGtm, history, measuredAs: real || '' };
  });
  const known = new Set([...baseline.flatMap(d => [d.name, ...(d.aliases || [])]), ...usedByPattern]);
  const others = [...new Set(hits.map(h => h.name).filter(n => !known.has(n)))];
  return { rows, others, alert: alertLevel(rows) };
}

const fmt = n => Number(n).toLocaleString('es-AR');

// Suma lo que dicen las API de GA4 y GTM (si hay acceso) al resultado del recorrido.
function applySuite({ def, names, state, notes, suite, sentNames, tested }) {
  const { history, keyEvents, purchase, gtmIssues = [], gtmTriggers = {} } = suite;
  const firedNow = sentNames.length > 0;
  const thanks = def.conversion && gtmIssues.some(i => i.kind === 'conversion_on_thanks' && (names.includes(i.event) || def.pattern?.test(i.event)));
  let total = null;
  if (history) {
    const found = names.filter(n => history[n] > 0);
    // Para la conversión de leads cuenta cualquier evento del sitio que cumpla el patrón.
    if (def.pattern && def.conversion) for (const n of Object.keys(history)) if (def.pattern.test(n) && !/^form_(start|submit)$/.test(n) && !found.includes(n)) found.push(n);
    total = found.reduce((a, n) => a + history[n], 0);
    const label = found.length && (found.length > 1 || found[0] !== def.name) ? ` (${found.map(n => `${n}: ${fmt(history[n])}`).join(', ')})` : '';
    if (state === 'No verificable') {
      if (total > 0) { state = 'Correcto'; notes.length = 0; notes.push(`Verificado con GA4: ${fmt(total)} en los últimos 28 días${label}. Los parámetros no se pudieron revisar en el recorrido.`); }
      else { state = 'No detectado'; notes.length = 0; notes.push('GA4 no registró este evento en los últimos 28 días.'); }
    } else if (state === 'No detectado' && thanks && !(total > 0)) {
      notes.length = 0;
      notes.push('Se activa al cargar la página de gracias, y en el envío de prueba el sitio no llegó a esa página.');
    } else if (state === 'No detectado' && total > 0 && thanks) {
      // La conversión se activa en la página de gracias: sin llegar a esa página no puede aparecer.
      state = 'Parcial';
      notes.length = 0;
      notes.push(`GA4 registró ${fmt(total)} en los últimos 28 días${label}. Se activa en la página de gracias, así que solo aparece cuando alguien termina el envío.`);
      if (tested) notes.push('En el envío de prueba no llegó: revisar que el formulario probado termine en esa página de gracias.');
    } else if (state === 'No detectado' && total > 0) {
      state = 'Parcial';
      notes.push(`En el recorrido no se disparó, pero GA4 registró ${fmt(total)} en los últimos 28 días${label}: se dispara en algunos casos y en otros no.`);
    } else if (state !== 'Pendiente') {
      notes.push(total > 0 ? `GA4: ${fmt(total)} en los últimos 28 días${label}.` : state === 'No detectado' ? 'GA4 tampoco lo registró en los últimos 28 días.' : 'GA4 no registró este evento en los últimos 28 días: lo que se vio en el recorrido podría no estar llegando a la propiedad conectada.');
    }
    if (def.step === 'purchase' && purchase?.total) {
      const issues = [];
      if (purchase.withoutId) issues.push(`${fmt(purchase.withoutId)} sin transaction_id`);
      if (purchase.withoutRevenue) issues.push(`${fmt(purchase.withoutRevenue)} sin ingresos`);
      if (issues.length) {
        notes.push(`De ${fmt(purchase.total)} compras en GA4: ${issues.join(', ')}.`);
        if (state === 'Correcto') state = 'Parcial';
      }
    }
  }
  if (!history && thanks && state === 'No detectado' && tested) {
    notes.length = 0;
    notes.push('Se activa al cargar la página de gracias, y en el envío de prueba el sitio no llegó a esa página.');
  }
  if ((def.conversion || def.step === 'purchase') && keyEvents && state !== 'Pendiente') {
    const measured = [...new Set([...sentNames, ...names.filter(n => history?.[n] > 0)])];
    if (measured.length && !measured.some(n => keyEvents.includes(n))) notes.push(`No está marcado como evento clave en GA4 (${measured.join(', ')}): no cuenta como conversión en los informes.`);
  }
  // Configurado en GTM y no disparado: se muestra qué condición tiene que cumplirse.
  if (!firedNow && !thanks && ['No detectado', 'Parcial'].includes(state)) {
    for (const n of names) for (const t of (gtmTriggers[n] || []).slice(0, 2)) {
      notes.push(`En GTM, ${n} se activa con "${t.name}" (${t.label.toLowerCase()}${t.conditions.length ? `: ${t.conditions.join(' y ')}` : ''}).`);
    }
  }
  for (const issue of gtmIssues.filter(i => names.includes(i.event) || (def.pattern && def.conversion && /^conversion_on_/.test(i.kind) && def.pattern.test(i.event)))) {
    if (issue.kind === 'conversion_on_thanks' && state === 'Parcial') continue; // ya está explicado arriba
    notes.push(`GTM: ${issue.text}`);
    if (issue.kind === 'conversion_on_load' && ['Correcto', 'Parcial'].includes(state)) state = 'Con errores';
  }
  return { state, history: total };
}

function duplicates(sent) {
  let max = 1;
  for (let i = 0; i < sent.length; i++) {
    let n = 1;
    for (let j = i + 1; j < sent.length; j++) {
      const same = sent[j].measurementId === sent[i].measurementId && sent[j].page === sent[i].page && Math.abs((sent[j].ts || 0) - (sent[i].ts || 0)) < 1500;
      if (same) n++;
    }
    max = Math.max(max, n);
  }
  return max > 1 ? max : 0;
}

export function alertLevel(rows) {
  const bad = r => r.state === 'No detectado' || r.state === 'Con errores';
  if (rows.some(r => r.tier === 'critico' && bad(r))) return 'roja';
  if (rows.some(r => r.tier === 'critico' && r.state === 'Parcial') || rows.some(r => r.tier === 'recomendado' && bad(r))) return 'naranja';
  return 'ok';
}
