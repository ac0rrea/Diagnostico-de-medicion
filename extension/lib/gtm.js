// Lectura del contenedor GTM publicado (gtm.js) para listar los eventos GA4 configurados.
// No ejecuta el contenedor: lee su definición ("resource").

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

export function parseGtmContainer(js) {
  const resource = extractResource(js);
  if (!resource) return null;
  const macros = resource.macros || [];
  const eventMacros = new Set(macros.map((m, i) => (m && m.function === '__e' ? i : -1)).filter(i => i >= 0));
  const events = new Map();
  const measurementIds = new Set();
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
    } else if (isMacroRef(name)) {
      dynamicTags++;
      for (const n of triggerEventNames(resource, index, eventMacros)) add(events, n, { paused, dynamic: true });
    }
  });
  return {
    version: resource.version || '',
    measurementIds: [...measurementIds],
    events: [...events.values()].sort((a, b) => a.name.localeCompare(b.name)),
    dynamicTags
  };
}

function add(map, name, info) {
  const prev = map.get(name);
  if (!prev) map.set(name, { name, ...info });
  else if (prev.paused && !info.paused) map.set(name, { name, ...info });
}
