'use client';
// Üretim sonucu ekranında "Bu sonuca benzeyen üretimlerin" bölümü (kullanıcı düğmeye basınca yüklenir).
import React, { useState } from 'react';
import { api, type SemanticHit } from '../lib/api';
import { useT } from '../lib/i18n';
import { SemanticTiles } from './SemanticTiles';

export function SimilarStrip({ url, onOpen }: { url: string; onOpen: (url: string) => void }) {
  const { t } = useT();
  const [state, setState] = useState<{ url: string; loading: boolean; items: SemanticHit[] | null; error: string | null } | null>(null);
  if (!/^https?:\/\//.test(url)) return null;
  const cur = state && state.url === url ? state : null;

  const load = async () => {
    setState({ url, loading: true, items: null, error: null });
    try {
      const r = await api.semanticSearch({ imageUrl: url, limit: 8 });
      setState({ url, loading: false, items: r.results || [], error: null });
    } catch (e) {
      setState({ url, loading: false, items: null, error: (e as Error).message || t('semantic.error') });
    }
  };

  return (
    <div className="mt-6 bg-[#111127] border border-[#1e1e3a] rounded-2xl p-4">
      <div className="flex items-center justify-between gap-3 mb-1">
        <span className="text-sm text-gray-300 font-medium">✨ {t('semantic.currentTitle')}</span>
        {!cur?.loading && (
          <button
            type="button"
            onClick={() => void load()}
            className="shrink-0 bg-[#1a1a2e] border border-[#2a2a4a] hover:border-purple-500 text-purple-300 px-3 py-1.5 rounded-lg text-xs transition"
          >
            {t('semantic.showSimilar')}
          </button>
        )}
      </div>
      {cur?.loading && (
        <div className="grid grid-cols-4 gap-3 mt-3" aria-live="polite" aria-label={t('semantic.loading')}>
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="aspect-[3/4] rounded-xl bg-[#1a1a2e] animate-pulse" />)}
        </div>
      )}
      {cur?.error && <div className="text-xs text-red-400 mt-2">{cur.error}</div>}
      {cur?.items && cur.items.length === 0 && <div className="text-xs text-gray-500 mt-2">{t('semantic.empty')}</div>}
      {cur?.items && cur.items.length > 0 && (
        <div className="mt-3">
          <SemanticTiles items={cur.items} onOpen={onOpen} openLabel={t('semantic.use')} similarLabel={t('semantic.similar')} cols="grid-cols-2 sm:grid-cols-4" />
        </div>
      )}
    </div>
  );
}
