import { PROFILES, TIERS } from './lib/baseline.js';
import { STATE_CLASS, ALERT_TEXT, analyze, textSummary, htmlReport } from './lib/report.js';
import { buildInsights } from './lib/insights.js';

const $ = id => document.getElementById(id);
let tabId = null;
let session = null;
let lastResult = null;
let lastInsights = null;

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const send = msg => chrome.runtime.sendMessage({ tabId, ...msg });

// panel.html?tab=ID fija la pestaña (para pruebas y capturas).
const fixedTab = Number(new URLSearchParams(location.search).get('tab')) || null;

async function refreshTab() {
  const [tab] = fixedTab ? [await chrome.tabs.get(fixedTab).catch(() => null)] : await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  tabId = tab.id;
  const res = await send({ type: 'get' });
  session = res?.session || null;
  render(tab);
}

function toast(text) {
  $('toast').textContent = text;
  setTimeout(() => { if ($('toast').textContent === text) $('toast').textContent = ''; }, 3500);
}

function render(tab) {
  const isWeb = tab ? /^https?:/.test(tab.url || '') : true;
  if (!session) {
    $('intro').hidden = false;
    $('session').hidden = true;
    let host = '';
    try { host = tab && isWeb ? new URL(tab.url).host : ''; } catch { /* sin url */ }
    $('site').textContent = host || 'Abrí una tienda';
    $('platform').textContent = isWeb ? '' : 'Abrí la tienda en esta pestaña para empezar.';
    $('btn-auto').disabled = $('btn-manual').disabled = !isWeb;
    return;
  }
  $('intro').hidden = true;
  $('session').hidden = false;
  $('site').textContent = session.origin.replace(/^https?:\/\//, '');
  $('platform').textContent = session.journey?.platform ? `Plataforma: ${session.journey.platform}` : 'Diagnóstico en curso';

  const profile = session.profile || 'ecommerce';
  const result = analyze(session);
  lastInsights = buildInsights(session, result);
  renderTest(profile);
  $('profile').value = profile;
  $('profile-note').textContent = !session.profile ? 'Se detecta al empezar el recorrido.' : session.profileAuto ? 'Detectado automáticamente. Cambialo si no corresponde.' : '';
  $('type-row').hidden = profile !== 'leads';
  $('type-in-forms').checked = !!session.options?.typeInForms;
  $('advance-forms').checked = session.options?.advanceForms !== false;
  $('submit-forms').checked = !!session.options?.submitForms;
  $('submit-forms').disabled = session.options?.advanceForms === false;
  $('shop-row').hidden = profile !== 'ecommerce';
  $('checkout-test').checked = session.options?.checkoutTest !== false;
  $('purchase-test').checked = !!session.options?.purchaseTest;
  $('purchase-test').disabled = session.options?.checkoutTest === false;
  lastResult = result;
  const anyData = session.hits.length || session.dl.length || session.covered.length;
  const level = anyData ? result.alert : 'pendiente';
  $('alert').className = `alert ${level}`;
  $('alert').textContent = ALERT_TEXT[level];

  const running = session.journey?.running;
  $('btn-run').hidden = running;
  $('btn-stop').hidden = !running;
  $('journey-msg').textContent = session.journey?.message || 'Hacé los pasos a mano o tocá Recorrido automático. Marcá como hecho lo que recorras vos.';
  const steps = PROFILES[profile].steps;
  renderSteps(steps.filter(s => s.auto), $('steps'));
  renderSteps(steps.filter(s => !s.auto), $('steps-optional'));
  renderResults(result);
  renderSuite();
  renderForms();
  renderTags();
  renderLive();
}

function renderTest(profile) {
  const leads = profile === 'leads';
  const t = session.test;
  $('test-title').textContent = leads ? 'Envío de prueba del formulario' : 'Compra de prueba';
  $('btn-test-start').textContent = t && !t.active ? (leads ? 'Registrar otro envío de prueba' : 'Registrar otra compra de prueba') : (leads ? 'Registrar envío de prueba' : 'Registrar compra de prueba');
  $('btn-test-start').hidden = !!t?.active;
  $('btn-test-finish').hidden = $('btn-test-cancel').hidden = !t?.active;
  document.querySelector('.test-card').classList.toggle('active', !!t?.active);
  $('test-text').textContent = t?.active
    ? (leads ? 'Registrando. Completá y enviá el formulario en la pestaña, con datos de prueba acordados con el cliente. Después tocá "Terminé la prueba".'
      : 'Registrando. Completá la compra en la pestaña (envío, pago y confirmación). Después tocá "Terminé la prueba".')
    : t?.finishedAt ? `Prueba registrada a las ${new Date(t.finishedAt).toLocaleTimeString('es-AR')}. Los resultados ya la incluyen.`
    : (leads ? 'Solo con autorización del cliente. Tocá empezar, enviá el formulario en la pestaña y después tocá terminé. La extensión registra la conversión y form_submit, y avisa si la conversión se disparaba antes de enviar.'
      : 'Solo con autorización del cliente. Tocá empezar, completá la compra en la pestaña y después tocá terminé. La extensión registra purchase, envío y pago con sus parámetros.');
}

function renderSteps(list, root) {
  const current = session.journey?.currentStep;
  root.innerHTML = list.map(s => {
    const st = session.steps[s.id];
    const done = session.covered.includes(s.id);
    const icon = done ? '<span class="ico good">✔</span>' : st?.status === 'fail' ? '<span class="ico error">!</span>' : current === s.id ? '<span class="ico partial">…</span>' : '<span class="ico absent">○</span>';
    const note = st?.note && !(done && st.note === 'Marcado por quien revisa.') ? st.note : s.hint;
    return `<li class="${current === s.id ? 'current' : ''}">${icon}<div><b>${esc(s.label)}</b><p>${esc(note)}</p></div>
      <button class="secondary" data-step="${s.id}" data-done="${done ? '0' : '1'}">${done ? 'Deshacer' : 'Hecho'}</button></li>`;
  }).join('');
}

function renderResults(result) {
  $('results').innerHTML = Object.entries(TIERS).map(([tier, info]) => {
    const rows = result.rows.filter(r => r.tier === tier);
    const ok = rows.filter(r => r.state === 'Correcto').length;
    return `<div class="panel"><div class="tier-head"><div><p class="eyebrow">SI FALTAN: ${esc(info.alert.toUpperCase())}</p><h2>${esc(info.label)}</h2></div><span class="pill">${ok}/${rows.length} correctos</span></div>
      ${rows.map(r => `<div class="event"><div class="event-top"><span>${r.label !== r.name ? `<b>${esc(r.label)}</b> ` : ''}<code>${esc(r.name)}</code></span><span class="pill ${STATE_CLASS[r.state]}">${esc(r.state)}</span></div>
        <div class="sources"><span class="src ${r.sentCount ? 'on' : ''}">GA4${r.sentCount ? ` ×${r.sentCount}` : ''}</span><span class="src ${r.inDataLayer ? 'on' : ''}">dataLayer</span><span class="src ${r.inGtm ? 'on' : ''}">GTM</span>${r.history != null ? `<span class="src hist ${r.history ? 'on' : ''}">GA4 28 días ×${r.history.toLocaleString('es-AR')}</span>` : ''}</div>
        ${r.notes.length ? `<p>${esc(r.notes.join(' '))}</p>` : ''}</div>`).join('')}
      </div>`;
  }).join('') + (result.others.length ? `<div class="panel"><p class="eyebrow">OTROS</p><h2>Otros eventos enviados a GA4</h2><div class="chips">${result.others.map(n => `<span class="chip">${esc(n)}</span>`).join('')}</div></div>` : '');
}

function renderTags() {
  const ga = session.gaIds.filter(id => /^G-/.test(id));
  const containers = Object.entries(session.gtm || {});
  $('tags').innerHTML = `<div class="tags">
    <p><b>Propiedades GA4:</b> ${ga.length ? ga.map(esc).join(', ') : 'todavía no llegó ningún envío a GA4.'}</p>
    ${(session.uaIds || []).length ? `<p class="warn"><b>Universal Analytics:</b> el sitio sigue cargando ${session.uaIds.map(esc).join(', ')}. UA ya no recibe datos: conviene quitarlo.</p>` : ''}
    ${hostsLine(session)}
    <p><b>Contenedores GTM:</b> ${session.gtmIds.length ? session.gtmIds.map(esc).join(', ') : 'no se detectó GTM.'}</p>
    ${containers.map(([id, c]) => c.status === 'ok'
      ? `<p><b>${esc(id)}</b> · versión ${esc(c.version)}${c.measurementIds.length ? ` · envía a ${esc(c.measurementIds.join(', '))}` : ''}. Eventos GA4 configurados:</p>
         <div class="chips">${c.events.length ? c.events.map(e => `<span class="chip ${e.paused ? 'paused' : ''}" title="${e.paused ? 'Etiqueta pausada' : e.dynamic ? 'Nombre dinámico ({{Event}})' : ''}">${esc(e.name)}</span>`).join('') : '<span class="hint">Ninguno con nombre fijo.</span>'}</div>
         ${c.dynamicTags ? `<p>${c.dynamicTags} etiqueta(s) usan un nombre de evento dinámico; se listan los eventos de sus disparadores.</p>` : ''}`
      : `<p><b>${esc(id)}</b> · ${esc(c.error || 'leyendo…')}</p>`).join('')}
  </div>`;
}

function renderForms() {
  const forms = lastInsights?.forms || [];
  $('forms-panel').hidden = !forms.length;
  $('forms').innerHTML = forms.map(f => `<div class="event"><div class="event-top"><span><b>${esc(f.title)}</b></span><span class="pill">${f.rows.length} paso${f.rows.length === 1 ? '' : 's'}</span></div>
    <div class="sources">${f.rows.map(r => `<span class="src ${r.state === 'ok' ? 'on' : ''}" title="${esc(r.note)}">${r.n}. ${esc(r.label)}</span>`).join('')}</div>
    ${f.issues.length ? `<p>${esc(f.issues.map(i => i.text).join(' '))}</p>` : ''}</div>`).join('');
}

let google = { connected: false, clientId: '', redirectUri: '' };
async function refreshGoogle() {
  const res = await chrome.runtime.sendMessage({ type: 'google:status' }).catch(() => null);
  if (res?.ok) google = res;
  $('g-redirect').textContent = google.redirectUri;
  if (!$('g-client').value) $('g-client').value = google.clientId || '';
  renderSuite();
}

function renderSuite() {
  if (!session) return;
  const suite = session.suite;
  $('btn-g-connect').hidden = google.connected;
  $('btn-g-load').hidden = $('btn-g-disconnect').hidden = !google.connected;
  $('btn-g-load').disabled = !!suite?.loading;
  $('btn-g-load').textContent = suite?.loading ? 'Leyendo…' : suite?.loadedAt ? 'Actualizar datos' : 'Traer datos de GA4 y GTM';
  $('g-config').open = !google.clientId && !google.connected;
  const props = suite?.ga4?.notFound ? suite.ga4.properties || [] : [];
  $('g-property-row').hidden = !props.length;
  if (props.length && $('g-property').options.length !== props.length + 1) {
    $('g-property').innerHTML = '<option value="">Elegir…</option>' + props.map((p, i) => `<option value="${i}">${esc(p.name)} · ${esc(p.account)}</option>`).join('');
  }
  if (!suite) { $('suite').innerHTML = ''; return; }
  const ga4 = suite.ga4;
  const journeyNames = new Set(session.hits.map(h => h.name));
  let html = '';
  if (ga4?.property) {
    const top = Object.entries(ga4.history || {}).sort((a, b) => b[1] - a[1]);
    const live = Object.keys(ga4.realtime || {}).filter(n => journeyNames.has(n));
    html += `<div class="suite-block"><p><b>GA4:</b> ${esc(ga4.property.name)} · ${esc(ga4.property.account)} ${ga4.property.measurementId ? ` (${esc(ga4.property.measurementId)})` : ''}</p>
      <p>${top.length} eventos distintos en los últimos 28 días. Eventos clave: ${ga4.keyEvents.length ? ga4.keyEvents.map(esc).join(', ') : '<span class="warn">ninguno marcado</span>'}.</p>
      ${ga4.realtime ? `<p>En tiempo real (últimos 30 min) GA4 recibió ${live.length ? `estos eventos del recorrido: ${live.map(esc).join(', ')}` : '<span class="warn">ninguno de los eventos del recorrido todavía</span>'}.</p>` : ''}
      ${ga4.purchase?.total ? `<p>Compras en 28 días: ${ga4.purchase.total.toLocaleString('es-AR')}${ga4.purchase.withoutId ? ` · <span class="warn">${ga4.purchase.withoutId} sin transaction_id</span>` : ''}${ga4.purchase.withoutRevenue ? ` · <span class="warn">${ga4.purchase.withoutRevenue} sin ingresos</span>` : ''}</p>` : ''}</div>`;
  } else if (ga4?.error) html += `<div class="suite-block"><p><b>GA4:</b> <span class="warn">${esc(ga4.error)}</span></p></div>`;
  for (const [id, c] of Object.entries(suite.gtm || {})) {
    if (c.error) { html += `<div class="suite-block"><p><b>${esc(id)}:</b> <span class="warn">${esc(c.error)}</span></p></div>`; continue; }
    html += `<div class="suite-block"><p><b>${esc(id)}</b> · ${esc(c.name)} · versión publicada ${esc(c.versionId)}${c.versionName ? ` (${esc(c.versionName)})` : ''} · ${c.ga4Events.length} etiquetas de eventos GA4</p>
      ${c.pendingChanges ? `<p class="warn">Hay ${c.pendingChanges} cambio(s) sin publicar en los espacios de trabajo.</p>` : ''}
      ${c.issues.length ? `<ul>${c.issues.map(i => `<li class="${i.kind === 'conversion_on_load' ? 'bad' : 'warn'}">${esc(i.text)}</li>`).join('')}</ul>` : '<p>No se encontraron problemas en la configuración de las etiquetas GA4.</p>'}</div>`;
  }
  if (suite.loading) html = '<p class="hint">Leyendo GA4 y Tag Manager…</p>';
  $('suite').innerHTML = html;
}

async function googleAction(msg, okText) {
  const res = await send(msg);
  if (!res?.ok) toast(res?.error || 'No se pudo completar.');
  else if (okText) toast(okText);
  await refreshGoogle();
  return res;
}

$('btn-g-connect').addEventListener('click', async () => {
  const res = await googleAction({ type: 'google:connect' }, 'Cuenta de Google conectada.');
  if (res?.ok && session) googleAction({ type: 'google:load' });
});
$('btn-g-load').addEventListener('click', () => googleAction({ type: 'google:load' }));
$('btn-g-disconnect').addEventListener('click', () => googleAction({ type: 'google:disconnect' }, 'Cuenta de Google desconectada.'));
$('btn-g-save').addEventListener('click', () => googleAction({ type: 'google:client', clientId: $('g-client').value }, 'ID de cliente guardado.'));
$('g-property').addEventListener('change', e => {
  const p = session?.suite?.ga4?.properties?.[Number(e.target.value)];
  if (p && e.target.value !== '') googleAction({ type: 'google:load', property: p });
});
$('btn-tag-assistant').addEventListener('click', () => chrome.tabs.create({ url: 'https://tagassistant.google.com/' }));

function hostsLine(s) {
  const byHost = {};
  for (const h of s.hits) {
    let host = '';
    try { host = new URL(h.page).host; } catch { continue; }
    (byHost[host] ||= new Set()).add(h.measurementId);
  }
  const hosts = Object.keys(byHost);
  if (hosts.length < 2) return '';
  return `<p><b>Dominios medidos:</b> ${hosts.map(h => `${esc(h)} (${[...byHost[h]].map(esc).join(', ')})`).join(' · ')}. Si es el mismo recorrido, revisar que la medición entre dominios esté configurada.</p>`;
}

function renderLive() {
  const items = session.hits.slice(-30).reverse();
  $('live').innerHTML = items.length
    ? items.map(h => `<li><code>${esc(h.name)}</code><span>${esc(h.measurementId)} · ${new Date(h.ts).toLocaleTimeString('es-AR')}</span></li>`).join('')
    : '<li><span>Esperando eventos…</span></li>';
}

async function start(auto) {
  await send({ type: 'start', reload: !auto });
  if ($('intro-profile').value) await send({ type: 'profile', profile: $('intro-profile').value });
  if (auto) await send({ type: 'auto' });
  await refreshTab();
refreshGoogle();
}

$('btn-auto').addEventListener('click', () => start(true));
$('btn-manual').addEventListener('click', () => start(false));
$('profile').addEventListener('change', e => send({ type: 'profile', profile: e.target.value }));
$('type-in-forms').addEventListener('change', e => send({ type: 'option', key: 'typeInForms', value: e.target.checked }));
$('advance-forms').addEventListener('change', e => send({ type: 'option', key: 'advanceForms', value: e.target.checked }));
$('submit-forms').addEventListener('change', e => {
  if (e.target.checked && !confirm('Se va a enviar cada formulario con datos de prueba. Crea solicitudes reales en el sistema del cliente. ¿El cliente está avisado?')) { e.target.checked = false; return; }
  send({ type: 'option', key: 'submitForms', value: e.target.checked });
});
$('checkout-test').addEventListener('change', e => send({ type: 'option', key: 'checkoutTest', value: e.target.checked }));
$('purchase-test').addEventListener('change', e => {
  if (e.target.checked && !confirm('Se va a hacer una compra real con datos de prueba (transferencia o efectivo, nunca tarjeta). Crea un pedido en la tienda que después hay que cancelar. ¿El cliente está avisado?')) { e.target.checked = false; return; }
  send({ type: 'option', key: 'purchaseTest', value: e.target.checked });
});
$('btn-test-start').addEventListener('click', () => {
  const leads = (session?.profile || 'ecommerce') === 'leads';
  if (confirm(leads ? '¿El cliente autorizó un envío de prueba del formulario?' : '¿El cliente autorizó una compra de prueba?')) send({ type: 'test', action: 'start' });
});
$('btn-test-finish').addEventListener('click', () => send({ type: 'test', action: 'finish' }));
$('btn-test-cancel').addEventListener('click', () => send({ type: 'test', action: 'cancel' }));
$('btn-run').addEventListener('click', () => send({ type: 'auto' }));
$('btn-stop').addEventListener('click', () => send({ type: 'stop' }));
$('btn-reset').addEventListener('click', async () => {
  if (!confirm('¿Borrar este diagnóstico y empezar de nuevo?')) return;
  await send({ type: 'reset' });
  refreshTab();
refreshGoogle();
});
document.addEventListener('click', e => {
  const btn = e.target.closest('button[data-step]');
  if (btn) send({ type: 'step', step: btn.dataset.step, done: btn.dataset.done === '1' });
});
$('btn-copy').addEventListener('click', async () => {
  if (!session || !lastResult) return;
  await navigator.clipboard.writeText(textSummary(session, lastResult));
  toast('Resumen copiado. Pegalo en la ficha del aplicativo o en Monday.');
});
$('btn-download').addEventListener('click', () => {
  if (!session || !lastResult) return;
  const blob = new Blob([htmlReport(session, lastResult)], { type: 'text/html' });
  const a = document.createElement('a');
  const host = session.origin.replace(/^https?:\/\//, '').replace(/[^a-z0-9.-]/gi, '_');
  a.href = URL.createObjectURL(blob);
  a.download = `eventos-ga4-${host}-${new Date().toISOString().slice(0, 10)}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

// Publicar el informe como link en el aplicativo (Netlify). Un link fijo por sitio: cada publicación lo actualiza.
const APP_URL = 'https://diagnostico-de-medicion.netlify.app';
async function publish() {
  if (!session || !lastResult) return;
  const { teamCode } = await chrome.storage.local.get('teamCode');
  if (!teamCode) { $('publish-code').hidden = false; $('team-code').focus(); return; }
  $('btn-publish').disabled = true;
  toast('Publicando el informe…');
  try {
    const res = await fetch(`${APP_URL}/api/informes`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teamCode}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ site: session.origin, html: htmlReport(session, lastResult) })
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { await chrome.storage.local.remove('teamCode'); $('publish-code').hidden = false; toast('El código del equipo no coincide. Volvé a ingresarlo.'); return; }
    if (!res.ok) { toast(data.error || 'No se pudo publicar. Probá de nuevo o descargá el informe.'); return; }
    $('report-link').href = data.url;
    $('report-link').textContent = data.url.replace(/^https:\/\//, '');
    $('report-link-note').textContent = data.version > 1 ? `Versión ${data.version}: el link es el mismo de antes y ahora muestra esta versión.` : 'Cada vez que publiques este sitio, el link se actualiza con la versión nueva.';
    $('publish-link').hidden = false;
    await navigator.clipboard.writeText(data.url).catch(() => {});
    toast('Informe publicado. El link quedó copiado.');
  } catch {
    toast('No se pudo conectar con el aplicativo. Descargá el informe y probá más tarde.');
  } finally {
    $('btn-publish').disabled = false;
  }
}
$('btn-publish').addEventListener('click', publish);
$('btn-code-save').addEventListener('click', async () => {
  const code = $('team-code').value.trim();
  if (!code) return;
  await chrome.storage.local.set({ teamCode: code });
  $('team-code').value = '';
  $('publish-code').hidden = true;
  publish();
});
$('btn-code-cancel').addEventListener('click', () => { $('publish-code').hidden = true; });
$('btn-link-copy').addEventListener('click', async () => { await navigator.clipboard.writeText($('report-link').href); toast('Link copiado.'); });
$('btn-code-forget').addEventListener('click', async () => { await chrome.storage.local.remove('teamCode'); toast('Código borrado de este Chrome.'); });

let renderTimer = null;
chrome.runtime.onMessage.addListener(msg => {
  if (msg.type !== 'update' || msg.tabId !== tabId) return;
  session = msg.session;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => chrome.tabs.get(tabId).then(render).catch(() => render(null)), 150);
});
chrome.tabs.onActivated.addListener(() => { if (!fixedTab) refreshTab(); });
chrome.tabs.onUpdated.addListener((id, info) => { if (id === tabId && info.url) refreshTab(); });
refreshTab();
refreshGoogle();
