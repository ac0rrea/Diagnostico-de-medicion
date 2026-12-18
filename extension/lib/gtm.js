// Lectura del contenedor GTM publicado (gtm.js) para listar los eventos GA4 configurados
// y con qué disparadores se activan. No ejecuta el contenedor: lee su definición ("resource").
import { PAGE_LOAD_TRIGGERS, TRIGGER_LABEL, THANKS } from './suite.js';

function extractObject(text, start) {
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') { depth--; if (depth === 0) return text.slice(start, i + 1); }
  }
  return null;
}

export function extractResource(js) {
  const key = String(js).indexOf('"resource"');
  if (key < 0) return null;
  const open = js.indexOf('{', key);
  if (open < 0) return null;
  const raw = extractObject(js, open);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

const isMacroRef = v => Array.isArray(v) && v[0] === 'macro';
const EVENT_NAME = /^[a-zA-Z][a-zA-Z0-9_]{1,39}$/;

// Nombres de evento que escucha un disparador (predicados sobre {{Event}}).
function triggerEventNames(resource, tagIndex, eventMacros) {
  const names = new Set();
  for (const rule of resource.rules || []) {
    const adds = rule.find(part => part[0] === 'add');
    if (!adds || !adds.slice(1).includes(tagIndex)) continue;
    const ifs = rule.filter(part => part[0] === 'if').flatMap(part => part.slice(1));
    for (const p of ifs) {
      const pred = (resource.predicates || [])[p];
      if (!pred || !isMacroRef(pred.arg0) || !eventMacros.has(pred.arg0[1])) continue;
      const arg = String(pred.arg1 ?? '');
      if (pred.function === '_eq' && EVENT_NAME.test(arg)) names.add(arg);
      else if (pred.function === '_re') {
        for (const token of arg.replace(/[\^$()]/g, '').split('|')) if (EVENT_NAME.test(token)) names.add(token);
      }
    }
  }
  return names;
}

// Eventos internos de GTM -> tipo de disparador.
const AUTO_EVENTS = { 'gtm.js': 'pageview', 'gtm.dom': 'domReady', 'gtm.load': 'windowLoaded', 'gtm.click': 'click', 'gtm.linkClick': 'linkClick',
  'gtm.elementVisibility': 'elementVisibility', 'gtm.formSubmit': 'formSubmission', 'gtm.scrollDepth': 'scrollDepth', 'gtm.historyChange': 'historyChange',
  'gtm.historyChange-v2': 'historyChange', 'gtm.timer': 'timer', 'gtm.video': 'youTubeVideo' };
const OPS = { _eq: 'es igual a', _cn: 'contiene', _sw: 'empieza con', _ew: 'termina con', _re: 'coincide con', _css: 'coincide con el selector', _gt: 'mayor que', _lt: 'menor que' };
const DL_VARS = { 'gtm.elementClasses': 'Click Classes', 'gtm.elementUrl': 'Click URL', 'gtm.elementId': 'Click ID', 'gtm.elementTarget': 'Click Target', 'gtm.element': 'Click Element' };
const AEV = { CLASSES: 'Click Classes', URL: 'Click URL', TEXT: 'Click Text', ID: 'Click ID', ELEMENT: 'Click Element', TARGET: 'Click Target' };
const URL_PART = { PATH: 'Page Path', URL: 'Page URL', HOST: 'Page Hostname', QUERY: 'Page Query' };

function macroLabel(macro) {
  if (!macro) return 'variable';
  if (macro.function === '__u') return URL_PART[macro.vtp_component] || 'Page URL';
  if (macro.function === '__v') return DL_VARS[macro.vtp_name] || `dataLayer ${macro.vtp_name}`;
  if (macro.function === '__aev') return AEV[macro.vtp_varType] || 'Click';
  if (macro.function === '__f') return 'Referrer';
  if (macro.function === '__e') return 'Event';
  return 'variable';
}

// Disparadores (reglas) que activan una etiqueta, en la forma que da la API de GTM.
function tagTriggers(resource, tagIndex, eventMacros) {
  const macros = resource.macros || [], preds = resource.predicates || [], tags = resource.tags || [];
  const out = [];
  for (const rule of resource.rules || []) {
    const adds = rule.find(part => part[0] === 'add');
    if (!adds || !adds.slice(1).includes(tagIndex)) continue;
    const ifs = rule.filter(part => part[0] === 'if').flatMap(part => part.slice(1)).map(i => preds[i]).filter(Boolean);
    let type = '', custom = '';
    const conditions = [];
    for (const pred of ifs) {
      const ref = isMacroRef(pred.arg0) ? pred.arg0[1] : -1;
      const arg = String(pred.arg1 ?? '');
      if (eventMacros.has(ref)) {
        if (pred.function === '_eq' && AUTO_EVENTS[arg]) type = AUTO_EVENTS[arg];
        else { type = 'customEvent'; custom = arg; }
        continue;
      }
      const macro = macros[ref];
      if (macro?.function === '__v' && macro.vtp_name === 'gtm.triggers') {
        // Disparador de visibilidad: el selector está en su etiqueta de escucha.
        const listener = tags.find(t => t?.function === '__evl' && arg.includes(String(t.vtp_uniqueTriggerId)));
        if (listener?.vtp_elementSelector || listener?.vtp_elementId) conditions.unshift(`elemento ${listener.vtp_elementSelector || listener.vtp_elementId} visible${listener.vtp_onScreenRatio ? ` al ${listener.vtp_onScreenRatio}%` : ''}`);
        continue;
      }
      conditions.push(`${macroLabel(macro)} ${pred.negate ? 'no ' : ''}${OPS[pred.function] || pred.function} ${arg}`.trim());
    }
    if (!type) type = 'pageview';
    if (custom) conditions.unshift(`evento ${custom}`);
    const pageLoad = PAGE_LOAD_TRIGGERS.has(type);
    const label = TRIGGER_LABEL[type] || type;
    out.push({ name: label, type, label, pageLoad, thanks: pageLoad && conditions.some(c => THANKS.test(c)), conditions });
  }
  return out;
}

export function parseGtmContainer(js) {
  const resource = extractResource(js);
  if (!resource) return null;
  const macros = resource.macros || [];
  const eventMacros = new Set(macros.map((m, i) => (m && m.function === '__e' ? i : -1)).filter(i => i >= 0));
  const events = new Map();
  const measurementIds = new Set();
  const ga4Events = [];
  let dynamicTags = 0;
  (resource.tags || []).forEach((tag, index) => {
    if (!tag) return;
    if (tag.function === '__googtag' || tag.function === '__gaawc') {
      const id = tag.vtp_tagId || tag.vtp_measurementId;
      if (typeof id === 'string' && /^G-/.test(id)) measurementIds.add(id);
      return;
    }
    if (tag.function !== '__gaawe') return;
    const override = tag.vtp_measurementIdOverride;
    if (typeof override === 'string' && /^G-/.test(override)) measurementIds.add(override);
    const name = tag.vtp_eventName;
    const paused = tag.paused === true;
    if (typeof name === 'string') {
      add(events, name, { paused, dynamic: false });
      ga4Events.push({ tagName: `GA4 · ${name}`, eventName: name, dynamic: false, paused, triggers: tagTriggers(resource, index, eventMacros), measurementId: typeof override === 'string' ? override : '' });
    } else if (isMacroRef(name)) {
      dynamicTags++;
      for (const n of triggerEventNames(resource, index, eventMacros)) add(events, n, { paused, dynamic: true });
    }
  });
  return {
    version: resource.version || '',
    measurementIds: [...measurementIds],
    events: [...events.values()].sort((a, b) => a.name.localeCompare(b.name)),
    ga4Events,
    dynamicTags
  };
}

function add(map, name, info) {
  const prev = map.get(name);
  if (!prev) map.set(name, { name, ...info });
  else if (prev.paused && !info.paused) map.set(name, { name, ...info });
}
