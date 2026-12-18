import { TIERS, PROFILES, evaluate } from './baseline.js';
import { buildInsights, LIGHT } from './insights.js';
import { gtmEntries } from './suite.js';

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
  for (const c of Object.values(session.suite?.gtm || {})) for (const e of c.ga4Events || []) if (!e.paused && !e.dynamic && e.eventName) set.add(e.eventName);
  return set;
}

/** Lo que aportan las API de GA4 y GTM a la evaluación, si se conectaron. */
export function suiteForEval(session) {
  const suite = session.suite && !session.suite.loading ? session.suite : null;
  const ga4 = suite?.ga4 && !suite.ga4.error ? suite.ga4 : null;
  const gtm = Object.values(gtmEntries(session));
  const gtmIssues = gtm.flatMap(c => c.issues || []);
  const gtmTriggers = {};
  for (const c of gtm) for (const e of c.ga4Events || []) if (!e.paused && e.eventName) (gtmTriggers[e.eventName] ||= []).push(...(e.triggers || []));
  if (!ga4 && !gtmIssues.length && !Object.keys(gtmTriggers).length) return null;
  return { history: ga4?.history || null, keyEvents: ga4?.keyEvents || null, purchase: ga4?.purchase || null, gtmIssues, gtmTriggers };
}

// Dónde están los botones de WhatsApp y teléfono (ej.: "WhatsApp: encabezado en somosflux.com y botón flotante en imowi.somosflux.com").
export function contactSummary(session) {
  const list = (session.contacts || []).filter(c => !c.broken);
  if (!list.length) return '';
  const host = u => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };
  const byKind = {};
  for (const c of list) (byKind[c.kind] ||= new Set()).add(`${c.place} en ${[...new Set(c.pages.map(host))].join(', ')}`);
  return Object.entries(byKind).map(([k, v]) => `${k}: ${[...v].slice(0, 4).join('; ')}`).join('. ');
}

export function analyze(session) {
  const result = evaluateSession(session);
  const where = contactSummary(session);
  const row = result.rows.find(r => r.name === 'contact');
  if (row && where) {
    row.notes = row.notes.filter(n => !/No encontré botones/.test(n));
    row.notes.push(`Botones en el sitio: ${where}.`);
  }
  return result;
}

function evaluateSession(session) {
  return evaluate({
    hits: session.hits, dl: session.dl, configured: configuredEvents(session),
    covered: new Set(session.covered), started: true, profile: session.profile || 'ecommerce',
    testSince: session.test?.since || 0, skipped: skippedNotes(session), suite: suiteForEval(session)
  });
}

// Pasos que el recorrido salteó porque el sitio no los tiene (ej.: sin banners).
export function skippedNotes(session) {
  return Object.fromEntries(Object.entries(session.steps || {}).filter(([, st]) => st.status === 'skip').map(([id, st]) => [id, st.note]));
}

export function textSummary(session, result) {
  const date = new Date(session.startedAt).toLocaleString('es-AR');
  const ins = buildInsights(session, result);
  const lines = [`Diagnóstico de eventos GA4 · ${session.origin}`, `Fecha: ${date} · Tipo de sitio: ${profileLabel(session)}`, '',
    ins.title.replace(/<\/?b>/g, ''), ins.lead, '', 'Hallazgos:', ...ins.findings.map(f => `- [${f.tag}] ${f.title}: ${f.text}`), '',
    'Próximos pasos:', ...ins.steps.map((s, i) => `${i + 1}. ${s}`), '', ...(suiteSentence(session) ? [suiteSentence(session), ''] : []), '--- Detalle técnico ---', ALERT_TEXT[result.alert], ''];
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
  for (const f of ins.forms || []) lines.push(`Formulario: ${f.title} (${f.url}) · ${f.rows.map(r => `${r.n}. ${r.label}: ${r.state === 'ok' ? 'se mide' : r.state === 'maybe' ? 'a confirmar' : 'no se mide'}`).join(' · ')}`);
  return lines.join('\n');
}

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const LIGHT_LABEL = { ok: 'l-ok', warn: 'l-warn', bad: 'l-bad', idle: 'l-idle' };

