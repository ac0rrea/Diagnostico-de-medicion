// Tienda ficticia para probar la extensión sin tocar tiendas reales.
// Simula GTM + GA4: empuja eventos al dataLayer y los envía a /g/collect.
import http from 'node:http';

const tagScript = `
<script>
window.dataLayer = window.dataLayer || [];
function send(name, ecommerce){
  dataLayer.push({ ecommerce: null });
  dataLayer.push({ event: name, ecommerce });
  const items = (ecommerce && ecommerce.items || []).map((it, i) => 'pr' + (i + 1) + '=' + encodeURIComponent('id' + it.item_id + '~nm' + it.item_name + '~pr' + it.price + '~qt1')).join('&');
  const line = 'en=' + name + (ecommerce && ecommerce.value != null ? '&epn.value=' + ecommerce.value : '') + (items ? '&' + items : '');
  const cu = ecommerce && ecommerce.currency ? '&cu=' + ecommerce.currency : '';
  navigator.sendBeacon('/g/collect?v=2&tid=G-DEMO123&dl=' + encodeURIComponent(location.href) + cu, line);
}
</script>
<script async src="/gtm.js?id=GTM-DEMO01"></script>`;

const item = { item_id: 'SKU-1', item_name: 'Remera demo', price: 1000, currency: 'ARS' };

const itemJs = JSON.stringify(item).replace(/"/g, "'");
const grid = '<div class="product-item"><a href="/productos/remera-demo/" onclick="send(\'select_item\',{items:[' + itemJs + ']})">Remera demo</a> <span>$1.000</span> <button class="js-quickshop">COMPRAR</button></div>' +
    '<div class="product-item"><a href="/productos/buzo-demo/">Buzo demo</a> <span>$2.000</span> <button class="js-quickshop">COMPRAR</button></div>';

const page = (title, body, extra = '') => `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${title}</title>${tagScript}</head>
<body><header><nav class="menu"><a href="/">Inicio</a> <a href="/creditos-personales">Crédito personal</a> <a href="/novedades-marca/">Lookbook</a> <a href="/nuestra-historia/">Historia</a> <a href="/remeras/">Remeras</a> <a href="/contacto/">Contacto</a> <a href="/carrito/">Carrito</a></nav>
<form action="/search/"><input type="search" name="q" placeholder="Buscar"></form></header>
<main>${body}</main>
<script>send('page_view'); ${extra}</script></body></html>`;

let cartCount = 0;
const routes = {
  '/': () => page('Home', '<div class="hero-slider"><a href="/remeras/" onclick="send(\'select_promotion\',{items:[{promotion_name:\'Verano\'}]})"><img alt="Promo verano" width="300" height="100"></a></div><h1>Tienda demo</h1><div class="product-item"><a href="/productos/remera-demo/">Remera demo</a></div>'),
  '/search/': () => page('Búsqueda', '<div class="product-item"><a href="/productos/remera-demo/">Remera demo</a></div>', "send('view_search_results')"),
  '/creditos-personales': () => page('Crédito personal', '<h1>Pedí tu crédito</h1><p>Contenido sin productos.</p>'),
  '/nuestra-historia/': () => page('Historia', '<h1>Nuestra historia</h1>'),
  '/novedades-marca/': () => page('Lookbook', '<h1>Lookbook</h1><p>Fotos de la temporada.</p>'),
  '/remeras/': () => page('Remeras', grid,
    "send('view_item_list',{items:[" + JSON.stringify(item).replace(/"/g, "'") + "]})"),
  '/productos/remera-demo/': () => page('Remera demo', `<h1>Remera demo</h1><form id="product-form"><select name="variation"><option value="">Talle</option><option value="m">M</option></select>
    <input type="submit" class="js-addtocart" value="Agregar al carrito"></form>
    <section class="related"><div class="product-item"><a href="/productos/buzo-demo/">Buzo demo</a> $2.000 <input type="submit" class="js-addtocart" value="Agregar al carrito"></div></section>
    <div id="cart-drawer" class="cart-drawer" style="display:none;width:300px;height:200px">Subtotal $1000 <a href="/checkout/start/">Iniciar compra</a></div>
    <script>document.querySelector('#product-form').addEventListener('submit', e => { e.preventDefault();
      if (!document.querySelector('select').value) { alert('Elegí un talle'); return; }
      fetch('/cart/add', { method: 'POST', body: 'id=1' });
      send('add_to_cart', {currency:'ARS', items:[${JSON.stringify(item).replace(/"/g, "'")}]});
      document.getElementById('cart-drawer').style.display='block'; });</script>`,
    "send('view_item',{currency:'ARS',value:1000,items:[" + JSON.stringify(item).replace(/"/g, "'") + "]})"),
  '/checkout/start/': () => page('Checkout', '<h1>Checkout</h1><p>Completá tus datos</p>', "send('begin_checkout',{currency:'ARS',value:1000,items:[" + JSON.stringify(item).replace(/"/g, "'") + "]})"),
  '/contacto/': () => page('Contacto', '<p>Contacto</p>'),
  '/carrito/': () => cartCount === 0 ? page('Carrito', '<p>Tu carrito está vacío.</p>') : page('Carrito', '<div class="cart-item">Remera demo <button class="cart-remove" onclick="send(\'remove_from_cart\',{currency:\'ARS\',value:1000,items:[' + itemJs + ']}); this.parentElement.remove()">Eliminar</button></div><p>Subtotal $1000</p><a href="/checkout/start/">Iniciar compra</a>')
};

const gtmJs = `(function(){var data = {"resource": ${JSON.stringify({
  version: '7',
  macros: [{ function: '__e' }],
  tags: [
    { function: '__googtag', vtp_tagId: 'G-DEMO123' },
    { function: '__gaawe', vtp_eventName: 'view_item' },
    { function: '__gaawe', vtp_eventName: 'add_to_cart' },
    { function: '__gaawe', vtp_eventName: 'purchase' },
    { function: '__gaawe', vtp_eventName: ['macro', 0] }
  ],
  predicates: [{ function: '_re', arg0: ['macro', 0], arg1: 'begin_checkout|view_cart|view_item_list|select_item' }],
  rules: [[['if', 0], ['add', 4]]]
})}, "runtime": []};})();`;

export function startDemoStore(port = 0) {
  const hits = [];
  // Como algunas tiendas reales, el carrito se vacía al entrar al checkout.
  const server = http.createServer((req, res) => {
    if (new URL(req.url, 'http://x').pathname === '/checkout/start/') cartCount = 0;
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/g/collect') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => { hits.push({ url: req.url, body }); res.writeHead(204).end(); });
      return;
    }
    if (url.pathname === '/cart/add') { cartCount++; res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'); return; }
    if (url.pathname === '/gtm.js') { res.writeHead(200, { 'content-type': 'application/javascript' }).end(gtmJs); return; }
    const route = routes[url.pathname];
    if (!route) { res.writeHead(404).end('404'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(route());
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve({ server, hits, port: server.address().port })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startDemoStore(Number(process.argv[2] || 8787)).then(({ port }) => console.log(`Tienda demo en http://127.0.0.1:${port}/`));
}
