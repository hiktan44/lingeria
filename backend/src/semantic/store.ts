/**
 * semantic_embeddings tablosu için depolama katmanı (STANDART.md madde 3).
 *
 * - Açılışta `CREATE EXTENSION IF NOT EXISTS vector` denenir: başarılıysa pgvector modu,
 *   değilse REAL[] kolonlu dizi modu (uygulama içi kosinüs + bellek önbelleği).
 * - Yalnızca YENİ tablo ve index eklenir; mevcut tablolara dokunulmaz.
 * - Çalıştırıcı (exec) yalnız ham SQL alır; tüm değerler `lit()` ile güvenli biçimde gömülür.
 *   Böylece aynı kod hem `pg` havuzu hem de parametre desteklemeyen HTTP SQL uçlarıyla çalışır.
 * - Kiracı izolasyonu: her satırın `metadata.owner_id` alanı vardır; arama daima tek sahibe
 *   (kullanıcıya) sınırlıdır.
 */

export type SqlRow = Record<string, unknown>;
export type Exec = (sql: string) => Promise<SqlRow[]>;
export type StoreMode = 'pgvector' | 'array';
export type Logger = (msg: string, err?: unknown) => void;

export const TABLE = 'semantic_embeddings';

/** SQL metin sabiti. standard_conforming_strings=on (PG 9.1+ varsayılanı) varsayılır. */
export function lit(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('Geçersiz sayı');
    return String(v);
  }
  return `'${String(v).replace(/\u0000/g, '').replace(/'/g, "''")}'`;
}

export function jsonLit(o: unknown): string {
  return `${lit(JSON.stringify(o ?? {}))}::jsonb`;
}

