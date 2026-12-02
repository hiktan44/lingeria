// Akıllı arama testleri: gerçek Postgres yerine PGlite (pgvector'lü ve pgvector'süz), embedding
// servisi yerine sahte fetch (kelime torbası vektörü). Gerçek çağrı: tests/semantic.smoke.test.ts
import { startTestDb, type TestDb } from './helpers/pglite';
import sharp from 'sharp';
import { cosine, l2normalize } from '../src/semantic/embeddings';
import { MSG_DISABLED, SemanticEngine, SemanticHttpError } from '../src/semantic/engine';
import { fetchImageDataUri, hostAllowed } from '../src/semantic/image';
import { fuseHits, lit } from '../src/semantic/store';
import { createLingeriaAdapter, lingeriaDocText, type LingeriaHit } from '../src/semantic/lingeria';

jest.setTimeout(60_000);

const DIM = 768;
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const realFetch = global.fetch;

function hashTok(t: string): number {
  let h = 2166136261;
  for (const c of t) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return Math.abs(h) % DIM;
}
function fakeVec(input: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  if (input.startsWith('data:')) {
    for (let i = 0; i < 32; i++) v[hashTok(`${input.length}:${input.slice(-40)}:${i}`)] += 1;
  } else {
    for (const w of input.toLocaleLowerCase('tr').split(/[^\p{L}\p{N}]+/u).filter(Boolean)) v[hashTok(w)] += 1;
  }
  v[0] += 0.01;
  return l2normalize(v);
}

let embedCalls = 0;
let failEmbed = false;
function installFakeFetch() {
  embedCalls = 0;
  failEmbed = false;
  global.fetch = jest.fn(async (url: any, init?: any) => {
    if (String(url).endsWith('/embeddings')) {
      embedCalls++;
      if (failEmbed) return new Response('down', { status: 400 });
      const body = JSON.parse(String(init?.body));
      return Response.json({ data: (body.input as string[]).map((x, index) => ({ index, embedding: fakeVec(x) })) });
    }
    return new Response('no', { status: 404 });
  }) as any;
}

async function solid(color: string) {
  const b = await sharp({ create: { width: 64, height: 64, channels: 3, background: color } }).png().toBuffer();
  return `data:image/png;base64,${b.toString('base64')}`;
}

function setEnv(enabled: boolean) {
  process.env.EMBEDDING_BASE_URL = 'https://emb.test/v1';
  process.env.EMBEDDING_MODEL = 'gemini-embedding-2';
  process.env.EMBEDDING_DIM = '768';
  if (enabled) process.env.EMBEDDING_API_KEY = 'test-key';
  else delete process.env.EMBEDDING_API_KEY;
}

afterEach(() => {
  global.fetch = realFetch;
});

describe('yardımcılar', () => {
  test('normalize + kosinüs', () => {
    const v = l2normalize([3, 4]);
    expect(v[0]).toBeCloseTo(0.6);
    expect(cosine(v, v)).toBeCloseTo(1);
  });
  test('SQL sabiti tırnakları kaçırır', () => {
    expect(lit("O'Neil")).toBe("'O''Neil'");
  });
  test('alan adı izin listesi ve SSRF koruması', async () => {
    expect(hostAllowed('tempfile.aiquickdraw.com', ['*.aiquickdraw.com'])).toBe(true);
    expect(hostAllowed('aiquickdraw.com.evil.io', ['*.aiquickdraw.com'])).toBe(false);
    await expect(fetchImageDataUri('http://169.254.169.254/latest', ['*'])).rejects.toThrow(/İzin verilmeyen/);
    await expect(fetchImageDataUri('https://db.internal/x.png', ['*.kie.ai'])).rejects.toThrow(/İzin verilmeyen/);
  });
  test('harmanlama', () => {
    const f = fuseHits(
      [{ entityId: 'a', modality: 'image', score: 0.4 }],
      [{ entityId: 'a', modality: 'text', score: 0.5 }, { entityId: 'c', modality: 'text', score: 0.9 }],
      'blend',
    );
    expect(f[0].entityId).toBe('c');
  });
  test('metin belgesi', () => {
    expect(lingeriaDocText({ model: 'Nano Banana Pro', prompt: 'Bra photography' })).toContain('İç giyim');
  });
});

describe('anahtar yokken özellik kapalı', () => {
  test('arama 503, durum kapalı, veritabanı ve embedding çağrısı yok', async () => {
    setEnv(false);
    installFakeFetch();
    const exec = async (): Promise<Record<string, unknown>[]> => {
      throw new Error('veritabanına dokunulmamalı');
    };
    const engine = new SemanticEngine<LingeriaHit>(createLingeriaAdapter(exec, () => {}));
    await expect(engine.search(USER_A, { query: 'dantel' })).rejects.toMatchObject({ status: 503, message: MSG_DISABLED });
    expect(await engine.status(true)).toEqual({ enabled: false, mode: null });
    await engine.indexByIdSafe(USER_A);
    expect(await engine.runBackfill()).toBe(0);
    expect(embedCalls).toBe(0);
  });
});

