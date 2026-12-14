// Informes de la extensión publicados como link.
// POST /api/informes (con el código del equipo): guarda el HTML y devuelve un link fijo por sitio.
// GET /informe/<token>: muestra la última versión (o ?v=<n> para una anterior). El token es largo y aleatorio.
// GET /api/informes (con el código): lista los informes publicados.
// DELETE /api/informes?token=<token> (con el código): despublica.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const STORE = 'weare-informes';
const INDEX = 'indice-v1';
const KEEP = 10;
const MAX = 2_000_000;
const sha256 = v => createHash('sha256').update(v).digest();
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const field = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

async function defaultStore() {
  const { getStore } = await import('@netlify/blobs');
  return getStore({ name: STORE, consistency: 'strong' });
}

export function siteOf(raw) {
  const u = new URL(field(raw, 350));
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) throw Error('URL inválida.');
  return u.hostname.replace(/^www\./, '').toLowerCase();
}

function page(html) {
  return new Response(html, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; frame-ancestors 'none'"
  } });
}

const notFound = () => page('<!doctype html><meta charset="utf-8"><title>Informe no disponible</title><body style="font:16px system-ui;background:#030508;color:#f2f4f7;padding:40px">Este informe no existe o se despublicó.</body>');

export function createReportsHandler({ openStore = defaultStore, accessCode = () => process.env.HISTORY_ACCESS_CODE, now = () => new Date() } = {}) {
  const authorized = request => {
    const secret = accessCode();
    if (!secret || secret.length < 16) return 'missing';
    const auth = request.headers.get('Authorization') ?? '';
    return auth.length <= 600 && timingSafeEqual(sha256(auth), sha256('Bearer ' + secret)) ? 'ok' : 'denied';
  };
  return async request => {
    const url = new URL(request.url);
    const view = url.pathname.match(/^\/informe\/([A-Za-z0-9_-]{20,64})\/?$/);
    try {
      const store = await openStore();
      // Vista pública por link.
      if (view && request.method === 'GET') {
        const index = (await store.get(INDEX, { type: 'json' })) ?? {};
        const entry = Object.values(index).find(e => e.token === view[1]);
        if (!entry) return notFound();
        const v = Number(url.searchParams.get('v')) || entry.versions[0]?.n;
        if (!entry.versions.some(x => x.n === v)) return notFound();
        const html = await store.get(`${entry.token}/${v}`);
        return html ? page(html) : notFound();
      }
      if (view) return json({ error: 'Método no admitido.' }, 405);

      const auth = authorized(request);
      if (auth === 'missing') return json({ error: 'Falta configurar el código del equipo en Netlify (HISTORY_ACCESS_CODE).' }, 503);
      if (auth === 'denied') return json({ error: 'El código del equipo no coincide.' }, 401);
      const base = `${url.origin}/informe/`;

      if (request.method === 'GET') {
        const index = (await store.get(INDEX, { type: 'json' })) ?? {};
        const list = Object.entries(index).map(([site, e]) => ({ site, brand: e.brand, url: base + e.token, updatedAt: e.versions[0]?.at, versions: e.versions.length }))
          .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
        return json({ reports: list });
      }

      if (request.method === 'DELETE') {
        const token = field(url.searchParams.get('token'), 64);
        for (let attempt = 0; attempt < 5; attempt++) {
          const cur = await store.getWithMetadata(INDEX, { type: 'json' });
          const index = cur?.data ?? {};
          const site = Object.keys(index).find(s => index[s].token === token);
          if (!site) return json({ error: 'No existe.' }, 404);
          const entry = index[site];
          delete index[site];
          const { modified } = await store.setJSON(INDEX, index, { onlyIfMatch: cur.etag });
          if (modified) { await Promise.all(entry.versions.map(x => store.delete(`${token}/${x.n}`))); return json({ ok: true }); }
        }
        return json({ error: 'Hubo otros cambios al mismo tiempo. Volver a intentar.' }, 409);
      }

      if (request.method !== 'POST') return json({ error: 'Método no admitido.' }, 405);
      if (!request.headers.get('Content-Type')?.startsWith('application/json')) return json({ error: 'Formato no admitido.' }, 415);
      const raw = await request.text();
      if (raw.length > MAX) return json({ error: 'El informe supera el tamaño permitido.' }, 413);
      let site, html, brand;
      try {
        const body = JSON.parse(raw);
        site = siteOf(body.site);
        html = typeof body.html === 'string' ? body.html : '';
        brand = field(body.brand, 100);
        if (!/^<!doctype html>/i.test(html)) throw Error();
      } catch { return json({ error: 'Falta el sitio o el informe.' }, 400); }

      for (let attempt = 0; attempt < 5; attempt++) {
        const cur = await store.getWithMetadata(INDEX, { type: 'json' });
        const index = cur?.data ?? {};
        const entry = index[site] ?? { token: randomBytes(18).toString('base64url'), versions: [] };
        const n = (entry.versions[0]?.n || 0) + 1;
        const at = now().toISOString();
        const dropped = entry.versions.slice(KEEP - 1);
        const next = { ...entry, brand: brand || entry.brand || '', versions: [{ n, at }, ...entry.versions.slice(0, KEEP - 1)] };
        await store.set(`${entry.token}/${n}`, html);
        const { modified } = await store.setJSON(INDEX, { ...index, [site]: next }, cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true });
        if (modified) {
          await Promise.all(dropped.map(x => store.delete(`${entry.token}/${x.n}`)));
          return json({ url: base + entry.token, version: n, site });
        }
        await store.delete(`${entry.token}/${n}`);
      }
      return json({ error: 'Hubo otros guardados al mismo tiempo. Volver a intentar.' }, 409);
    } catch {
      return json({ error: 'El almacenamiento de Netlify no respondió. Volver a intentar.' }, 503);
    }
  };
}

export default createReportsHandler();
export const config = { path: ['/informe/*', '/api/informes'] };