function ident(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function num(x: number): string {
  return Number.isFinite(x) ? x.toFixed(7) : '0';
}

/** pgvector '[...]', Postgres dizi '{...}' veya JS dizisini sayı dizisine çevirir. */
export function parseVector(v: unknown): number[] {
  if (Array.isArray(v)) return v.map(Number);
  if (typeof v === 'string') {
    const s = v.trim();
    if (s.startsWith('[')) return (JSON.parse(s) as unknown[]).map(Number);
    if (s.startsWith('{')) return s.slice(1, -1).split(',').filter(Boolean).map(Number);
  }
  throw new Error('Vektör çözümlenemedi');
}

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export type UpsertRow = {
  entityId: string;
  ownerId: string;
  modality: 'text' | 'image';
  chunkNo?: number;
  contentHash: string;
  preview: string;
  embedding: number[];
  metadata?: Record<string, unknown>;
};

export type Hit = { entityId: string; modality: string; score: number };

type CacheEntry = { at: number; rows: { entityId: string; modality: string; v: Float32Array }[] };

export class SemanticStore {
  mode: StoreMode | null = null;
  lastError: string | null = null;
  private vectorSchema = 'public';
  private ready: Promise<StoreMode> | null = null;
  private cache = new Map<string, CacheEntry>();

  constructor(
    private exec: Exec,
    private opts: { dim: number; model: string; entityType: string; log?: Logger },
  ) {}

  private log(msg: string, err?: unknown) {
    (this.opts.log || ((m, e) => console.warn(`[semantic] ${m}`, e ?? '')))(msg, err);
  }

  /** Şemayı bir kez hazırlar (idempotent). Hata olursa bir sonraki çağrıda yeniden dener. */
  ensure(): Promise<StoreMode> {
    if (!this.ready) {
      this.ready = this.setup().catch((e) => {
        this.ready = null;
        this.lastError = `Şema hazırlanamadı: ${(e as Error).message}`.slice(0, 300);
        throw e;
      });
    }
    return this.ready;
  }

  private async setup(): Promise<StoreMode> {
    const dim = Math.trunc(this.opts.dim);
    let vectorOk = false;
    try {
      const ext = await this.exec(`select 1 as ok from pg_namespace where nspname = 'extensions'`);
      await this.exec(
        ext.length
          ? `create extension if not exists vector with schema extensions`
          : `create extension if not exists vector`,
      );
      vectorOk = true;
    } catch (e) {
      this.log('pgvector kullanılamıyor, dizi moduna geçiliyor', (e as Error).message);
    }
    if (vectorOk) {
      const rows = await this.exec(
        `select n.nspname as schema from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'vector'`,
      );
      this.vectorSchema = String(rows[0]?.schema || 'public');
    }

    const vs = ident(this.vectorSchema);
    const colType = vectorOk ? `${vs}.vector(${dim})` : 'real[]';
    await this.exec(`create table if not exists ${TABLE} (
      id              bigserial primary key,
      entity_type     text not null,
      entity_id       text not null,
      chunk_no        int  not null default 0,
      modality        text not null,
      content_hash    text not null,
      content_preview text,
      model           text not null,
      dim             int  not null,
      embedding       ${colType} not null,
      metadata        jsonb not null default '{}'::jsonb,
      created_at      timestamptz not null default now(),
      unique (entity_type, entity_id, chunk_no, modality, model)
    )`);

    // Tablo daha önce başka modda oluşturulduysa gerçek kolon tipine göre mod belirlenir.
    const col = await this.exec(
      `select format_type(a.atttypid, a.atttypmod) as t from pg_attribute a
         where a.attrelid = '${TABLE}'::regclass and a.attname = 'embedding'`,
    );
    const mode: StoreMode = String(col[0]?.t || '').includes('vector') ? 'pgvector' : 'array';

    await this.exec(`create index if not exists ${TABLE}_entity on ${TABLE} (entity_type, entity_id)`);
    await this.exec(
      `create index if not exists ${TABLE}_owner on ${TABLE} ((metadata->>'owner_id'), entity_type)`,
    );
    // Supabase'de public şema REST ile açıktır: RLS açık + politika yok = yalnız servis rolü erişir.
    try {
      await this.exec(`alter table ${TABLE} enable row level security`);
    } catch (e) {
      this.log('RLS etkinleştirilemedi (Supabase dışı veritabanında önemsizdir)', (e as Error).message);
    }
    if (mode === 'pgvector') {
      try {
        await this.exec(
          `create index if not exists ${TABLE}_hnsw on ${TABLE} using hnsw (embedding ${vs}.vector_cosine_ops)`,
        );
      } catch (e) {
        this.log('HNSW index oluşturulamadı; arama tam taramayla çalışır', (e as Error).message);
      }
    }
    this.mode = mode;
    this.lastError = null;
    return mode;
  }

  private vecExpr(v: number[]): string {
    if (this.mode === 'pgvector') return `${lit(`[${v.map(num).join(',')}]`)}::${ident(this.vectorSchema)}.vector`;
    return `array[${v.map(num).join(',')}]::real[]`;
  }

  async upsert(rows: UpsertRow[]): Promise<void> {
    if (!rows.length) return;
    await this.ensure();
    const values = rows
      .map((r) =>
        `(${[
          lit(this.opts.entityType),
          lit(r.entityId),
          lit(r.chunkNo ?? 0),
          lit(r.modality),
          lit(r.contentHash),
          lit((r.preview || '').slice(0, 300)),
          lit(this.opts.model),
          lit(r.embedding.length),
          this.vecExpr(r.embedding),
          jsonLit({ ...(r.metadata || {}), owner_id: r.ownerId }),
        ].join(', ')})`,
      )
      .join(',\n');
    await this.exec(`insert into ${TABLE}
      (entity_type, entity_id, chunk_no, modality, content_hash, content_preview, model, dim, embedding, metadata)
      values ${values}
      on conflict (entity_type, entity_id, chunk_no, modality, model) do update set
        content_hash = excluded.content_hash,
        content_preview = excluded.content_preview,
        dim = excluded.dim,
        embedding = excluded.embedding,
        metadata = excluded.metadata,
        created_at = now()`);
    for (const r of rows) this.cache.delete(r.ownerId);
  }

  /** Bir kaydın kayıtlı vektörleri (benzerlerini bulmak için). */
  async vectorsOf(ownerId: string, entityId: string): Promise<{ modality: string; hash: string; v: number[] }[]> {
    await this.ensure();
    const sel = this.mode === 'pgvector' ? 'embedding::text as e' : 'embedding as e';
    const rows = await this.exec(`select modality, content_hash, ${sel} from ${TABLE}
      where entity_type = ${lit(this.opts.entityType)} and entity_id = ${lit(entityId)}
        and model = ${lit(this.opts.model)} and metadata->>'owner_id' = ${lit(ownerId)}`);
    return rows.map((r) => ({ modality: String(r.modality), hash: String(r.content_hash), v: parseVector(r.e) }));
  }

  /** Tek sahibin kayıtları içinde en yakın komşular (tam tarama; sahip başına kayıt sayısı küçüktür). */
  async search(ownerId: string, q: number[], k: number, modality?: 'text' | 'image'): Promise<Hit[]> {
    const mode = await this.ensure();
    const kk = Math.max(1, Math.min(500, Math.trunc(k)));
    if (mode === 'pgvector') {
      const rows = await this.exec(`with c as materialized (
          select entity_id, modality, embedding from ${TABLE}
          where entity_type = ${lit(this.opts.entityType)} and model = ${lit(this.opts.model)}
            and metadata->>'owner_id' = ${lit(ownerId)}${modality ? ` and modality = ${lit(modality)}` : ''}
        )
        select entity_id, modality, 1 - (embedding operator(${ident(this.vectorSchema)}.<=>) ${this.vecExpr(q)}) as score
        from c order by score desc limit ${kk}`);
      return rows.map((r) => ({ entityId: String(r.entity_id), modality: String(r.modality), score: Number(r.score) }));
    }
    const rows = (await this.ownerRows(ownerId)).filter((r) => !modality || r.modality === modality);
    return rows
      .map((r) => ({ entityId: r.entityId, modality: r.modality, score: dot(q, r.v) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, kk);
  }

  private async ownerRows(ownerId: string) {
    const hit = this.cache.get(ownerId);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.rows;
    const rows = await this.exec(`select entity_id, modality, embedding as e from ${TABLE}
      where entity_type = ${lit(this.opts.entityType)} and model = ${lit(this.opts.model)}
        and metadata->>'owner_id' = ${lit(ownerId)}`);
    const parsed = rows.map((r) => ({
      entityId: String(r.entity_id),
      modality: String(r.modality),
      v: Float32Array.from(parseVector(r.e)),
    }));
    if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(ownerId, { at: Date.now(), rows: parsed });
    return parsed;
  }

  /** Kaynağı silinmiş kayıtların vektörlerini temizler (KVKK: silinen üretim aranamaz). */
  async deleteOrphans(existsSql: (entityIdExpr: string) => string): Promise<number> {
    await this.ensure();
    const rows = await this.exec(`with d as (
        delete from ${TABLE} s where s.entity_type = ${lit(this.opts.entityType)}
          and not exists (${existsSql('s.entity_id')}) returning 1
      ) select count(*)::int as n from d`);
    const n = Number(rows[0]?.n || 0);
    if (n) this.cache.clear();
    return n;
  }

  async embeddedCount(): Promise<number> {
    await this.ensure();
    const rows = await this.exec(`select count(distinct entity_id)::int as n from ${TABLE}
      where entity_type = ${lit(this.opts.entityType)} and model = ${lit(this.opts.model)} and modality = 'text'`);
    return Number(rows[0]?.n || 0);
  }
}

export type Fused = { entityId: string; score: number; matched: string };

/**
 * Modalite başına ayrı bulunan isabetleri kayıt başına tek skora indirger.
 * - 'max': fotoğrafla aramada (görsel-görsel skoru baskındır) en yüksek skor.
 * - 'blend': metinle aramada görsel (%60) ve metin (%40) skorları harmanlanır. Metin-metin ve
 *   metin-görsel skorlarının ölçekleri farklı olduğundan eksik modalite, adayların o modalitedeki
 *   ortalamasıyla doldurulur; böylece yalnız tek modalitesi olan kayıt haksız öne geçmez.
 */
export function fuseHits(image: Hit[], text: Hit[], strategy: 'max' | 'blend'): Fused[] {
  const m = new Map<string, { i?: number; t?: number }>();
  for (const h of image) {
    const e = m.get(h.entityId) || {};
    e.i = Math.max(e.i ?? -Infinity, h.score);
    m.set(h.entityId, e);
  }
  for (const h of text) {
    const e = m.get(h.entityId) || {};
    e.t = Math.max(e.t ?? -Infinity, h.score);
    m.set(h.entityId, e);
  }
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const mi = mean([...m.values()].filter((e) => e.i !== undefined).map((e) => e.i as number));
  const mt = mean([...m.values()].filter((e) => e.t !== undefined).map((e) => e.t as number));
  const out: Fused[] = [];
  for (const [entityId, e] of m) {
    const matched = e.i !== undefined && e.t !== undefined ? 'image+text' : e.i !== undefined ? 'image' : 'text';
    const score =
      strategy === 'max'
        ? Math.max(e.i ?? -Infinity, e.t ?? -Infinity)
        : 0.6 * (e.i ?? mi) + 0.4 * (e.t ?? mt);
    out.push({ entityId, score, matched });
  }
  return out.sort((a, b) => b.score - a.score);
}
