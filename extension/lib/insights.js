import { analyzeForms, isLogin } from './forms.js';
import { gtmEntries } from './suite.js';
// Traduce el diagnóstico técnico a conclusiones simples para el equipo y la marca:
// veredicto, recorrido por fases, hallazgos con su impacto y próximos pasos.

export const PLAIN = {
  view_item: 'ver un producto', add_to_cart: 'agregar al carrito', begin_checkout: 'iniciar la compra',
  purchase: 'comprar', view_item_list: 'ver un listado de productos', select_item: 'tocar un producto del listado',
  view_cart: 'ver el carrito', remove_from_cart: 'quitar del carrito', add_shipping_info: 'elegir el envío',
  add_payment_info: 'elegir el medio de pago', search: 'buscar', sign_up: 'crear una cuenta', login: 'iniciar sesión',
  add_to_wishlist: 'agregar a favoritos', view_promotion: 'ver un banner de promoción', select_promotion: 'tocar un banner de promoción',
  generate_lead: 'enviar el formulario', form_start: 'empezar a completar el formulario', contact: 'tocar WhatsApp o el teléfono',
  form_submit: 'enviar el formulario (medición automática de GA4)'
};

const PLAIN_LEADS = { view_item_list: 'ver los planes', select_item: 'tocar "Contratar"', view_item: 'ver el detalle de un plan' };
const WHY_LEADS = {
  view_item_list: 'Permite saber qué planes o servicios generan interés.',
  select_item: 'Muestra qué plan elige la gente para contratar y cuántos llegan a intentarlo.'
};

// Por qué importa cada evento, dicho para alguien que no es técnico.
const WHY = {
  view_item: 'Sin este dato no se sabe qué productos se miran ni cuántos de los que miran terminan comprando.',
  add_to_cart: 'Es la señal más fuerte de intención antes de la compra. Sin ella no se puede medir el abandono de carrito ni optimizar campañas hacia ese paso.',
  begin_checkout: 'Sin este dato no se ve cuánta gente empieza a comprar y se va en el checkout, que es donde más ventas se pierden.',
  purchase: 'Es la venta. Sin ella GA4 y las campañas no pueden calcular ingresos, conversión ni retorno de la inversión.',
  view_item_list: 'Permite saber qué categorías y listados generan interés.',
  select_item: 'Muestra qué productos de cada listado atraen el clic.',
  view_cart: 'Ayuda a entender cuántos revisan el carrito antes de decidir.',
  remove_from_cart: 'Muestra qué productos se descartan a último momento.',
  add_shipping_info: 'Permite detectar si el costo o las opciones de envío frenan la compra.',
  add_payment_info: 'Permite detectar si los medios de pago frenan la compra.',
  search: 'Muestra qué busca la gente y si lo encuentra.',
  view_promotion: 'Permite medir si los banners de la home generan interés.',
  select_promotion: 'Permite medir qué banners generan clics y ventas.',
  generate_lead: 'Es la conversión del sitio. Sin ella no se puede saber cuántas solicitudes trae cada campaña.',
  form_start: 'Permite medir cuánta gente empieza el formulario y lo abandona.',
  contact: 'Muestra cuántos prefieren consultar por WhatsApp o teléfono en vez de completar el formulario.'
};

const PHASES = {
  ecommerce: [
    { title: 'Descubrir', events: ['view_promotion', 'select_promotion', 'search', 'view_item_list', 'select_item'], text: 'Banners, búsqueda y listados.' },
    { title: 'Producto', events: ['view_item'], text: 'La ficha de cada producto.' },
    { title: 'Carrito', events: ['add_to_cart', 'view_cart', 'remove_from_cart'], text: 'Agregar, revisar y quitar.' },
    { title: 'Checkout', events: ['begin_checkout', 'add_shipping_info', 'add_payment_info'], text: 'Inicio de la compra, envío y pago.' },
    { title: 'Compra', events: ['purchase'], text: 'La venta confirmada.' }
  ],
  leads: [
    { title: 'Planes', events: ['view_item_list'], text: 'Dónde se muestran los planes o servicios.' },
    { title: 'Contacto', events: ['contact'], text: 'WhatsApp y teléfono.' },
    { title: 'Contratar', events: ['select_item'], text: 'El clic en "Contratar" o "Lo quiero".' },
    { title: 'Formulario', events: ['form_start'], text: 'Empezar a completar los datos.' },
    { title: 'Conversión', events: ['generate_lead', 'form_submit'], text: 'El envío del formulario.' }
  ]
};

