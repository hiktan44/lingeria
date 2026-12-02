/**
 * Anlamsal arama motoru (uygulamadan bağımsız). Uygulama yalnızca bir adaptör sağlar:
 * kayıtları nasıl okuyacağını, kullanıcıya nasıl göstereceğini ve klasik aramasını.
 *
 * STANDART.md: anahtar yoksa kapalı (503), servis yoksa klasik aramaya düşer, arka plan
 * doldurma işçisi açılıştan ~30 sn sonra başlar ve saatte bir tekrar eder.
 */
import { contentHash, embed, isSemanticEnabled, meanVector, semanticDim, semanticModel } from './embeddings';
import { fetchImageDataUri, normalizeDataUri, dataUriBytes } from './image';
import { fuseHits, type Exec, type Logger, SemanticStore, type StoreMode } from './store';

export type SemanticDoc = {
  id: string;
  ownerId: string;
  imageUrl: string | null;
  text: string;
  meta?: Record<string, unknown>;
};

export type SemanticFilters = Record<string, string | undefined>;

export interface SemanticAdapter<D extends { id: string }> {
  exec: Exec;
  entityType: string;
  /** Embedding anahtarı dışında uygulamanın ek önkoşulları (ör. veritabanı anahtarı). */
  extraEnabled?: () => boolean;
  allowedImageHosts: () => string[];
  loadDocs: (ids: string[]) => Promise<SemanticDoc[]>;
  pendingDocs: (limit: number) => Promise<SemanticDoc[]>;
  totalCount: () => Promise<number>;
  /** Sahibine ait kayıtları gösterim alanlarıyla döner; sahibi olmayan kimlikler elenmelidir. */
  display: (ownerId: string, ids: string[], filters: SemanticFilters) => Promise<D[]>;
  classicSearch: (ownerId: string, q: string, filters: SemanticFilters, limit: number) => Promise<D[]>;
  findOwnIdByUrl: (ownerId: string, url: string) => Promise<string | null>;
  /** semantic_embeddings.entity_id ifadesine karşılık kaynağın var olduğunu sınayan alt sorgu. */
  existsSql: (entityIdExpr: string) => string;
  log?: Logger;
}

export class SemanticHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const MSG_DISABLED = 'Akıllı arama henüz etkin değil';
const MAX_QUERY_IMAGE_BYTES = 8 * 1024 * 1024;

export type SearchInput = {
  query?: unknown;
  imageBase64?: unknown;
  imageUrl?: unknown;
  filters?: unknown;
  limit?: unknown;
};

export type SearchResult<D> = {
  results: Array<D & { score: number | null; matched?: string }>;
  mode: StoreMode | null;
  fallback: boolean;
  message?: string;
};

function clampLimit(v: unknown, def = 24): number {
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(60, n);
}

function cleanFilters(v: unknown): SemanticFilters {
  if (!v || typeof v !== 'object') return {};
  const out: SemanticFilters = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'string' && val.trim() && val.length <= 100) out[k] = val.trim();
  }
  return out;
}

async function mapLimit<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

export class SemanticEngine<D extends { id: string }> {
  readonly store: SemanticStore;
  private running = false;
  private scheduled = false;
  lastRunAt: string | null = null;
  lastError: string | null = null;
  lastProcessed = 0;

  constructor(private a: SemanticAdapter<D>) {
    this.store = new SemanticStore(a.exec, {
      dim: semanticDim(),
      model: semanticModel(),
      entityType: a.entityType,
      log: a.log,
    });
  }

  private log(msg: string, err?: unknown) {
    (this.a.log || ((m, e) => console.warn(`[semantic] ${m}`, e ?? '')))(msg, err);
  }

  enabled(): boolean {
    return isSemanticEnabled() && (this.a.extraEnabled ? this.a.extraEnabled() : true);
  }

  async status(detailed: boolean) {
    const enabled = this.enabled();
    if (!enabled) return { enabled: false, mode: null };
    try {
      await this.store.ensure();
    } catch {
      /* lastError aşağıda raporlanır */
    }
    const base = { enabled: true, mode: this.store.mode };
    if (!detailed) return base;
    let total: number | null = null;
    let embedded: number | null = null;
    try {
      total = await this.a.totalCount();
      embedded = this.store.mode ? await this.store.embeddedCount() : 0;
    } catch (e) {
      this.log('durum sayımı yapılamadı', (e as Error).message);
    }
    return {
      ...base,
      total,
      embedded,
      pending: total !== null && embedded !== null ? Math.max(0, total - embedded) : null,
      running: this.running,
      lastRunAt: this.lastRunAt,
      lastProcessed: this.lastProcessed,
      lastError: this.lastError || this.store.lastError,
    };
  }

