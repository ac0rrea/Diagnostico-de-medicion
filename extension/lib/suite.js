// Análisis de lo que devuelven las API de Google Tag Manager y GA4.
// Funciones puras: reciben las respuestas de las API y devuelven hallazgos.
import { LEAD_CONVERSION } from './baseline.js';

export const CONVERSIONS = new RegExp(`^purchase$|${LEAD_CONVERSION.source}`, 'i');

export const PAGE_LOAD_TRIGGERS = new Set(['pageview', 'domReady', 'windowLoaded']);
const ALL_PAGES_ID = '2147479553'; // disparador integrado "All Pages"
export const TRIGGER_LABEL = {
  pageview: 'Vista de página', domReady: 'DOM listo', windowLoaded: 'Ventana cargada', customEvent: 'Evento personalizado',
  formSubmission: 'Envío de formulario', click: 'Clic', linkClick: 'Clic en enlace', elementVisibility: 'Visibilidad de elemento',
  scrollDepth: 'Profundidad de scroll', historyChange: 'Cambio de historial', timer: 'Temporizador', youTubeVideo: 'Video de YouTube'
};

const param = (obj, key) => (obj.parameter || []).find(p => p.key === key)?.value;

function conditions(trigger) {
  const all = [...(trigger.customEventFilter || []), ...(trigger.filter || []), ...(trigger.autoEventFilter || [])];
  return all.map(f => {
    const a = (f.parameter || []).find(p => p.key === 'arg0')?.value || '';
    const b = (f.parameter || []).find(p => p.key === 'arg1')?.value || '';
    const op = OPS[f.type] || f.type;
    return `${a.replace(/[{}]/g, '')} ${f.negate ? 'no ' : ''}${op} ${b}`.trim();
  });
}
const OPS = { contains: 'contiene', startsWith: 'empieza con', endsWith: 'termina con', equals: 'es igual a', matchRegex: 'coincide con', cssSelector: 'coincide con el selector', greater: 'mayor que', less: 'menor que' };
// Página de gracias o de confirmación: solo se ve después de enviar.
export const THANKS = /gracias|thank|confirm|exito|éxito|success|enviad|recibid|finaliz/i;
function triggerConditions(t) {
  const out = conditions(t);
  if (t.type === 'elementVisibility') {
    const sel = param(t, 'elementSelector') || param(t, 'elementId');
    const ratio = param(t, 'onScreenRatio');
    if (sel) out.unshift(`elemento ${sel} visible${ratio ? ` al ${ratio}%` : ''}`);
  }
  return out;
}

/** Problemas de las etiquetas GA4 de un contenedor (por API o por lectura pública). */
export function gtmIssues(ga4Events, conversionPattern = null) {
  const issues = [];
  for (const ev of ga4Events) {
    const isConversion = conversionPattern ? conversionPattern.test(ev.eventName) : /^(purchase|generate_lead)$/.test(ev.eventName);
    if (ev.paused) issues.push({ kind: 'paused', event: ev.eventName, tag: ev.tagName, text: `La etiqueta "${ev.tagName}" (${ev.eventName}) está pausada.` });
    if (!ev.triggers.length && !ev.paused) issues.push({ kind: 'no_trigger', event: ev.eventName, tag: ev.tagName, text: `La etiqueta "${ev.tagName}" no tiene disparador: nunca se activa.` });
    const loadTriggers = ev.triggers.filter(t => t.pageLoad && !t.thanks);
    const thanksTriggers = ev.triggers.filter(t => t.thanks);
    if (isConversion && thanksTriggers.length && !loadTriggers.length) {
      issues.push({ kind: 'conversion_on_thanks', event: ev.eventName, tag: ev.tagName,
        text: `La conversión "${ev.eventName}" se activa al cargar la página de gracias (${thanksTriggers.flatMap(t => t.conditions).join('; ')}), que solo se ve después de enviar. Está bien armado, siempre que esa página no se pueda abrir sin enviar el formulario.` });
    }
    if (isConversion && loadTriggers.length) {
      issues.push({ kind: 'conversion_on_load', event: ev.eventName, tag: ev.tagName,
        text: `La conversión "${ev.eventName}" (etiqueta "${ev.tagName}") se activa con "${loadTriggers.map(t => t.name).join(', ')}", que es de tipo ${loadTriggers.map(t => t.label.toLowerCase()).join(', ')}: se cuenta al cargar la página, no al completar la acción.${loadTriggers.some(t => t.conditions.length) ? ` Condiciones: ${loadTriggers.flatMap(t => t.conditions).join('; ')}.` : ''}` });
    }
  }
  return issues;
}

