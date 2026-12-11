// Lectura de los envíos a GA4 (Measurement Protocol v2 que usan gtag.js y GTM).
// Un envío puede traer varios eventos: los parámetros de la URL son comunes
// y cada línea del cuerpo (POST) es un evento con sus propios parámetros.

const ITEM_KEYS = {
  id: 'item_id', nm: 'item_name', pr: 'price', qt: 'quantity', br: 'item_brand',
  ca: 'item_category', c2: 'item_category2', c3: 'item_category3', c4: 'item_category4',
  c5: 'item_category5', va: 'item_variant', ln: 'item_list_name', li: 'item_list_id',
  lp: 'index', af: 'affiliation', cp: 'coupon', ds: 'discount', ps: 'promotion_name', pi: 'promotion_id'
};

export function isGa4Collect(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  if (/\/g\/collect\/?$/.test(u.pathname)) return true;
  // Contenedores server-side con ruta propia: igual llevan v=2 y un ID G-.
  return u.searchParams.get('v') === '2' && /^G-[A-Z0-9]+$/i.test(u.searchParams.get('tid') || '');
}

export function parseItem(raw) {
  const item = {};
  for (const part of String(raw).split('~')) {
    if (part.length < 3) continue;
    const key = part.slice(0, 2);
    const value = part.slice(2);
    if (ITEM_KEYS[key]) {
      item[ITEM_KEYS[key]] = ['pr', 'qt', 'ds', 'lp'].includes(key) && value !== '' && !Number.isNaN(Number(value)) ? Number(value) : value;
    }
    // Los parámetros personalizados del ítem (k0/v0) no se analizan.
  }
  return item;
}

function toNumber(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : value;
}

export function eventFromParams(params) {
  const name = params.get('en');
  if (!name) return null;
  const custom = {};
  const items = [];
  for (const [key, value] of params) {
    if (key.startsWith('ep.')) custom[key.slice(3)] = value;
    else if (key.startsWith('epn.')) custom[key.slice(4)] = toNumber(value);
    else if (/^pr\d+$/.test(key)) items[Number(key.slice(2)) - 1] = parseItem(value);
  }
  const event = {
    name,
    measurementId: params.get('tid') || '',
    page: params.get('dl') || '',
    pageTitle: params.get('dt') || '',
    currency: params.get('cu') || custom.currency || undefined,
    value: custom.value,
    transaction_id: custom.transaction_id,
    items: items.filter(Boolean),
    params: custom,
    consent: params.get('gcs') || '',
    debug: params.has('_dbg') || custom.debug_mode !== undefined
  };
  return event;
}

export function parseCollect(rawUrl, bodyText = '') {
  const url = new URL(rawUrl);
  const lines = String(bodyText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const events = [];
  if (lines.length === 0) {
    const ev = eventFromParams(url.searchParams);
    if (ev) events.push(ev);
    return events;
  }
  for (const line of lines) {
    const merged = new URLSearchParams(url.searchParams);
    for (const [k, v] of new URLSearchParams(line)) merged.set(k, v);
    const ev = eventFromParams(merged);
    if (ev) events.push(ev);
  }
  return events;
}
