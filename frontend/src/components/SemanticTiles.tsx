'use client';
/* eslint-disable @next/next/no-img-element */
import React from 'react';
import type { SemanticHit } from '../lib/api';

/** Üretim küçük resimleri ızgarası; tıklayınca önizlemede açar, "Benzerleri" düğmesi isteğe bağlı. */
export function SemanticTiles({ items, onOpen, onSimilar, openLabel, similarLabel, cols = 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4' }: {
  items: Pick<SemanticHit, 'id' | 'result_url' | 'model'>[];
  onOpen: (url: string) => void;
  onSimilar?: (id: string) => void;
  openLabel: string;
  similarLabel: string;
  cols?: string;
}) {
  return (
    <div className={`grid ${cols} gap-3`}>
      {items.map((h) => (
        <div key={h.id} className="relative group aspect-[3/4] rounded-xl overflow-hidden bg-[#111127] border border-[#1e1e3a] hover:border-purple-500/60 transition shadow-lg">
          <button type="button" onClick={() => onOpen(h.result_url)} className="block w-full h-full" title={openLabel} aria-label={openLabel}>
            <img src={h.result_url} alt={h.model || 'Üretim'} loading="lazy" className="w-full h-full object-cover" />
          </button>
          {h.model && (
            <span className="absolute top-2 left-2 bg-black/60 backdrop-blur-sm text-[10px] text-white px-2 py-0.5 rounded-full pointer-events-none">
              {h.model}
            </span>
          )}
          {onSimilar && (
            <button
              type="button"
              onClick={() => onSimilar(h.id)}
              className="absolute bottom-2 left-2 right-2 py-1.5 rounded-lg bg-black/70 backdrop-blur-sm border border-white/10 text-xs text-purple-200 hover:bg-purple-600/80 hover:text-white transition opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
            >
              ✨ {similarLabel}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