  /** Kayıtları vektöre çevirip saklar. Dönüş: metin vektörü yazılan kayıt sayısı. */
  async indexDocs(docs: SemanticDoc[]): Promise<number> {
    if (!docs.length) return 0;
    await this.store.ensure();
    const hosts = this.a.allowedImageHosts();
    const prepared = await mapLimit(docs, 4, async (d) => {
      let img: string | null = null;
      if (d.imageUrl) {
        try {
          img = await fetchImageDataUri(d.imageUrl, hosts);
        } catch (e) {
          this.log(`görsel alınamadı (kayıt ${d.id}), yalnız metin işlenecek`, (e as Error).message);
        }
      }
      return { d, img };
    });

    type Item = { d: SemanticDoc; modality: 'text' | 'image'; input: string; hash: string; preview: string };
    const items: Item[] = [];
    for (const { d, img } of prepared) {
      items.push({ d, modality: 'text', input: d.text, hash: await contentHash(d.text), preview: d.text.slice(0, 300) });
      if (img && d.imageUrl) {
        items.push({ d, modality: 'image', input: img, hash: await contentHash(d.imageUrl), preview: d.imageUrl.startsWith('data:') ? 'data-uri' : d.imageUrl });
      }
    }

    let textRows = 0;
    for (let i = 0; i < items.length; i += 16) {
      let group = items.slice(i, i + 16);
      let vectors: number[][];
      try {
        vectors = await embed(group.map((g) => g.input));
      } catch (e) {
        if (!group.some((g) => g.modality === 'image')) throw e;
        this.log('görselli parti başarısız, yalnız metinle yeniden deneniyor', (e as Error).message);
        group = group.filter((g) => g.modality === 'text');
        vectors = await embed(group.map((g) => g.input));
      }
      await this.store.upsert(
        group.map((g, k) => ({
          entityId: g.d.id,
          ownerId: g.d.ownerId,
          modality: g.modality,
          contentHash: g.hash,
          preview: g.preview,
          embedding: vectors[k],
          metadata: g.d.meta,
        })),
      );
      textRows += group.filter((g) => g.modality === 'text').length;
    }
    return textRows;
  }

  /** Yeni/güncellenen tek kayıt için: hata fırlatmaz, istek akışını asla bekletmez. */
  async indexByIdSafe(id: string): Promise<void> {
    if (!this.enabled() || !id) return;
    try {
      const docs = await this.a.loadDocs([id]);
      await this.indexDocs(docs);
    } catch (e) {
      this.log(`kayıt ${id} işlenemedi`, (e as Error).message);
    }
  }

  async runBackfill(): Promise<number> {
    if (!this.enabled() || this.running) return 0;
    this.running = true;
    let processed = 0;
    const limit = Math.max(1, Number(process.env.EMBEDDING_BACKFILL_LIMIT || 5000));
    try {
      await this.store.ensure();
      try {
        const removed = await this.store.deleteOrphans(this.a.existsSql);
        if (removed) this.log(`silinmiş kayıtlara ait ${removed} vektör temizlendi`);
      } catch (e) {
        this.log('yetim vektör temizliği yapılamadı', (e as Error).message);
      }
      while (processed < limit) {
        const docs = await this.a.pendingDocs(Math.min(16, limit - processed));
        if (!docs.length) break;
        const n = await this.indexDocs(docs);
        if (n === 0) break;
        processed += n;
        await new Promise((r) => setTimeout(r, 150));
      }
      this.lastError = null;
      this.log(`doldurma turu bitti: ${processed} kayıt işlendi (mod: ${this.store.mode})`);
    } catch (e) {
      this.lastError = String((e as Error).message || e).slice(0, 300);
      this.log('doldurma turu hata ile durdu', this.lastError);
    } finally {
      this.running = false;
      this.lastRunAt = new Date().toISOString();
      this.lastProcessed = processed;
    }
    return processed;
  }

  /** Açılıştan ~30 sn sonra ve saatte bir doldurma. Açılışı asla bekletmez. */
  scheduleBackfill(delayMs = 30_000): void {
    if (this.scheduled || !this.enabled()) return;
    this.scheduled = true;
    const run = () => {
      this.runBackfill().catch((e) => this.log('doldurma çalıştırılamadı', e));
    };
    const t = setTimeout(run, delayMs);
    const iv = setInterval(run, 60 * 60_000);
    (t as { unref?: () => void }).unref?.();
    (iv as { unref?: () => void }).unref?.();
    this.log(`arka plan doldurma planlandı (${Math.round(delayMs / 1000)} sn sonra, sonra saatte bir)`);
  }

  private async rank(
    ownerId: string,
    qv: number[],
    limit: number,
    filters: SemanticFilters,
    strategy: 'max' | 'blend',
    excludeId?: string,
  ) {
    const k = Math.min(500, (limit + 1) * 10);
    const [img, txt] = await Promise.all([
      this.store.search(ownerId, qv, k, 'image'),
      this.store.search(ownerId, qv, k, 'text'),
    ]);
    const best = fuseHits(img, txt, strategy).filter((h) => h.entityId !== excludeId);
    const ids = best.map((b) => b.entityId);
    if (!ids.length) return [];
    const rows = await this.a.display(ownerId, ids, filters);
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const out: Array<D & { score: number; matched: string }> = [];
    for (const b of best) {
      const r = byId.get(b.entityId);
      if (r) out.push({ ...r, score: Math.round(b.score * 1000) / 1000, matched: b.matched });
      if (out.length >= limit) break;
    }
    return out;
  }

