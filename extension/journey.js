import { isLogin } from './lib/forms.js';
// Recorrido automático: home, búsqueda, categoría, producto, agregar al carrito,
// carrito e inicio del checkout. Nunca completa datos ni confirma una compra.
// Si un paso falla, queda para que lo haga quien revisa (modo asistido).

const running = new Map(); // tabId -> { cancelled }
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function stopJourney(tabId) {
  const job = running.get(tabId);
  if (job) job.cancelled = true;
}

async function waitForLoad(tabId, { timeout = 20000, settle = 3500, fromUrl = null } = {}) {
  const start = Date.now();
  await sleep(600);
  while (Date.now() - start < timeout) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('se cerró la pestaña');
    if (tab.status === 'complete' && (fromUrl === null || tab.url !== fromUrl || Date.now() - start > 4000)) break;
    await sleep(300);
  }
  await sleep(settle);
}

// Navega y espera a que la página nueva termine de cargar (no la anterior).
async function openAndWait(tabId, url, settle = 3500) {
  let sawLoading = false;
  const onUpdated = (id, info) => { if (id === tabId && info.status === 'loading') sawLoading = true; };
  chrome.tabs.onUpdated.addListener(onUpdated);
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.url === url) await chrome.tabs.reload(tabId); else await chrome.tabs.update(tabId, { url });
    const start = Date.now();
    while (Date.now() - start < 25000) {
      await sleep(300);
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (!t) throw new Error('se cerró la pestaña');
      if (t.status === 'loading') sawLoading = true;
      if (sawLoading && t.status === 'complete') break;
      if (!sawLoading && Date.now() - start > 5000) break;
    }
  } finally { chrome.tabs.onUpdated.removeListener(onUpdated); }
  await sleep(settle);
}

async function inPage(tabId, action, arg) {
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: pageAction, args: [action, arg ?? null] });
  return result?.result ?? null;
}

// Frena por unos segundos las ventanas nuevas que abre la página (botones de WhatsApp con JavaScript).
async function blockPopups(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: () => {
    const original = window.open;
    window.open = () => null;
    setTimeout(() => { window.open = original; }, 2500);
  } }).catch(() => {});
}

// Espera hasta ms a que llegue a GA4 un evento que no sea de página (GA4 manda los eventos en tandas).
async function waitEvents(tabId, api, since, ms) {
  const start = Date.now();
  const names = () => [...new Set((api.getSession(tabId)?.hits || []).filter(h => (h.ts || 0) >= since - 200 && !/^(page_view|user_engagement|scroll|session_start|first_visit)$/.test(h.name)).map(h => h.name))];
  while (Date.now() - start < ms) {
    if (names().length) { await sleep(800); break; }
    await sleep(500);
  }
  return names();
}

async function currentUrl(tabId) {
  return (await chrome.tabs.get(tabId)).url;
}

export async function runJourney(tabId, api) {
  if (running.has(tabId)) return;
  const job = { cancelled: false };
  running.set(tabId, job);
  const s = api.getSession(tabId);
  const origin = s?.origin;
  const check = () => { if (job.cancelled || api.getSession(tabId)?.test?.active) throw new Error('lo frenó quien revisa'); };
  const step = (id, message) => api.setJourney(tabId, { running: true, currentStep: id, message });
  const ok = (id, note) => { api.markStep(tabId, id, 'ok', note); api.addLog(tabId, `✔ ${note}`); };
  const fail = (id, note) => { api.markStep(tabId, id, 'fail', note); api.addLog(tabId, `✖ ${note}`); };
  // ¿Llegó a GA4 o al dataLayer alguno de estos eventos desde ts?
  const hitSince = (ts, names) => {
    const cur = api.getSession(tabId);
    return !!cur && [...cur.hits, ...cur.dl].some(h => names.includes(h.name) && (h.ts || 0) >= ts - 500);
  };

  try {
    if (!origin || !/^https?:/.test(origin)) throw new Error('abrí la tienda en esta pestaña antes de empezar');

    // 1. Home
    step('home', 'Abriendo la home…');
    await chrome.tabs.update(tabId, { url: origin + '/' });
    await waitForLoad(tabId);
    ok('home', 'Home abierta.');
    check();

    let home = await inPage(tabId, 'scan');
    let gateDone = null;
    // Sitios que piden localidad antes de mostrar algo (ej.: servicios por zona).
    if (home && !home.shop && !home.leads) {
      const u = await currentUrl(tabId);
      gateDone = await inPage(tabId, 'gate');
      if (gateDone?.ok) {
        await waitForLoad(tabId, { fromUrl: u, settle: 3000 });
        home = await inPage(tabId, 'scan');
      }
    }
    const platform = home?.platform || '';
    if (platform) api.setJourney(tabId, { platform });
    let profile = api.getSession(tabId)?.profile;
    if (!profile) {
      profile = home?.profile || 'ecommerce';
      api.setProfile(tabId, profile, true);
    }
    if (profile === 'leads') {
      let leadsError = null;
      await runLeads(tabId, api, { origin, check, step, ok, fail, hitSince, gateDone }).catch(error => { leadsError = error; });
      if (leadsError && /frenó/.test(leadsError.message)) throw leadsError;
      await runFormMap(tabId, api, { origin, check, step, ok, fail }).catch(error => {
        if (/frenó/.test(error.message)) throw error;
        fail('forms', `El mapa de formularios se cortó (${error.message}). Volvé a correr el diagnóstico.`);
      });
      if (leadsError) throw leadsError;
      api.setJourney(tabId, { running: false, currentStep: '', message: 'Recorrido terminado. No se envió ningún formulario.' });
      return;
    }

    // Banner de promoción (select_promotion). Después se vuelve a la home.
    step('promo', 'Tocando un banner de la home…');
    let url = await currentUrl(tabId);
    const promo = await inPage(tabId, 'clickBanner');
    if (promo?.ok) {
      await waitForLoad(tabId, { fromUrl: url, settle: 2500 });
      ok('promo', `Clic en un banner de la home${promo.label ? ` ("${promo.label}")` : ''}.`);
      await chrome.tabs.update(tabId, { url: origin + '/' });
      await waitForLoad(tabId, { settle: 2000 });
    } else api.markStep(tabId, 'promo', 'skip', 'No encontré banners con link en la home.');
    check();

    // 2. Búsqueda
    step('search', 'Probando el buscador…');
    url = await currentUrl(tabId);
    const searched = await inPage(tabId, 'search', home?.searchTerm || 'a');
    let searchGrid = null, searchUrl = '';
    if (searched?.ok) {
      await waitForLoad(tabId, { fromUrl: url });
      searchUrl = await currentUrl(tabId);
      searchGrid = await inPage(tabId, 'countProducts');
      ok('search', `Búsqueda de "${searched.term}".`);
    } else fail('search', 'No encontré el buscador. Probalo a mano si el sitio tiene uno.');
    check();

    // 3. Categoría: solo vale si es un listado con productos.
    step('listing', 'Buscando una categoría con productos…');
    if ((await currentUrl(tabId)) !== origin + '/') {
      await chrome.tabs.update(tabId, { url: origin + '/' });
      await waitForLoad(tabId, { settle: 2000 });
    }
    const candidates = (await inPage(tabId, 'listingCandidates')) || [];
    let listing = null;
    const skipped = [];
    for (const [i, cand] of candidates.slice(0, 6).entries()) {
      check();
      url = await currentUrl(tabId);
      // El primer intento es con clic (como un usuario); los siguientes, abriendo la dirección.
      const clicked = i === 0 ? await inPage(tabId, 'clickHref', cand.href) : null;
      if (!clicked?.ok) await chrome.tabs.update(tabId, { url: cand.href });
      await waitForLoad(tabId, { fromUrl: url, settle: 2500 });
      const grid = await inPage(tabId, 'countProducts');
      if (grid?.count >= 2) { listing = { ...cand, count: grid.count }; break; }
      skipped.push(cand.label || cand.href);
    }
    if (!listing && searched?.ok && searchGrid?.count >= 2) {
      await chrome.tabs.update(tabId, { url: searchUrl });
      await waitForLoad(tabId, { settle: 2500 });
      listing = { label: `resultados de búsqueda (${searchGrid.count} productos)`, search: true };
    }
    if (listing) {
      const extra = skipped.length ? ` Descarté por no tener productos: ${skipped.join(', ')}.` : '';
      if (listing.search) fail('listing', `No encontré una categoría con productos; sigo desde los resultados de búsqueda.${extra}`);
      else ok('listing', `Categoría: ${listing.label || listing.href} (${listing.count} productos).${extra}`);
    } else {
      fail('listing', 'No encontré una categoría con productos. Entrá a una a mano.');
      await chrome.tabs.update(tabId, { url: origin + '/' });
      await waitForLoad(tabId, { settle: 2000 });
    }
    check();

    // 4. Producto (con clic desde el listado, para que se dispare select_item)
    step('product', 'Abriendo un producto…');
    url = await currentUrl(tabId);
    const product = await inPage(tabId, 'clickProduct');
    if (!product?.ok) {
      fail('product', 'No encontré un producto para abrir. Abrí uno a mano y seguí desde ahí.');
      throw new Error('falta un producto para seguir');
    }
    await waitForLoad(tabId, { fromUrl: url });
    const detail = await inPage(tabId, 'productPage');
    if (!detail?.ok && !hitSince(product.ts, ['view_item'])) {
      fail('product', `Abrí "${product.label}", pero no parece una página de producto (no tiene botón de compra).`);
      throw new Error('no se llegó a una página de producto');
    }
    ok('product', `Producto: ${product.label || product.href}.`);
    const productUrl = await currentUrl(tabId);
    check();

    // 5. Agregar al carrito: se confirma con el evento, el contador o el carrito abierto.
    step('add_to_cart', 'Agregando al carrito…');
    url = await currentUrl(tabId);
    const before = await inPage(tabId, 'cartState');
    const chosen = await inPage(tabId, 'chooseVariants');
    if (chosen?.variants) await sleep(1500);
    const clickTs = Date.now();
    const added = await inPage(tabId, 'addToCart');
    if (!added?.ok) {
      fail('add_to_cart', added?.reason || 'No encontré el botón para agregar al carrito. Agregalo a mano.');
      throw new Error('no se pudo agregar al carrito');
    }
    await waitForLoad(tabId, { fromUrl: url, settle: 4000 });
    const after = await inPage(tabId, 'cartState');
    const cartChanged = after && before && (after.count !== before.count || (after.drawer && !before.drawer));
    const cartRequest = (api.getSession(tabId)?.cartRequests || []).some(ts => ts >= clickTs - 500);
    if (!cartChanged && !cartRequest && !hitSince(clickTs, ['add_to_cart']) && !/cart|carrito|checkout/i.test(await currentUrl(tabId))) {
      fail('add_to_cart', `Toqué "${added.label}", pero no pude confirmar que el producto se agregó. Agregalo a mano.`);
      throw new Error('no se confirmó el agregado al carrito');
    }
    ok('add_to_cart', `Clic en "${added.label}"${chosen?.variants ? ` (con ${chosen.variants} variante/s elegida/s)` : ''}.`);
    check();

    // 6. Carrito. El aviso de "producto agregado" no es el carrito: tiene que verse el botón para iniciar la compra.
    step('cart', 'Abriendo el carrito…');
    url = await currentUrl(tabId);
    let cart = await inPage(tabId, 'openCart');
    let cartPage = '';
    if (cart?.navigates) {
      const tries = [cart.href, origin + '/comprar/', origin + '/cart', origin + '/carrito'].filter((h, i, arr) => h && arr.indexOf(h) === i);
      for (const href of tries) {
        await openAndWait(tabId, href, 2500);
        if ((await inPage(tabId, 'cartState'))?.checkout) { cartPage = href; break; }
      }
      if (cartPage) ok('cart', 'Página del carrito abierta.');
      else fail('cart', 'No encontré el carrito con el botón para iniciar la compra. Abrilo a mano.');
    } else if (cart?.ok) {
      await sleep(1500);
      ok('cart', cart.note || 'Carrito abierto.');
    } else fail('cart', 'No encontré el carrito. Abrilo a mano.');
    check();

    // 7. Inicio del checkout
    step('checkout', 'Iniciando el checkout…');
    url = await currentUrl(tabId);
    const checkoutTs = Date.now();
    let started = await inPage(tabId, 'beginCheckout');
    if (!started?.ok) {
      // El carrito lateral puede tardar en abrir, o lo abierto era solo el aviso: se prueba desde la página del carrito.
      await sleep(2000);
      started = await inPage(tabId, 'beginCheckout');
      if (!started?.ok && !cartPage) {
        for (const href of [origin + '/comprar/', origin + '/cart', origin + '/carrito']) {
          await openAndWait(tabId, href, 2500);
          if ((await inPage(tabId, 'cartState'))?.checkout) { cartPage = href; break; }
        }
        url = await currentUrl(tabId);
        if (cartPage) started = await inPage(tabId, 'beginCheckout');
      }
    }
    let inCheckout = false;
    if (started?.ok) {
      await waitForLoad(tabId, { fromUrl: url, settle: 5000 });
      const now = await currentUrl(tabId);
      inCheckout = now !== url || hitSince(checkoutTs, ['begin_checkout']);
      if (inCheckout) ok('checkout', `Clic en "${started.label}".`);
      else fail('checkout', `Toqué "${started.label}", pero no se abrió el checkout. Probalo a mano.`);
    } else fail('checkout', 'No encontré el botón para iniciar la compra. Tocalo a mano.');
    check();

    // 7b. Checkout de prueba: envío y pago con datos de prueba, hasta donde se pueda sin pagar.
    const opts = api.getSession(tabId)?.options || {};
    if (inCheckout && opts.checkoutTest !== false) await walkCheckout(tabId, api, { check, step, ok, fail, hitSince, purchase: !!opts.purchaseTest });
    check();

    // 8. Quitar del carrito (remove_from_cart). Va al final para no vaciar el carrito antes del checkout.
    step('remove', 'Quitando el producto del carrito…');
    const openCartAgain = async () => {
      await openAndWait(tabId, cartPage || origin + '/', 2500);
      if (!cartPage) {
        const again = await inPage(tabId, 'openCart');
        if (again?.navigates) await openAndWait(tabId, again.href || origin + '/comprar/', 2500);
        else await sleep(2000);
      }
    };
    await openCartAgain();
    let removed = await inPage(tabId, 'removeItem', 'check');
    if (!removed?.ok) {
      // Algunas tiendas vacían el carrito al entrar al checkout: se vuelve a agregar el producto.
      step('remove', 'El carrito quedó vacío después del checkout: vuelvo a agregar el producto…');
      await openAndWait(tabId, productUrl, 2500);
      const again = await inPage(tabId, 'chooseVariants');
      if (again?.variants) await sleep(1500);
      const readd = await inPage(tabId, 'addToCart');
      if (readd?.ok) { await sleep(4000); api.addLog(tabId, '• Se volvió a agregar el producto para probar quitarlo.'); }
      await openCartAgain();
    }
    const beforeRemove = await inPage(tabId, 'cartState');
    const removeTs = Date.now();
    url = await currentUrl(tabId);
    removed = await inPage(tabId, 'removeItem');
    if (removed?.ok) {
      await waitForLoad(tabId, { fromUrl: url, settle: 3500 });
      const afterRemove = await inPage(tabId, 'cartState');
      const confirmed = hitSince(removeTs, ['remove_from_cart']) || (api.getSession(tabId)?.cartRequests || []).some(ts => ts >= removeTs - 500) || (afterRemove && beforeRemove && afterRemove.count !== beforeRemove.count);
      if (confirmed) ok('remove', `Producto quitado del carrito (${removed.how}).`);
      else fail('remove', 'Toqué quitar, pero no pude confirmar que se quitó. Probalo a mano.');
    } else fail('remove', 'No encontré el botón para quitar el producto. Probalo a mano.');

    api.setJourney(tabId, { running: false, currentStep: '', message: 'Recorrido terminado. Revisá los pasos opcionales si querés sumar más eventos.' });
  } catch (error) {
    api.setJourney(tabId, { running: false, currentStep: '', message: `Recorrido detenido: ${error.message}. Podés seguir a mano: los eventos se siguen registrando.` });
  } finally {
    running.delete(tabId);
  }
}

