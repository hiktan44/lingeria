/**
 * LingeriáFasheone için anlamsal arama adaptörü.
 *
 * Uygulamada ürün kataloğu yok: kullanıcı kendi iç giyim ürün fotoğrafını yükler, AI manken
 * görseli üretilir ve sonuç `generations` tablosunda kullanıcıya özel saklanır. Bu nedenle arama
 * alanı kullanıcının KENDİ üretimleridir (owner_id = user_id; başka kullanıcının kaydı dönmez).
 *
 * Veritabanı: uygulamanın kendi PostgreSQL'i (pg havuzu). Standart postgres imajında pgvector
 * olmadığından genellikle "dizi" modunda çalışır; pgvector varsa otomatik kullanılır.
 */
import { semanticModel } from './embeddings';
import { SemanticEngine, type SemanticAdapter, type SemanticDoc, type SemanticFilters } from './engine';
import { type Exec, lit } from './store';
import { dbConfig } from '../config/database';

export type LingeriaHit = {
  id: string;
  result_url: string;
  model: string | null;
  created_at: string;
};

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODELS = new Set(['Nano Banana Pro', 'Nano Banana 2', 'SeedDream 4.5', 'SeedDream 5.0', 'SeedDream 5.0 Pro', 'ChatGPT Image 1.5']);

type GenRow = { id: string; owner: string; result_url: string | null; model: string | null; prompt: string | null };

export function lingeriaDocText(g: { model: string | null; prompt: string | null }): string {
  const parts = ['İç giyim ürün görseli, AI manken çekimi (Fasheone Lingeria üretimi).'];
  if (g.model) parts.push(`Üretim modeli: ${g.model}.`);
  if (g.prompt) parts.push(`Çekim açıklaması: ${g.prompt.replace(/\s+/g, ' ').trim().slice(0, 2000)}`);
  return parts.join(' ');
}

function toDoc(r: GenRow): SemanticDoc {
  return {
    id: String(r.id),
    ownerId: String(r.owner),
    imageUrl: r.result_url || null,
    text: lingeriaDocText(r),
    meta: { model: r.model },
  };
}

function uuidList(ids: string[]): string {
  return ids.filter((x) => UUID_RE.test(x)).map((x) => `${lit(x)}::uuid`).join(', ');
}

function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function filterSql(filters: SemanticFilters): string {
  return filters.model && MODELS.has(filters.model) ? ` and model = ${lit(filters.model)}` : '';
}

const HIT_COLS = `id::text as id, result_url, model, created_at`;

export function allowedImageHosts(): string[] {
  const hosts = ['kieai.redpandaai.co', '*.redpandaai.co', '*.kie.ai', '*.aiquickdraw.com', '*.amazonaws.com', 'images.unsplash.com'];
  for (const h of (process.env.SEMANTIC_IMAGE_HOSTS || '').split(',')) if (h.trim()) hosts.push(h.trim());
  return hosts;
}

export function createLingeriaAdapter(exec: Exec, log?: (m: string, e?: unknown) => void): SemanticAdapter<LingeriaHit> {
  return {
    exec,
    entityType: 'generation',
    log,
    allowedImageHosts,
    async loadDocs(ids) {
      const list = uuidList(ids);
      if (!list) return [];
      const rows = (await exec(`select id::text as id, user_id::text as owner, result_url, model, prompt
        from generations where user_id is not null and id in (${list})`)) as GenRow[];
      return rows.map(toDoc);
    },
    async pendingDocs(limit) {
      const rows = (await exec(`select g.id::text as id, g.user_id::text as owner, g.result_url, g.model, g.prompt
        from generations g
        where g.user_id is not null and g.result_url is not null and not exists (
          select 1 from semantic_embeddings s
          where s.entity_type = 'generation' and s.entity_id = g.id::text
            and s.modality = 'text' and s.model = ${lit(semanticModel())}
        )
        order by g.created_at desc
        limit ${Math.max(1, Math.min(64, Math.trunc(limit)))}`)) as GenRow[];
      return rows.map(toDoc);
    },
    async totalCount() {
      const rows = await exec(`select count(*)::int as n from generations where user_id is not null and result_url is not null`);
      return Number(rows[0]?.n || 0);
    },
    async display(ownerId, ids, filters) {
      const list = uuidList(ids);
      if (!list || !UUID_RE.test(ownerId)) return [];
      return (await exec(`select ${HIT_COLS} from generations
        where user_id = ${lit(ownerId)}::uuid and id in (${list}) and result_url is not null${filterSql(filters)}`)) as LingeriaHit[];
    },
    async classicSearch(ownerId, q, filters, limit) {
      if (!UUID_RE.test(ownerId)) return [];
      const words = q.split(/\s+/).map((w) => w.trim()).filter((w) => w.length >= 2).slice(0, 8);
      if (!words.length) return [];
      const conds = words
        .map((w) => `concat_ws(' ', prompt, model) ilike ${lit(`%${likeEscape(w)}%`)} escape '\\'`)
        .join(' and ');
      return (await exec(`select ${HIT_COLS} from generations
        where user_id = ${lit(ownerId)}::uuid and result_url is not null and (${conds})${filterSql(filters)}
        order by created_at desc limit ${Math.max(1, Math.min(60, Math.trunc(limit)))}`)) as LingeriaHit[];
    },
    async findOwnIdByUrl(ownerId, url) {
      if (!UUID_RE.test(ownerId) || !url || url.length > 4096) return null;
      const rows = await exec(`select id::text as id from generations
        where user_id = ${lit(ownerId)}::uuid and result_url = ${lit(url)}
        order by created_at desc limit 1`);
      return rows[0]?.id ? String(rows[0].id) : null;
    },
    existsSql: (e) => `select 1 from generations g where g.id::text = ${e}`,
  };
}

let engine: SemanticEngine<LingeriaHit> | null = null;

/** Süreç başına tek motor. Büyük vektör sorguları günlüğe yazılmasın diye havuz doğrudan kullanılır. */
export function getLingeriaSemantic(): SemanticEngine<LingeriaHit> {
  if (!engine) {
    const exec: Exec = async (sql) => (await dbConfig.pool.query(sql)).rows;
    engine = new SemanticEngine<LingeriaHit>(
      createLingeriaAdapter(exec, (m, e) => console.warn(`[semantic] ${m}`, e ?? '')),
    );
  }
  return engine;
}

export function setLingeriaSemanticForTest(e: SemanticEngine<LingeriaHit> | null): void {
  engine = e;
}
