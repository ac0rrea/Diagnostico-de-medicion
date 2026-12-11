import { PROFILES, TIERS, evaluate } from './lib/baseline.js';
import { STATE_CLASS, ALERT_TEXT, configuredEvents, skippedNotes, textSummary, htmlReport } from './lib/report.js';

const $ = id => document.getElementById(id);
let tabId = null;
let session = null;
let lastResult = null;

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
  const result = evaluate({
    hits: session.hits, dl: session.dl, configured: configuredEvents(session),
    covered: new Set(session.covered), started: true, profile, testSince: session.test?.since || 0, skipped: skippedNotes(session)
  });
  renderTest(profile);
  $('profile').value = profile;
  $('profile-note').textContent = !session.profile ? 'Se detecta al empezar el recorrido.' : session.profileAuto ? 'Detectado automáticamente. Cambialo si no corresponde.' : '';
  $('type-row').hidden = profile !== 'leads';
  $('type-in-forms').checked = !!session.options?.typeInForms;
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
        <div class="sources"><span class="src ${r.sentCount ? 'on' : ''}">GA4${r.sentCount ? ` ×${r.sentCount}` : ''}</span><span class="src ${r.inDataLayer ? 'on' : ''}">dataLayer</span><span class="src ${r.inGtm ? 'on' : ''}">GTM</span></div>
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
}

$('btn-auto').addEventListener('click', () => start(true));
$('btn-manual').addEventListener('click', () => start(false));
$('profile').addEventListener('change', e => send({ type: 'profile', profile: e.target.value }));
$('type-in-forms').addEventListener('change', e => send({ type: 'option', key: 'typeInForms', value: e.target.checked }));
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
