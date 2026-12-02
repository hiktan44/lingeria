// GERÇEK embedding çağrılı duman testi. Yalnız EMBEDDING_API_KEY tanımlıysa çalışır (CI'da atlanır).
// Çalıştırma: EMBEDDING_* ortamdayken `npx jest tests/semantic.smoke.test.ts`
import sharp from 'sharp';
import { cosine, embed } from '../src/semantic/embeddings';
import { SemanticEngine } from '../src/semantic/engine';
import { lit } from '../src/semantic/store';
import { createLingeriaAdapter, type LingeriaHit } from '../src/semantic/lingeria';
import { startTestDb } from './helpers/pglite';

jest.setTimeout(120_000);
const USER = '11111111-1111-4111-8111-111111111111';
const solid = async (c: string) =>
  `data:image/png;base64,${(await sharp({ create: { width: 256, height: 256, channels: 3, background: c } }).png().toBuffer()).toString('base64')}`;

(process.env.EMBEDDING_API_KEY ? describe : describe.skip)('gerçek Gemini Embedding 2 duman testi', () => {
  test('metin ve görsel aynı uzayda, 768 boyut, normalize', async () => {
    const [a, b, c, img] = await embed(['dantel sütyen', 'dantelli iç çamaşırı', 'sanayi dikiş makinesi', await solid('#ffffff')]);
    expect(a).toHaveLength(768);
    expect(cosine(a, a)).toBeCloseTo(1, 3);
    expect(cosine(a, b)).toBeGreaterThan(cosine(a, c));
    expect(img).toHaveLength(768);
  });

  test('uçtan uca: dizi modu, doldurma + doğal dil + fotoğrafla arama', async () => {
    const db = await startTestDb(false);
    try {
      await db.exec(`create table generations (id uuid default gen_random_uuid() primary key, user_id uuid,
        result_url text, model text, prompt text, cost decimal(10,2), created_at timestamptz default now())`);
      const red = await solid('#cc0000');
      const data: [string, string, string][] = [
        ['redBra', red, 'Catalog Shot Bra photography, red lace bralette set, studio lighting'],
        ['whiteLounge', await solid('#f5f5f5'), 'Social Media Loungewear photography, white cotton comfortable pajama set, cozy home interior'],
        ['blackSwim', await solid('#111111'), 'Commercial Swimwear photography, black one-piece swimsuit, sandy beach'],
      ];
      const ids: Record<string, string> = {};
      for (const [k, url, prompt] of data) {
        const r = await db.exec(`insert into generations (user_id, result_url, model, prompt)
          values (${lit(USER)}, ${lit(url)}, 'Nano Banana Pro', ${lit(prompt)}) returning id::text as id`);
        ids[k] = String(r[0].id);
      }
      const engine = new SemanticEngine<LingeriaHit>(createLingeriaAdapter(db.exec, () => {}));
      expect(await engine.runBackfill()).toBe(3);
      expect(engine.store.mode).toBe('array');
      const t = await engine.search(USER, { query: 'evde giymek için rahat beyaz pamuklu pijama takımı' });
      expect(t.fallback).toBe(false);
      expect(t.results[0].id).toBe(ids.whiteLounge);
      const p = await engine.search(USER, { imageBase64: red });
      expect(p.results[0].id).toBe(ids.redBra);
    } finally {
      await db.close();
    }
  });
});
