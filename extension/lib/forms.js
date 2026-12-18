// Embudo de formularios: qué pasos tiene cada formulario, qué se mide en cada uno y qué falta implementar.
import { LEAD_CONVERSION } from './baseline.js';

const STEP_EVENT = /form_step|step|paso/i;
const STOP_TEXT = {
  final: 'frenó antes del envío final', otp: 'el paso pide un código de verificación', validation: 'el sitio no aceptó los datos de prueba',
  stuck: 'no avanzó al tocar el botón', captcha: 'el sitio volvió al mismo paso sin mostrar error (probablemente el reCAPTCHA frenó la prueba automática)', no_button: 'no encontré el botón para avanzar', error: 'no se pudo completar', limit: 'demasiados pasos'
};
const slug = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

/** Nombre sugerido para form_name, a partir de la plantilla (subdominio + ruta, sin números). */
export function formName(form) {
  const [host, ...path] = (form.template || '').split('/');
  const sub = host.split('.').length > 2 ? host.split('.')[0] : '';
  const words = path.filter(p => p && p !== '#').map(p => p.replace(/\.(html?|php|aspx?)$/, '').replace(/#/g, ''));
  const tokens = slug([sub, ...words].filter(Boolean).join('_').replace(/(\b\w+)[-_]\1\b/gi, '$1')).split('_').filter(Boolean);
  return [...new Set(tokens)].join('_').slice(0, 40) || slug(form.heading) || 'formulario';
}

export function formTitle(form) {
  // Un título genérico de una sola palabra ("CONTRATACIÓN") dice menos que el de la página.
  const generic = !form.heading || form.heading.length > 40 || !/\s/.test(form.heading.trim());
  let t = ((generic ? form.title : form.heading) || form.url).replace(/^[^|]+\|\s*/, '').trim();
  t = t.charAt(0).toUpperCase() + (t === t.toUpperCase() ? t.slice(1).toLowerCase() : t.slice(1));
  // Varias variantes (un formulario por plan): se saca el nombre del plan.
  if (form.variants > 1) return `${t.split(/\s[-–]\s/)[0]} · ${form.variants} variantes`;
  return t;
}

/**
 * forms: session.forms (del recorrido). hits: eventos que llegaron a GA4.
 * history: eventos de GA4 en 28 días (si se conectó la cuenta).
 */
/** Acceso de clientes (login): no es un formulario de captación y no lleva conversión. */
export const isLogin = form => /sign-?in|log-?in|\/auth\b|ingresar|iniciar-?sesi|mi-?cuenta/i.test(form.url || '') || (form.steps || []).some(s => (s.fields || []).some(f => f.type === 'password'));

export function analyzeForms({ forms = [], hits = [], history = null, mainIds = [] }) {
  forms = forms.filter(f => !isLogin(f));
  const stepEventsInGa4 = history ? Object.keys(history).filter(n => STEP_EVENT.test(n) && history[n] > 0) : [];
  const stepEventsSeen = [...new Set(hits.map(h => h.name).filter(n => STEP_EVENT.test(n)))];
  const stepEvents = [...new Set([...stepEventsSeen, ...stepEventsInGa4])];
  return forms.map(form => {
    const name = formName(form);
    const loadEvents = form.events || [];
    const ga4Ids = [...new Set((form.sentToGa4 || []).map(e => e.split('@')[1]).filter(Boolean))];
    const conversionAtLoad = loadEvents.filter(n => LEAD_CONVERSION.test(n) && !/^form_(start|submit)$/.test(n));
    const multi = form.totalSteps > 1;
    const known = form.steps.filter(s => !s.noFields || s.label);
    // Si los pasos están en el menú pero el formulario dice "Paso 1 de 4", se completan los que faltan.
    const steps = [...known];
    for (let i = steps.length; i < form.totalSteps; i++) steps.push({ label: `Paso ${i + 1}`, fields: [], noFields: true, unknown: true });
    const walk = form.walk;
    const noise = e => /^(page_view|user_engagement|scroll|session_start|first_visit)$/.test(e);
    if (walk) for (let i = steps.length; i < walk.steps.length; i++) if (!walk.steps[i].submit) steps.push({ label: walk.steps[i].label, fields: [], noFields: true, unknown: true });
    const rows = steps.map((s, i) => {
      const n = i + 1;
      let state, note;
      const reached = walk?.steps[i];
      if (reached && reached.label && /^Paso \d+$/.test(s.label) && !/^Paso \d+$/.test(reached.label)) s = { ...s, label: reached.label };
      if (reached && n > 1) {
        const evs = (reached.events || []).filter(e => !conversionAtLoad.includes(e));
        const real = evs.filter(e => !noise(e));
        const newPage = reached.url && walk.steps[i - 1]?.url && reached.url !== walk.steps[i - 1].url && evs.includes('page_view');
        if (real.length) { state = 'ok'; note = `Al llegar se disparó ${real.join(', ')}.`; }
        else if (newPage) { state = 'maybe'; note = 'Solo llega page_view de una URL distinta: se puede armar el embudo por URL, pero conviene un evento propio.'; }
        else { state = 'no'; note = 'Llegamos a este paso con datos de prueba y GA4 no recibió nada.'; }
      } else if (n === 1) {
        const seen = loadEvents.filter(e => e !== 'page_view' && !conversionAtLoad.includes(e) && !/^(gtm\.|scroll|user_engagement)/.test(e));
        state = loadEvents.includes('page_view') || seen.length ? 'ok' : 'no';
        note = state === 'ok' ? `Se ve la apertura${seen.length ? ` (${seen.join(', ')})` : ' (page_view)'}.` : 'No llega ningún evento al abrir el formulario.';
      } else if (stepEvents.length) {
        state = 'maybe';
        note = `Hay eventos de pasos en GA4 (${stepEvents.join(', ')}); confirmar que cubren este paso.`;
      } else {
        state = 'no';
        note = walk ? `No se llegó a este paso en la prueba${walk.stop && walk.stop !== 'submitted' ? ` (${STOP_TEXT[walk.stop] || walk.stop})` : ''}.` : 'No se mide: GA4 no recibe nada al llegar a este paso.';
      }
      const detail = s.unknown ? 'se ve al avanzar' : (s.fields || []).length ? '' : /confirm|resumen|gracias/i.test(s.label) ? 'resumen y envío' : /^firma/i.test(s.label) && form.signature ? 'firma en pantalla' : 'sin campos propios';
      return { n, label: s.label, detail, fields: (s.fields || []).length, fieldLabels: (s.fields || []).map(f => f.label).slice(0, 8), options: s.options || 0, button: s.button || '', state, note };
    });
    const submitStep = walk?.steps.find(x => x.submit);
    if (submitStep) {
      const conv = (submitStep.events || []).filter(e => LEAD_CONVERSION.test(e) || /^(generate_lead|purchase|form_submit)$/.test(e));
      rows.push({ n: rows.length + 1, label: 'Envío', detail: 'enviado con datos de prueba', fields: 0, fieldLabels: [], options: 0, button: '', state: conv.length ? 'ok' : 'no',
        note: conv.length ? `Al enviar se disparó ${conv.join(', ')}.` : 'Se envió con datos de prueba y no llegó ninguna conversión a GA4.' });
    }
    const issues = [];
    const walked = walk ? walk.steps.flatMap(x => x.events || []) : [];
    if (walk && walk.steps.length > 1 && !walked.includes('form_start')) issues.push({ light: 'warn', text: 'Completamos campos y no se disparó form_start.' });
    if (walk && walk.stop && !['submitted', 'final'].includes(walk.stop)) issues.push({ light: 'idle', text: `La prueba llegó hasta el paso ${walk.steps.length}: ${STOP_TEXT[walk.stop] || walk.stop}${walk.errors?.length ? ` ("${walk.errors.join('", "')}")` : ''}.` });
    if (walk?.stop === 'final') issues.push({ light: 'idle', text: `Se completaron todos los pasos con datos de prueba y se frenó antes de "${walk.button || 'enviar'}".` });
    if (submitStep && rows[rows.length - 1].state !== 'ok') issues.push({ light: 'bad', text: 'Al enviar con datos de prueba no llegó ninguna conversión a GA4.' });
    // Una conversión que se dispara en un paso intermedio cuenta gente que no terminó.
    const early = walk ? walk.steps.filter((x, i) => i > 0 && !x.submit).flatMap(x => (x.events || []).filter(e => (LEAD_CONVERSION.test(e) || /^(generate_lead|purchase)$/.test(e)) && !/^form_(start|submit)$/.test(e) && !conversionAtLoad.includes(e)).map(e => ({ e, label: x.label }))) : [];
    for (const { e, label } of early.filter((x, i, arr) => arr.findIndex(y => y.e === x.e) === i)) issues.push({ light: 'bad', text: `${e} se dispara al llegar a "${label}", antes de enviar: cuenta como conversión a quien no terminó el formulario.` });
    if (conversionAtLoad.length) issues.push({ light: 'bad', text: `${conversionAtLoad.join(', ')} se dispara apenas se abre el formulario, antes de completar nada: cuenta conversiones que no existieron.` });
    const blindSteps = rows.filter(r => r.n > 1 && r.state === 'no' && r.label !== 'Envío').length;
    if (multi && !stepEvents.length && (!walk || blindSteps)) issues.push({ light: 'bad', text: `Tiene ${steps.length} pasos y GA4 no recibe ningún evento entre el primero y el envío: no se puede saber en qué paso abandona la gente.` });
    const otherProps = ga4Ids.filter(id => mainIds.length && !mainIds.includes(id));
    const mixed = otherProps.length && ga4Ids.some(id => mainIds.includes(id));
    if (mixed) issues.push({ light: 'warn', text: `Envía datos a la propiedad del sitio principal y a otra (${otherProps.join(', ')}): el embudo queda repartido entre dos propiedades.` });
    else if (otherProps.length) issues.push({ light: 'idle', text: `Se mide en una propiedad propia (${otherProps.join(', ')}), distinta de la del sitio principal: todo el embudo del formulario tiene que quedar en esa propiedad.` });
    if (form.perStepServer) issues.push({ light: 'idle', text: 'Cada "Siguiente" envía los datos al servidor y carga otra página.' });
    if (form.files || form.signature) issues.push({ light: 'idle', text: `Pide ${[form.files && 'archivos (fotos)', form.signature && 'firma'].filter(Boolean).join(' y ')}: son pasos donde suele haber más abandono.` });
    const order = { bad: 0, warn: 1, idle: 2 };
    issues.sort((a, b) => order[a.light] - order[b.light]);
    return { ...form, name, title: formTitle(form), rows, issues, conversionAtLoad, ga4Ids, multi, spec: buildSpec(name, rows, form) };
  });
}

/** Especificación lista para implementar: dataLayer por paso y configuración de GTM/GA4. */
function buildSpec(name, allRows, form) {
  // El envío no es un paso: se mide con la conversión.
  const rows = allRows.filter(r => r.label !== 'Envío');
  const total = rows.length;
  const pushes = rows.map(r => ({
    when: r.n === 1 ? 'Al mostrarse el formulario (paso 1)' : `Al mostrarse el paso ${r.n} (después de validar el anterior)`,
    code: `dataLayer.push({ event: 'form_step', form_name: '${name}', step_number: ${r.n}, step_name: '${slug(r.label) || `paso_${r.n}`}', total_steps: ${total} });`
  }));
  pushes.push({
    when: 'Cuando el servidor confirma el envío (no al tocar el botón)',
    code: `dataLayer.push({ event: 'generate_lead', form_name: '${name}', value: 0, currency: 'ARS' }); // value: precio del plan, si aplica`
  });
  return {
    pushes,
    gtm: [
      'Variables de capa de datos: form_name, step_number, step_name, total_steps.',
      'Disparador: Evento personalizado "form_step". Otro: Evento personalizado "generate_lead".',
      'Etiquetas GA4 de evento: form_step (con los 4 parámetros) y generate_lead (con form_name, value, currency).',
      'Sacar los disparadores de conversión que se activan al cargar la página.'
    ],
    ga4: [
      'Dimensiones personalizadas (evento): form_name, step_name. Métrica o dimensión: step_number.',
      'Marcar generate_lead como evento clave.',
      `Exploración de embudo: form_step con step_number = 1…${total} y generate_lead al final, filtrando form_name = ${name}.`
    ],
    rules: 'Sin datos personales en el dataLayer (nombre, DNI, email ni teléfono).'
  };
}
