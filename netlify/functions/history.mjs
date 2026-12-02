import { createHash, timingSafeEqual } from 'node:crypto';

const STORE = 'weare-medicion-historial';
const KEY = 'resumenes-v1';
const LIMIT = 100;
const allowedStates = new Set(['Correcto','Parcial','Con errores','No detectado','No verificable','No aplica']);
const controlKeys = ['consent','ga4','purchase','gtm','clarity','pixel','capi'];
const platforms = new Set(['Tiendanube','Shopify','VTEX','Magento / Adobe Commerce','Headless','Otra / por confirmar']);
const sha256 = value => createHash('sha256').update(value).digest();
const response = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const field = (value,max) => typeof value === 'string' ? value.trim().slice(0,max) : '';

function summarize(input) {
  const id = field(input?.id,36);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw Error('Identificador inválido.');
  const brand = field(input.brand,100);
  const owner = field(input.owner,100);
  if (!brand || !owner) throw Error('Completar marca y nombre.');
  const url = new URL(field(input.url,350));
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port) throw Error('URL inválida.');
  const states = Object.fromEntries(controlKeys
    .filter(key => allowedStates.has(input.states?.[key]))
    .map(key => [key,input.states[key]]));
  return {id,brand,owner,site:url.origin,
    platform:platforms.has(input.platform) ? input.platform : '',
    states,updatedAt:new Date().toISOString()};
}

async function defaultStore() {
  const {getStore} = await import('@netlify/blobs');
  return getStore({name:STORE,consistency:'strong'});
}
export function createHistoryHandler({openStore=defaultStore, accessCode=()=>process.env.HISTORY_ACCESS_CODE}={}) {
  return async request => {
    if (!['GET','POST'].includes(request.method)) return response({error:'Método no admitido.'},405);
    const secret = accessCode();
    if (!secret || secret.length < 16) return response({error:'El historial compartido todavía no está configurado en Netlify.'},503);
    const auth = request.headers.get('Authorization') ?? '';
    if (auth.length > 600 || !timingSafeEqual(sha256(auth),sha256('Bearer '+secret))) {
      return response({error:'Ingresar el código de acceso del equipo.'},401);
    }
    let record;
    if (request.method === 'POST') {
      if (!request.headers.get('Content-Type')?.startsWith('application/json')) return response({error:'Formato no admitido.'},415);
      try {
        const raw = await request.text();
        if (raw.length > 6000) return response({error:'El resumen supera el tamaño permitido.'},413);
        record = summarize(JSON.parse(raw));
      } catch { return response({error:'Revisar el sitio, la marca y el nombre antes de guardar.'},400); }
    }
    try {
      const store = await openStore();
      if (!record) return response({records:(await store.get(KEY,{type:'json'})) ?? [],limit:LIMIT});
      for (let attempt=0;attempt<5;attempt++) {
        const current = await store.getWithMetadata(KEY,{type:'json'});
        const records = [record,...(current?.data ?? []).filter(entry => entry.id !== record.id)].slice(0,LIMIT);
        const options = current ? {onlyIfMatch:current.etag} : {onlyIfNew:true};
        const {modified} = await store.setJSON(KEY,records,options);
        if (modified) return response({record});
      }
      return response({error:'Hubo otros guardados al mismo tiempo. Volver a intentar.'},409);
    } catch {
      return response({error:'El almacenamiento de Netlify no respondió. Volver a intentar o descargar el informe.'},503);
    }
  };
}
export default createHistoryHandler();

