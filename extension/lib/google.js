// Conexión de solo lectura con Google Analytics 4 y Google Tag Manager.
// El acceso se pide con la cuenta de Google de quien revisa; el permiso vive en la memoria de la
// sesión del navegador y se borra al desconectar o al cerrar Chrome.
import { GOOGLE_CLIENT_ID } from '../config.js';
import { analyzeGtmVersion, summarizeGa4 } from './suite.js';

const SCOPES = ['https://www.googleapis.com/auth/analytics.readonly', 'https://www.googleapis.com/auth/tagmanager.readonly'];
const ADMIN = 'https://analyticsadmin.googleapis.com/v1beta';
const DATA = 'https://analyticsdata.googleapis.com/v1beta';
const GTM = 'https://www.googleapis.com/tagmanager/v2';
const MAX_PROPERTIES = 60; // propiedades que se revisan para encontrar la del sitio

export async function clientId() {
  const { googleClientId } = await chrome.storage.local.get('googleClientId');
  return googleClientId || GOOGLE_CLIENT_ID;
}

export const redirectUri = () => chrome.identity.getRedirectURL();

export async function getToken() {
  const { googleToken } = await chrome.storage.session.get('googleToken');
  return googleToken && googleToken.expires > Date.now() + 60000 ? googleToken : null;
}

export async function connect() {
  const id = await clientId();
  if (!id) throw new Error('Falta el ID de cliente de Google. Cargalo en "Configurar conexión".');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: id, response_type: 'token', redirect_uri: redirectUri(),
    scope: SCOPES.join(' '), prompt: 'select_account', include_granted_scopes: 'true'
  });
  const back = await chrome.identity.launchWebAuthFlow({ url: url.href, interactive: true });
  const params = new URLSearchParams(new URL(back).hash.slice(1));
  if (params.get('error')) throw new Error(`Google rechazó el acceso: ${params.get('error')}`);
  const token = { value: params.get('access_token'), expires: Date.now() + Number(params.get('expires_in') || 3600) * 1000, scope: params.get('scope') || '' };
  if (!token.value) throw new Error('Google no devolvió el permiso.');
  await chrome.storage.session.set({ googleToken: token });
  return token;
}

export async function disconnect() {
  const token = await getToken();
  await chrome.storage.session.remove('googleToken');
  if (token) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token.value)}`, { method: 'POST' }).catch(() => {});
}

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function api(url, body) {
  const token = await getToken();
  if (!token) throw new ApiError(401, 'La conexión con Google venció. Volvé a conectar.');
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token.value}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, explain(res.status, data?.error?.message));
  return data;
}

function explain(status, message = '') {
  if (status === 401) return 'La conexión con Google venció. Volvé a conectar.';
  if (status === 403 && /has not been used|disabled/i.test(message)) return 'La API no está habilitada en el proyecto de Google Cloud de la extensión.';
  if (status === 403) return 'La cuenta conectada no tiene acceso.';
  if (status === 404) return 'La cuenta conectada no tiene acceso o no existe.';
  if (status === 429) return 'Google limitó las consultas por un rato. Probá de nuevo en unos minutos.';
  return message || `Error ${status}`;
}

/** Propiedades de GA4 a las que accede la cuenta, con el nombre de cuenta. */
export async function listProperties() {
  const out = [];
  let pageToken = '';
  do {
    const data = await api(`${ADMIN}/accountSummaries?pageSize=200${pageToken ? `&pageToken=${pageToken}` : ''}`);
    for (const acc of data.accountSummaries || []) {
      for (const p of acc.propertySummaries || []) out.push({ id: p.property, name: p.displayName, account: acc.displayName });
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken && out.length < 2000);
  return out;
}

/** Busca la propiedad que tiene un flujo web con alguno de los IDs de medición del sitio. */
export async function findProperty(measurementIds, host = '') {
  const props = await listProperties();
  const words = host.replace(/^www\./, '').split('.')[0].toLowerCase();
  const ranked = [...props].sort((a, b) => score(b) - score(a));
  function score(p) { return words && `${p.name} ${p.account}`.toLowerCase().includes(words) ? 1 : 0; }
  for (const p of ranked.slice(0, MAX_PROPERTIES)) {
    const data = await api(`${ADMIN}/${p.id}/dataStreams?pageSize=50`).catch(() => null);
    const stream = (data?.dataStreams || []).find(s => measurementIds.includes(s.webStreamData?.measurementId));
    if (stream) return { ...p, measurementId: stream.webStreamData.measurementId, stream: stream.displayName, defaultUri: stream.webStreamData.defaultUri };
  }
  return { notFound: true, checked: Math.min(ranked.length, MAX_PROPERTIES), total: props.length };
}

const EVENT_REPORT = { dimensions: [{ name: 'eventName' }], metrics: [{ name: 'eventCount' }], limit: 500 };

export async function readGa4(property) {
  const [history, realtime, keyEvents, purchase] = await Promise.all([
    api(`${DATA}/${property.id}:runReport`, { ...EVENT_REPORT, dateRanges: [{ startDate: '28daysAgo', endDate: 'today' }] }),
    api(`${DATA}/${property.id}:runRealtimeReport`, EVENT_REPORT).catch(() => null),
    api(`${ADMIN}/${property.id}/keyEvents?pageSize=200`).catch(() => null),
    api(`${DATA}/${property.id}:runReport`, {
      dateRanges: [{ startDate: '28daysAgo', endDate: 'today' }], dimensions: [{ name: 'transactionId' }],
      metrics: [{ name: 'eventCount' }, { name: 'purchaseRevenue' }], limit: 1000,
      dimensionFilter: { filter: { fieldName: 'eventName', stringFilter: { value: 'purchase' } } }
    }).catch(() => null)
  ]);
  return summarizeGa4({ property, history, realtime, keyEvents, purchase });
}

export async function readGtm(publicId, conversionPattern) {
  const container = await api(`${GTM}/accounts/containers:lookup?tagId=${encodeURIComponent(publicId)}`);
  const version = await api(`${GTM}/${container.path}/versions:live`);
  const changes = [];
  const ws = await api(`${GTM}/${container.path}/workspaces`).catch(() => null);
  for (const w of (ws?.workspace || []).slice(0, 5)) {
    const status = await api(`${GTM}/${w.path}/status`).catch(() => null);
    for (const c of status?.workspaceChange || []) changes.push({ workspace: w.name, change: c.changeStatus, name: c.tag?.name || c.trigger?.name || c.variable?.name || '' });
  }
  return { name: container.name, path: container.path, url: container.tagManagerUrl || '', ...analyzeGtmVersion(version, { changes, conversionPattern }), changes: changes.slice(0, 20) };
}
