/**
 * Seymata ortak embedding modülü (TypeScript, bağımlılıksız; Node 18+ fetch kullanır).
 * Kaynak: emb-kit/ts/semanticEmbeddings.ts (STANDART.md v1). Yanıt tipi `any` yerine
 * tiplendi; en alttaki `semanticModel`, `semanticDim` ve `meanVector` yardımcıları eklendi.
 */

export type Modality = 'text' | 'image' | 'pdf' | 'audio' | 'video';

const cfg = () => ({
  baseUrl: (process.env.EMBEDDING_BASE_URL || 'https://ai.seymata.com/v1').replace(/\/$/, ''),
  apiKey: process.env.EMBEDDING_API_KEY || '',
  model: process.env.EMBEDDING_MODEL || 'gemini-embedding-2',
  dim: Number(process.env.EMBEDDING_DIM || 768),
});

/** Anahtar yoksa özellik kapalıdır; uygulama eskisi gibi çalışmalıdır. */
export function isSemanticEnabled(): boolean {
  return Boolean(cfg().apiKey);
}

export function l2normalize(v: number[]): number[] {
  let s = 0;
  for (const x of v) s += x * x;
  const n = Math.sqrt(s) || 1;
  return v.map((x) => x / n);
}

/** Normalize vektörlerde kosinüs = nokta çarpımı. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na * nb) || 1);
}

export function toDataUri(buf: Buffer | Uint8Array, mime = 'image/jpeg'): string {
  return `data:${mime};base64,${Buffer.from(buf).toString('base64')}`;
}

/** Metni yaklaşık token sınırının altına kırp. */
export function clipText(t: string, maxChars = 24000): string {
  const s = (t || '').replace(/\s+/g, ' ').trim();
  return s.length > maxChars ? s.slice(0, maxChars) : s;
}

/** Uzun metni örtüşmeli parçalara böl (RAG için). */
export function chunkText(t: string, size = 2000, overlap = 250): string[] {
  const s = (t || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const out: string[] = [];
  for (let i = 0; i < s.length; i += size - overlap) {
    out.push(s.slice(i, i + size));
    if (i + size >= s.length) break;
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Girdileri vektöre çevirir. Girdi: düz metin veya `data:image/...;base64,...` data URI.
 * En fazla 16'şarlı partilerle gönderir, 429/5xx'te 3 kez yeniden dener.
 */
export async function embed(inputs: string[]): Promise<number[][]> {
  const c = cfg();
  if (!c.apiKey) throw new Error('SEMANTIC_DISABLED');
  const out: number[][] = [];
  for (let i = 0; i < inputs.length; i += 16) {
    const batch = inputs.slice(i, i + 16).map((x) => (x.startsWith('data:') ? x : clipText(x)));
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 60_000);
        const res = await fetch(`${c.baseUrl}/embeddings`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${c.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: c.model, input: batch, dimensions: c.dim }),
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
        if (!res.ok) throw new Error(`Embedding hatası HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const json = (await res.json()) as { data: { index: number; embedding: number[] }[] };
        const rows = [...json.data].sort((a, b) => a.index - b.index);
        for (const r of rows) out.push(l2normalize(r.embedding));
        lastErr = undefined;
        break;
      } catch (e) {
        lastErr = e;
        await sleep(800 * 2 ** attempt);
      }
    }
    if (lastErr) throw lastErr;
    if (i + 16 < inputs.length) await sleep(150);
  }
  return out;
}

export async function embedOne(input: string): Promise<number[]> {
  return (await embed([input]))[0];
}

/** pgvector için '[0.1,0.2,...]' metin biçimi. */
export function toPgVector(v: number[]): string {
  return `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(7) : '0')).join(',')}]`;
}

/** İçerik değişti mi kontrolü için kısa hash. */
export async function contentHash(s: string): Promise<string> {
  const { createHash } = await import('crypto');
  return createHash('sha256').update(s).digest('hex').slice(0, 32);
}

/** Dizi modunda (pgvector yok) bellek içi en yakın komşu arama. */
export function topK<T extends { embedding: ArrayLike<number> }>(
  query: number[], rows: T[], k = 20,
): Array<T & { score: number }> {
  return rows
    .map((r) => ({ ...r, score: cosine(query, r.embedding) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

export function semanticModel(): string {
  return cfg().model;
}

export function semanticDim(): number {
  return cfg().dim;
}

/** Birden çok sorgu vektörünü (ör. metin + görsel) tek normalize vektörde birleştirir. */
export function meanVector(vectors: number[][]): number[] {
  if (vectors.length === 1) return vectors[0];
  const out = new Array<number>(vectors[0].length).fill(0);
  for (const v of vectors) for (let i = 0; i < v.length; i++) out[i] += v[i];
  return l2normalize(out);
}