// Recorrido para sitios de leads y contratación: localidad, planes, clic en contratar y
// formulario abierto. Nunca envía el formulario; solo escribe en un campo si se habilitó.
async function runLeads(tabId, api, { check, step, ok, fail, hitSince, gateDone }) {
  let url;
  // Localidad o zona, si el sitio la pide.
  step('gate', 'Revisando si pide localidad…');
  url = await currentUrl(tabId);
  const gate = gateDone?.ok ? gateDone : await inPage(tabId, 'gate');
  if (gateDone?.ok) ok('gate', `Localidad elegida: ${gate.label}.`);
  else if (gate?.ok) {
    await waitForLoad(tabId, { fromUrl: url, settle: 3000 });
    ok('gate', `Localidad elegida: ${gate.label}.`);
  } else {
    // Si el sitio recuerda la localidad de una visita anterior, el selector no aparece solo: se abre desde su botón.
    const opener = await inPage(tabId, 'gateOpen');
    let again = null;
    if (opener?.ok) { await sleep(1500); again = await inPage(tabId, 'gate'); }
    if (again?.ok) {
      await waitForLoad(tabId, { fromUrl: url, settle: 3000 });
      ok('gate', `Localidad elegida: ${again.label} (se abrió el selector desde "${opener.label}").`);
    } else if (opener?.ok) ok('gate', `La localidad ya estaba elegida${opener.current ? ` (${opener.current})` : ''}; se sigue con esa.`);
    else api.markStep(tabId, 'gate', 'skip', 'El sitio no pidió elegir localidad.');
  }
  check();

  // Planes: la página actual si ya muestra planes con precio; si no, una del menú.
  step('plans', 'Buscando los planes…');
  let scan = await inPage(tabId, 'leadScan');
  if (!(scan?.ctas >= 2 && scan?.prices >= 2)) {
    const candidates = (await inPage(tabId, 'planCandidates')) || [];
    for (const cand of candidates) {
      check();
      url = await currentUrl(tabId);
      await chrome.tabs.update(tabId, { url: cand.href });
      await waitForLoad(tabId, { fromUrl: url, settle: 2500 });
      scan = await inPage(tabId, 'leadScan');
      if (scan?.ctas >= 1 && scan?.prices >= 1) break;
    }
  }
  if (scan?.ctas >= 1) {
    // Se recorre la página como una persona, para que se activen los disparadores de visibilidad (ej.: view_item_list).
    const ts = Date.now();
    await inPage(tabId, 'revealPage').catch(() => null);
    await waitEvents(tabId, api, ts, 8000);
    ok('plans', `Planes en ${new URL(await currentUrl(tabId)).pathname} (${scan.ctas} botones para contratar).`);
  }
  else { fail('plans', 'No encontré una página con planes y botones para contratar. Abrila a mano.'); throw new Error('faltan los planes'); }
  check();

  // WhatsApp o teléfono: se toca el botón pero se frena la apertura de la conversación.
  step('contact', 'Tocando el botón de WhatsApp o teléfono…');
  const beforeContact = await currentUrl(tabId);
  await blockPopups(tabId);
  const contactTs = Date.now();
  const contact = await inPage(tabId, 'clickContact', 'visible');
  // GA4 junta los eventos y los manda unos segundos después: se espera a que lleguen.
  const contactEvents = contact?.ok ? await waitEvents(tabId, api, contactTs, 9000) : [];
  // Si el sitio igual navegó a WhatsApp, se vuelve a la página de planes.
  if (new URL(await currentUrl(tabId)).host !== new URL(beforeContact).host) {
    await chrome.tabs.update(tabId, { url: beforeContact });
    await waitForLoad(tabId, { settle: 2500 });
  }
  if (contact?.ok) ok('contact', `Clic en ${contact.kind} (${contact.place}${contact.hidden ? ', sin poder abrir el menú' : ''}), sin abrir la conversación.${contactEvents.length ? ` Llegó: ${contactEvents.join(', ')}.` : ' No llegó ningún evento.'}`);
  else api.markStep(tabId, 'contact', 'pending', 'No hay WhatsApp ni teléfono en esta página: se busca en el resto del sitio.');
  check();

  // Clic en contratar.
  step('cta', 'Tocando "Contratar"…');
  url = await currentUrl(tabId);
  const cta = await inPage(tabId, 'clickCta');
  if (!cta?.ok) { fail('cta', 'No encontré el botón para contratar. Tocalo a mano.'); throw new Error('falta el botón para contratar'); }
  await waitForLoad(tabId, { fromUrl: url, settle: 3500 });
  ok('cta', `Clic en "${cta.label}".`);
  check();

  // Formulario abierto, sin enviar.
  step('form', 'Revisando el formulario…');
  const form = await inPage(tabId, 'formCheck');
  if (form?.ok) ok('form', `Formulario abierto en ${new URL(await currentUrl(tabId)).host}${new URL(await currentUrl(tabId)).pathname}. No se envió.`);
  else { fail('form', 'No encontré un formulario después del clic. Abrilo a mano.'); return; }

  if (api.getSession(tabId)?.options?.typeInForms) {
    step('form_interact', 'Escribiendo en un campo, sin enviar…');
    const ts = Date.now();
    let touched = await inPage(tabId, 'touchForm');
    if (touched?.expanded) { await sleep(1200); touched = await inPage(tabId, 'touchForm', 'retry'); }
    await sleep(3000);
    if (touched?.ok) ok('form_interact', `${touched.choice ? 'Se eligió la opción' : 'Se escribió y borró en'} "${touched.label}". No se envió.${hitSince(ts, ['form_start']) ? '' : ' No apareció form_start.'}`);
    else fail('form_interact', 'No encontré un campo para escribir. Probalo a mano.');
  }
}

// Plantilla de un formulario: misma ruta salvo números e identificadores (un formulario por plan = una plantilla).
export function formTemplate(href) {
  try {
    const u = new URL(href);
    const segs = u.pathname.split('/').map(seg => /^\d/.test(seg) ? '#' : seg.replace(/\d+/g, '#'));
    return u.host.replace(/^www\./, '') + segs.join('/');
  } catch { return href; }
}