export function htmlReport(session, result) {
  const ins = buildInsights(session, result);
  const date = new Date(session.startedAt);
  const dateText = date.toLocaleDateString('es-AR');
  const site = session.origin.replace(/^https?:\/\/(www\.)?/, '');
  const profile = session.profile || 'ecommerce';

  const tiers = Object.entries(TIERS).filter(([tier]) => result.rows.some(r => r.tier === tier)).map(([tier, info]) => `
    <h3>${esc(info.label)} <span class="meta">· si faltan: ${esc(info.alert.toLowerCase())}</span></h3>
    <div class="scroll"><table class="stack"><thead><tr><th>Evento</th><th>Estado</th><th>GA4</th><th>dataLayer</th><th>GTM</th><th>Detalle</th></tr></thead><tbody>
    ${result.rows.filter(r => r.tier === tier).map(r => `<tr><td data-l="Evento">${r.label !== r.name ? `${esc(r.label)}<br>` : ''}<code>${esc(r.name)}</code></td>
      <td data-l="Estado"><span class="light ${LIGHT_LABEL[LIGHT[r.state]]}">${esc(r.state)}</span></td>
      <td data-l="GA4" class="n">${r.sentCount ? `Sí (${r.sentCount})` : 'No'}</td><td data-l="dataLayer" class="n">${r.inDataLayer ? 'Sí' : 'No'}</td>
      <td data-l="GTM" class="n">${r.inGtm ? 'Configurado' : '-'}</td><td data-l="Detalle">${esc(r.notes.join(' '))}</td></tr>`).join('')}
    </tbody></table></div>`).join('');
  const tagCards = [
    ...session.gaIds.filter(id => /^G-/.test(id)).map(id => `<div class="card"><div class="kind">GOOGLE ANALYTICS 4</div><div class="tid">${esc(id)}</div><span class="light l-ok">Recibe datos</span></div>`),
    ...(session.uaIds || []).map(id => `<div class="card"><div class="kind">UNIVERSAL ANALYTICS</div><div class="tid">${esc(id)}</div><span class="light l-warn">Ya no recibe datos: conviene quitarla</span></div>`),
    ...Object.entries(session.gtm || {}).map(([id, c]) => `<div class="card"><div class="kind">GOOGLE TAG MANAGER</div><div class="tid">${esc(id)}</div>${c.status === 'ok'
      ? `<span class="light l-ok">Versión ${esc(c.version)}</span><div class="chips">${(c.events || []).map(e => `<span class="${e.paused ? 'off' : ''}">${esc(e.name)}</span>`).join('') || '<span>sin eventos GA4</span>'}</div>${(c.ga4Events || []).length ? `<ul class="trg">${c.ga4Events.slice(0, 12).map(e => `<li><code>${esc(e.eventName)}</code> ${e.triggers.length ? e.triggers.map(t => `${esc(t.label)}${t.conditions.length ? `: ${esc(t.conditions.join(' y '))}` : ''}`).join(' · ') : 'sin disparador'}</li>`).join('')}</ul>` : ''}`
      : `<span class="light l-warn">${esc(c.error || c.status)}</span>`}</div>`)
  ];
  if (!session.gaIds.some(id => /^G-/.test(id))) tagCards.unshift('<div class="card"><div class="kind">GOOGLE ANALYTICS 4</div><div class="tid">—</div><span class="light l-bad">Ninguna propiedad recibió datos</span></div>');
  if (!Object.keys(session.gtm || {}).length) tagCards.push('<div class="card"><div class="kind">GOOGLE TAG MANAGER</div><div class="tid">—</div><span class="light l-idle">No se detectó un contenedor</span></div>');
  const steps = stepsOf(session).map((s, i) => {
    const st = session.steps[s.id];
    const done = session.covered.includes(s.id);
    const cls = done ? 'ok' : st?.status === 'fail' ? 'warn' : '';
    const label = done ? 'Hecho' : st?.status === 'fail' ? 'A mano' : st?.status === 'skip' ? 'No aplica' : 'Sin hacer';
    return `<li><span class="dot ${cls}">${String(i + 1).padStart(2, '0')}</span><div><b>${esc(s.label)} <span class="light ${done ? 'l-ok' : st?.status === 'fail' ? 'l-warn' : 'l-idle'}">${label}</span></b>${st?.note ? `<p>${esc(st.note)}</p>` : ''}</div></li>`;
  }).join('');

  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Diagnóstico de medición · ${esc(site)}</title>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;600;800;900&family=Chakra+Petch:wght@500;600&display=swap" rel="stylesheet">
<style>
:root{color-scheme:dark;--bg:#030508;--sunk:#070b12;--raised:#0c121c;--line:#1b2533;--ink:#f2f4f7;--muted:#9aa6b6;--soft:#c9d0da;--orange:#f55726;--ok:#3ddc97;--warn:#ffc24b;--grid:rgba(255,255,255,.035)}
*{box-sizing:border-box;min-width:0}
html,body{background:var(--bg);color:var(--ink);margin:0}
body{font:17px/1.6 Archivo,system-ui,sans-serif;overflow-x:clip;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.sky{position:relative;background-image:linear-gradient(var(--grid) 1px,transparent 1px),linear-gradient(90deg,var(--grid) 1px,transparent 1px);background-size:80px 80px}
.sky::before{content:"";position:absolute;inset:0 0 auto 0;height:420px;background:radial-gradient(60% 70% at 50% 0,rgba(245,87,38,.16),transparent 70%);pointer-events:none}
.band{position:relative;padding:clamp(28px,4vw,56px) max(5vw,16px)}
.wrap{max-width:1140px;margin-inline:auto}
.hud,.meta,th,.num,.light,code,.pn{font-family:"Chakra Petch",system-ui,sans-serif}
.hud{color:var(--orange);font-size:13px;letter-spacing:.08em;font-weight:600}
.meta{color:var(--muted);font-size:13px;letter-spacing:.04em;font-weight:500}
header.top{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
.logo{font:900 22px Archivo,system-ui,sans-serif;letter-spacing:.02em}.logo span{color:var(--orange)}
h1{font-weight:900;font-size:clamp(30px,4.6vw,50px);line-height:1.05;letter-spacing:-.02em;margin:10px 0 14px;text-transform:uppercase;max-width:22ch}
h1 b{color:var(--orange);font-weight:900}
h2{font-weight:800;font-size:clamp(22px,2.6vw,28px);line-height:1.15;margin:6px 0 16px}
h3{font-weight:800;font-size:18px;margin:0 0 6px}
p{margin:0 0 12px;color:var(--soft);max-width:72ch}
.lead{font-size:19px;color:var(--ink);max-width:64ch}
.card{position:relative;background:var(--sunk);border:1px solid var(--line);border-radius:4px;padding:18px 20px}
.card::before,.card::after{content:"";position:absolute;width:12px;height:12px;border-color:var(--orange);border-style:solid}
.card::before{top:-1px;left:-1px;border-width:2px 0 0 2px}.card::after{bottom:-1px;right:-1px;border-width:0 2px 2px 0}
.card.core{border-color:color-mix(in srgb,var(--orange) 60%,var(--line))}
.stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:24px}
.num{font-size:clamp(30px,4vw,42px);font-weight:600;line-height:1}.num.o{color:var(--orange)}
.stats small{display:block;color:var(--muted);font-size:14px;margin-top:8px;line-height:1.4}
.flow{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin-top:24px}
.flow .card{padding:14px 16px}
.pn{font-size:32px;font-weight:600;line-height:1;color:transparent;-webkit-text-stroke:1.1px var(--orange)}
.flow h3{font-size:16px;margin:8px 0 4px}.flow p{font-size:14px;margin:0 0 8px}
.flow .alerta{border-color:var(--orange)}.flow .alerta .pn{-webkit-text-stroke:0;color:var(--orange)}
.light{display:inline-flex;align-items:center;gap:8px;font-size:13px;white-space:nowrap}
.light::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor;box-shadow:0 0 8px currentColor}
.l-ok{color:var(--ok)}.l-warn{color:var(--warn)}.l-bad{color:var(--orange)}.l-idle{color:var(--muted)}.l-idle::before{box-shadow:none}
.hall{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.hall h3{font-size:17px;margin:8px 0 0}.hall p{font-size:15px;margin:6px 0 0}
.who{font-family:"Chakra Petch",system-ui,sans-serif;color:var(--muted);font-size:13px;margin-top:10px}
.grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px}
ol.steps{list-style:none;padding:0;margin:0;counter-reset:s}
ol.steps li{counter-increment:s;display:grid;grid-template-columns:44px minmax(0,1fr);gap:12px;padding:12px 0;border-top:1px solid var(--line);color:var(--soft)}
ol.steps li::before{content:counter(s,decimal-leading-zero);font-family:"Chakra Petch",system-ui,sans-serif;color:var(--orange);font-weight:600}
ul.sq{list-style:none;padding:0;margin:0}
ul.sq li{position:relative;padding-left:20px;margin:0 0 10px;color:var(--soft)}
ul.sq li::before{content:"";position:absolute;left:0;top:.62em;width:6px;height:6px;background:var(--orange)}
ul.plain{list-style:none;padding:0;margin:0}ul.plain li{padding:8px 0;border-top:1px solid var(--line);color:var(--soft);font-size:15px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;margin:12px 0 8px}
.cards .card h3{font-size:17px;margin:8px 0 2px}.cards .card p{font-size:14px;margin:6px 0 0}
.kind{font-family:"Chakra Petch",system-ui,sans-serif;font-size:12px;letter-spacing:.08em;color:var(--orange);font-weight:600}
.tid{font-family:"Chakra Petch",system-ui,sans-serif;font-size:22px;font-weight:600;color:var(--ink);margin:6px 0 2px;word-break:break-all}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 0}
.trg{list-style:none;margin:10px 0 0;padding:0;font-size:12.5px;line-height:1.45;color:var(--soft)}
.trg li{margin:4px 0}
.trg code{color:var(--ink)}
.chips span{font-family:"Chakra Petch",system-ui,sans-serif;font-size:12px;padding:3px 8px;border:1px solid var(--line);border-radius:3px;color:var(--soft);background:rgba(255,255,255,.02)}
.chips span.key{border-color:color-mix(in srgb,var(--orange) 60%,var(--line));color:var(--ink)}
.chips span.off{color:var(--muted);text-decoration:line-through}
.mini{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:12px}
.mini div{border-top:1px solid var(--line);padding-top:8px}.mini .num{font-size:26px}.mini small{display:block;color:var(--muted);font-size:12px;line-height:1.35;margin-top:4px}
.bars{display:grid;gap:8px;margin-top:10px}
.bar{display:grid;grid-template-columns:minmax(120px,190px) minmax(0,1fr) 80px;gap:10px;align-items:center;font-size:13px}
.bar code{color:var(--soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bar i{display:block;height:8px;border-radius:2px;background:color-mix(in srgb,var(--orange) 70%,transparent)}
.bar span{font-family:"Chakra Petch",system-ui,sans-serif;color:var(--ink);text-align:right}
.issues{margin-top:10px}.issues li{font-size:14px}
.tl{list-style:none;padding:0;margin:12px 0 0;position:relative}
.tl li{display:grid;grid-template-columns:44px minmax(0,1fr);gap:12px;padding:0 0 14px;position:relative}
.tl li::after{content:"";position:absolute;left:21px;top:30px;bottom:2px;width:1px;background:var(--line)}
.tl li:last-child::after{display:none}
.tl .dot{width:42px;height:28px;display:grid;place-items:center;border:1px solid var(--line);border-radius:3px;font-family:"Chakra Petch",system-ui,sans-serif;font-size:13px;font-weight:600;color:var(--muted)}
.tl .dot.ok{border-color:var(--ok);color:var(--ok)}.tl .dot.no,.tl .dot.bad{border-color:var(--orange);color:var(--orange)}.tl .dot.maybe,.tl .dot.warn{border-color:var(--warn);color:var(--warn)}
.tl b{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;color:var(--ink);font-size:15px;min-height:28px}.tl b .light{font-weight:500}.tl p{font-size:14px;margin:2px 0 0}
.tl .chips{margin-top:6px}
details.code summary{cursor:pointer;color:var(--orange);font-family:"Chakra Petch",system-ui,sans-serif;font-size:13px;letter-spacing:.04em;margin-top:12px}
.spec2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:12px}
@media(max-width:860px){.spec2{grid-template-columns:minmax(0,1fr)}.bar{grid-template-columns:minmax(0,1fr) 70px}.bar i{grid-column:1/-1;grid-row:2}}
.fsteps{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 6px}
.fstep{flex:1 1 130px;border:1px solid var(--line);border-radius:4px;padding:10px 12px;background:rgba(255,255,255,.02)}
.fstep b{display:block;font-size:14px;margin:6px 0 2px;color:var(--ink)}.fstep small{display:block;color:var(--muted);font-size:12px;line-height:1.35}
.fstep.no{border-color:var(--orange)}
.forms .card{margin-bottom:12px}.forms h3{font-size:18px;margin:8px 0 2px}.forms .url{color:var(--muted);font-size:13px;word-break:break-all}
pre.code{white-space:pre-wrap;word-break:break-word;background:var(--sunk);border:1px solid var(--line);border-radius:4px;padding:12px;font-size:12.5px;color:var(--soft)}
.annex{border-top:1px solid var(--line)}
.annex h3{margin-top:26px}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}
th{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);text-align:left;font-weight:600;padding:10px 12px;border-bottom:1px solid var(--line)}
td{padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top;color:var(--soft)}
td:first-child{color:var(--ink);font-weight:600}td.n{font-family:"Chakra Petch",system-ui,sans-serif;color:var(--ink);white-space:nowrap}
code{font-size:13px}
footer{border-top:1px solid var(--line);color:var(--muted);font-size:14px}
footer .wrap{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;align-items:center}
@media(max-width:860px){.flow{grid-template-columns:repeat(2,minmax(0,1fr))}.hall,.grid2{grid-template-columns:minmax(0,1fr)}}
@media(max-width:600px){.flow,.stats{grid-template-columns:minmax(0,1fr)}.stack thead{display:none}.stack tr{display:grid;padding-block:8px;border-bottom:1px solid var(--line)}.stack td{border:0;padding:4px 0}.stack td::before{content:attr(data-l);display:block;font-family:"Chakra Petch",system-ui,sans-serif;font-size:12px;color:var(--muted);letter-spacing:.05em;text-transform:uppercase}}
@media print{.band{padding:24px 28px}.card,.hall .card,.flow .card,tr{break-inside:avoid}.annex{break-before:page}}
</style></head><body>
<div class="sky"><section class="band"><div class="wrap">
<header class="top"><div class="logo">WE ARE<span>.</span></div><span class="meta">// DIAGNÓSTICO DE MEDICIÓN · ${esc(dateText)}</span></header>
<div class="hud" style="margin-top:28px">[ EVENTOS GA4 · ${esc(site.toUpperCase())} · ${esc(PROFILES[profile].label.toUpperCase())} ]</div>
<h1>${ins.title}</h1>
<p class="lead">${esc(ins.lead)}</p>
<div class="stats">
  <div class="card core"><div class="num o">${ins.counts.criticalOk}/${ins.counts.critical}</div><small>eventos clave que se miden bien</small></div>
  <div class="card"><div class="num">${ins.counts.issues}</div><small>eventos que faltan, fallan o llegan incompletos</small></div>
  <div class="card"><div class="num">${ins.counts.pending}</div><small>eventos que no se pudieron probar en este recorrido</small></div>