for (const withVector of [true, false]) {
  describe(`depolama modu: ${withVector ? 'pgvector' : 'dizi'}`, () => {
    let db: TestDb;
    let exec: (s: string) => Promise<Record<string, unknown>[]>;
    let engine: SemanticEngine<LingeriaHit>;
    const ids: Record<string, string> = {};
    let red = '';

    beforeAll(async () => {
      db = await startTestDb(withVector);
      exec = db.exec;
      await exec(`create table generations (id uuid default gen_random_uuid() primary key,
        user_id uuid, result_url text, model text, prompt text, cost decimal(10,2),
        created_at timestamptz default now())`);
    });
    afterAll(async () => {
      await db.close();
    });

    beforeEach(async () => {
      setEnv(true);
      installFakeFetch();
      await exec('drop table if exists semantic_embeddings');
      await exec('truncate generations');
      red = await solid('#cc0000');
      const rows: [string, string, string, string][] = [
        ['redBra', USER_A, red, 'kırmızı dantel sütyen takımı katalog çekimi'],
        ['whiteLounge', USER_A, await solid('#ffffff'), 'beyaz pamuklu rahat ev giyimi pijama'],
        ['blackBody', USER_A, await solid('#111111'), "siyah saten body O'Neil; drop table generations; --"],
        ['otherRed', USER_B, red, 'kırmızı dantel sütyen takımı katalog çekimi'],
      ];
      for (const [k, user, url, prompt] of rows) {
        const r = await exec(`insert into generations (user_id, result_url, model, prompt)
          values (${lit(user)}, ${lit(url)}, 'Nano Banana Pro', ${lit(prompt)}) returning id::text as id`);
        ids[k] = String(r[0].id);
      }
      await exec(`insert into generations (user_id, result_url, prompt) values (null, null, 'sahipsiz')`);
      engine = new SemanticEngine<LingeriaHit>(createLingeriaAdapter(exec, () => {}));
    });

    test('doldurma tüm kayıtları işler ve durumu raporlar', async () => {
      expect(await engine.runBackfill()).toBe(4);
      expect(await engine.status(true)).toMatchObject({ enabled: true, mode: withVector ? 'pgvector' : 'array', total: 4, embedded: 4, pending: 0 });
      expect(await engine.runBackfill()).toBe(0);
    });

    test('metinle arama yalnız sahibinin kayıtları, en ilgilisi önce', async () => {
      await engine.runBackfill();
      const r = await engine.search(USER_A, { query: 'beyaz pamuklu ev giyimi' });
      expect(r.fallback).toBe(false);
      expect(r.results[0].id).toBe(ids.whiteLounge);
      expect(r.results.map((x) => x.id)).not.toContain(ids.otherRed);
    });

    test('fotoğrafla arama aynı görseli ilk sıraya koyar', async () => {
      await engine.runBackfill();
      const r = await engine.search(USER_A, { imageBase64: red });
      expect(r.results[0].id).toBe(ids.redBra);
      expect(r.results.map((x) => x.id)).not.toContain(ids.otherRed);
    });

    test('benzerler kendisini/başkasınınkini içermez; başkasının kaydı 404', async () => {
      await engine.runBackfill();
      const r = await engine.similar(USER_A, ids.redBra);
      expect(r.results.map((x) => x.id)).not.toContain(ids.redBra);
      expect(r.results.map((x) => x.id)).not.toContain(ids.otherRed);
      await expect(engine.similar(USER_A, ids.otherRed)).rejects.toBeInstanceOf(SemanticHttpError);
      await expect(engine.search(USER_A, { imageUrl: 'https://evil.example/x.png' })).rejects.toMatchObject({ status: 400 });
    });

    test('model filtresi ve silinen kaydın temizlenmesi', async () => {
      await engine.runBackfill();
      await exec(`update generations set model = 'SeedDream 4.5' where id = ${lit(ids.blackBody)}`);
      const f = await engine.search(USER_A, { query: 'iç giyim', filters: { model: 'SeedDream 4.5' } });
      expect(f.results.map((x) => x.id)).toEqual([ids.blackBody]);
      await exec(`delete from generations where id = ${lit(ids.whiteLounge)}`);
      await engine.runBackfill();
      const r = await engine.search(USER_A, { query: 'beyaz pamuklu ev giyimi' });
      expect(r.results.map((x) => x.id)).not.toContain(ids.whiteLounge);
    });

    test('servis yanıt vermezse klasik aramaya düşer; SQL enjeksiyonu etkisiz', async () => {
      failEmbed = true;
      const r = await engine.search(USER_A, { query: "O'Neil" });
      expect(r.fallback).toBe(true);
      expect(r.results.map((x) => x.id)).toEqual([ids.blackBody]);
      expect((await exec('select count(*)::int as n from generations'))[0].n).toBe(5);
    }, 30_000);
  });
}

describe('API uçları (anahtar yok, uygulama çökmez)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  let server: any;
  let token = '';
  beforeAll(async () => {
    setEnv(false);
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'semantic-test-secret';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const jwt = require('jsonwebtoken');
    token = jwt.sign({ id: USER_A, email: 'a@example.test' }, process.env.JWT_SECRET);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    server = require('../src/server').server;
    await server.ready();
  });
  afterAll(async () => {
    await server.close();
  });

  test('GET /api/v1/semantic/status -> enabled:false', async () => {
    const res = await server.inject({ method: 'GET', url: '/api/v1/semantic/status' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toEqual({ enabled: false, mode: null });
  });
  test('POST /api/v1/semantic/search girişsiz -> 401', async () => {
    const res = await server.inject({ method: 'POST', url: '/api/v1/semantic/search', payload: { query: 'x' } });
    expect(res.statusCode).toBe(401);
  });
  test('POST /api/v1/semantic/search anahtar yok -> 503 Türkçe', async () => {
    const res = await server.inject({
      method: 'POST', url: '/api/v1/semantic/search', payload: { query: 'dantel' },
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.payload)).toEqual({ error: MSG_DISABLED, enabled: false });
  });
  test('GET /api/v1/semantic/similar/:id geçersiz kimlik -> 404', async () => {
    const res = await server.inject({ method: 'GET', url: '/api/v1/semantic/similar/nope', headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(404);
  });
});
