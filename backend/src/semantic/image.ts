/**
 * Görselleri embedding'e hazırlar: güvenli indirme + uzun kenarı en fazla 1024 px'e küçültme.
 *
 * Güvenlik: sunucu yalnızca https ve izinli alan adlarından (üretim CDN'leri) görsel indirir;
 * yönlendirmeler elle izlenir ve her adımda alan adı yeniden denetlenir (SSRF koruması).
 * `sharp` yoksa (ör. farklı platform) küçük görseller olduğu gibi gönderilir, büyükler atlanır.
 */

const MAX_SIDE = 1024;
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;
const MAX_UNRESIZED_BYTES = 4 * 1024 * 1024;
const DATA_URI_RE = /^data:image\/(png|jpe?g|webp|gif|avif|heic|heif|bmp|tiff);base64,([A-Za-z0-9+/=\s]+)$/i;

export function hostAllowed(hostname: string, allowed: string[]): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return allowed.some((a) => {
    const s = a.toLowerCase().trim();
    if (!s) return false;
    if (s.startsWith('*.')) return h.endsWith(s.slice(1)) && h.length > s.length - 1;
    return h === s;
  });
}

export function parseImageDataUri(uri: string): { mime: string; buf: Buffer } | null {
  const m = (uri || '').match(DATA_URI_RE);
  if (!m) return null;
  const ext = m[1].toLowerCase();
  return { mime: `image/${ext === 'jpg' ? 'jpeg' : ext}`, buf: Buffer.from(m[2], 'base64') };
}

/** Base64 data URI'nin yaklaşık bayt boyutu. */
export function dataUriBytes(uri: string): number {
  const i = uri.indexOf(',');
  return i < 0 ? 0 : Math.floor(((uri.length - i - 1) * 3) / 4);
}

type SharpFn = (input: Buffer, opts?: Record<string, unknown>) => {
  rotate: () => ReturnType<SharpFn>;
  resize: (o: Record<string, unknown>) => ReturnType<SharpFn>;
  jpeg: (o: Record<string, unknown>) => ReturnType<SharpFn>;
  toBuffer: () => Promise<Buffer>;
};

let sharpLoader: Promise<SharpFn | null> | null = null;
function loadSharp(): Promise<SharpFn | null> {
  if (!sharpLoader) {
    sharpLoader = import('sharp')
      .then((m) => ((m as unknown as { default?: SharpFn }).default || (m as unknown as SharpFn)))
      .catch(() => null);
  }
  return sharpLoader;
}

/** Görseli JPEG'e çevirip uzun kenarı 1024 px olacak şekilde küçültür ve data URI döner. */
export async function toEmbeddableDataUri(buf: Buffer, mime = 'image/jpeg'): Promise<string> {
  const sharp = await loadSharp();
  if (sharp) {
    try {
      const out = await sharp(buf, { failOn: 'none', limitInputPixels: 80_000_000 })
        .rotate()
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toBuffer();
      return `data:image/jpeg;base64,${out.toString('base64')}`;
    } catch {
      // Çözülemeyen biçim: aşağıdaki boyut sınırlı yedek yola düş.
    }
  }
  if (buf.length > MAX_UNRESIZED_BYTES) throw new Error('Görsel küçültülemedi ve çok büyük');
  return `data:${mime};base64,${buf.toString('base64')}`;
}

/** Kullanıcının gönderdiği data URI'yi doğrular ve küçültür. */
export async function normalizeDataUri(uri: string): Promise<string> {
  const p = parseImageDataUri(uri);
  if (!p) throw new Error('Geçersiz görsel');
  return toEmbeddableDataUri(p.buf, p.mime);
}

/** İzinli bir https adresinden görseli indirip embedding'e hazır data URI döner. */
export async function fetchImageDataUri(
  url: string,
  allowedHosts: string[],
  timeoutMs = 20_000,
): Promise<string> {
  if (url.startsWith('data:')) return normalizeDataUri(url);
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    let u: URL;
    try {
      u = new URL(current);
    } catch {
      throw new Error('Geçersiz görsel adresi');
    }
    if (u.protocol !== 'https:' || !hostAllowed(u.hostname, allowedHosts) || u.username || u.password) {
      throw new Error(`İzin verilmeyen görsel adresi: ${u.hostname}`);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(u.toString(), { redirect: 'manual', signal: ctrl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new Error('Yönlendirme adresi yok');
        current = new URL(loc, u).toString();
        continue;
      }
      if (!res.ok) throw new Error(`Görsel indirilemedi (HTTP ${res.status})`);
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (type && !type.startsWith('image/') && type !== 'application/octet-stream') {
        throw new Error(`Görsel değil: ${type}`);
      }
      const len = Number(res.headers.get('content-length') || 0);
      if (len > MAX_DOWNLOAD_BYTES) throw new Error('Görsel çok büyük');
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_DOWNLOAD_BYTES) throw new Error('Görsel çok büyük');
      return toEmbeddableDataUri(buf, type.startsWith('image/') ? type : 'image/jpeg');
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Çok fazla yönlendirme');
}
