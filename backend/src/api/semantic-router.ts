import { FastifyInstance, FastifyReply } from 'fastify';
import jwt from 'jsonwebtoken';
import { MSG_DISABLED, SemanticHttpError } from '../semantic/engine';
import { getLingeriaSemantic, UUID_RE } from '../semantic/lingeria';

// Akıllı arama (Gemini Embedding 2): kullanıcının KENDİ üretimleri içinde doğal dille /
// fotoğrafla arama ve "benzerlerini göster". Anahtar yoksa arama 503, durum {enabled:false}.

async function requireAuth(request: any, reply: any) {
  const authHeader = request.headers.authorization;
  if (!authHeader) return reply.code(401).send({ error: 'Yetkilendirme gerekli' });
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;
  // Diğer yönlendiricilerle aynı kural: üretimde JWT_SECRET zorunlu.
  const JWT_SECRET = process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'development-only-secret');
  if (!JWT_SECRET) return reply.code(500).send({ error: 'Sunucu yapılandırma hatası' });
  try {
    request.user = jwt.verify(token, JWT_SECRET) as { id: string; email: string };
  } catch {
    return reply.code(401).send({ error: 'Geçersiz token' });
  }
}

const SEARCH_RATE_LIMIT = { max: 30, timeWindow: '1 minute' };

function sendError(server: FastifyInstance, reply: FastifyReply, e: unknown) {
  if (e instanceof SemanticHttpError) {
    return reply
      .code(e.status)
      .send(e.message === MSG_DISABLED ? { error: e.message, enabled: false } : { error: e.message });
  }
  server.log.error({ error: (e as Error)?.message }, 'semantic search error');
  return reply.code(500).send({ error: 'Arama sırasında bir hata oluştu, lütfen tekrar deneyin.' });
}

export default async function semanticRouterRoutes(server: FastifyInstance) {
  // Herkese açık: gizli bilgi içermez (uygulamada yönetici rolü yok). Arayüz özelliği buna göre gösterir.
  server.get('/status', async (request, reply) => {
    const engine = getLingeriaSemantic();
    reply.header('Cache-Control', 'no-store');
    try {
      return reply.send(await engine.status(true));
    } catch {
      return reply.send({ enabled: engine.enabled(), mode: null });
    }
  });

  server.post('/search', { preHandler: [requireAuth], config: { rateLimit: SEARCH_RATE_LIMIT } }, async (request, reply) => {
    const userId = (request as any).user?.id;
    if (!userId || !UUID_RE.test(userId)) return reply.code(401).send({ error: 'Geçersiz token' });
    try {
      const body = (request.body || {}) as Record<string, unknown>;
      return reply.send(await getLingeriaSemantic().search(userId, body));
    } catch (e) {
      return sendError(server, reply, e);
    }
  });

  server.get('/similar/:id', { preHandler: [requireAuth], config: { rateLimit: SEARCH_RATE_LIMIT } }, async (request, reply) => {
    const userId = (request as any).user?.id;
    const { id } = request.params as { id: string };
    const q = request.query as { limit?: string; model?: string };
    if (!userId || !UUID_RE.test(userId)) return reply.code(401).send({ error: 'Geçersiz token' });
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'Kayıt bulunamadı' });
    try {
      return reply.send(await getLingeriaSemantic().similar(userId, id, { limit: q.limit, filters: { model: q.model } }));
    } catch (e) {
      return sendError(server, reply, e);
    }
  });
}