/** version: respuesta de versions:live. changes: workspaceChange de los espacios de trabajo. */
export function analyzeGtmVersion(version, { changes = [], conversionPattern = null } = {}) {
  if (!version) return null;
  const triggers = Object.fromEntries((version.trigger || []).map(t => [t.triggerId, t]));
  const triggerInfo = id => {
    if (id === ALL_PAGES_ID) return { id, name: 'All Pages', type: 'pageview', label: 'Todas las páginas', pageLoad: true, conditions: [] };
    const t = triggers[id];
    if (!t) return { id, name: `Disparador ${id}`, type: '', label: 'Desconocido', pageLoad: false, conditions: [] };
    const conds = triggerConditions(t);
    const pageLoad = PAGE_LOAD_TRIGGERS.has(t.type);
    return { id, name: t.name, type: t.type, label: TRIGGER_LABEL[t.type] || t.type, pageLoad, thanks: pageLoad && conds.some(c => THANKS.test(c)), conditions: conds };
  };
  const ga4Events = [];
  const measurementIds = new Set();
  for (const tag of version.tag || []) {
    if (tag.type === 'googtag' || tag.type === 'gaawc') {
      const id = param(tag, 'tagId') || param(tag, 'measurementId');
      if (id && /^G-/.test(id)) measurementIds.add(id);
      continue;
    }
    if (tag.type !== 'gaawe') continue;
    const name = param(tag, 'eventName') || '';
    const fired = (tag.firingTriggerId || []).map(triggerInfo);
    ga4Events.push({
      tagName: tag.name, eventName: name, dynamic: /\{\{/.test(name), paused: !!tag.paused,
      triggers: fired, blocking: (tag.blockingTriggerId || []).map(triggerInfo),
      hasEcommerce: param(tag, 'sendEcommerceData') === 'true' || !!(tag.parameter || []).find(p => p.key === 'eventSettingsTable' && /value|items|currency/.test(JSON.stringify(p))),
      measurementId: param(tag, 'measurementIdOverride') || ''
    });
  }
  const issues = gtmIssues(ga4Events, conversionPattern);
  const updated = version.fingerprint && /^\d{12,}$/.test(version.fingerprint) ? Number(version.fingerprint) : null;
  return {
    versionId: version.containerVersionId || '', versionName: version.name || '', updated,
    tagCount: (version.tag || []).length, ga4Events, measurementIds: [...measurementIds],
    pendingChanges: changes.length, issues
  };
}

/** Filas de un runReport/runRealtimeReport con dimensión eventName y métrica eventCount. */
export function countsByEvent(report) {
  const out = {};
  for (const row of report?.rows || []) {
    const name = row.dimensionValues?.[0]?.value;
    const n = Number(row.metricValues?.[0]?.value || 0);
    if (name) out[name] = (out[name] || 0) + n;
  }
  return out;
}

/** Calidad de purchase: filas con dimensión transactionId y métricas eventCount, purchaseRevenue. */
export function purchaseQuality(report) {
  let total = 0, withoutId = 0, withoutRevenue = 0;
  for (const row of report?.rows || []) {
    const id = row.dimensionValues?.[0]?.value || '';
    const n = Number(row.metricValues?.[0]?.value || 0);
    const revenue = Number(row.metricValues?.[1]?.value || 0);
    total += n;
    if (!id || id === '(not set)') withoutId += n;
    if (!(revenue > 0)) withoutRevenue += n;
  }
  return { total, withoutId, withoutRevenue };
}

/** Junta todo lo leído de GA4 en lo que usa la evaluación. */
export function summarizeGa4({ property, history, realtime, keyEvents, purchase }) {
  return {
    property, // { id, name, measurementId, account }
    history: countsByEvent(history), // últimos 28 días
    realtime: countsByEvent(realtime), // últimos 30 minutos
    keyEvents: (keyEvents?.keyEvents || []).map(k => k.eventName),
    purchase: purchase ? purchaseQuality(purchase) : null
  };
}

/**
 * Contenedores GTM para el análisis: los leídos por API y, si no hay acceso,
 * la versión publicada que se lee desde el sitio (gtm.js), con sus disparadores.
 */
export function gtmEntries(session) {
  const out = {};
  const api = session.suite && !session.suite.loading ? session.suite.gtm || {} : {};
  for (const [id, c] of Object.entries(api)) if (!c.error) out[id] = c;
  for (const [id, c] of Object.entries(session.gtm || {})) {
    if (out[id] || c.status !== 'ok' || !c.ga4Events) continue;
    out[id] = { public: true, versionId: c.version || '', ga4Events: c.ga4Events, measurementIds: c.measurementIds || [], issues: gtmIssues(c.ga4Events, CONVERSIONS), noAccess: !!api[id]?.error };
  }
  return out;
}