  private async classic(ownerId: string, q: string, filters: SemanticFilters, limit: number, message?: string): Promise<SearchResult<D>> {
    const rows = q ? await this.a.classicSearch(ownerId, q, filters, limit) : [];
    return { results: rows.map((r) => ({ ...r, score: null })), mode: this.store.mode, fallback: true, message };
  }

  async search(ownerId: string, input: SearchInput): Promise<SearchResult<D>> {
    const query = typeof input.query === 'string' ? input.query.trim().slice(0, 1000) : '';
    const imageBase64 = typeof input.imageBase64 === 'string' ? input.imageBase64.trim() : '';
    const imageUrl = typeof input.imageUrl === 'string' ? input.imageUrl.trim() : '';
    const filters = cleanFilters(input.filters);
    const limit = clampLimit(input.limit);
    if (!query && !imageBase64 && !imageUrl) {
      throw new SemanticHttpError(400, 'Arama metni veya fotoğraf gerekli');
    }
    if (imageBase64 && dataUriBytes(imageBase64) > MAX_QUERY_IMAGE_BYTES) {
      throw new SemanticHttpError(413, 'Fotoğraf en fazla 8 MB olabilir');
    }
    if (!this.enabled()) throw new SemanticHttpError(503, MSG_DISABLED);

    if (imageUrl && !imageBase64) {
      const id = await this.a.findOwnIdByUrl(ownerId, imageUrl);
      if (!id) throw new SemanticHttpError(400, 'Yalnızca kendi üretimlerinizin görseliyle arama yapılabilir');
      return this.similar(ownerId, id, { limit, filters });
    }

    let image: string | null = null;
    if (imageBase64) {
      try {
        image = await normalizeDataUri(imageBase64);
      } catch {
        throw new SemanticHttpError(400, 'Fotoğraf okunamadı. PNG, JPG veya WEBP yükleyin.');
      }
    }

    let qv: number[];
    try {
      const inputs = [...(query ? [query] : []), ...(image ? [image] : [])];
      qv = meanVector(await embed(inputs));
    } catch (e) {
      this.log('sorgu vektörü üretilemedi, klasik aramaya düşülüyor', (e as Error).message);
      return this.classic(
        ownerId,
        query,
        filters,
        limit,
        query
          ? 'Akıllı arama şu an yanıt vermedi; klasik arama sonuçları gösteriliyor.'
          : 'Fotoğrafla arama şu an yapılamıyor, lütfen biraz sonra tekrar deneyin.',
      );
    }

    try {
      const results = await this.rank(ownerId, qv, limit, filters, query ? 'blend' : 'max');
      if (!results.length && query) return this.classic(ownerId, query, filters, limit);
      return { results, mode: this.store.mode, fallback: false };
    } catch (e) {
      this.log('vektör araması başarısız, klasik aramaya düşülüyor', (e as Error).message);
      if (!query) throw new SemanticHttpError(503, 'Fotoğrafla arama şu an yapılamıyor, lütfen biraz sonra tekrar deneyin.');
      return this.classic(ownerId, query, filters, limit, 'Akıllı arama şu an yanıt vermedi; klasik arama sonuçları gösteriliyor.');
    }
  }

  async similar(ownerId: string, id: string, opts: { limit?: unknown; filters?: unknown } = {}): Promise<SearchResult<D>> {
    if (!this.enabled()) throw new SemanticHttpError(503, MSG_DISABLED);
    const limit = clampLimit(opts.limit, 12);
    const filters = cleanFilters(opts.filters);
    const [doc] = await this.a.loadDocs([id]);
    if (!doc || doc.ownerId !== ownerId) throw new SemanticHttpError(404, 'Kayıt bulunamadı');
    let vecs = await this.store.vectorsOf(ownerId, id);
    if (!vecs.length) {
      try {
        await this.indexDocs([doc]);
      } catch (e) {
        this.log(`kayıt ${id} anlık işlenemedi`, (e as Error).message);
        throw new SemanticHttpError(503, 'Benzerler şu an bulunamıyor, lütfen biraz sonra tekrar deneyin.');
      }
      vecs = await this.store.vectorsOf(ownerId, id);
    }
    const pick = vecs.find((v) => v.modality === 'image') || vecs.find((v) => v.modality === 'text');
    if (!pick) throw new SemanticHttpError(503, 'Benzerler şu an bulunamıyor, lütfen biraz sonra tekrar deneyin.');
    const results = await this.rank(ownerId, pick.v, limit, filters, pick.modality === 'image' ? 'max' : 'blend', id);
    return { results, mode: this.store.mode, fallback: false };
  }
}
