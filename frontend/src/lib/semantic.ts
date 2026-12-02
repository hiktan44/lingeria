'use client';
// Akıllı arama (Gemini Embedding) istemci yardımcıları.
import { useEffect, useState } from 'react';
import { api } from './api';

/** Sunucuda akıllı arama açık mı? Anahtar yoksa false; yeni arayüz öğeleri gizlenir. */
export function useSemanticEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let alive = true;
    api
      .semanticStatus()
      .then((d) => { if (alive) setEnabled(Boolean(d?.enabled)); })
      .catch(() => { if (alive) setEnabled(false); });
    return () => { alive = false; };
  }, []);
  return enabled;
}

export const QUERY_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const QUERY_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

/** Tarayıcıda uzun kenarı 1024 px'e küçültüp JPEG data URI döner (hız ve maliyet için). */
export async function toQueryImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}
