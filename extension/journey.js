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

async function inPage(tabId, action, arg) {
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: pageAction, args: [action, arg ?? null] });
  return result?.result ?? null;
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
  const check = () => { if (job.cancelled) throw new Error('lo frenó quien revisa'); };
  const step = (id, message) => api.setJourney(tabId, { running: true, currentStep: id, message });
  const ok = (id, note) => { api.markStep(tabId, id, 'ok', note); api.addLog(tabId, `✔ ${note}`); };
  const fail = (id, note) => { api.markStep(tabId, id, 'fail', note); api.addLog(tabId, `✖ ${note}`); };

  try {
    if (!origin || !/^https?:/.test(origin)) throw new Error('abrí la tienda en esta pestaña antes de empezar');

    // 1. Home
    step('home', 'Abriendo la home…');
    await chrome.tabs.update(tabId, { url: origin + '/' });
    await waitForLoad(tabId);
    ok('home', 'Home abierta.');
    check();

    const home = await inPage(tabId, 'scan');
    const platform = home?.platform || '';
    if (platform) api.setJourney(tabId, { platform });

    // 2. Búsqueda
    step('search', 'Probando el buscador…');
    let url = await currentUrl(tabId);
    const searched = await inPage(tabId, 'search', home?.searchTerm || 'a');
    if (searched?.ok) {
      await waitForLoad(tabId, { fromUrl: url });
      ok('search', `Búsqueda de "${searched.term}".`);
    } else fail('search', 'No encontré el buscador. Probalo a mano si el sitio tiene uno.');
    check();

    // 3. Categoría
    step('listing', 'Entrando a una categoría…');
    if ((await currentUrl(tabId)) !== origin + '/') {
      await chrome.tabs.update(tabId, { url: origin + '/' });
      await waitForLoad(tabId, { settle: 2000 });
    }
    url = await currentUrl(tabId);
    const listing = await inPage(tabId, 'clickListing');
    if (listing?.ok) {
      await waitForLoad(tabId, { fromUrl: url });
      ok('listing', `Categoría: ${listing.label || listing.href}.`);
    } else fail('listing', 'No encontré una categoría en el menú. Sigo desde la home.');
    check();

    // 4. Producto (con clic, para que se dispare select_item)
    step('product', 'Abriendo un producto…');
    url = await currentUrl(tabId);
    let product = await inPage(tabId, 'clickProduct');
    if (!product?.ok && listing?.ok) {
      await chrome.tabs.update(tabId, { url: origin + '/' });
      await waitForLoad(tabId, { settle: 2000 });
      url = await currentUrl(tabId);
      product = await inPage(tabId, 'clickProduct');
    }
    if (!product?.ok) {
      fail('product', 'No encontré un producto para abrir. Abrí uno a mano y seguí desde ahí.');
      throw new Error('falta un producto para seguir');
    }
    await waitForLoad(tabId, { fromUrl: url });
    ok('product', `Producto: ${product.label || product.href}.`);
    check();

    // 5. Agregar al carrito
    step('add_to_cart', 'Agregando al carrito…');
    url = await currentUrl(tabId);
    const added = await inPage(tabId, 'addToCart');
    if (!added?.ok) {
      fail('add_to_cart', added?.reason || 'No encontré el botón para agregar al carrito. Agregalo a mano.');
      throw new Error('no se pudo agregar al carrito');
    }
    await waitForLoad(tabId, { fromUrl: url, settle: 4000 });
    ok('add_to_cart', `Clic en "${added.label}"${added.variants ? ` (con ${added.variants} variante/s elegida/s)` : ''}.`);
    check();

    // 6. Carrito
    step('cart', 'Abriendo el carrito…');
    url = await currentUrl(tabId);
    const cart = await inPage(tabId, 'openCart');
    if (cart?.ok) {
      await waitForLoad(tabId, { fromUrl: cart.navigates ? url : null, settle: 3500 });
      ok('cart', cart.note || 'Carrito abierto.');
    } else fail('cart', 'No encontré el carrito. Abrilo a mano.');
    check();

    // 7. Inicio del checkout
    step('checkout', 'Iniciando el checkout (sin comprar)…');
    url = await currentUrl(tabId);
    let started = await inPage(tabId, 'beginCheckout');
    if (!started?.ok) {
      // El carrito lateral puede tardar en abrir: se intenta una vez más.
      await sleep(2000);
      started = await inPage(tabId, 'beginCheckout');
    }
    if (started?.ok) {
      await waitForLoad(tabId, { fromUrl: url, settle: 5000 });
      ok('checkout', `Clic en "${started.label}". No se completó ningún dato.`);
    } else fail('checkout', 'No encontré el botón para iniciar la compra. Tocalo a mano, sin completar datos.');

    api.setJourney(tabId, { running: false, currentStep: '', message: 'Recorrido terminado. Revisá los pasos opcionales si querés sumar más eventos.' });
  } catch (error) {
    api.setJourney(tabId, { running: false, currentStep: '', message: `Recorrido detenido: ${error.message}. Podés seguir a mano: los eventos se siguen registrando.` });
  } finally {
    running.delete(tabId);
  }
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
  const sameOrigin = a => { try { return new URL(a.href, location.href).origin === location.origin; } catch { return false; } };
  const pathOf = a => { try { return new URL(a.href, location.href).pathname; } catch { return ''; } };
  const links = () => [...document.querySelectorAll('a[href]')].filter(a => sameOrigin(a) && !/^(#|javascript:|mailto:|tel:)/i.test(a.getAttribute('href') || ''));
  const clickLink = (a, label) => {
    a.removeAttribute('target');
    a.scrollIntoView({ block: 'center' });
    a.click();
    return { ok: true, href: a.href, label: (label || textOf(a)).slice(0, 80) };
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

  const productLinks = () => {
    const all = links().filter(a => !blockedPath.test(pathOf(a)) && visible(a));
    const byPattern = all.filter(a => productPattern.test(pathOf(a)));
    if (byPattern.length) return byPattern;
    return all.filter(a => a.closest('[class*="product" i], [class*="item-" i], [data-product-id], [data-product]') && pathOf(a).length > 1);
  };

  if (action === 'scan') {
    const first = productLinks()[0];
    const words = first ? textOf(first).split(/\s+/).filter(w => /^[\p{L}]{4,}$/u.test(w)) : [];
    return { platform: detectPlatform(), searchTerm: (words[0] || 'a').toLowerCase() };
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

  if (action === 'clickListing') {
    const all = links().filter(a => {
      const p = pathOf(a);
      return p.length > 1 && !blockedPath.test(p) && !productPattern.test(p);
    });
    const known = /\/(categorias?|category|categories|collections|coleccion|catalogo|catalog|shop|tienda|productos)(\/|$)/i;
    const inNav = all.filter(a => a.closest('header, nav, [class*="menu" i], [class*="nav" i]'));
    const pick = all.find(a => known.test(pathOf(a)) && visible(a)) || inNav.find(visible) || all.find(a => known.test(pathOf(a))) || inNav[0];
    if (!pick) return { ok: false };
    return clickLink(pick);
  }

  if (action === 'clickProduct') {
    const candidates = productLinks();
    if (!candidates.length) return { ok: false };
    return clickLink(candidates[0]);
  }

  if (action === 'addToCart') {
    // Elegir variantes si hay selectores sin valor.
    let variants = 0;
    for (const sel of document.querySelectorAll('form select, [class*="variant" i] select, select[name*="variation" i], select[name*="option" i]')) {
      if (!visible(sel) && !sel.closest('form')) continue;
      const usable = [...sel.options].filter(o => o.value && !o.disabled && !/agotad|sin stock|sold out/i.test(o.text));
      if (!sel.value && usable.length) { sel.value = usable[0].value; sel.dispatchEvent(new Event('change', { bubbles: true })); variants++; }
    }
    const groups = new Set([...document.querySelectorAll('input[type="radio"]')].map(r => r.name).filter(Boolean));
    for (const name of groups) {
      const radios = [...document.querySelectorAll(`input[type="radio"][name="${CSS.escape(name)}"]`)];
      if (radios.some(r => r.checked)) continue;
      const free = radios.find(r => !r.disabled);
      if (free) { (free.labels?.[0] || free).click(); variants++; }
    }
    const selectors = [
      '.js-addtocart:not(.js-addtocart-placeholder):not([disabled])', 'input.js-addtocart', 'button[name="add"]',
      'form[action*="/cart/add"] [type="submit"]', '.single_add_to_cart_button', '#product-addtocart-button',
      '[data-testid*="add-to-cart" i]', '[id*="add-to-cart" i]', '[id*="addtocart" i]', '[class*="add-to-cart" i]',
      '[class*="addtocart" i]', '[class*="AddToCart"]', '.buy-button', '[class*="buy-button" i]'
    ];
    const clickable = el => el.closest('button, a, input[type="submit"], input[type="button"], [role="button"]') || el;
    let button = null;
    for (const sel of selectors) {
      button = [...document.querySelectorAll(sel)].map(clickable).find(el => visible(el) && !el.disabled);
      if (button) break;
    }
    if (!button) {
      const re = /(agregar|añadir|sumar)\s*(al|a la|a mi)?\s*(carrito|bolsa|compra)|^comprar( ahora)?$|add to (cart|bag)|^buy now$/i;
      button = [...document.querySelectorAll('button, input[type="submit"], input[type="button"], a, [role="button"]')]
        .find(el => visible(el) && !el.disabled && re.test(textOf(el)));
    }
    if (!button) return { ok: false };
    if (/agotad|sin stock|sold out/i.test(textOf(button))) return { ok: false, reason: 'El producto está sin stock. Elegí otro producto y agregalo a mano.' };
    button.scrollIntoView({ block: 'center' });
    button.click();
    return { ok: true, label: textOf(button).slice(0, 60) || 'Agregar al carrito', variants };
  }

  if (action === 'openCart') {
    const cartLink = links().find(a => /\/(cart|carrito|bolsa)(\/|$)|\/checkout\/?#\/cart/i.test(pathOf(a) + new URL(a.href).hash) && visible(a));
    if (cartLink) { const r = clickLink(cartLink, 'Carrito'); return { ...r, navigates: true, note: 'Página del carrito abierta.' }; }
    const drawerOpen = [...document.querySelectorAll('[class*="cart" i], [class*="carrito" i], [id*="cart" i]')]
      .some(el => visible(el) && el.getBoundingClientRect().width > 220 && /total|subtotal|iniciar compra|finalizar/i.test(el.innerText || ''));
    if (drawerOpen) return { ok: true, navigates: false, note: 'El carrito lateral quedó abierto después de agregar.' };
    const toggle = [...document.querySelectorAll('[class*="cart" i] a, [class*="cart" i] button, [aria-label*="carrito" i], [aria-label*="cart" i], .js-toggle-cart, [data-toggle*="cart" i]')]
      .find(el => visible(el));
    if (toggle) { toggle.click(); return { ok: true, navigates: false, note: 'Carrito abierto desde el ícono.' }; }
    return { ok: false };
  }

  if (action === 'beginCheckout') {
    const re = /iniciar (la )?compra|finalizar (la )?compra|ir a pagar|ir al checkout|continuar (con la )?compra|finalizar pedido|^checkout$|proceed to checkout|^pagar$|iniciar pago|comprar ahora/i;
    const el = [...document.querySelectorAll('a, button, input[type="submit"], [role="button"]')]
      .find(e => visible(e) && !e.disabled && re.test(textOf(e)));
    const link = el || links().find(a => /\/checkout(\/|$)/i.test(pathOf(a)) && visible(a));
    if (!link) return { ok: false };
    if (link.tagName === 'A') link.removeAttribute('target');
    link.scrollIntoView({ block: 'center' });
    link.click();
    return { ok: true, label: textOf(link).slice(0, 60) || 'Checkout' };
  }
  return null;
}