const RANK = { 'Con errores': 0, 'No detectado': 1, 'Parcial': 2, 'No verificable': 3, 'Correcto': 4, 'No aplica': 5, 'Pendiente': 6 };
export const LIGHT = { 'Correcto': 'ok', 'Parcial': 'warn', 'Con errores': 'bad', 'No detectado': 'bad', 'No verificable': 'idle', 'No aplica': 'idle', 'Pendiente': 'idle' };

let currentProfile = 'ecommerce';
const plain = r => (currentProfile === 'leads' && PLAIN_LEADS[r.name]) || PLAIN[r.name] || r.label || r.name;
const why = name => (currentProfile === 'leads' && WHY_LEADS[name]) || WHY[name] || '';
const list = arr => arr.length <= 1 ? arr.join('') : `${arr.slice(0, -1).join(', ')} y ${arr[arr.length - 1]}`;

function phaseSummary(allRows) {
  // Las sugerencias opcionales no cambian el estado de una fase, salvo que sea lo único que hay.
  const rows = allRows.some(r => r.tier !== 'sugerencia') ? allRows.filter(r => r.tier !== 'sugerencia') : allRows;
  const worst = [...rows].sort((a, b) => RANK[a.state] - RANK[b.state])[0];
  const ok = rows.filter(r => r.state === 'Correcto').length;
  const tested = rows.filter(r => r.state !== 'No verificable' && r.state !== 'Pendiente').length;
  let status, detail;
  if (!tested) { status = 'Sin probar'; detail = (rows[0]?.notes || []).find(n => !/configurado en GTM/i.test(n)) || 'El recorrido no llegó a este paso.'; }
  else if (worst.state === 'Con errores') { status = 'Con errores'; detail = `Hay un problema al ${plain(worst)}.`; }
  else if (worst.state === 'No detectado') { status = 'No se mide'; detail = `No se registra la acción de ${plain(worst)}.`; }
  else if (worst.state === 'Parcial') { status = 'Incompleto'; detail = `Se mide, pero le faltan datos a ${plain(worst)}.`; }
  else { status = 'Se mide bien'; detail = rows.length === 1 ? 'El evento llega correcto.' : `${ok} de ${rows.length} eventos correctos.`; }
  const untested = rows.filter(r => r.state === 'No verificable');
  if (tested && untested.length) detail += ` Sin probar: ${list(untested.map(plain))}.`;
  let light = !tested ? 'idle' : LIGHT[worst.state] === 'idle' ? 'ok' : LIGHT[worst.state];
  // Si lo único que falta es una buena práctica, la fase no se pinta como alerta.
  if (light === 'bad' && worst.tier === 'buena_practica') light = 'warn';
  return { status, detail, light };
}

