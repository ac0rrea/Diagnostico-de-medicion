import { createReportsHandler } from '../netlify/functions/reports.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

function memoryStore() {
  const data = new Map(); let etag = 0; const tags = new Map();
  return {
    async get(k, o) { const v = data.get(k); return v === undefined ? null : o?.type === 'json' ? JSON.parse(v) : v; },
    async getWithMetadata(k, o) { const v = await this.get(k, o); return v === null ? null : { data: v, etag: tags.get(k) }; },
    async set(k, v) { data.set(k, v); tags.set(k, String(++etag)); },
    async setJSON(k, v, o = {}) {
      if (o.onlyIfNew && data.has(k)) return { modified: false };
      if (o.onlyIfMatch && tags.get(k) !== o.onlyIfMatch) return { modified: false };
      data.set(k, JSON.stringify(v)); tags.set(k, String(++etag)); return { modified: true };
    },
    async delete(k) { data.delete(k); }, data
  };
}
const code = 'codigo-del-equipo-largo';
const req = (path, { method = 'GET', body, auth = code } = {}) => new Request('https://app.test' + path, {
  method, headers: { ...(auth ? { Authorization: 'Bearer ' + auth } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });

test('informes: publicar, link fijo por sitio, versiones y despublicar', async () => {
  const store = memoryStore();
  const h = createReportsHandler({ openStore: async () => store, accessCode: () => code });
  assert.equal((await h(req('/api/informes', { method: 'POST', body: { site: 'https://a.com', html: '<!doctype html>x' }, auth: 'mal' }))).status, 401);
  const r1 = await (await h(req('/api/informes', { method: 'POST', body: { site: 'https://www.a.com/x', html: '<!doctype html><p>v1', brand: 'A' } }))).json();
  const r2 = await (await h(req('/api/informes', { method: 'POST', body: { site: 'https://a.com', html: '<!doctype html><p>v2' } }))).json();
  assert.equal(r1.url, r2.url);
  assert.equal(r2.version, 2);
  const path = new URL(r1.url).pathname;
  const page = await h(req(path, { auth: '' }));
  assert.match(await page.text(), /v2/);
  assert.match(page.headers.get('X-Robots-Tag'), /noindex/);
  assert.match(await (await h(req(path + '?v=1', { auth: '' }))).text(), /v1/);
  assert.equal((await h(req('/informe/' + 'x'.repeat(24), { auth: '' }))).status, 200); // página "no existe"
  const list = await (await h(req('/api/informes'))).json();
  assert.equal(list.reports[0].site, 'a.com');
  assert.equal(list.reports[0].brand, 'A');
  for (let i = 0; i < 12; i++) await h(req('/api/informes', { method: 'POST', body: { site: 'https://a.com', html: '<!doctype html>' + i } }));
  assert.equal([...store.data.keys()].filter(k => k.includes('/')).length, 10);
  const token = path.split('/').pop();
  assert.equal((await h(req('/api/informes?token=' + token, { method: 'DELETE' }))).status, 200);
  assert.match(await (await h(req(path, { auth: '' }))).text(), /no existe/);
  assert.equal((await h(req('/api/informes', { method: 'POST', body: { site: 'nada', html: '<!doctype html>' } }))).status, 400);
});
