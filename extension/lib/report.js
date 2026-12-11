import { TIERS, PROFILES } from './baseline.js';

const stepsOf = session => PROFILES[session.profile || 'ecommerce'].steps;
const profileLabel = session => PROFILES[session.profile || 'ecommerce'].label;

export const STATE_CLASS = {
  'Correcto': 'good', 'Parcial': 'partial', 'Con errores': 'error', 'No detectado': 'absent',
  'No verificable': 'unknown', 'No aplica': '', 'Pendiente': 'pending'
};

export const ALERT_TEXT = {
  roja: 'Alerta roja: falta o falla un evento crítico.',
  naranja: 'Alerta naranja: hay eventos críticos incompletos o faltan recomendados.',
  ok: 'Los eventos críticos que se pudieron probar están bien.',
  pendiente: 'Todavía no hay datos suficientes.'
};

export function configuredEvents(session) {
  const set = new Set();
  for (const c of Object.values(session.gtm || {})) for (const e of c.events || []) if (!e.paused) set.add(e.name);
  return set;
}

// Pasos que el recorrido salteó porque el sitio no los tiene (ej.: sin banners).
export function skippedNotes(session) {
  return Object.fromEntries(Object.entries(session.steps || {}).filter(([, st]) => st.status === 'skip').map(([id, st]) => [id, st.note]));
}

export function textSummary(session, result) {
  const date = new Date(session.startedAt).toLocaleString('es-AR');
  const lines = [`Diagnóstico de eventos GA4 · ${session.origin}`, `Fecha: ${date} · Tipo de sitio: ${profileLabel(session)}`, ALERT_TEXT[result.alert], ''];
  for (const [tier, info] of Object.entries(TIERS)) {
    lines.push(`${info.label}:`);
    for (const r of result.rows.filter(row => row.tier === tier)) {
      lines.push(`- ${r.label !== r.name ? `${r.label} (${r.name})` : r.name}: ${r.state}${r.notes.length ? ` (${r.notes.join(' ')})` : ''}`);
    }
    lines.push('');
  }
  if (result.others.length) lines.push(`Otros eventos enviados a GA4: ${result.others.join(', ')}`);
  lines.push(`Propiedades GA4 que reciben datos: ${session.gaIds.filter(id => /^G-/.test(id)).join(', ') || 'ninguna'}`);
  lines.push(`Contenedores GTM: ${session.gtmIds.join(', ') || 'ninguno'}`);
  if ((session.uaIds || []).length) lines.push(`Universal Analytics todavía cargado: ${session.uaIds.join(', ')} (conviene quitarlo).`);
  const done = stepsOf(session).filter(s => session.covered.includes(s.id)).map(s => s.label);
  lines.push(`Pasos recorridos: ${done.join(', ') || 'ninguno'}`);
  return lines.join('\n');
}

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function htmlReport(session, result) {
  const date = new Date(session.startedAt).toLocaleString('es-AR');
  const tiers = Object.entries(TIERS).map(([tier, info]) => `
    <h2>${esc(info.label)} <small>${esc(info.alert)}</small></h2>
    <table><thead><tr><th>Evento</th><th>Estado</th><th>GA4</th><th>dataLayer</th><th>GTM</th><th>Detalle</th></tr></thead><tbody>
    ${result.rows.filter(r => r.tier === tier).map(r => `<tr><td>${r.label !== r.name ? `${esc(r.label)}<br>` : ''}<code>${esc(r.name)}</code></td><td class="${STATE_CLASS[r.state]}">${esc(r.state)}</td>
      <td>${r.sentCount ? `Sí (${r.sentCount})` : 'No'}</td><td>${r.inDataLayer ? 'Sí' : 'No'}</td><td>${r.inGtm ? 'Configurado' : '-'}</td><td>${esc(r.notes.join(' '))}</td></tr>`).join('')}
    </tbody></table>`).join('');
  const gtm = Object.entries(session.gtm || {}).map(([id, c]) => `<p><b>${esc(id)}</b> ${c.status === 'ok'
    ? `versión ${esc(c.version)} · eventos GA4: ${esc((c.events || []).map(e => e.name + (e.paused ? ' (pausado)' : '')).join(', ') || 'ninguno')}`
    : esc(c.error || c.status)}</p>`).join('');
  const steps = stepsOf(session).map(s => {
    const st = session.steps[s.id];
    return `<li>${session.covered.includes(s.id) ? '✔' : st?.status === 'fail' ? '✖' : '–'} ${esc(s.label)}${st?.note ? `: ${esc(st.note)}` : ''}</li>`;
  }).join('');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Eventos GA4 · ${esc(session.origin)}</title>
<style>body{font-family:Montserrat,Arial,sans-serif;background:#0c1323;color:#f3f5fa;max-width:960px;margin:0 auto;padding:0 24px 40px}
.top{background:#e35a33;color:#131722;padding:8px 16px;font:700 12px Arial;letter-spacing:.08em;margin:0 -24px 24px}
h1{font-size:24px}h2{font-size:17px;margin-top:28px}h2 small{color:#ff987b;font-size:12px;font-weight:600;margin-left:6px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid #293a58;vertical-align:top}
th{color:#b1bed4;font-weight:600}code{font-weight:700}.good{color:#80dfae}.partial{color:#ffbc72}.error{color:#ff969b}.absent{color:#c5ccd5}.unknown{color:#a9c8ff}
.alert{padding:12px 14px;border-radius:10px;background:#172843;border:1px solid #374e74;font-weight:600}p,li{color:#d4e1f5;font-size:14px;line-height:1.55}
@media print{body{background:#fff;color:#111}p,li,th{color:#333}.alert{background:#f3f3f3;border-color:#ccc}}</style></head><body>
<div class="top">WE ARE · DIAGNÓSTICO DE EVENTOS GA4</div>
<h1>${esc(session.origin)}</h1><p>Fecha: ${esc(date)}${session.journey?.platform ? ` · Plataforma: ${esc(session.journey.platform)}` : ''} · Tipo de sitio: ${esc(profileLabel(session))}</p>
<p class="alert">${esc(ALERT_TEXT[result.alert])}</p>
${tiers}
${result.others.length ? `<h2>Otros eventos enviados a GA4</h2><p>${esc(result.others.join(', '))}</p>` : ''}
<h2>Etiquetas</h2>${(session.uaIds || []).length ? `<p>Universal Analytics todavía cargado: ${esc(session.uaIds.join(', '))}. Ya no recibe datos: conviene quitarlo.</p>` : ''}<p>Propiedades GA4 que reciben datos: ${esc(session.gaIds.filter(id => /^G-/.test(id)).join(', ') || 'ninguna')}</p>${gtm || '<p>No se detectó un contenedor GTM.</p>'}
<h2>Recorrido</h2><ul>${steps}</ul>
<p><small>Purchase, envío, pago y el envío de formularios solo se verifican con una prueba autorizada por el cliente. El informe muestra lo que se observó en este navegador durante el recorrido.</small></p>
</body></html>`;
}