export function buildInsights(session, result) {
  const profile = session.profile || 'ecommerce';
  currentProfile = profile;
  // Las sugerencias opcionales (favoritos, cuentas, promociones) no entran en el veredicto.
  const rows = result.rows.filter(r => r.tier !== 'sugerencia');
  const by = Object.fromEntries(rows.map(r => [r.name, r]));
  const critical = rows.filter(r => r.tier === 'critico');
  const site = session.origin.replace(/^https?:\/\/(www\.)?/, '');
  const findings = [];
  const steps = [];

  // 1. Conversiones que se cuentan sin que nadie envíe el formulario.
  for (const r of rows.filter(r => r.conversion && r.state === 'Con errores' && /sin que se enviara/.test(r.notes.join(' ')))) {
    findings.push({ light: 'bad', tag: 'Prioridad alta', title: 'Las conversiones están infladas',
      text: `${r.notes[0]} Cada visita a esa página se cuenta como una solicitud, aunque nadie complete el formulario. Los reportes y las campañas que optimizan hacia esa conversión trabajan con datos falsos.`,
      who: 'Paid Media y analítica' });
    steps.push('Cambiar el disparador de la conversión en GTM para que se active solo al enviar el formulario con éxito.');
  }

  // 2. Eventos críticos que no se miden o fallan. Las conversiones que GTM cuenta al cargar la página van en su propio hallazgo.
  const realName = r => r.measuredAs || (r.notes.join(' ').match(/Se mide como ([\w-]+)/) || [])[1] || r.name;
  const onLoad = r => /al cargar la página|vista de página|sin que se enviara/.test(r.notes.join(' '));
  const thanksPage = r => r.conversion && /página de gracias/.test(r.notes.join(' '));
  const badCritical = critical.filter(r => ['No detectado', 'Con errores'].includes(r.state) && !(r.conversion && onLoad(r)) && !thanksPage(r));
  for (const r of badCritical) {
    const notFired = r.state === 'No detectado';
    findings.push({ light: 'bad', tag: 'Prioridad alta', title: notFired ? `No se mide la acción de ${plain(r)}` : `El evento de ${plain(r)} llega con errores`,
      text: `${why(r.name)}${notFired && r.inGtm ? ' En Tag Manager está configurado, pero no se dispara.' : ''}${!notFired ? ` Detalle: ${r.notes.join(' ')}` : ''}`,
      who: 'Analítica y desarrollo' });
    steps.push(notFired ? (r.inGtm ? `Revisar el disparador de ${realName(r)} en GTM: está configurado pero no se activa.` : `Implementar el evento ${r.name} (${plain(r)}).`) : `Corregir ${realName(r)} (${plain(r)}): ver el detalle en el anexo.`);
  }

  // 2b. La conversión se activa en la página de gracias, pero el envío de prueba no la registró.
  for (const r of critical.filter(r => thanksPage(r) && ['Parcial', 'No detectado'].includes(r.state) && /envío de prueba (no llegó|el sitio no llegó)/.test(r.notes.join(' ')))) {
    const n = (r.notes[0].match(/registró ([\d.]+)/) || [])[1];
    findings.push({ light: 'warn', tag: 'A revisar', title: 'El envío de prueba no registró la conversión',
      text: `${realName(r)} se activa al cargar la página de gracias${n ? `, y GA4 la registra (${n} en 28 días)` : ''}. En el envío de prueba no apareció: puede que el formulario probado termine en otra página, o en otro sitio con su propia medición.`,
      who: 'Analítica' });
    steps.push(`Confirmar que cada formulario termina en una página de gracias que active ${realName(r)} (o el evento de su propia propiedad).`);
  }

  // 3. Eventos que llegan sin valor, moneda o productos.
  const partial = rows.filter(r => r.state === 'Parcial' && /Llega a GA4 sin/.test(r.notes.join(' ')));
  if (partial.length) {
    const missing = [...new Set(partial.flatMap(r => (r.notes.join(' ').match(/sin: ([^.]+)\./) || [, ''])[1].split(', ')).filter(Boolean))];
    const money = missing.some(m => m === 'value' || m === 'currency');
    findings.push({ light: partial.some(r => r.tier === 'critico') ? 'bad' : 'warn', tag: partial.some(r => r.tier === 'critico') ? 'Prioridad alta' : 'Mejora',
      title: money ? 'Hay eventos que llegan sin el valor en pesos' : 'Hay eventos que llegan incompletos',
      text: `Los eventos de ${list(partial.map(plain))} llegan a GA4 sin ${list(missing.map(m => ({ value: 'el valor', currency: 'la moneda', items: 'los productos', transaction_id: 'el número de pedido', search_term: 'lo que se buscó' }[m] || m)))}. ${money ? 'Sin el valor, GA4 y las campañas no pueden calcular cuánto dinero mueve cada paso.' : 'Los reportes quedan con huecos.'}`,
      who: 'Analítica y desarrollo' });
    steps.push(`Completar los datos que faltan (${list(missing)}) en ${list(partial.map(r => r.name))}.`);
  }

  // 4. Eventos que están en el sitio pero no llegan a GA4.
  const stuck = rows.filter(r => r.state === 'Parcial' && r.inDataLayer && !r.sentCount);
  if (stuck.length) {
    findings.push({ light: 'warn', tag: 'A revisar', title: 'El sitio avisa, pero GA4 no recibe',
      text: `El sitio avisa cuando alguien hace estas acciones: ${list(stuck.map(plain))}, pero esa información no llega a Google Analytics. Suele ser una etiqueta faltante en Tag Manager o el banner de cookies bloqueando la medición.`, who: 'Analítica' });
    steps.push(`Crear o revisar en GTM la etiqueta GA4 para ${list(stuck.map(r => r.name))}.`);
  }

  // 5. Duplicados.
  const dups = rows.filter(r => /posible duplicado/.test(r.notes.join(' ')));
  if (dups.length) {
    findings.push({ light: 'warn', tag: 'A revisar', title: 'Algunos eventos se cuentan dos veces',
      text: `${list(dups.map(r => r.name))} se envió más de una vez en la misma página. Si es un duplicado real, los números de GA4 quedan inflados (por ejemplo, más productos vistos de los reales).`, who: 'Analítica' });
    steps.push(`Revisar si ${list(dups.map(r => r.name))} se envía desde dos lugares (la plataforma y GTM).`);
  }

  // 6. Varias propiedades o dominios.
  const ga = session.gaIds.filter(id => /^G-/.test(id));
  const hostOf = u => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };
  const byHost = {};
  for (const h of session.hits) { const host = hostOf(h.page); if (host && /^G-/.test(h.measurementId || '')) (byHost[host] ||= new Set()).add(h.measurementId); }
  const hosts = Object.keys(byHost);
  const mainHost0 = hostOf(session.origin);
  const mainSet = byHost[mainHost0] || new Set();
  // Subdominios o sitios con propiedad propia: la que no comparten con el sitio principal.
  const subs = hosts.filter(h => h !== mainHost0).map(h => {
    const own = [...byHost[h]].filter(id => !mainSet.has(id));
    const shared = [...byHost[h]].filter(id => mainSet.has(id));
    return { h, own, shared };
  }).filter(x => x.own.length === 1 && mainSet.size);
  const subMixedHosts = new Set();
  if (ga.length > 1 && subs.length) {
    for (const x of subs) {
      const formsHere = (session.forms || []).filter(f => hostOf(f.url) === x.h && !isLogin(f));
      const from = formsHere.length ? ` Al formulario se llega desde ${mainHost0} y sigue en ${x.h}, así que la visita pasa de una propiedad a la otra.` : '';
      if (x.shared.length) {
        subMixedHosts.add(x.h);
        findings.push({ light: 'warn', tag: 'A revisar', title: `${x.h} se mide en su propiedad y también en la del sitio principal`,
          text: `${x.h} tiene su propia propiedad de GA4 (${x.own[0]}), pero también envía datos a la de ${mainHost0} (${list(x.shared)}).${from} En cada propiedad el recorrido queda cortado o mezclado: la visita aparece como dos personas distintas y la solicitud no se le atribuye a la campaña que la trajo.`,
          who: 'Analítica, desarrollo y Paid Media' });
        steps.push(`Medir ${x.h} solo en su propiedad (${x.own[0]}): sacar de ese sitio la etiqueta de ${list(x.shared)}${formsHere.length ? ', y que el formulario arranque y termine ahí, con sus pasos y su conversión en esa propiedad' : ''}.`);
      } else {
        findings.push({ light: 'warn', tag: 'A revisar', title: `${x.h} mide en su propia propiedad de GA4`,
          text: `${x.h} envía a ${x.own[0]} y ${mainHost0} a ${list([...mainSet])}.${from} Si es una decisión de la marca, está bien, pero cada formulario tiene que medirse completo en una sola propiedad, desde que se abre hasta que se envía.`, who: 'Analítica y Paid Media' });
        steps.push(`Confirmar con la marca que ${x.h} se mide en ${x.own[0]}, y medir ahí sus formularios de punta a punta, sin mezclar.`);
      }
    }
  } else if (ga.length > 1) {
    findings.push({ light: 'warn', tag: 'A revisar', title: hosts.length > 1 ? 'El recorrido se mide en propiedades separadas' : 'Los datos van a más de una propiedad de GA4',
      text: `GA4 recibe datos en ${ga.length} propiedades (${ga.join(', ')})${hosts.length > 1 ? ` desde ${list(hosts)}` : ''}. ${hosts.length > 1 ? 'Si es el mismo recorrido de compra, la visita se corta al pasar de un sitio a otro y la conversión no se atribuye a la campaña que la trajo.' : 'Cada visita puede quedar contada dos veces o repartida.'}`, who: 'Analítica y Paid Media' });
    steps.push(hosts.length > 1 ? 'Definir con la marca una propiedad por recorrido: una sola para todo, con medición entre dominios, o una por sitio sin mezclar.' : 'Confirmar que todas las propiedades que reciben datos son necesarias.');
  }

  // 7. Universal Analytics.
  if ((session.uaIds || []).length) {
    findings.push({ light: 'warn', tag: 'Limpieza', title: 'Sigue cargando Universal Analytics',
      text: `El sitio carga ${session.uaIds.join(', ')}, la versión anterior de Analytics, que Google dejó de procesar en 2023. Ya no mide nada y suma código que hace la página más lenta.`, who: 'Desarrollo' });
    steps.push(`Quitar la etiqueta de Universal Analytics (${session.uaIds.join(', ')}).`);
  }

  // 8. Recomendados que faltan.
  // Los que ya están en GTM pero no se activaron se revisan; los que no están, se suman.
  const missingRec = rows.filter(r => r.tier === 'recomendado' && r.state === 'No detectado' && !r.inGtm);
  const idleRec = rows.filter(r => ['recomendado', 'buena_practica'].includes(r.tier) && r.inGtm && (r.state === 'No detectado' || (r.state === 'Parcial' && /no se disparó en el recorrido/.test(r.notes.join(' ')))));
  if (missingRec.length) {
    findings.push({ light: 'warn', tag: 'Mejora', title: missingRec.length === 1 ? 'Falta un evento recomendado' : `Faltan ${missingRec.length} eventos recomendados`,
      text: `No se registran estas acciones: ${list(missingRec.map(plain))}. ${missingRec.map(r => why(r.name)).filter(Boolean)[0] || ''}`, who: 'Analítica' });
    steps.push(`Sumar ${list(missingRec.map(r => r.name))}.`);
  }
  if (idleRec.length) {
    const ctaLabel = ((session.steps?.cta?.note || '').match(/"([^"]+)"/) || [])[1];
    const touched = r => r.step === 'cta' && ctaLabel ? ` (se tocó "${ctaLabel}")` : '';
    findings.push({ light: 'warn', tag: 'A revisar', title: idleRec.length === 1 ? 'Un evento configurado no se activó' : `${idleRec.length} eventos configurados no se activaron`,
      text: `${list(idleRec.map(r => `${r.name}${touched(r)}`))} ${idleRec.length === 1 ? 'está' : 'están'} en Tag Manager, pero en el recorrido no ${idleRec.length === 1 ? 'se activó' : 'se activaron'}${idleRec.some(r => r.history > 0) ? (idleRec.length === 1 ? ', aunque GA4 lo registra en otras visitas' : ', aunque GA4 los registra en otras visitas') : ''}. Puede que el activador cubra solo algunos botones o páginas: en el anexo está la condición de cada uno.`, who: 'Analítica' });
    steps.push(`Revisar en GTM el activador de ${list(idleRec.map(r => r.name))} para que cubra todos los botones que hacen esa acción.`);
  }

  // 8a. Formularios: en qué paso se mide y en cuál no.
  const mainHost = (() => { try { return new URL(session.origin).host.replace(/^www\./, ''); } catch { return ''; } })();
  const mainIds = [...new Set(session.hits.filter(h => { try { return new URL(h.page).host.replace(/^www\./, '') === mainHost; } catch { return false; } }).map(h => h.measurementId))];
  const forms = (session.forms || []).length ? analyzeForms({ forms: session.forms, hits: session.hits, history: session.suite?.ga4?.history || null, mainIds }) : [];
  const blind = forms.filter(f => f.multi && f.issues.some(i => /en qué paso abandona/.test(i.text)));
  if (blind.length) {
    const stepsTotal = blind.reduce((a, f) => a + f.rows.length, 0);
    findings.push({ light: 'bad', tag: 'Prioridad alta', title: 'No se sabe en qué paso del formulario se va la gente',
      text: `${blind.length === 1 ? 'El formulario' : `Los ${blind.length} formularios`} de ${list(blind.map(f => `"${f.title}"`))} ${blind.length === 1 ? 'tiene' : 'suman'} ${stepsTotal} pasos, y GA4 solo ve cuando se abre${blind.length === 1 ? '' : 'n'}. No hay forma de saber cuánta gente llega a cada paso ni dónde abandona, que es justo donde se pierden las ventas.`,
      who: 'Analítica, desarrollo y Paid Media' });
    steps.push(`Medir cada paso de ${blind.length === 1 ? 'el formulario' : 'los formularios'} con un evento form_step (especificación en el anexo) y armar el embudo en GA4.`);
  }
  const mixedForms = forms.filter(f => f.issues.some(i => /repartido entre dos propiedades/.test(i.text)));
  const mixedLeft = mixedForms.filter(f => !subMixedHosts.has(hostOf(f.url)));
  if (mixedLeft.length) steps.push(`Medir ${list(mixedLeft.map(f => `"${f.title}"`))} en una sola propiedad de GA4, de punta a punta.`);
  const earlyConv = forms.flatMap(f => f.issues.filter(i => /antes de enviar: cuenta como conversión/.test(i.text)).map(i => ({ f, e: i.text.split(' ')[0] })));
  if (earlyConv.length) {
    findings.push({ light: 'bad', tag: 'Prioridad alta', title: 'Hay conversiones que se cuentan antes del envío',
      text: `${list(earlyConv.map(x => `${x.e} en "${x.f.title}"`))} se dispara en un paso intermedio del formulario, antes de que la persona lo envíe. Se cuentan como conversiones solicitudes que nunca se terminaron.`, who: 'Analítica y desarrollo' });
    steps.push(`Mover ${list([...new Set(earlyConv.map(x => x.e))])} al momento en que el servidor confirma el envío.`);
  }

  // 8c. WhatsApp y teléfono.
  const contactRow = by.contact;
  const contactsOk = (session.contacts || []).filter(c => !c.broken);
  if (contactRow && contactsOk.length && contactRow.state === 'No detectado') {
    const places = [...new Set(contactsOk.map(c => c.place))];
    findings.push({ light: 'warn', tag: 'A revisar', title: 'Los clics a WhatsApp no se miden',
      text: `El sitio tiene botones de ${list([...new Set(contactsOk.map(c => c.kind))])} (${list(places)}). Los tocamos y GA4 no recibió ningún evento: no se puede saber cuántas consultas llegan por ahí ni atribuirlas a las campañas.`,
      who: 'Paid Media y analítica' });
    steps.push('Medir los clics a WhatsApp y teléfono con un evento (por ejemplo, contact o click_whatsapp) en GTM.');
  }
  const broken = (session.contacts || []).filter(c => c.broken);
  if (broken.length) {
    const where = [...new Set(broken.map(c => c.place))];
    findings.push({ light: 'warn', tag: 'A revisar', title: 'Hay teléfonos que llevan a una página de error',
      text: `En ${list(where)} los números ${list([...new Set(broken.map(c => c.text || c.href))].slice(0, 3))} son links sin "tel:", así que al tocarlos abren una página que no existe en lugar de llamar.`,
      who: 'Desarrollo' });
    steps.push(`Corregir los links de teléfono (${list([...new Set(broken.map(c => c.href))].slice(0, 3))}) para que usen tel:.`);
  }

  // 8b. Lo que se ve con acceso a GA4 y Tag Manager.
  const suite = session.suite?.loadedAt ? session.suite : null;
  const gtmAll = Object.entries(gtmEntries(session));
  if (suite || gtmAll.length) {
    const gtmOk = gtmAll;
    const onLoad = gtmOk.flatMap(([, c]) => c.issues.filter(i => i.kind === 'conversion_on_load'));
    if (onLoad.length && !inflatedFinding(findings)) {
      findings.push({ light: 'bad', tag: 'Prioridad alta', title: 'Las conversiones están infladas',
        text: `En Tag Manager, ${list(onLoad.map(i => `"${i.event}"`))} se activa al cargar una página, no al completar la acción. Cada visita a esa página se cuenta como conversión aunque nadie compre ni envíe nada.`, who: 'Paid Media y analítica' });
      steps.push(`Cambiar en GTM el disparador de ${list(onLoad.map(i => i.event))} para que se active solo cuando la acción se completa.`);
    }
    const paused = gtmOk.flatMap(([, c]) => c.issues.filter(i => i.kind === 'paused' || i.kind === 'no_trigger'));
    if (paused.length) {
      findings.push({ light: 'warn', tag: 'A revisar', title: 'Hay etiquetas de GA4 que nunca se activan',
        text: `En Tag Manager hay ${paused.length} etiqueta(s) de eventos pausadas o sin disparador (${list(paused.map(i => i.event || i.tag))}). Si se armaron para medir algo, hoy no miden nada.`, who: 'Analítica' });
      steps.push('Decidir si las etiquetas pausadas en GTM se activan o se eliminan.');
    }
    const pendingChanges = gtmOk.reduce((a, [, c]) => a + (c.pendingChanges || 0), 0);
    if (pendingChanges) {
      findings.push({ light: 'warn', tag: 'A revisar', title: 'Hay cambios en Tag Manager sin publicar',
        text: `El contenedor tiene ${pendingChanges} cambio(s) guardados que no están publicados. El sitio sigue usando la versión anterior: conviene confirmar si se publican o se descartan.`, who: 'Analítica' });
      steps.push('Revisar los cambios sin publicar en GTM y publicarlos o descartarlos.');
    }
    const notKey = rows.filter(r => (r.conversion || r.name === 'purchase') && /evento clave/.test(r.notes.join(' ')));
    if (notKey.length) {
      findings.push({ light: notKey.some(r => r.tier === 'critico') ? 'bad' : 'warn', tag: 'Prioridad alta', title: 'La conversión no está marcada como evento clave',
        text: `${list(notKey.map(r => r.label || r.name))} se mide, pero en GA4 no está marcado como evento clave. Así no aparece como conversión en los informes ni se puede importar a Google Ads.`, who: 'Analítica y Paid Media' });
      steps.push(`Marcar ${list(notKey.map(r => r.name))} como evento clave en GA4.`);
    }
    const p = suite?.ga4?.purchase;
    if (p?.total && (p.withoutId || p.withoutRevenue)) {
      findings.push({ light: 'warn', tag: 'A revisar', title: 'Hay ventas en GA4 sin número de pedido o sin monto',
        text: `En los últimos 28 días GA4 registró ${p.total.toLocaleString('es-AR')} compras${p.withoutId ? `; ${p.withoutId.toLocaleString('es-AR')} sin número de pedido` : ''}${p.withoutRevenue ? `; ${p.withoutRevenue.toLocaleString('es-AR')} sin monto` : ''}. Eso impide cruzar las ventas con la plataforma y subestima los ingresos.`, who: 'Analítica y desarrollo' });
      steps.push('Revisar que purchase envíe siempre transaction_id y value.');
    }
  }

  // 9. Lo que funciona.
  const good = rows.filter(r => r.state === 'Correcto');
  if (good.length) {
    findings.push({ light: 'ok', tag: 'Funciona', title: good.length === rows.length ? 'Todo lo probado se mide bien' : 'Lo que se mide bien',
      text: `Se registran correctamente estas acciones: ${list(good.map(plain))}.`, who: '' });
  }

  // 10. Lo que no se pudo probar.
  const pending = rows.filter(r => r.state === 'No verificable');
  const pendingCritical = pending.filter(r => r.tier === 'critico');
  const needTest = pendingCritical.filter(r => ['purchase', 'submit'].includes(r.step));
  const needManual = pendingCritical.filter(r => !needTest.includes(r));
  if (needManual.length) steps.push(`Completar a mano los pasos que el recorrido no pudo hacer para probar ${list(needManual.map(r => r.name))}.`);
  if (needTest.length) steps.push(profile === 'leads' ? 'Hacer un envío de prueba autorizado del formulario para confirmar la conversión.' : 'Hacer una compra de prueba autorizada para confirmar purchase y el checkout.');

  findings.sort((a, b) => ({ bad: 0, warn: 1, idle: 2, ok: 3 }[a.light] - { bad: 0, warn: 1, idle: 2, ok: 3 }[b.light]));

  // Veredicto.
  const what = profile === 'leads' ? 'el sitio' : 'la tienda';
  const conv = profile === 'leads' ? 'las solicitudes' : 'las ventas';
  const testedCritical = critical.filter(r => r.state !== 'No verificable');
  let title, lead;
  const inflated = inflatedFinding(findings);
  if (inflated) {
    title = profile === 'leads' ? 'Las conversiones se cuentan <b>sin que nadie envíe</b> el formulario' : 'Las ventas se cuentan <b>sin que nadie compre</b>';
    const atOpen = rows.some(r => r.conversion && /sin que se enviara/.test(r.notes.join(' ')));
    lead = profile === 'leads' ? `La conversión de ${site} se dispara ${atOpen ? 'al abrir el formulario' : 'al cargar una página, no al enviar el formulario'}. Hoy los reportes muestran más solicitudes de las reales y las campañas aprenden de datos equivocados.`
      : `La conversión de ${site} se dispara al cargar una página, no al terminar la compra. Hoy los reportes muestran más ventas de las reales y las campañas aprenden de datos equivocados.`;
  } else if (profile === 'leads' && blind.length) {
    title = 'No se puede ver <b>en qué paso</b> se abandonan los formularios';
    lead = `En ${site} hay ${forms.length} formulario${forms.length === 1 ? '' : 's'}${blind.length ? `, ${blind.length} con varios pasos` : ''}. GA4 registra cuando alguien los abre, pero no lo que pasa entre el primer paso y el envío. Abajo está el mapa de cada uno y qué evento sumar en cada paso.`;
  } else if (badCritical.length) {
    title = `${what[0].toUpperCase() + what.slice(1)} no mide la acción de <b>${plain(badCritical[0])}</b>`;
    lead = `En ${site} faltan o fallan ${badCritical.length} de los ${critical.length} eventos más importantes. Sin ellos no se puede seguir el camino hasta ${conv} ni optimizar las campañas.`;
  } else if (critical.some(r => r.state === 'Parcial')) {
    title = 'Los eventos clave se miden, pero <b>llegan incompletos</b>';
    lead = `En ${site} los pasos importantes se registran, pero les faltan datos como el valor o los productos. Con eso completo, los reportes y las campañas ganan precisión.`;
  } else if (testedCritical.length && testedCritical.every(r => r.state === 'Correcto')) {
    title = pendingCritical.length ? 'Lo esencial que se pudo probar <b>se mide bien</b>' : 'La medición de lo esencial <b>funciona bien</b>';
    const one = testedCritical.length === 1;
    lead = `En ${site} se ${one ? 'registra bien la acción' : 'registran bien las acciones'} de ${list(testedCritical.map(plain))}.`
      + (needManual.length ? ` El recorrido automático no pudo completar ${list(needManual.map(plain))}: conviene probarlo a mano.` : '')
      + (needTest.length ? ` ${list(needTest.map(plain)).replace(/^./, c => c.toUpperCase())} se confirma solo con una prueba autorizada.` : '');
  } else if (missingRec.length >= 2) {
    title = profile === 'leads' ? 'El camino hasta el formulario <b>no se mide</b>' : 'El recorrido de compra <b>se mide a medias</b>';
    const conf = critical.filter(r => r.inGtm).map(r => r.notes.join(' ').match(/\(([^)]+)\)/)?.[1] || r.name);
    lead = `En ${site} no se registran estas acciones: ${list(missingRec.map(plain))}. Solo se ven visitas a páginas. ${conf.length ? `La conversión está configurada en Tag Manager (${list(conf)}), pero solo se confirma con una prueba autorizada.` : `Falta confirmar ${list(pendingCritical.map(plain))} con una prueba autorizada.`}`;
  } else {
    title = 'Falta completar la prueba para <b>confirmar</b> la medición';
    lead = `El recorrido automático no pudo llegar a los pasos importantes de ${site}. Conviene completarlos a mano para tener un diagnóstico completo.`;
  }

  const phases = (PHASES[profile] || PHASES.ecommerce).map(ph => {
    const phRows = ph.events.map(n => by[n]).filter(Boolean);
    return { ...ph, ...phaseSummary(phRows), rows: phRows };
  });

  const counts = {
    ok: rows.filter(r => r.state === 'Correcto').length,
    issues: rows.filter(r => ['Con errores', 'No detectado', 'Parcial'].includes(r.state)).length,
    pending: pending.length,
    total: rows.length,
    criticalOk: critical.filter(r => r.state === 'Correcto').length,
    critical: critical.length
  };
  return { title, lead, phases, findings, steps: [...new Set(steps)].slice(0, 6), counts, forms };
}

function inflatedFinding(findings) { return findings.find(f => f.title === 'Las conversiones están infladas'); }