// Mapa de formularios: busca todos los formularios del sitio y sus pasos, sin completarlos ni enviarlos.
async function runFormMap(tabId, api, { origin, check, step, ok, fail }) {
  step('forms', 'Buscando todos los formularios del sitio…');
  const MAX_PAGES = 8, MAX_FORMS = 8;
  const templates = new Map(); // plantilla -> { urls, labels }
  const addEntry = (href, label, source) => {
    const key = formTemplate(href);
    const t = templates.get(key) || { key, urls: [], labels: new Set(), source };
    if (!t.urls.includes(href)) t.urls.push(href);
    if (label) t.labels.add(label);
    templates.set(key, t);
  };
  const contacts = [];
  const collectContacts = async page => {
    let list = (await inPage(tabId, 'contactScan').catch(() => null)) || [];
    // Los botones flotantes de chat suelen cargar unos segundos después: si todavía no apareció ninguno, se espera y se vuelve a mirar.
    if (!list.length && !contacts.length) { await sleep(3000); list = (await inPage(tabId, 'contactScan').catch(() => null)) || []; }
    for (const c of list) {
      const same = contacts.find(x => x.href === c.href && x.place === c.place);
      if (same) { if (!same.pages.includes(page)) same.pages.push(page); same.visible ||= c.visible; }
      else contacts.push({ ...c, pages: [page] });
    }
  };
  const queue = [origin + '/'];
  const visited = new Set();
  while (queue.length && visited.size < MAX_PAGES) {
    check();
    const page = queue.shift();
    if (visited.has(page)) continue;
    visited.add(page);
    if ((await currentUrl(tabId)).split('#')[0] !== page) await openAndWait(tabId, page, 2500);
    await collectContacts(page);
    const found = await inPage(tabId, 'formEntries');
    if (!found) continue;
    for (const e of found.entries) addEntry(e.href, e.label, page);
    if (found.here.length) addEntry(found.url.split('#')[0], '', page);
    for (const p of found.pages) if (!visited.has(p) && !queue.includes(p) && !/\/\d{6,}$/.test(p)) queue.push(p);
  }
  const forms = [];
  for (const t of [...templates.values()].slice(0, MAX_FORMS)) {
    check();
    const url = t.urls[0];
    step('forms', `Revisando formulario ${forms.length + 1} de ${Math.min(templates.size, MAX_FORMS)}…`);
    const ts = Date.now();
    // Se recarga aunque ya esté abierto, para registrar lo que se dispara al abrirlo.
    await openAndWait(tabId, url, 4000);
    const map = await inPage(tabId, 'formMap').catch(() => null);
    await collectContacts(url);
    await sleep(2500); // etiquetas que se disparan unos segundos después de cargar
    if (!map?.ok) continue;
    // El acceso de clientes (login) no es un formulario de captación: no se mapea ni se envía.
    if (isLogin({ url: map.url || url, steps: map.steps })) continue;
    const cur = api.getSession(tabId);
    const samePage = h => { try { const a = new URL(h.page), b = new URL(map.url); return a.host === b.host && a.pathname === b.pathname; } catch { return false; } };
    const events = [...new Set([...(cur?.hits || []), ...(cur?.dl || [])].filter(h => (h.ts || 0) >= ts && samePage(h)).map(h => h.name))];
    const sentToGa4 = [...new Set((cur?.hits || []).filter(h => (h.ts || 0) >= ts && samePage(h)).map(h => `${h.name}@${h.measurementId}`))];
    let walk = null;
    const opts = api.getSession(tabId)?.options || {};
    if (opts.advanceForms !== false && (map.totalSteps > 1 || opts.submitForms)) {
      step('forms', `Avanzando "${(map.heading || map.title || 'formulario').slice(0, 40)}" con datos de prueba…`);
      walk = await walkForm(tabId, api, map, { check, submit: !!opts.submitForms });
      api.addLog(tabId, `${walk.stop === 'submitted' ? '✔' : '•'} ${(map.heading || map.title || '').slice(0, 40)}: llegó al paso ${walk.steps.length}${walk.stop === 'submitted' ? ' y se envió con datos de prueba' : walk.stop === 'rejected' ? `: tocó Enviar y el sitio lo rechazó ("${(walk.errors || []).join(' ').slice(0, 120)}")` : ` (${WALK_STOP[walk.stop] || walk.stop})`}.`);
      // Completar campos con datos de prueba también prueba form_start.
      const typed = walk.steps.some(x => x.filled?.length) || walk.filledLast?.length;
      if (typed && api.getSession(tabId)?.steps?.form_interact?.status !== 'ok') {
        const seen = [...(api.getSession(tabId)?.hits || []), ...(api.getSession(tabId)?.dl || [])].some(h => h.name === 'form_start' && (h.ts || 0) >= ts - 500);
        ok('form_interact', `Se completaron campos con datos de prueba en "${(map.heading || map.title || 'el formulario').slice(0, 40)}".${seen ? '' : ' No apareció form_start.'}`);
      }
    }
    forms.push({ ...map, walk, template: t.key, variants: t.urls.length, entryLabels: [...t.labels].slice(0, 4), events, sentToGa4, checkedAt: Date.now() });
  }
  api.setForms(tabId, forms);
  // WhatsApp o teléfono: si no se probó en la página de planes, se prueba donde aparezca.
  const tested = [];
  if (contacts.length && api.getSession(tabId)?.steps?.contact?.status !== 'ok') {
    const target = contacts.filter(c => !c.broken).sort((a, b) => (b.visible - a.visible) || (/flotante/.test(b.place) - /flotante/.test(a.place)))[0];
    if (target) {
      check();
      step('contact', `Probando ${target.kind} (${target.place})…`);
      const page = target.pages[0];
      await openAndWait(tabId, page, 2500);
      const ts = Date.now();
      await blockPopups(tabId);
      const r = await inPage(tabId, 'clickContact');
      if (r?.ok) await waitEvents(tabId, api, ts, 9000);
      if (new URL(await currentUrl(tabId)).host !== new URL(page).host) await openAndWait(tabId, page, 1500);
      const cur = api.getSession(tabId);
      const evs = [...new Set([...(cur?.hits || []), ...(cur?.dl || [])].filter(h => (h.ts || 0) >= ts - 200).map(h => h.name).filter(n => !/^(gtm\.|page_view$|user_engagement$|scroll$)/.test(n)))];
      if (r?.ok) {
        tested.push({ ...target, events: evs });
        ok('contact', `Clic en ${r.kind} (${r.place}) en ${new URL(page).host}${new URL(page).pathname}, sin abrir la conversación.${evs.length ? ` Llegó: ${evs.join(', ')}.` : ' No llegó ningún evento.'}`);
      }
    }
  }
  if (!contacts.length && api.getSession(tabId)?.steps?.contact?.status === 'pending') api.markStep(tabId, 'contact', 'skip', 'No encontré botones de WhatsApp ni teléfono en el sitio.');
  api.setContacts(tabId, contacts.map(c => ({ ...c, pages: c.pages.slice(0, 8) })));
  const sent = forms.filter(f => f.walk?.stop === 'submitted');
  if (sent.length) {
    const since = Math.min(...sent.map(f => f.walk.submittedAt));
    api.setTest(tabId, { active: false, since, finishedAt: Date.now(), auto: true });
    ok('submit', `Se envi${sent.length === 1 ? 'ó 1 formulario' : `aron ${sent.length} formularios`} con datos de prueba ("Prueba Diagnóstico").`);
  }
  if (forms.length) {
    const multi = forms.filter(f => f.totalSteps > 1);
    const walked = forms.filter(f => f.walk && f.walk.steps.length > 1);
    ok('forms', `${forms.length} formulario(s) encontrados${multi.length ? `, ${multi.length} con varios pasos` : ''}. ${walked.length ? `Se avanzaron ${walked.length} con datos de prueba.` : 'No se completó ninguno.'}`);
  } else api.markStep(tabId, 'forms', 'skip', 'No encontré formularios en el sitio.');
}

export const WALK_STOP = {
  final: 'frenó antes del envío final', otp: 'pide un código de verificación', validation: 'el sitio no aceptó los datos de prueba',
  stuck: 'no avanzó al tocar el botón', captcha: 'el sitio volvió al mismo paso sin mostrar error (probablemente el reCAPTCHA frenó la prueba automática)', no_button: 'no encontré el botón para avanzar', submitted: 'enviado', rejected: 'el sitio rechazó el envío', error: 'error al completar', limit: 'demasiados pasos'
};

// Espera a que la página termine de cargar si el clic navegó.
async function settleAfterClick(tabId, fromUrl) {
  const start = Date.now();
  let sawLoading = false;
  while (Date.now() - start < 15000) {
    await sleep(400);
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error('se cerró la pestaña');
    if (t.status === 'loading') sawLoading = true;
    if (sawLoading && t.status === 'complete') break;
    // Sin navegación: los formularios con reCAPTCHA tardan unos segundos en enviar.
    if (!sawLoading && Date.now() - start > 9000 && t.url === fromUrl) break;
  }
  await sleep(3000);
}

// Avanza el checkout con datos de prueba: contacto, envío (primera opción) y pago (prefiere
// transferencia o efectivo). Nunca completa datos de tarjeta. El último botón ("Finalizar compra",
// "Pagar") solo se toca si quien revisa habilitó la compra de prueba.
export const CHECKOUT_STOP = {
  card: 'El medio de pago pide datos de tarjeta: la extensión no los completa.',
  final: 'Llegó al botón que puede generar el pedido y no lo tocó (la compra de prueba está apagada).',
  external: 'El pago sigue en otro sitio (pasarela de pago): ahí se frena.',
  stuck: 'El checkout no avanzó con los datos de prueba.',
  no_button: 'No encontró cómo seguir en el checkout.',
  limit: 'Se cortó después de varios pasos.'
};

async function walkCheckout(tabId, api, { check, step, ok, fail, hitSince, purchase }) {
  const host = h => { try { return new URL(h).hostname.replace(/^www\./, ''); } catch { return ''; } };
  let url = await currentUrl(tabId);
  const startHost = host(url);
  const done = { shipping: null, payment: null };
  let stop = 'limit', lastSig = '', same = 0, chosen = { shipping: '', payment: '' }, picked = { shipping: 0, payment: 0 };
  step('shipping', 'Completando el checkout con datos de prueba…');
  for (let i = 0; i < 8; i++) {
    check();
    const before = Date.now();
    const st = await inPage(tabId, 'checkoutStep', { purchase });
    if (!st) { stop = 'no_button'; break; }
    if (st.shipping && !chosen.shipping) { chosen.shipping = st.shipping; picked.shipping = before; }
    if (st.payment && !chosen.payment) { chosen.payment = st.payment; picked.payment = before; }
    if (st.filled?.length) api.addLog(tabId, `• Checkout: completé ${st.filled.slice(0, 6).join(', ')}${st.filled.length > 6 ? '…' : ''}.`);
    if (!st.ok) { stop = st.stop || 'no_button'; break; }
    const sig = `${st.url}|${st.sig}`;
    same = sig === lastSig ? same + 1 : 0;
    lastSig = sig;
    if (same >= 2) { stop = 'stuck'; break; }
    url = await currentUrl(tabId);
    await settleAfterClick(tabId, url);
    // Un paso se da por hecho cuando se eligió la opción y se pudo seguir con un botón que no es el de compra.
    if (chosen.shipping && !done.shipping) { done.shipping = true; ok('shipping', `Envío elegido: ${chosen.shipping}. Datos de prueba, sin pagar.`); }
    if (chosen.payment && !done.payment && !st.final) { done.payment = true; ok('payment', `Medio de pago elegido: ${chosen.payment}, sin pagar.`); }
    if (st.final) {
      if (chosen.payment && !done.payment) { done.payment = true; ok('payment', `Medio de pago elegido: ${chosen.payment}.`); }
      const now = await currentUrl(tabId);
      const bought = hitSince(picked.payment || Date.now() - 60000, ['purchase']) || /gracias|success|confirmad|order-?received|thank/i.test(now);
      if (bought) ok('purchase', `Compra de prueba hecha con "${st.button}". Pedí que la cancelen en el panel de la tienda.`);
      else fail('purchase', `Toqué "${st.button}", pero no pude confirmar que se hizo la compra.`);
      stop = '';
      break;
    }
    const now = await currentUrl(tabId);
    if (host(now) && startHost && host(now) !== startHost && !/tiendanube|nuvemshop|mitiendanube/.test(host(now))) { stop = 'external'; break; }
  }
  // Pasos elegidos pero que no se pudieron confirmar con un avance.
  if (chosen.payment && !done.payment) {
    if (hitSince(picked.payment, ['add_payment_info'])) { done.payment = true; ok('payment', `Medio de pago elegido: ${chosen.payment}, sin pagar.`); }
    else fail('payment', `Elegí ${chosen.payment} y no llegó add_payment_info. El botón siguiente puede generar el pedido, así que frené antes (activá la compra de prueba para seguir).`);
  }
  if (!done.shipping && chosen.shipping && hitSince(picked.shipping, ['add_shipping_info'])) { done.shipping = true; ok('shipping', `Envío elegido: ${chosen.shipping}. Datos de prueba, sin pagar.`); }
  if (!done.shipping) fail('shipping', chosen.shipping ? `Elegí ${chosen.shipping}, pero el checkout no avanzó.` : `No llegué a elegir un envío. ${CHECKOUT_STOP[stop] || ''}`.trim());
  if (!chosen.payment) fail('payment', `No llegué al paso de pago. ${CHECKOUT_STOP[stop] || ''}`.trim());
  if (stop) api.addLog(tabId, `• Checkout: ${CHECKOUT_STOP[stop]}`);
}