</div>
<div class="flow">
${ins.phases.map((ph, i) => `<div class="card${ph.light === 'bad' ? ' alerta' : ''}"><div class="pn">${String(i + 1).padStart(2, '0')}</div><h3>${esc(ph.title)}</h3><p>${esc(ph.text)} ${esc(ph.detail)}</p><span class="light ${LIGHT_LABEL[ph.light]}">${esc(ph.status)}</span></div>`).join('')}
</div>
</div></section></div>

<section class="band"><div class="wrap">
<div class="hud">[ LO QUE ENCONTRAMOS ]</div>
<h2>${ins.findings.filter(f => f.light === 'bad').length ? 'Lo que hay que resolver primero' : 'Lo que conviene mejorar'}</h2>
<div class="hall">
${ins.findings.map((f, i) => `<div class="card${i === 0 && f.light === 'bad' ? ' core' : ''}"><span class="light ${LIGHT_LABEL[f.light]}">${String(i + 1).padStart(2, '0')} · ${esc(f.tag)}</span><h3>${esc(f.title)}</h3><p>${esc(f.text)}</p>${f.who ? `<div class="who">// ${esc(f.who.toUpperCase())}</div>` : ''}</div>`).join('')}
</div>
</div></section>

${formsSection(ins.forms)}
<section class="band"><div class="wrap grid2">
<div>
<div class="hud">[ PRÓXIMOS PASOS ]</div>
<h2>Qué proponemos hacer</h2>
<ol class="steps">${ins.steps.map(s => `<li><span>${esc(s)}</span></li>`).join('') || '<li><span>Mantener la medición actual y repetir este diagnóstico después de cada cambio en el sitio.</span></li>'}</ol>
<p style="font-size:15px;color:var(--muted);margin-top:12px">No se hace ningún cambio en el sitio sin OK de la marca.</p>
</div>
<div>
<div class="hud">[ CÓMO SE HIZO ]</div>
<h2>Un recorrido real por el sitio</h2>
<p>Recorrimos ${esc(site)} como lo haría una persona${profile === 'leads' ? ((session.forms || []).some(f => f.walk?.steps?.length > 1) ? ', y completamos cada formulario paso por paso con datos de prueba' + ((session.forms || []).some(f => f.walk?.stop === 'submitted') ? ' hasta enviarlo' : ' sin enviarlo') : ', hasta abrir el formulario de contratación sin enviarlo') : ', hasta iniciar la compra sin pagar'}, y registramos cada evento que llegó a Google Analytics 4. También revisamos lo configurado en Google Tag Manager.</p>
${suiteSentence(session) ? `<p>${esc(suiteSentence(session))}</p>` : ''}
<p>${session.test?.finishedAt ? 'Incluye una prueba autorizada por la marca.' : (profile === 'leads' ? 'El envío del formulario solo se confirma con un envío de prueba autorizado.' : 'La compra solo se confirma con una compra de prueba autorizada.')}</p>
</div>
</div></section>

<section class="band annex"><div class="wrap">
<div class="hud">[ ANEXO TÉCNICO ]</div>
<h2>Detalle por evento</h2>
<p>Estados: Correcto (llegó con los datos clave), Parcial (llegó incompleto o no salió del sitio), Con errores, No detectado (el recorrido pasó por ese paso y no apareció) y No verificable (el recorrido no llegó a ese paso).</p>
${tiers}
${result.others.length ? `<h3>Otros eventos enviados a GA4</h3><p><code>${esc(result.others.join(', '))}</code></p>` : ''}
<h3>Etiquetas detectadas en el sitio</h3>
<div class="cards">${tagCards.join('')}</div>
${suiteAnnex(session)}
${formsAnnex(ins.forms)}
<h3>Recorrido</h3>
<ol class="tl">${steps}</ol>
</div></section>

<footer class="band"><div class="wrap">
<span>WE ARE · Diagnóstico de medición digital</span>
<span class="meta">// FUENTE: RECORRIDO CON LA EXTENSIÓN DE EVENTOS GA4${globalThis.chrome?.runtime?.getManifest ? ` V${esc(chrome.runtime.getManifest().version)}` : ''}${suiteSentence(session) ? ' + API DE GA4 Y GTM' : ''} · ${esc(date.toLocaleString('es-AR'))}${session.journey?.platform ? ` · ${esc(session.journey.platform.toUpperCase())}` : ''}</span>
</div></footer>
</body></html>`;
}

function suiteSentence(session) {
  const suite = session.suite;
  if (!suite?.loadedAt) return '';
  const ga4 = suite.ga4?.property;
  const gtm = Object.values(suite.gtm || {}).filter(c => !c.error);
  if (!ga4 && !gtm.length) return '';
  return `Además, con acceso de lectura a la cuenta, cruzamos el recorrido con ${[ga4 ? `los últimos 28 días de GA4 (${ga4.name})` : '', gtm.length ? `la versión publicada de Tag Manager (${gtm.map(c => c.name).join(', ')})` : ''].filter(Boolean).join(' y ')}.`;
}

function suiteAnnex(session) {
  const suite = session.suite;
  if (!suite?.loadedAt) return '';
  const e = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const n = v => Number(v || 0).toLocaleString('es-AR');
  const cards = [];
  const ga4 = suite.ga4;
  if (ga4?.property) {
    const keys = ga4.keyEvents || [];
    const top = Object.entries(ga4.history || {}).sort((a, b) => b[1] - a[1]).slice(0, 12);
    const max = top[0]?.[1] || 1;
    const p = ga4.purchase;
    cards.push(`<div class="card" style="grid-column:1/-1"><div class="kind">GA4 · ÚLTIMOS 28 DÍAS</div><h3>${e(ga4.property.name)}</h3><div class="meta">${e(ga4.property.measurementId || '')}</div>
<p>Eventos clave (conversiones):</p><div class="chips">${keys.map(k => `<span class="key">${e(k)}</span>`).join('') || '<span>ninguno</span>'}</div>
${p?.total ? `<div class="mini"><div><div class="num">${n(p.total)}</div><small>compras</small></div><div><div class="num${p.withoutId ? ' o' : ''}">${n(p.withoutId)}</div><small>sin transaction_id</small></div><div><div class="num${p.withoutRevenue ? ' o' : ''}">${n(p.withoutRevenue)}</div><small>sin ingresos</small></div></div>` : ''}
${top.length ? `<p style="margin-top:14px">Eventos más frecuentes:</p><div class="bars">${top.map(([name, c]) => `<div class="bar"><code>${e(name)}</code><i style="width:${Math.max(2, Math.round(c / max * 100))}%"></i><span>${n(c)}</span></div>`).join('')}</div>` : ''}</div>`);
  } else if (ga4?.error) cards.push(`<div class="card"><div class="kind">GA4</div><span class="light l-warn">${e(ga4.error)}</span></div>`);
  for (const [id, c] of Object.entries(suite.gtm || {})) {
    if (c.error) {
      const ids = session.gtm?.[id]?.measurementIds || [];
      const why = /no tiene acceso/.test(c.error) ? `La cuenta conectada no tiene acceso a este contenedor${ids.length ? ` (el que envía a ${ids.join(', ')})` : ''}. Sus etiquetas y disparadores se leyeron de la versión publicada en el sitio; para ver cambios sin publicar e historial hace falta acceso de lectura.` : c.error;
      cards.push(`<div class="card"><div class="kind">TAG MANAGER</div><div class="tid">${e(id)}</div><span class="light l-idle">Sin acceso</span><p>${e(why)}</p></div>`); continue;
    }
    const rows = c.ga4Events.filter(x => x.eventName).slice(0, 40);
    cards.push(`<div class="card" style="grid-column:1/-1"><div class="kind">TAG MANAGER · VERSIÓN PUBLICADA</div><h3>${e(c.name)} <span class="meta">${e(id)}</span></h3>
<div class="mini"><div><div class="num">${e(c.versionId)}</div><small>versión publicada${c.versionName ? ` · ${e(c.versionName)}` : ''}</small></div><div><div class="num">${c.ga4Events.length}</div><small>etiquetas de eventos GA4</small></div><div><div class="num${c.pendingChanges ? ' o' : ''}">${c.pendingChanges || 0}</div><small>cambios sin publicar</small></div></div>
${c.issues.length ? `<ul class="sq issues">${c.issues.map(i => `<li>${e(i.text)}</li>`).join('')}</ul>` : ''}
${rows.length ? `<div class="scroll" style="margin-top:12px"><table class="stack"><thead><tr><th>Evento GA4</th><th>Disparador</th><th>Tipo</th><th>Estado</th></tr></thead><tbody>${rows.map(x => `<tr><td data-l="Evento"><code>${e(x.eventName)}</code></td><td data-l="Disparador">${e(x.triggers.map(t => t.name).join(', ') || 'sin disparador')}</td><td data-l="Tipo">${e(x.triggers.map(t => t.label).join(', ') || '-')}</td><td data-l="Estado"><span class="light ${x.paused || !x.triggers.length ? 'l-warn' : 'l-ok'}">${x.paused ? 'Pausada' : x.triggers.length ? 'Activa' : 'Sin disparador'}</span></td></tr>`).join('')}</tbody></table></div>` : ''}</div>`);
  }
  return `<h3>Datos de la cuenta (GA4 y Tag Manager)</h3><div class="cards">${cards.join('')}</div>`;
}

const escH = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STEP_LIGHT = { ok: ['l-ok', 'Se mide'], no: ['l-bad', 'No se mide'], maybe: ['l-warn', 'A confirmar'] };

function formsSection(forms = []) {
  if (!forms.length) return '';
  const multi = forms.filter(f => f.multi).length;
  return `<section class="band forms"><div class="wrap">
<div class="hud">[ MAPA DE FORMULARIOS ]</div>
<h2>Qué se ve de cada formulario, paso por paso</h2>
<p>Encontramos ${forms.length} formulario${forms.length === 1 ? '' : 's'}${multi ? ` (${multi} con varios pasos)` : ''}. ${forms.some(f => f.walk?.steps?.length > 1) ? `Los completamos con datos de prueba ("Prueba Diagnóstico") paso por paso${forms.some(f => f.walk?.stop === 'submitted') ? ', hasta enviarlos' : ', sin enviarlos'}, y registramos qué llega a GA4 en cada uno.` : 'Los recorrimos sin completarlos ni enviarlos.'}</p>
${forms.map(f => `<div class="card"><span class="light ${f.issues.some(i => i.light === 'bad') ? 'l-bad' : f.issues.some(i => i.light === 'warn') ? 'l-warn' : 'l-ok'}">${f.rows.length} paso${f.rows.length === 1 ? '' : 's'}</span>
<h3>${escH(f.title)}</h3><div class="url">${escH(f.url.replace(/^https?:\/\//, ''))}</div>
<div class="fsteps">${f.rows.map(r => `<div class="fstep ${r.state}"><span class="light ${STEP_LIGHT[r.state][0]}">${String(r.n).padStart(2, '0')} · ${STEP_LIGHT[r.state][1]}</span><b>${escH(r.label)}</b><small>${r.fields ? `${r.fields} campo${r.fields === 1 ? '' : 's'}${r.options > 1 ? ` · ${r.options} opciones` : ''}` : escH(r.detail)}</small></div>`).join('')}</div>
<ul class="sq">${f.issues.map(i => `<li>${escH(i.text)}</li>`).join('')}</ul></div>`).join('')}
</div></section>`;
}

function formsAnnex(forms = []) {
  if (!forms.length) return '';
  const dot = { ok: 'ok', no: 'no', maybe: 'maybe' };
  return `<h3>Especificación para medir los formularios</h3>
<p>${escH(forms[0].spec.rules)} Los nombres de form_name y step_name son sugeridos.</p>
${forms.map(f => `<div class="card" style="margin-top:12px"><div class="kind">FORMULARIO · ${f.rows.length} PASO${f.rows.length === 1 ? '' : 'S'}</div><h3 style="margin:8px 0 2px">${escH(f.title)}</h3><div class="meta">form_name: ${escH(f.name)}</div>
<ol class="tl">${f.rows.map(r => `<li><span class="dot ${dot[r.state] || ''}">${String(r.n).padStart(2, '0')}</span><div><b>${escH(r.label)} <span class="light ${STEP_LIGHT[r.state][0]}">${STEP_LIGHT[r.state][1]}</span></b><p>${escH(r.note)}</p>${r.fieldLabels.length ? `<div class="chips">${r.fieldLabels.map(l => `<span>${escH(l)}</span>`).join('')}</div>` : ''}</div></li>`).join('')}</ol>
<div class="chips"><span class="key">Al abrir: ${escH((f.events || []).join(', ') || 'ningún evento')}</span>${f.ga4Ids.map(id => `<span>GA4 ${escH(id)}</span>`).join('')}<span>Envío: ${escH(f.server)}</span></div>
<details class="code"><summary>VER CÓDIGO PARA EL DATALAYER</summary><pre class="code">${f.spec.pushes.map(p => `// ${escH(p.when)}\n${escH(p.code)}`).join('\n\n')}</pre></details></div>`).join('')}
<div class="spec2"><div class="card"><div class="kind">CONFIGURACIÓN EN TAG MANAGER</div><ul class="sq" style="margin-top:10px">${forms[0].spec.gtm.map(t => `<li>${escH(t)}</li>`).join('')}</ul></div>
<div class="card"><div class="kind">CONFIGURACIÓN EN GA4</div><ul class="sq" style="margin-top:10px">${forms[0].spec.ga4.map(t => `<li>${escH(t.replace(/form_name = \S+/, 'form_name'))}</li>`).join('')}</ul></div></div>`;
}
