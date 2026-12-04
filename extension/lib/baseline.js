// Parámetro base de eventos GA4 para e-commerce y evaluación de lo observado.
// Los estados son los mismos del aplicativo de diagnóstico.

export const TIERS = {
  critico: { label: 'Críticos', alert: 'Alerta roja' },
  recomendado: { label: 'Recomendados', alert: 'Alerta naranja' },
  buena_practica: { label: 'Buenas prácticas', alert: 'Sugerencia' }
};

// Pasos del recorrido. auto: el recorrido automático lo intenta.
export const STEPS = [
  { id: 'home', label: 'Home', auto: true, hint: 'Abrir la home de la tienda.' },
  { id: 'search', label: 'Búsqueda', auto: true, hint: 'Buscar un producto con el buscador del sitio.' },
  { id: 'listing', label: 'Categoría', auto: true, hint: 'Entrar a una categoría o listado de productos.' },
  { id: 'product', label: 'Producto', auto: true, hint: 'Hacer clic en un producto del listado.' },
  { id: 'add_to_cart', label: 'Agregar al carrito', auto: true, hint: 'Elegir variante si hace falta y agregar al carrito.' },
  { id: 'cart', label: 'Carrito', auto: true, hint: 'Abrir el carrito.' },
  { id: 'checkout', label: 'Inicio del checkout', auto: true, hint: 'Tocar "Iniciar compra" o "Finalizar compra". No completar datos.' },
  { id: 'remove', label: 'Quitar del carrito', auto: false, hint: 'Opcional: quitar un producto del carrito.' },
  { id: 'shipping', label: 'Envío en el checkout', auto: false, hint: 'Opcional: completar el paso de envío del checkout.' },
  { id: 'payment', label: 'Pago en el checkout', auto: false, hint: 'Opcional: elegir un medio de pago, sin pagar.' },
  { id: 'purchase', label: 'Compra de prueba', auto: false, hint: 'Solo con una compra de prueba autorizada.' },
  { id: 'account', label: 'Registro o login', auto: false, hint: 'Opcional: crear cuenta o iniciar sesión.' },
  { id: 'wishlist', label: 'Favoritos', auto: false, hint: 'Opcional: agregar un producto a favoritos.' },
  { id: 'promo', label: 'Promociones', auto: false, hint: 'Opcional: ver y tocar un banner de promoción.' }
];

const ECOM = ['currency', 'value', 'items'];

export const BASELINE = [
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
  { name: 'sign_up', tier: 'buena_practica', step: 'account', params: [] },
  { name: 'login', tier: 'buena_practica', step: 'account', params: [] },
  { name: 'add_to_wishlist', tier: 'buena_practica', step: 'wishlist', params: ECOM },
  { name: 'view_promotion', tier: 'buena_practica', step: 'promo', params: ['items'] },
  { name: 'select_promotion', tier: 'buena_practica', step: 'promo', params: ['items'] }
];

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
export function evaluate({ hits = [], dl = [], configured = new Set(), covered = new Set(), started = true }) {
  const rows = BASELINE.map(def => {
    const names = [def.name, ...(def.aliases || [])];
    const sent = hits.filter(h => names.includes(h.name));
    const pushed = dl.filter(d => names.includes(d.name));
    const inGtm = names.some(n => configured.has(n));
    const notes = [];
    let state;
    if (!started) state = 'Pendiente';
    else if (sent.length) {
      const checks = sent.map(h => ({ h, ...checkParams(h, def.params) }));
      const best = checks.find(c => !c.missing.length && !c.errors.length) || checks.find(c => !c.errors.length) || checks[0];
      if (!best.missing.length && !best.errors.length) state = 'Correcto';
      else if (best.errors.length) { state = 'Con errores'; notes.push(...best.errors); }
      else { state = 'Parcial'; notes.push(`Llega a GA4 sin: ${best.missing.join(', ')}.`); }
      if (best.missing.length && best.errors.length) notes.push(`Llega a GA4 sin: ${best.missing.join(', ')}.`);
      if (sent[0].name !== def.name) notes.push(`Se mide como ${sent[0].name}.`);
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
    } else {
      state = 'No verificable';
      notes.push(def.step === 'purchase' ? 'Requiere una compra de prueba autorizada.' : 'El recorrido no llegó a este paso.');
      if (inGtm) notes.push('Está configurado en GTM.');
    }
    return { ...def, state, notes, sentCount: sent.length, inDataLayer: pushed.length > 0, inGtm };
  });
  const known = new Set(BASELINE.flatMap(d => [d.name, ...(d.aliases || [])]));
  const others = [...new Set(hits.map(h => h.name).filter(n => !known.has(n)))];
  return { rows, others, alert: alertLevel(rows) };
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