// Completa cada paso con datos de prueba y avanza, registrando qué eventos aparecen al llegar a cada uno.
async function walkForm(tabId, api, map, { check, submit }) {
  const eventsSince = ts => {
    const cur = api.getSession(tabId);
    return [...new Set([...(cur?.hits || []), ...(cur?.dl || [])].filter(h => (h.ts || 0) >= ts - 200).map(h => h.name).filter(n => !/^gtm\./.test(n)))];
  };
  let prev = await inPage(tabId, 'stepState');
  const steps = [{ n: 1, label: prev?.label || map.steps[0]?.label || 'Paso 1', url: prev?.url || map.url, events: null }];
  const max = Math.max(map.totalSteps || 1, 2) + 3;
  for (let i = 0; i < max; i++) {
    check();
    const ts = Date.now();
    const r = await inPage(tabId, 'fillStep', { submit }).catch(() => null);
    if (!r?.ok) return { steps, stop: r?.stop || 'error', field: r?.field || '', button: r?.button || '', filledLast: r?.filled || [], lastEvents: eventsSince(ts) };
    await settleAfterClick(tabId, prev?.url);
    const st = await inPage(tabId, 'stepState').catch(() => null) || {};
    const events = eventsSince(ts);
    if (r.final) {
      steps.push({ n: steps.length + 1, label: 'Envío', url: st.url, events, filled: r.filled, submit: true });
      // Si el sitio muestra un error al enviar (ej.: reCAPTCHA), el envío no cuenta.
      if ((st.errors || []).length) return { steps, stop: 'rejected', submittedAt: ts, errors: st.errors };
      return { steps, stop: 'submitted', submittedAt: ts, errors: [] };
    }
    // Si el clic llevó a una página de gracias, el formulario se envió en este paso.
    if (st.url && st.url !== prev?.url && /gracias|thank|exito|success|confirmacion-ok|enviado/i.test(new URL(st.url).pathname)) {
      steps.push({ n: steps.length + 1, label: 'Envío', url: st.url, events, filled: r.filled, submit: true });
      return { steps, stop: 'submitted', submittedAt: ts, errors: [] };
    }
    const moved = st.url !== prev?.url || (st.label && st.label !== prev?.label) || (st.n && st.n !== prev?.n);
    if (!moved) return { steps, stop: (st.errors || []).length ? 'validation' : map.captcha ? 'captcha' : 'stuck', errors: st.errors || [], button: r.button, lastEvents: events };
    steps.push({ n: steps.length + 1, label: st.label || `Paso ${steps.length + 1}`, url: st.url, events, filled: r.filled });
    prev = st;
  }
  return { steps, stop: 'limit' };
}

