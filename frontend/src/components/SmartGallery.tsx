'use client';
/* eslint-disable @next/next/no-img-element */
// "Galeri" sekmesi: kullanıcının kendi üretimleri + doğal dille / fotoğrafla akıllı arama +
// "Benzerleri". Yalnızca sunucuda akıllı arama açıkken gösterilir (bkz. useSemanticEnabled).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, type SemanticHit } from '../lib/api';
import { useT } from '../lib/i18n';
import { QUERY_IMAGE_MAX_BYTES, QUERY_IMAGE_TYPES, toQueryImage } from '../lib/semantic';
import { SemanticTiles } from './SemanticTiles';

type Item = Pick<SemanticHit, 'id' | 'result_url' | 'model'>;

export function SmartGallery({ user, onOpen, onLogin }: {
  user: { id?: string } | null;
  onOpen: (url: string) => void;
  onLogin: () => void;
}) {
  const { t } = useT();
  const [all, setAll] = useState<Item[] | null>(null);
  const [results, setResults] = useState<Item[] | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!user) return;
    let alive = true;
    api
      .getGenerations()
      .then((d) => {
        if (!alive) return;
        const rows = (d?.generations || []) as Array<{ id: string; result_url: string | null; model: string | null }>;
        setAll(rows.filter((r) => r.result_url).map((r) => ({ id: r.id, result_url: r.result_url as string, model: r.model })));
      })
      .catch(() => { if (alive) setAll([]); });
    return () => { alive = false; };
  }, [user]);

  const runSearch = useCallback(async (q: string, img: string | null) => {
    if (!q.trim() && !img) return;
    setLoading(true); setError(null); setNotice(null); setTitle(null);
    try {
      const r = await api.semanticSearch({ query: q.trim() || undefined, imageBase64: img || undefined, limit: 36 });
      setResults(r.results || []);
      if (r.fallback) setNotice(r.message || t('semantic.fallback'));
    } catch (e) {
      setResults(null);
      setError((e as Error).message || t('semantic.error'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const runSimilar = useCallback(async (id: string) => {
    setLoading(true); setError(null); setNotice(null); setTitle(t('semantic.similarTitle'));
    try {
      const r = await api.semanticSimilar(id, 24);
      setResults(r.results || []);
    } catch (e) {
      setResults(null);
      setError((e as Error).message || t('semantic.error'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const pickFile = async (file: File | undefined | null) => {
    if (!file) return;
    if (!QUERY_IMAGE_TYPES.includes(file.type) || file.size > QUERY_IMAGE_MAX_BYTES) { setError(t('semantic.badFile')); return; }
    try {
      const img = await toQueryImage(file);
      setPhoto(img);
      await runSearch(query, img);
    } catch {
      setError(t('semantic.badFile'));
    }
  };

  const clear = () => {
    setResults(null); setTitle(null); setQuery(''); setPhoto(null); setError(null); setNotice(null);
  };

  if (!user) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center">
        <div className="w-16 h-16 rounded-full bg-[#1a1a2e] flex items-center justify-center text-3xl">🔎</div>
        <p className="text-gray-400">{t('semantic.loginRequired')}</p>
        <button onClick={onLogin} className="bg-purple-600 hover:bg-purple-700 text-white text-sm px-4 py-2 rounded-lg font-medium">
          {t('workspace.login')}
        </button>
      </div>
    );
  }

  const shown = results ?? all;

  return (
    <div
      className={`flex-1 p-3 overflow-auto sm:p-6 transition ${dragOver ? 'bg-purple-900/10' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); void pickFile(e.dataTransfer.files?.[0]); }}
    >
      <div className="w-full max-w-4xl mx-auto">
        <div className="mb-4">
          <h2 className="text-purple-400 font-bold text-base">🔎 {t('semantic.galleryTitle')}</h2>
          <p className="text-gray-500 text-xs mt-0.5">{t('semantic.hint')}</p>
        </div>

        <form onSubmit={(e) => { e.preventDefault(); void runSearch(query, photo); }} className="flex items-center gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('semantic.placeholder')}
            maxLength={300}
            className="flex-1 min-w-0 bg-[#1a1a2e] border border-[#2a2a4a] text-gray-200 text-sm rounded-lg px-3 py-2.5 focus:outline-none focus:border-purple-500 placeholder:text-gray-500"
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            title={t('semantic.photo')}
            aria-label={t('semantic.photo')}
            className="shrink-0 h-10 px-3 rounded-lg bg-[#1a1a2e] border border-[#2a2a4a] text-gray-300 hover:border-purple-500 hover:text-purple-300 transition text-sm"
          >
            📷 <span className="hidden sm:inline">{t('semantic.photo')}</span>
          </button>
          <button
            type="submit"
            disabled={loading || (!query.trim() && !photo)}
            className="shrink-0 h-10 px-4 rounded-lg bg-gradient-to-r from-purple-700 to-pink-600 hover:from-purple-600 hover:to-pink-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-bold transition"
          >
            {t('semantic.search')}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            aria-label={t('semantic.photo')}
            onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ''; }}
          />
        </form>

        <div className="mt-2 min-h-[2rem] flex items-center gap-3 flex-wrap">
          {photo ? (
            <span className="flex items-center gap-2">
              <img src={photo} alt={t('semantic.photo')} className="w-8 h-8 rounded object-cover border border-[#2a2a4a]" />
              <button type="button" onClick={() => setPhoto(null)} className="text-xs text-gray-400 hover:text-white">× {t('semantic.clearPhoto')}</button>
            </span>
          ) : (
            <span className="text-[11px] text-gray-600 hidden sm:inline">{t('semantic.dropHint')}</span>
          )}
          {(results || title) && (
            <button type="button" onClick={clear} className="text-xs text-purple-300 hover:text-white ml-auto">
              ← {t('semantic.back')}
            </button>
          )}
        </div>

        {(title || (results && !loading)) && (
          <div className="flex items-center justify-between mt-2 mb-2">
            <span className="text-sm text-gray-300 font-medium">{title || ''}</span>
            {results && !loading && <span className="text-xs text-gray-500">{t('semantic.results', { n: results.length })}</span>}
          </div>
        )}
        {notice && !loading && <div className="text-xs text-amber-300/90 mb-3">{notice}</div>}
        {error && !loading && <div className="text-sm text-red-400 bg-red-900/20 border border-red-800/40 rounded-lg px-3 py-2 mb-3">{error}</div>}

        <div className="mt-2">
          {(loading || shown === null) && (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3" aria-live="polite" aria-label={t('semantic.loading')}>
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="aspect-[3/4] rounded-xl bg-[#1a1a2e] animate-pulse" />
              ))}
            </div>
          )}
          {!loading && shown && shown.length === 0 && (
            <div className="flex flex-col items-center gap-2 text-center py-16">
              <div className="w-14 h-14 rounded-full bg-[#1a1a2e] flex items-center justify-center text-2xl">🪡</div>
              <p className="text-gray-400 text-sm">{results ? t('semantic.empty') : t('semantic.noGenerations')}</p>
            </div>
          )}
          {!loading && shown && shown.length > 0 && (
            <SemanticTiles
              items={shown}
              onOpen={onOpen}
              onSimilar={runSimilar}
              openLabel={t('semantic.use')}
              similarLabel={t('semantic.similar')}
            />
          )}
        </div>
      </div>
    </div>
  );
}
