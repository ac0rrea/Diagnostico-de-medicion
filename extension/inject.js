// Corre en el contexto de la página (world MAIN). Escucha window.dataLayer
// sin modificar lo que envía el sitio y avisa al puente de la extensión.
(() => {
  if (window.__weareEventsHooked) return;
  window.__weareEventsHooked = true;

  const send = (type, data) => {
    try { window.postMessage({ __weareEvents: true, type, data }, '*'); } catch (e) { /* sin acción */ }
  };

  const safe = (value, depth = 0) => {
    if (value === null || typeof value !== 'object') return typeof value === 'function' ? undefined : value;
    if (depth > 5 || value instanceof Node || value === window) return undefined;
    if (Array.isArray(value)) return value.slice(0, 60).map(v => safe(v, depth + 1));
    const out = {};
    for (const key of Object.keys(value).slice(0, 80)) {
      if (key === 'eventCallback' || key === 'eventTimeout') continue;
      out[key] = safe(value[key], depth + 1);
    }
    return out;
  };

  const report = entry => {
    if (!entry || typeof entry !== 'object') return;
    // gtag() empuja un objeto arguments: se pasa a array plano.
    const plain = Object.prototype.toString.call(entry) === '[object Arguments]' ? Array.from(entry) : entry;
    send('dl', { entry: safe(plain), url: location.href, ts: Date.now() });
  };

  const hookArray = arr => {
    if (!Array.isArray(arr) || arr.__weareHooked) return arr;
    Object.defineProperty(arr, '__weareHooked', { value: true });
    arr.forEach(report);
    let inner = arr.push;
    const wrapped = function (...args) {
      args.forEach(report);
      return inner.apply(this, args);
    };
    // GTM reemplaza dataLayer.push: se guarda su función y se sigue escuchando.
    Object.defineProperty(arr, 'push', {
      configurable: true,
      get: () => wrapped,
      set: fn => { inner = fn; }
    });
    return arr;
  };

  let current = hookArray(window.dataLayer);
  try {
    Object.defineProperty(window, 'dataLayer', {
      configurable: true,
      get: () => current,
      set: value => { current = hookArray(value); }
    });
  } catch (e) {
    // Si el sitio ya bloqueó la propiedad, se revisa cada tanto.
    const timer = setInterval(() => hookArray(window.dataLayer), 500);
    setTimeout(() => clearInterval(timer), 20000);
  }

  const ids = () => {
    const keys = Object.keys(window.google_tag_manager || {});
    send('ids', {
      gtm: keys.filter(k => /^GTM-[A-Z0-9]+$/.test(k)),
      ga: keys.filter(k => /^G-[A-Z0-9]+$/.test(k)),
      url: location.href
    });
  };
  [1500, 5000].forEach(ms => setTimeout(ids, ms));
  window.addEventListener('load', () => setTimeout(ids, 200));
})();