// --- Se ejecuta dentro de la página. Debe ser autosuficiente. ---
function pageAction(action, arg) {
  const visible = el => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05;
  };
  const textOf = el => (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim();
  // Mismo sitio aunque cambie el www (ej.: tienda.com y www.tienda.com).
  const bareHost = h => h.replace(/^www\./i, '').toLowerCase();
  const sameOrigin = a => { try { return bareHost(new URL(a.href, location.href).hostname) === bareHost(location.hostname); } catch { return false; } };
  const pathOf = a => { try { return new URL(a.href, location.href).pathname; } catch { return ''; } };
  const links = () => [...document.querySelectorAll('a[href]')].filter(a => sameOrigin(a) && !/^(#|javascript:|mailto:|tel:)/i.test(a.getAttribute('href') || ''));
  const clickLink = (a, label) => {
    a.removeAttribute('target');
    a.scrollIntoView({ block: 'center' });
    a.click();
    return { ok: true, href: a.href, label: (label || (a.innerText || '').split('\n').map(t => t.trim()).find(Boolean) || textOf(a)).slice(0, 80) };
  };
  const productPattern = /\/(productos?|products?|item|p)\/[^/]+|\/[^/]+\/p\/?$|-p-?\d+|\/dp\//i;
  const blockedPath = /(cart|carrito|checkout|account|cuenta|login|registr|contact|contacto|faq|ayuda|help|blog|politica|terminos|terms|privacy|wishlist|favoritos|search|buscar|como-comprar|envios|nosotros|about)/i;

  const detectPlatform = () => {
    if (window.LS || document.querySelector('[data-store^="tiendanube"], link[href*="mitiendanube"], script[src*="tiendanube"]')) return 'Tiendanube';
    if (window.Shopify) return 'Shopify';
    if (window.vtex || window.__RUNTIME__ || document.querySelector('[class*="vtex-"]')) return 'VTEX';
    if (document.body.className.includes('woocommerce')) return 'WooCommerce';
    if (window.Mage || document.querySelector('[data-mage-init]')) return 'Magento';
    return '';
  };

  const chrome_ = 'header, nav, footer, [class*="menu" i], [class*="navbar" i], [class*="nav-" i], [role="navigation"]';
  const inChrome = el => {
    const c = el.closest(chrome_);
    if (!c || c === document.body || c === document.documentElement || c.tagName === 'MAIN') return false;
    return /^(HEADER|NAV|FOOTER)$/.test(c.tagName) || c.getBoundingClientRect().height < document.documentElement.scrollHeight * 0.6;
  };
  const price = /(\$|ARS|USD|R\$|€)\s?\d|\d[.,]\d{3}|\d[.,]\d{2}\b/;
  const cardOf = a => a.closest('[class*="product" i], [class*="item" i], [class*="card" i], [data-product-id], [data-product], li, article');
  // Links a productos dentro del contenido (nunca del menú, encabezado o pie).
  const productLinks = () => {
    const all = links().filter(a => !blockedPath.test(pathOf(a)) && visible(a) && !inChrome(a));
    const byPattern = all.filter(a => productPattern.test(pathOf(a)));
    if (byPattern.length) return byPattern;
    // Sin patrón de URL conocido: links dentro de una tarjeta que muestra un precio.
    return all.filter(a => {
      const card = cardOf(a);
      return card && card !== document.body && pathOf(a).length > 1 && price.test(card.innerText || '') && (card.innerText || '').length < 600;
    });
  };
  const inGrid = el => !!el.closest('[class*="quickshop" i], [class*="quick-shop" i], [class*="quickview" i], .js-item-product, [class*="grid-item" i], [class*="product-item" i], [class*="item-product" i]');
  const addSelectors = [
    '.js-addtocart:not(.js-addtocart-placeholder):not([disabled])', 'input.js-addtocart', 'button[name="add"]',
    'form[action*="/cart/add"] [type="submit"]', '.single_add_to_cart_button', '#product-addtocart-button',
    '[data-testid*="add-to-cart" i]', '[id*="add-to-cart" i]', '[id*="addtocart" i]', '[class*="add-to-cart" i]',
    '[class*="addtocart" i]', '[class*="AddToCart"]', '.buy-button', '[class*="buy-button" i]'
  ];
  const addText = /(agregar|añadir|sumar)\s*(al|a la|a mi)?\s*(carrito|bolsa|compra)|^comprar( ahora)?$|add to (cart|bag)|^buy now$/i;
  const clickable = el => el.closest('button, a, input[type="submit"], input[type="button"], [role="button"]') || el;
  // Botón de compra de la ficha de producto (no el de compra rápida de un listado).
  const findAddButton = () => {
    for (const sel of addSelectors) {
      const el = [...document.querySelectorAll(sel)].map(clickable).find(e => visible(e) && !e.disabled && !inGrid(e));
      if (el) return el;
    }
    return [...document.querySelectorAll('button, input[type="submit"], input[type="button"], a, [role="button"]')]
      .find(e => visible(e) && !e.disabled && !inGrid(e) && !inChrome(e) && addText.test(textOf(e))) || null;
  };

  // --- Sitios de leads y contratación ---
  const ctaText = /contrat|lo quiero|^quiero|solicit|cotiz|suscrib|asesor|inscrib|reserv|^comenz|^empez|pedir|adquir|me interesa/i;
  const ctaLinks = () => [...document.querySelectorAll('a[href], button, [role="button"], input[type="submit"], input[type="button"]')]
    .filter(e => visible(e) && !inChrome(e) && ctaText.test(textOf(e)) && !/javascript:void|^#$/.test(e.getAttribute?.('href') || 'x'));
  const leadFields = () => [...document.querySelectorAll('input, select, textarea')]
    .filter(e => visible(e) && !/^(hidden|submit|button|search|checkbox|radio|image|reset)$/i.test(e.type || '') && !e.closest('[role="search"], form[action*="search" i], form[action*="busca" i]'));

  if (action === 'gate') {
    const gateWords = /localidad|ciudad|provincia|zona|regi[oó]n|sucursal|ubicaci[oó]n|pa[ií]s/i;
    const select = [...document.querySelectorAll('select')].find(sel => visible(sel) && (gateWords.test(sel.name + sel.id + (sel.options[0]?.text || '')) || gateWords.test(sel.closest('form, [class*="modal" i], div')?.innerText || '')));
    if (!select) return { ok: false };
    const option = [...select.options].find(o => o.value && !o.disabled && !/elij|seleccion|eleg/i.test(o.text));
    if (!option) return { ok: false };
    select.value = option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const box = select.closest('form, [class*="modal" i]') || select.parentElement?.parentElement || document;
    const go = [...box.querySelectorAll('button, input[type="submit"], a')].find(e => visible(e) && /eleg|confirm|continu|aceptar|^ir$|ingresar|ver/i.test(textOf(e)));
    if (go) go.click(); else if (select.form) select.form.requestSubmit?.();
    return { ok: true, label: option.text.trim().slice(0, 60), navigates: true };
  }

  if (action === 'gateOpen') {
    const opener = /(cambi|eleg|seleccion|eleg[ií]).{0,25}(localidad|ciudad|zona|provincia|ubicaci)|^(mi |tu )?(localidad|ciudad|zona)\b/i;
    const cands = [...document.querySelectorAll('a, button, [role="button"], [data-toggle], [data-bs-toggle], [onclick]')].filter(e => visible(e) && (opener.test(textOf(e)) || /localidad|ciudad|location/i.test(`${e.id} ${e.className} ${e.getAttribute('data-target') || ''} ${e.getAttribute('href') || ''}`)) && textOf(e).length < 80);
    const pick = cands.find(e => !/^https?:/.test(e.getAttribute('href') || '') || /#/.test(e.getAttribute('href') || '')) || null;
    if (!pick) return { ok: false };
    const current = textOf(pick).replace(opener, '').replace(/[:|]/g, '').trim().slice(0, 40);
    pick.click();
    return { ok: true, label: textOf(pick).slice(0, 40), current };
  }

  if (action === 'revealPage') {
    return (async () => {
      const step = Math.max(300, Math.round(innerHeight * 0.7));
      for (let y = 0; y < document.documentElement.scrollHeight && y < 12000; y += step) { scrollTo(0, y); await new Promise(r => setTimeout(r, 450)); }
      scrollTo(0, 0);
      return { ok: true };
    })();
  }

  if (action === 'leadScan') {
    const ctas = ctaLinks();
    const prices = (document.body.innerText.match(/\$\s?\d{1,3}([.,]\d{3})+/g) || []).length;
    return { ctas: ctas.length, prices, fields: leadFields().length, host: location.host };
  }

  if (action === 'planCandidates') {
    const words = /plan|pack|servicio|fibra|internet|tv|m[oó]vil|precio|tarifa|curso|carrera|producto|soluci/i;
    const all = links().filter(a => {
      const p = pathOf(a);
      return p.length > 1 && !blockedPath.test(p) && !/novedad|noticia|blog|ayuda|baja/i.test(p);
    });
    const nav = all.filter(inChrome);
    const ordered = [...nav.filter(a => words.test(textOf(a) + pathOf(a))), ...nav, ...all.filter(a => words.test(textOf(a)))];
    const seen = new Set();
    return ordered.map(a => ({ href: a.href.split('#')[0], label: (textOf(a) || pathOf(a)).slice(0, 60) }))
      .filter(c => !seen.has(c.href) && seen.add(c.href)).slice(0, 6);
  }

  if (action === 'clickCta') {
    const ctas = ctaLinks();
    // Se prefiere un botón que lleve a un formulario de contratación.
    const formHref = e => /contrat|form|solicit|alta/i.test(e.getAttribute?.('href') || '');
    const pick = ctas.find(e => formHref(e) && e.tagName === 'A' && sameOrigin(e)) || ctas.find(formHref) || ctas[0];
    if (!pick) return { ok: false };
    if (pick.tagName === 'A') pick.removeAttribute('target');
    pick.scrollIntoView({ block: 'center' });
    pick.click();
    return { ok: true, label: textOf(pick).slice(0, 60), href: pick.href || '' };
  }

  if (action === 'formCheck') {
    const fields = leadFields();
    const next = [...document.querySelectorAll('button, input[type="submit"], a')].some(e => visible(e) && /siguiente|continuar|enviar|confirmar/i.test(textOf(e)));
    const choices = [...document.querySelectorAll('input[type="radio"], input[type="checkbox"], label')].some(visible);
    const formPage = /contrat|formulario|datos|alta|solicitud|inscrip/i.test(document.title + location.pathname);
    // Formularios por pasos: los campos de los pasos siguientes existen pero están ocultos.
    const allFields = [...document.querySelectorAll('input, select, textarea')].filter(e => !/^(hidden|submit|button|search|image|reset)$/i.test(e.type || '') && !/recaptcha/i.test(e.name || e.id || '')).length;
    return { ok: fields.length >= 2 || (fields.length >= 1 && next) || allFields >= 3 || (formPage && (next || choices || fields.length > 0)), fields: Math.max(fields.length, allFields) };
  }

  // --- Mapa de formularios: solo lee, nunca escribe ni envía ---
  // Mismo sitio incluye subdominios (ej.: tienda.com y app.tienda.com).
  const siteOf = h => h.replace(/^www\./i, '').toLowerCase().split('.').slice(-2).join('.');
  const sameSite = href => { try { return siteOf(new URL(href, location.href).hostname) === siteOf(location.hostname); } catch { return false; } };
  const entryWords = /contrat|lo quiero|^quiero|solicit|cotiz|suscrib|inscrib|reserv|pedir|adquir|me interesa|consult|contact|registr|alta|baja|reclam|turno|presupuesto/i;
  const formPath = /form|contrat|solicit|inscrip|registro|alta|presupuesto|cotiza|turno|reclamo/i;
  const realFields = root => [...root.querySelectorAll('input, select, textarea')]
    .filter(e => !/^(hidden|submit|button|image|reset)$/i.test(e.type || '') && !/recaptcha|captcha|honeypot/i.test(`${e.name} ${e.id} ${e.className}`) && !e.closest('[role="search"], form[action*="search" i], form[action*="busca" i]'));

  const skipPage = /[?&](action|localidad|lang|idioma)=|cambiar-?(localidad|ciudad|zona)/i;
  const labelOfField = e => (e.labels?.[0]?.innerText || e.placeholder || e.name || e.id || e.type || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  // --- Avance de formularios con datos de prueba (autorizado por quien revisa) ---
  const errorSel = '.swal2-html-container, .swal2-title, [role="alertdialog"] p, .modal.show .modal-body, .error:not(:empty), .invalid-feedback, .is-invalid, .has-error, .border-danger, [aria-invalid="true"], .text-danger, .alert-danger, .parsley-error, label.error';
  const otpRe = /c[oó]digo(?!\s*(postal|de [aá]rea))|\bcode\b|\botp\b|token|verificaci[oó]n|\bpin\b/i;
  const stepNow = () => {
    const m = (document.body.innerText || '').match(/paso\s*(\d+)\s*(?:de|\/)\s*(\d+)/i);
    const active = document.querySelector('.tab-nav li.ui-tabs-active, .tab-nav li.active, [role="tab"][aria-selected="true"], .nav-tabs .active, [class*="step" i] li.active, [class*="step" i] li.current');
    return { label: active ? textOf(active).slice(0, 40) : m ? `Paso ${m[1]}` : '', n: m ? Number(m[1]) : null, url: location.href };
  };
  const testValue = e => {
    const k = `${e.name} ${e.id} ${e.placeholder} ${e.labels?.[0]?.innerText || ''} ${e.getAttribute('aria-label') || ''}`.toLowerCase();
    if (e.type === 'number') return /altura|n[uú]mero|street|nro/.test(k) ? '123' : String(Math.max(1, Number(e.min) || 1));
    if (e.type === 'email' || /mail/.test(k)) return 'diagnostico.weare@example.com';
    if (/apellido|last/.test(k)) return 'Diagnóstico';
    if (/empresa|raz[oó]n|company/.test(k)) return 'Prueba Diagnóstico';
    if (/nombre|name/.test(k)) return 'Prueba';
    if (/cuit|cuil/.test(k)) return '20111111112';
    if (/dni|documento|doc\b/.test(k)) return '11111111';
    if (/tel|phone|cel|msisdn|whats|contact.?number|n[uú]mero de contacto/.test(k)) return '1100000000';
    if (/calle|street|direcci|domicilio|address/.test(k)) return 'Calle Prueba';
    if (/altura|street.?number|n[uú]mero|nro/.test(k)) return '123';
    if (/c\.?p\.?|zip|postal/.test(k)) return '9000';
    if (/piso|floor|depto|flat|casa|house/.test(k)) return '';
    if (/ciudad|city|localidad|provincia|province/.test(k)) return 'Prueba';
    if (e.type === 'number') return '1';
    if (e.type === 'date') return new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
    if (e.tagName === 'TEXTAREA') return 'Prueba de medición de We-Are. Por favor descartar.';
    return 'Prueba';
  };
  const setValue = (e, v) => {
    const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, v);
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
    e.dispatchEvent(new Event('blur', { bubbles: true }));
  };
  const testImage = () => new Promise(resolve => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 400;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 640, 400); g.fillStyle = '#c00'; g.font = 'bold 56px sans-serif';
    g.fillText('PRUEBA', 200, 180); g.font = '24px sans-serif'; g.fillText('Diagnóstico de medición. No es un documento.', 60, 250);
    c.toBlob(b => resolve(new File([b], 'prueba.png', { type: 'image/png' })), 'image/png');
  });
  const sign = canvas => {
    const r = canvas.getBoundingClientRect();
    const pts = [[0.2, 0.6], [0.35, 0.3], [0.5, 0.7], [0.65, 0.3], [0.8, 0.6]].map(([x, y]) => ({ clientX: r.left + r.width * x, clientY: r.top + r.height * y }));
    const fire = (type, p, Ctor) => canvas.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...p }));
    for (const [Ctor, down, move, up] of [[PointerEvent, 'pointerdown', 'pointermove', 'pointerup'], [MouseEvent, 'mousedown', 'mousemove', 'mouseup']]) {
      fire(down, pts[0], Ctor); pts.slice(1).forEach(p => fire(move, p, Ctor)); fire(up, pts[pts.length - 1], Ctor);
    }
  };

  if (action === 'stepState') {
    const errors = [...document.querySelectorAll(errorSel)].filter(visible).map(textOf).filter(t => t && t.length < 120);
    return { ...stepNow(), errors: [...new Set(errors)].slice(0, 4) };
  }

  if (action === 'fillStep') {
    return (async () => {
      const allowSubmit = !!arg?.submit;
      let fields = realFields(document).filter(e => visible(e) || (e.type === 'file' && visible(e.closest('.tab-content.active, .tab-pane.active, [role="tabpanel"], fieldset, form, [class*="step" i]') || e.parentElement)));
      // Paso con opciones en acordeón y sin campos visibles: se abre la opción con menos campos.
      if (!fields.filter(visible).length) {
        const toggles = [...document.querySelectorAll('[data-toggle="collapse"], [data-bs-toggle="collapse"], [data-action]')].filter(e => visible(e) && !inChrome(e));
        const scored = toggles.map(t => { const id = (t.getAttribute('href') || t.dataset.target || t.dataset.bsTarget || '').replace(/^#/, ''); const box = id && document.getElementById(id); return { t, n: box ? realFields(box).length : 99 }; }).sort((a, b) => a.n - b.n);
        if (scored[0]) { scored[0].t.click(); await new Promise(r => setTimeout(r, 900)); fields = realFields(document).filter(visible); }
      }
      const otp = fields.find(e => e.type !== 'hidden' && otpRe.test(`${e.name} ${e.id} ${e.placeholder} ${e.labels?.[0]?.innerText || ''}`) && !/postal|zip|area|cp\b/i.test(`${e.name} ${e.id} ${e.placeholder}`));
      if (otp) return { ok: false, stop: 'otp', field: labelOfField(otp) };
      const filled = [];
      for (const e of fields) {
        if (e.disabled || e.readOnly) continue;
        if (e.type === 'file') {
          const dt = new DataTransfer(); dt.items.add(await testImage());
          e.files = dt.files; e.dispatchEvent(new Event('change', { bubbles: true })); filled.push('archivo de prueba'); continue;
        }
        if (e.tagName === 'SELECT') {
          const opt = [...e.options].find(o => o.value && !o.disabled && !/selec|eleg|^-/i.test(o.text));
          if (opt) { setValue(e, opt.value); filled.push(labelOfField(e)); }
          continue;
        }
        if (e.type === 'checkbox') { if (e.required && !e.checked) { e.click(); filled.push(labelOfField(e)); } continue; }
        if (e.type === 'radio') { const group = document.querySelectorAll(`input[type="radio"][name="${CSS.escape(e.name)}"]`); if (![...group].some(r => r.checked)) { e.click(); filled.push(labelOfField(e)); } continue; }
        if (e.value) continue;
        const v = testValue(e);
        if (v === '' && !e.required) continue;
        e.focus(); setValue(e, v || 'Prueba');
        // Si el campo no acepta el valor (largo o formato), se prueba con números del largo pedido.
        const min = Number(e.getAttribute('exactlength') || e.minLength || 0), max = e.maxLength > 0 ? e.maxLength : 0;
        if (!e.checkValidity() || !e.value || (min && e.value.length < min) || (max && e.value.length > max)) {
          const len = Number(e.getAttribute('exactlength')) || Math.max(min, Math.min(max || 8, 10));
          setValue(e, ('1' + '1'.repeat(30)).slice(0, len));
          if (!e.checkValidity() && max) setValue(e, String(v).slice(0, max));
        }
        filled.push(labelOfField(e));
      }
      // Firma en pantalla.
      const canvas = [...document.querySelectorAll('canvas')].find(c => visible(c) && /sign|firma/i.test(`${c.id} ${c.className} ${c.parentElement?.id} ${c.parentElement?.className}`));
      if (canvas) { sign(canvas); filled.push('firma de prueba'); }
      await new Promise(r => setTimeout(r, 400));
      const nextRe = /siguiente|continuar|avanzar|pr[oó]ximo|next|seguir/i;
      const submitRe = /enviar|confirmar|finalizar|contratar|solicitar|registr|suscrib|send|submit/i;
      const buttons = [...document.querySelectorAll('button, input[type="submit"], input[type="button"], a[role="button"], a.button, a.btn')].filter(b => visible(b) && !b.disabled && !inChrome(b));
      const next = buttons.find(b => nextRe.test(textOf(b)));
      const submit = buttons.find(b => submitRe.test(textOf(b)) && !nextRe.test(textOf(b)));
      const button = next || submit;
      if (!button) return { ok: false, stop: 'no_button', filled };
      const final = !next;
      if (final && !allowSubmit) return { ok: false, stop: 'final', filled, button: textOf(button).slice(0, 40) };
      button.scrollIntoView({ block: 'center' });
      button.click();
      return { ok: true, filled, button: textOf(button).slice(0, 40), final, step: stepNow() };
    })();
  }

  // Un paso del checkout con datos de prueba. Nunca completa tarjeta; el botón final solo con arg.purchase.
  if (action === 'checkoutStep') {
    return (async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const keyOf = e => `${e.name} ${e.id} ${e.getAttribute('autocomplete') || ''} ${e.placeholder} ${e.labels?.[0]?.innerText || ''} ${e.getAttribute('aria-label') || ''} ${e.getAttribute('data-checkout') || ''}`.toLowerCase();
      const cardRe = /card.?number|cardnumber|n[uú]mero de (la )?tarjeta|cc-(number|csc|exp)|\bcvv\b|\bcvc\b|security.?code|c[oó]digo de seguridad|vencimiento|expir|titular de la tarjeta|cardholder/;
      const textAround = e => (e.closest('label, li, [class*="option" i], [class*="radio" i], [class*="method" i], [class*="item" i]')?.innerText || e.labels?.[0]?.innerText || e.value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      const zoneOf = e => {
        for (let x = e; x && x !== document.body; x = x.parentElement) {
          const k = `${x.id} ${x.className?.baseVal ?? x.className ?? ''} ${x.getAttribute?.('data-component') || ''}`;
          if (/shipping|envio|env[ií]o|delivery|entrega/i.test(k)) return 'shipping';
          if (/payment|pago|gateway/i.test(k)) return 'payment';
        }
        const t = textAround(e);
        if (/transferencia|efectivo|tarjeta|mercado ?pago|cr[eé]dito|d[eé]bito|dep[oó]sito|cuotas|modo|paypal/i.test(t)) return 'payment';
        if (/env[ií]o|retiro|sucursal|domicilio|correo|andreani|oca\b|moto|punto de retiro/i.test(t)) return 'shipping';
        return '';
      };
      const visibleFields = () => realFields(document).filter(e => visible(e) || (e.type === 'radio' && visible(e.closest('label') || e.parentElement)));
      const card = visibleFields().find(e => e.type !== 'radio' && cardRe.test(keyOf(e)));
      const out = { filled: [], shipping: '', payment: '' };
      // Radios: envío (el primero) y pago (prefiere los que no piden tarjeta).
      const radios = visibleFields().filter(e => e.type === 'radio');
      const groups = [...new Set(radios.map(r => r.name))].map(n => radios.filter(r => r.name === n));
      for (const g of groups) {
        const zone = zoneOf(g[0]);
        if (!zone) continue;
        let pick = g.find(r => r.checked);
        if (!pick) {
          const offline = /transferencia|efectivo|dep[oó]sito|a convenir|acordar|cash|offline|rapipago|pago f[aá]cil|en el local|al retirar/i;
          pick = zone === 'payment' ? (g.find(r => !r.disabled && offline.test(textAround(r))) || g.find(r => !r.disabled)) : g.find(r => !r.disabled);
          if (pick) { (pick.labels?.[0] || pick).click(); await wait(1200); }
        }
        if (pick) out[zone] = textAround(pick) || zone;
      }
      if (card) return { ...out, ok: false, stop: 'card', url: location.href };
      // Campos de contacto y dirección.
      for (const e of visibleFields()) {
        if (e.disabled || e.readOnly || e.type === 'radio' || e.type === 'file') continue;
        const k = keyOf(e);
        if (cardRe.test(k) || /cup[oó]n|coupon|discount|descuento|gift|regalo|password|contrase/i.test(k)) continue;
        if (e.tagName === 'SELECT') {
          if (e.value) continue;
          const opt = [...e.options].find(o => o.value && !o.disabled && !/selec|eleg|^-/i.test(o.text));
          if (opt) { setValue(e, opt.value); out.filled.push(labelOfField(e)); }
          continue;
        }
        if (e.type === 'checkbox') {
          // Solo los obligatorios (términos); nunca suscripciones.
          if (e.required && !e.checked && !/news|suscrib|promo|ofert/i.test(k)) { e.click(); out.filled.push(labelOfField(e)); }
          continue;
        }
        if (e.value) continue;
        let v = /c\.?p\.?\b|zip|postal|zipcode/.test(k) ? '1425' : testValue(e);
        if (v === '' && !e.required) continue;
        e.focus(); setValue(e, v || 'Prueba');
        out.filled.push(labelOfField(e));
        if (/postal|zip/.test(k)) await wait(2500); // el código postal trae las opciones de envío
      }
      // Si el código postal trajo opciones de envío nuevas, se elige la primera.
      if (!out.shipping) {
        const g = visibleFields().filter(e => e.type === 'radio' && zoneOf(e) === 'shipping');
        const pick = g.find(r => r.checked) || g.find(r => !r.disabled);
        if (pick) { if (!pick.checked) { (pick.labels?.[0] || pick).click(); await wait(1200); } out.shipping = textAround(pick) || 'primera opción'; }
      }
      await wait(500);
      const finalRe = /finalizar (la )?compra|confirmar (la )?compra|realizar (el )?pedido|confirmar pedido|^pagar|comprar$|place order|pay now|completar compra|^finalizar$/i;
      const nextRe = /continuar|siguiente|avanzar|ir a (pagar|pago|env[ií]o)|elegir (medio de )?pago|next|guardar y seguir/i;
      const buttons = [...document.querySelectorAll('button, input[type="submit"], a[role="button"], a.btn, a.button')].filter(b => visible(b) && !b.disabled && !inChrome(b));
      const next = buttons.find(b => nextRe.test(textOf(b) || b.value || '') && !finalRe.test(textOf(b) || b.value || ''));
      const finalBtn = buttons.find(b => finalRe.test(textOf(b) || b.value || ''));
      const sig = `${visibleFields().length}|${(document.querySelector('h1, h2, [class*="step" i] .active, [aria-current="step"]')?.innerText || '').slice(0, 40)}`;
      // Con el pago elegido, el botón siguiente puede generar el pedido: sin compra autorizada, se frena acá.
      if (next && out.payment && !arg?.purchase && !/revisar|resumen|review/i.test(textOf(next))) { await wait(2500); return { ...out, ok: false, stop: 'final', button: textOf(next).slice(0, 40), url: location.href }; }
      if (next) { next.scrollIntoView({ block: 'center' }); next.click(); return { ...out, ok: true, button: textOf(next).slice(0, 40), final: false, sig, url: location.href }; }
      if (!finalBtn) return { ...out, ok: false, stop: 'no_button', url: location.href };
      if (!arg?.purchase) return { ...out, ok: false, stop: 'final', button: textOf(finalBtn).slice(0, 40), url: location.href };
      finalBtn.scrollIntoView({ block: 'center' }); finalBtn.click();
      return { ...out, ok: true, final: true, button: textOf(finalBtn).slice(0, 40), sig, url: location.href };
    })();
  }

  if (action === 'formEntries') {
    const out = [];
    const seen = new Set();
    for (const e of document.querySelectorAll('a[href]')) {
      const href = e.href.split('#')[0];
      if (!/^https?:/.test(href) || !sameSite(href) || seen.has(href) || skipPage.test(href) || /novedad|noticia|blog|\.pdf$/i.test(pathOf(e))) continue;
      if (href === location.href.split('#')[0] || pathOf(e) === '/') continue; // abre una ventana en la misma página
      const t = textOf(e);
      if (entryWords.test(t) || formPath.test(pathOf(e))) { seen.add(href); out.push({ href, label: t.slice(0, 60) || pathOf(e), nav: inChrome(e) }); }
    }
    // Páginas del menú para seguir buscando formularios.
    const pages = links().filter(a => inChrome(a) && pathOf(a).length > 1 && !skipPage.test(a.href) && !/novedad|noticia|blog|\.pdf$|login|ingresar|mi-?cuenta|ayuda/i.test(pathOf(a) + textOf(a)))
      .map(a => a.href.split('#')[0]).filter((h, i, arr) => arr.indexOf(h) === i).slice(0, 12);
    // Formularios que ya están en esta página (incluidos los de ventanas emergentes).
    const here = [...document.querySelectorAll('form')].filter(f => realFields(f).length >= 2).map(f => {
      const modal = f.closest('[class*="modal" i], [role="dialog"], [class*="popup" i]');
      return { id: f.id || f.getAttribute('name') || '', fields: realFields(f).length, modal: !!modal, visible: visible(f) };
    });
    return { entries: out.slice(0, 60), pages, here, url: location.href };
  }

  if (action === 'formMap') {
    const labelOf = e => {
      const l = e.labels?.[0]?.innerText || e.getAttribute('aria-label') || e.placeholder || e.title || '';
      if (l.trim()) return l.replace(/\s+/g, ' ').replace(/\*$/, '').trim().slice(0, 50);
      const opt = e.tagName === 'SELECT' ? e.options[0]?.text : '';
      const raw = opt && !/^\s*$|^\s*-|selec|eleg/i.test(opt) ? opt : e.name || e.id || e.type;
      return raw.replace(/[-_]+/g, ' ').replace(/\b(load|input)\b/gi, '').trim().replace(/^./, c => c.toUpperCase()).slice(0, 50);
    };
    const kind = e => e.tagName === 'SELECT' ? 'select' : e.tagName === 'TEXTAREA' ? 'texto largo' : e.type === 'file' ? 'archivo' : e.type || 'text';
    const fieldInfo = e => ({ label: labelOf(e), type: kind(e), required: !!e.required });
    const nextRe = /siguiente|continuar|avanzar|pr[oó]ximo|next|seguir/i;
    const submitRe = /enviar|confirmar|finalizar|contratar|solicitar|registr|suscrib|send|submit/i;
    const all = realFields(document);
    if (!all.length) return { ok: false };
    const textBody = document.body.innerText || '';
    const ofN = textBody.match(/paso\s*(\d+)\s*(?:de|\/)\s*(\d+)/i);
    // Indicador de pasos: pestañas o barra de progreso con varios ítems.
    const navSel = '.tab-nav li, [role="tablist"] [role="tab"], [class*="stepper" i] li, [class*="steps" i] > li, ol[class*="step" i] li, ul[class*="step" i] li, [class*="wizard" i] li, [class*="progress" i] li, .nav-tabs li';
    // Contenedores de paso: cada uno con sus campos.
    const contSel = '.tab-content, .tab-pane, [role="tabpanel"], fieldset, [class*="step" i]:not(li):not(ol):not(ul), [class*="paso" i]:not(li), [data-step]';
    let containers = [...document.querySelectorAll(contSel)].filter(c => realFields(c).length && !c.closest('[role="search"]'));
    // Solo los más externos que no contengan a otro contenedor con campos distintos.
    containers = containers.filter(c => !containers.some(o => o !== c && c.contains(o) && realFields(o).length === realFields(c).length) && !containers.some(o => o !== c && o.contains(c) && realFields(o).length === realFields(c).length && containers.indexOf(o) < containers.indexOf(c)));
    containers = containers.filter(c => !containers.some(o => o !== c && c.contains(o)));
    const insideStep = li => containers.some(c => c.contains(li));
    const navAll = [...document.querySelectorAll(navSel)].filter(li => textOf(li).length > 1 && textOf(li).length < 40 && !inChrome(li) && !insideStep(li));
    // Un solo menú de pasos: el grupo de ítems hermanos más grande.
    const groups = new Map();
    for (const li of navAll) groups.set(li.parentElement, [...(groups.get(li.parentElement) || []), li]);
    const navItems = [...groups.values()].filter(g => g.length >= 2).sort((x, y) => y.length - x.length)[0] || [];
    const navLabels = [...new Set(navItems.map(li => textOf(li).replace(/^\d+\s*[.)-]?\s*/, '')))].slice(0, 10);
    // Pestaña a la que pertenece un contenedor: el link del menú que apunta a su id o al de un ancestro.
    const navTarget = {};
    for (const li of navItems) { const a = li.matches('a') ? li : li.querySelector('a[href^="#"]'); const id = a?.getAttribute('href')?.slice(1); if (id) navTarget[id] = textOf(li).replace(/^\d+\s*[.)-]?\s*/, ''); }
    const tabOf = c => { for (let x = c; x && x !== document.body; x = x.parentElement) if (x.id && navTarget[x.id]) return navTarget[x.id]; return ''; };
    let steps;
    if (containers.length >= 2) {
      steps = containers.map((c, i) => {
        const btns = [...c.querySelectorAll('button, input[type="submit"], input[type="button"], a')].map(textOf).filter(t => nextRe.test(t) || submitRe.test(t));
        const heading = c.querySelector('h1,h2,h3,h4,h5,legend,.card-header,[class*="title" i]');
        return { label: (tabOf(c) || (Object.keys(navTarget).length ? '' : navLabels[i]) || textOf(heading || {}) || `Paso ${i + 1}`).slice(0, 40), fields: realFields(c).map(fieldInfo).slice(0, 25), button: btns[0] || '', visible: visible(c) };
      });
      // Varios contenedores en el mismo paso (ej.: opciones en acordeón): se agrupan si el menú tiene menos pasos.
      if (navLabels.length) {
        const byLabel = [];
        for (const s of steps) {
          const prev = byLabel[byLabel.length - 1];
          if (prev && (s.label === prev.label || !navLabels.includes(s.label))) { prev.fields.push(...s.fields); prev.options = (prev.options || 1) + 1; } else byLabel.push({ ...s });
        }
        steps = byLabel;
      }
    } else {
      const btn = [...document.querySelectorAll('button, input[type="submit"], input[type="button"]')].map(textOf).find(t => nextRe.test(t) || submitRe.test(t)) || '';
      steps = [{ label: ofN ? `Paso ${ofN[1]}` : 'Formulario', fields: all.map(fieldInfo).slice(0, 25), button: btn, visible: true }];
    }
    if (navLabels.length) steps.sort((x, y) => (navLabels.indexOf(x.label) + 1 || 99) - (navLabels.indexOf(y.label) + 1 || 99));
    // Pasos del menú sin campos propios (ej.: "Confirmación").
    for (const l of navLabels) if (!steps.some(s => s.label === l)) steps.push({ label: l, fields: [], button: '', visible: false, noFields: true });
    const form = all[0].form;
    const choices = [...document.querySelectorAll('[data-toggle="collapse"], [data-bs-toggle="collapse"], [data-action]')]
      .filter(e => !inChrome(e) && textOf(e).length > 3 && textOf(e).length < 80).map(textOf);
    const choiceList = [...new Set(choices)].filter(c => !choices.some(o => o !== c && c.includes(o))).slice(0, 6);
    return {
      ok: true, url: location.href, title: document.title.slice(0, 80),
      heading: textOf(document.querySelector('h1, h2') || {}).slice(0, 80),
      totalSteps: ofN ? Number(ofN[2]) : Math.max(steps.length, navLabels.length),
      currentStep: ofN ? Number(ofN[1]) : 1,
      steps,
      choices: choiceList,
      server: form ? `${(form.method || 'get').toUpperCase()} ${form.getAttribute('action') || location.pathname}` : 'JavaScript',
      perStepServer: !!(form && /post/i.test(form.method) && ofN && Number(ofN[2]) > 1),
      files: all.some(e => e.type === 'file'),
      signature: !!document.querySelector('canvas[class*="sign" i], canvas[id*="sign" i], [class*="signature" i] canvas, #signature-pad'),
      captcha: !!document.querySelector('.g-recaptcha, [name="g-recaptcha-response"], script[src*="recaptcha"], iframe[src*="recaptcha"]'),
      modal: !!all[0].closest('[class*="modal" i], [role="dialog"]')
    };
  }

  if (action === 'touchForm') {
    // Escribe y borra en el primer campo de texto, sin enviar, para que se dispare form_start.
    const input = leadFields().find(e => e.tagName === 'INPUT' && /^(text|email|tel|number|)$/i.test(e.type));
    if (!input) {
      // Primer paso con opciones (ej.: "Quiero un número nuevo"): se elige la primera, sin avanzar.
      const choice = [...document.querySelectorAll('input[type="radio"], input[type="checkbox"]')].find(e => !e.disabled && (visible(e) || (e.labels?.[0] && visible(e.labels[0]))));
      if (!choice) {
        // Opciones en acordeón que muestran los campos al abrirse: se abre la primera.
        const toggles = [...document.querySelectorAll('[data-toggle="collapse"], [data-bs-toggle="collapse"], [aria-expanded="false"]')]
          .filter(e => visible(e) && !inChrome(e) && textOf(e).length > 2);
        const toggle = toggles.find(e => /^(A|BUTTON)$/.test(e.tagName)) || toggles[0];
        if (toggle && !arg) { toggle.click(); return { ok: false, expanded: true }; }
        return { ok: false };
      }
      (visible(choice) ? choice : choice.labels[0]).click();
      return { ok: true, label: textOf(choice.labels?.[0] || choice) || 'opción', choice: true };
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    input.focus();
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    setter.call(input, 'a');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    setter.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur();
    return { ok: true, label: input.name || input.id || input.placeholder || 'campo' };
  }

  if (action === 'clickBanner') {
    const zone = '[class*="banner" i], [class*="slider" i], [class*="carousel" i], [class*="swiper" i], [class*="hero" i], [class*="slide" i], [class*="promo" i]';
    const a = links().find(l => visible(l) && !inChrome(l) && l.closest(zone) && pathOf(l).length > 1 && !blockedPath.test(pathOf(l)));
    if (!a) return { ok: false };
    return clickLink(a, textOf(a) || a.querySelector('img')?.alt || '');
  }

  if (action === 'removeItem') {
    // Solo dentro del carrito (lateral o página). Tiendanube usa un ícono de tacho o el botón "-" de cantidad.
    const cartSel = '[class*="cart" i], [class*="carrito" i], [id*="cart" i], [class*="minicart" i], [class*="bag" i]';
    const onCartPage = /\/(cart|carrito|comprar|bolsa)(\/|$)/i.test(location.pathname);
    const inCart = e => onCartPage ? !e.closest('header, footer') || !!e.closest(cartSel) : !!e.closest(cartSel);
    const meta = e => `${e.className?.baseVal ?? e.className ?? ''} ${e.getAttribute('aria-label') || ''} ${e.getAttribute('title') || ''} ${e.getAttribute('data-component') || ''} ${e.dataset?.action || ''}`;
    const pool = [...document.querySelectorAll('button, a, [role="button"], input[type="button"], [class*="remove" i], [class*="delete" i], [class*="eliminar" i], [class*="trash" i]')]
      .filter(e => visible(e) && inCart(e) && !e.disabled);
    const trashSvg = e => [...e.querySelectorAll('svg, i, use, img')].some(x => /trash|delete|remove|basura|tacho|eliminar/i.test(`${meta(x)} ${x.getAttribute('href') || x.getAttribute('xlink:href') || ''} ${x.getAttribute('src') || ''} ${x.getAttribute('alt') || ''}`));
    const trash = pool.find(e => /^(eliminar|quitar|borrar|remover|remove|delete|×|x|✕)$/i.test(textOf(e)) || /remove|delete|eliminar|quitar|trash|basura|tacho/i.test(meta(e)) || trashSvg(e));
    const minus = pool.find(e => /^[-−–]$/.test(textOf(e)) || /minus|decrease|decrement|subtract|restar|quantity-down|qty-down/i.test(meta(e)) || [...e.querySelectorAll('svg, i')].some(x => /minus|less/i.test(meta(x))));
    const el = trash || minus;
    if (!el) return { ok: false };
    const how = trash ? 'ícono para eliminar' : 'botón para restar cantidad';
    if (arg === 'check') return { ok: true, how };
    clickable(el).click();
    return { ok: true, how };
  }

  // Botones de WhatsApp y teléfono, visibles o no (menús desplegables, ventanas emergentes, botón flotante).
  const contactRe = /wa\.me|whatsapp|^tel:|api\.whatsapp/i;
  const brokenPhone = a => /^\+?\d[\d\s().-]{6,}$/.test((a.getAttribute('href') || '').trim());
  const placeOf = el => {
    for (let x = el; x && x !== document.body; x = x.parentElement) {
      const st = getComputedStyle(x);
      if (st.position === 'fixed' && !x.matches('header, nav, [class*="modal" i]')) return 'botón flotante';
      if (x.matches('[class*="modal" i], [role="dialog"]')) return 'ventana emergente';
      if (x.matches('[class*="dropdown" i], [class*="submenu" i], [class*="mega" i]')) return 'menú desplegable';
      if (x.matches('header, nav, [class*="header" i], [class*="topbar" i]')) return 'encabezado';
      if (x.matches('footer, [class*="footer" i]')) return 'pie de página';
    }
    return 'contenido';
  };
  // También dentro de shadow DOM (widgets de chat) y botones sin link (abren WhatsApp con JavaScript).
  const deepAll = (sel, root = document, out = []) => {
    root.querySelectorAll(sel).forEach(e => out.push(e));
    root.querySelectorAll('*').forEach(e => { if (e.shadowRoot) deepAll(sel, e.shadowRoot, out); });
    return out;
  };
  const waWord = /whats\s?app|wa\.me|api\.whatsapp|joinchat|click-?to-?chat|wa-?(widget|button|btn|float)/i;
  const attrsOf = e => ['class', 'id', 'aria-label', 'title', 'alt', 'src', 'data-href', 'data-url', 'data-phone', 'onclick'].map(a => (a === 'class' ? (e.className?.baseVal ?? e.className) : e.getAttribute(a)) || '').join(' ');
  const contacts = () => {
    const found = deepAll('a[href], [onclick*="whatsapp" i], [onclick*="wa.me" i]')
      .filter(e => contactRe.test(e.getAttribute('href') || e.getAttribute('onclick') || '') || (e.tagName === 'A' && brokenPhone(e)));
    // Botones o íconos de WhatsApp sin link: se toma el elemento clickeable que los contiene.
    for (const el of deepAll('button, [role="button"], a, div, span, img, svg, i, iframe')) {
      try {
        if (!waWord.test(attrsOf(el)) && !(el.tagName !== 'IFRAME' && /^whats\s?app$/i.test(textOf(el)))) continue;
        const target = el.tagName === 'IFRAME' ? el : (el.closest('a, button, [role="button"], [onclick]') || el);
        if (found.some(f => f === target || f.contains(target) || target.contains(f))) continue;
        if (target !== el && found.includes(target)) continue;
        found.push(target);
      } catch {}
    }
    return found.filter((e, i, arr) => arr.indexOf(e) === i);
  };
  const contactHref = e => e.getAttribute('href') || e.getAttribute('data-href') || e.getAttribute('src') || '';

  if (action === 'contactScan') {
    const out = [];
    for (const e of contacts()) {
      try {
        const href = contactHref(e);
        out.push({ kind: /^tel:/i.test(href) || brokenPhone(e) ? 'teléfono' : 'WhatsApp', href: href.slice(0, 120), text: textOf(e).slice(0, 40), visible: e.tagName === 'IFRAME' ? e.getBoundingClientRect().width > 0 : visible(e), place: e.tagName === 'IFRAME' ? 'botón flotante (widget)' : placeOf(e), broken: e.tagName === 'A' && brokenPhone(e), widget: e.tagName === 'IFRAME' });
      } catch {}
    }
    return out;
  }

  if (action === 'clickContact') {
    const all = contacts().filter(e => e.tagName !== 'IFRAME' && !(e.tagName === 'A' && brokenPhone(e)));
    const rank = e => (visible(e) ? 0 : 2) + (/^tel:/i.test(e.getAttribute('href') || '') ? 1 : 0) + (contactHref(e) ? 0 : 0.5);
    const a = all.sort((x, y) => rank(x) - rank(y))[0];
    if (!a || (arg === 'visible' && !visible(a))) return { ok: false };
    // GTM y la medición mejorada escuchan en document; acá se frena la navegación después.
    const stop = e => e.preventDefault();
    window.addEventListener('click', stop);
    setTimeout(() => window.removeEventListener('click', stop), 1500);
    let hidden = !visible(a);
    if (hidden) {
      // Si está en un menú desplegable, se abre el menú como lo haría una persona.
      const box = a.closest('[class*="dropdown" i], li, [class*="menu" i]');
      const toggle = box && [...box.querySelectorAll('[data-toggle], [data-bs-toggle], [aria-haspopup], a, button')].find(t => t !== a && visible(t));
      if (toggle) { toggle.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true })); toggle.click(); }
      hidden = !visible(a);
    }
    const place = placeOf(a);
    a.removeAttribute('target');
    a.click();
    return { ok: true, kind: /^tel:/i.test(a.getAttribute('href') || '') ? 'el teléfono' : 'WhatsApp', place, hidden };
  }

  if (action === 'scan') {
    const first = productLinks()[0];
    const words = first ? textOf(first).split(/\s+/).filter(w => /^[\p{L}]{4,}$/u.test(w)) : [];
    const platform = detectPlatform();
    const shop = !!platform || !!findAddButton() || productLinks().length >= 2 || links().some(a => /\/(cart|carrito)(\/|$)/i.test(pathOf(a)));
    const leads = ctaLinks().length > 0 || leadFields().length >= 2;
    return { platform, searchTerm: (words[0] || 'a').toLowerCase(), shop, leads, profile: !shop && leads ? 'leads' : 'ecommerce' };
  }

  if (action === 'search') {
    const inputs = [...document.querySelectorAll('input[type="search"], input[name="q"], input[name="s"], input[name="search"], input[name="query"], input[placeholder*="usca" i], input[placeholder*="earch" i]')];
    const input = inputs.find(visible) || inputs[0];
    if (!input) return { ok: false };
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, arg);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const form = input.form;
    if (form) {
      if (typeof form.requestSubmit === 'function') form.requestSubmit(); else form.submit();
    } else {
      ['keydown', 'keypress', 'keyup'].forEach(type => input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })));
    }
    return { ok: true, term: arg };
  }

  if (action === 'listingCandidates') {
    const content = /(credito|financ|sucursal|locales|tiendas-fisicas|novedad|noticia|prensa|trabaja|empleo|garantia|cambios|devoluc|preguntas|mayorista|franquicia|blog|lookbook)/i;
    const all = links().filter(a => {
      const p = pathOf(a);
      return p.length > 1 && !blockedPath.test(p) && !content.test(p) && !productPattern.test(p);
    });
    const known = /\/(categorias?|category|categories|collections|coleccion|catalogo|catalog|shop|tienda|productos|ofertas|sale|outlet|novedades)(\/|$)/i;
    const inNav = all.filter(inChrome);
    const score = a => (known.test(pathOf(a)) ? 3 : 0) + (pathOf(a).split('/').filter(Boolean).length >= 2 ? 2 : 0) + (visible(a) ? 1 : 0);
    const ordered = [...inNav, ...all.filter(a => !inNav.includes(a))].sort((x, y) => score(y) - score(x));
    const seen = new Set();
    const out = [];
    for (const a of ordered) {
      const href = a.href.split('#')[0];
      if (seen.has(href)) continue;
      seen.add(href);
      out.push({ href, label: (textOf(a) || pathOf(a)).slice(0, 60) });
    }
    return out.slice(0, 10);
  }

  if (action === 'clickHref') {
    const a = links().find(l => l.href.split('#')[0] === arg && visible(l));
    return a ? clickLink(a) : { ok: false };
  }

  if (action === 'countProducts') {
    const hrefs = new Set(productLinks().map(a => a.href.split('#')[0]));
    return { count: hrefs.size };
  }

  if (action === 'productPage') {
    return { ok: !!findAddButton() || (productPattern.test(location.pathname) && !!document.querySelector('form')) };
  }

  const checkoutRe = /iniciar (la )?compra|finalizar (la )?compra|ir a pagar|ir al checkout|continuar (con la )?compra|finalizar pedido|^checkout$|proceed to checkout|^pagar$|iniciar pago|comprar ahora/i;
  const checkoutButton = () => { const add = findAddButton(); return [...document.querySelectorAll('a, button, input[type="submit"], [role="button"]')].find(e => e !== add && visible(e) && !e.disabled && checkoutRe.test(textOf(e) || e.value || '')); };

  if (action === 'cartState') {
    const counter = [...document.querySelectorAll('.js-cart-widget-amount, [class*="cart-count" i], [class*="cart-qty" i], [class*="cart-quantity" i], [class*="cart-amount" i], [data-cart-count], [class*="cart" i] [class*="badge" i], [class*="cart" i] [class*="count" i]')]
      .map(e => (e.innerText || e.getAttribute('data-cart-count') || '').trim()).filter(t => /^\(?\d{1,3}\)?$/.test(t)).join('|');
    const drawer = [...document.querySelectorAll('[class*="cart" i], [class*="carrito" i], [id*="cart" i], [class*="minicart" i]')]
      .some(el => visible(el) && el.getBoundingClientRect().width > 220 && /total|subtotal|iniciar compra|finalizar/i.test(el.innerText || ''));
    return { count: counter, drawer, checkout: !!checkoutButton() };
  }

  if (action === 'clickProduct') {
    const candidates = productLinks();
    if (!candidates.length) return { ok: false };
    return { ...clickLink(candidates[0]), ts: Date.now() };
  }

  if (action === 'chooseVariants') {
    let variants = 0;
    // Selectores desplegables sin valor.
    for (const sel of document.querySelectorAll('form select, [class*="variant" i] select, select[name*="variation" i], select[name*="option" i]')) {
      if ((!visible(sel) && !sel.closest('form')) || inGrid(sel)) continue;
      const usable = [...sel.options].filter(o => o.value && !o.disabled && !/agotad|sin stock|sold out/i.test(o.text));
      if (!sel.value && usable.length) { sel.value = usable[0].value; sel.dispatchEvent(new Event('change', { bubbles: true })); variants++; }
    }
    // Botones de radio (Shopify y otros).
    const groups = new Set([...document.querySelectorAll('input[type="radio"]')].filter(r => !inGrid(r) && !inChrome(r)).map(r => r.name).filter(Boolean));
    for (const name of groups) {
      const radios = [...document.querySelectorAll(`input[type="radio"][name="${CSS.escape(name)}"]`)];
      if (radios.some(r => r.checked)) continue;
      const free = radios.find(r => !r.disabled);
      if (free) { (free.labels?.[0] || free).click(); variants++; }
    }
    // Botones de talle/color (Tiendanube, VTEX y temas a medida): si ningún botón del grupo está elegido, se elige el primero con stock.
    const unavailable = /no-stock|nostock|disabled|unavailable|agotad|sold|sin-stock/i;
    const isSelected = e => /(^|\s|-)(selected|active|is-active|checked|is-selected)(\s|$)/i.test(e.className || '') || e.getAttribute('aria-checked') === 'true' || e.getAttribute('aria-pressed') === 'true';
    const groupEls = [...document.querySelectorAll('.js-product-variants-group, [class*="variants-group" i], [class*="variant-group" i], [class*="skuSelectorSubcontainer" i], [class*="option-group" i], [class*="swatches" i]')]
      .filter(g => visible(g) && !inGrid(g) && !inChrome(g));
    for (const g of groupEls) {
      if ([...g.querySelectorAll('select, input[type="radio"]')].some(visible)) continue;
      let options = [...g.querySelectorAll('a, button, [role="radio"], [class*="skuSelectorItem" i], [class*="swatch" i]')]
        .filter(o => visible(o) && o.parentElement && !o.closest('[class*="variants-group" i] [class*="variants-group" i]'));
      const typed = options.filter(o => /variant|sku|swatch|option|size|talle/i.test(o.className || ''));
      if (typed.length) options = typed;
      if (!options.length || options.some(isSelected)) continue;
      const pick = options.find(o => !o.disabled && o.getAttribute('aria-disabled') !== 'true' && !unavailable.test(o.className || ''));
      if (pick) { pick.click(); variants++; }
    }
    return { variants };
  }

  if (action === 'addToCart') {
    const button = findAddButton();
    if (!button) return { ok: false };
    if (/agotad|sin stock|sold out/i.test(textOf(button))) return { ok: false, reason: 'El producto está sin stock. Elegí otro producto y agregalo a mano.' };
    button.scrollIntoView({ block: 'center' });
    button.click();
    return { ok: true, label: textOf(button).slice(0, 60) || 'Agregar al carrito' };
  }

  if (action === 'openCart') {
    return (async () => {
      // Un carrito de verdad tiene el botón para iniciar la compra. El aviso de "agregado" no cuenta.
      if (checkoutButton()) return { ok: true, navigates: false, note: 'El carrito lateral quedó abierto después de agregar.' };
      const toggle = [...document.querySelectorAll('.js-toggle-cart, [data-toggle*="cart" i], [data-target*="cart" i], [aria-label*="carrito" i], [aria-label*="cart" i], [class*="cart-widget" i] a, [class*="cart" i] > a, [class*="cart" i] button')]
        .find(el => visible(el) && !checkoutRe.test(textOf(el)) && !/agregar|add to/i.test(textOf(el)));
      if (toggle) {
        toggle.click();
        for (let i = 0; i < 8 && !checkoutButton(); i++) await new Promise(r => setTimeout(r, 400));
        if (checkoutButton()) return { ok: true, navigates: false, note: 'Carrito abierto desde el ícono.' };
      }
      const cartLink = links().find(a => /\/(cart|carrito|bolsa|comprar)(\/|$)|\/checkout\/?#\/cart/i.test(pathOf(a) + new URL(a.href).hash));
      const href = cartLink?.href || '';
      return { ok: true, navigates: true, href: href || '', note: 'Página del carrito abierta.', needsUrl: !href };
    })();
  }

  if (action === 'beginCheckout') {
    const el = checkoutButton();
    const link = el || links().find(a => /\/checkout(\/|$)/i.test(pathOf(a)) && visible(a));
    if (!link) return { ok: false };
    if (link.tagName === 'A') link.removeAttribute('target');
    link.scrollIntoView({ block: 'center' });
    link.click();
    return { ok: true, label: textOf(link).slice(0, 60) || 'Checkout' };
  }
  return null;
}
