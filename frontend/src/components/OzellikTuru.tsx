'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

const YOUTUBE_ID = 'VSem0E2Xdrg';
const YT_ORIGIN = 'https://www.youtube-nocookie.com';

const CHAPTERS = [
  { sn: 0, time: '0:00', tr: 'Giriş', en: 'Introduction' },
  { sn: 16, time: '0:16', tr: 'Canlı ana sayfa, özellikler ve kredi paketleri', en: 'Live landing page, features and credit plans' },
  { sn: 57, time: '0:57', tr: 'Çözüm sayfaları ve şifre sıfırlama', en: 'Solutions showcase and password reset' },
  { sn: 93, time: '1:33', tr: 'Stüdyoya kayıt, giriş ve bakiye', en: 'Studio sign up, sign in and balance' },
  { sn: 119, time: '1:59', tr: 'Model seçimi, renk paleti ve çekim ayarları', en: 'Model selection, palette and shoot controls' },
  { sn: 152, time: '2:32', tr: 'Görsel yükleme, model kilidi ve üretim', en: 'Image upload, model lock and generation' },
  { sn: 179, time: '2:59', tr: 'Karşılaştırmalı üretim ve stüdyo sekmeleri', en: 'Comparative generation and studio tabs' },
  { sn: 207, time: '3:27', tr: 'Mobil görünüm ve kapanış', en: 'Mobile view and closing' },
];

const TOTAL_DURATION = '04:03';

export function OzellikTuru({ lang }: { lang: 'tr' | 'en' }) {
  const isTr = lang === 'tr';
  const [playerSrc, setPlayerSrc] = useState(
    `${YT_ORIGIN}/embed/${YOUTUBE_ID}?rel=0&playsinline=1&enablejsapi=1`
  );
  const [activeSn, setActiveSn] = useState<number | null>(null);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const tvRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const readyRef = useRef(false);
  const playingRef = useRef(false);
  const currentTimeRef = useRef(-1);
  const playerStateRef = useRef(-1);
  const clickSeqRef = useRef(0);
  const seekingUntilRef = useRef(0);
  const activeSnRef = useRef<number | null>(null);

  const sendCmd = useCallback((payload: unknown) => {
    try {
      iframeRef.current?.contentWindow?.postMessage(JSON.stringify(payload), YT_ORIGIN);
    } catch {
      // Cerceve hazir degilse yoksayilir.
    }
  }, []);

  const listenEvents = useCallback(() => {
    sendCmd({ event: 'listening', id: 1, channel: 'widget' });
  }, [sendCmd]);

  const markByTime = useCallback((sec: number) => {
    let matched: number | null = null;
    for (const ch of CHAPTERS) {
      if (ch.sn <= sec) matched = ch.sn;
    }
    if (matched === activeSnRef.current) return;
    activeSnRef.current = matched;
    setActiveSn(matched);
    const listEl = listRef.current;
    if (matched !== null && listEl && listEl.scrollHeight > listEl.clientHeight) {
      const btn = listEl.querySelector<HTMLElement>(`[data-sn="${matched}"]`);
      if (btn) {
        const top = btn.offsetTop;
        const bottom = top + btn.offsetHeight;
        if (top < listEl.scrollTop || bottom > listEl.scrollTop + listEl.clientHeight) {
          listEl.scrollTop = Math.max(0, top - listEl.clientHeight / 3);
        }
      }
    }
  }, []);

  const rebuildIframe = useCallback((sn: number) => {
    readyRef.current = false;
    currentTimeRef.current = -1;
    playerStateRef.current = -1;
    activeSnRef.current = sn;
    seekingUntilRef.current = Date.now() + 2600;
    setActiveSn(sn);
    setPlayerSrc(
      `${YT_ORIGIN}/embed/${YOUTUBE_ID}?rel=0&playsinline=1&enablejsapi=1&autoplay=1&start=${sn}`
    );
  }, []);

  const selectChapter = useCallback(
    (sn: number) => {
      const token = ++clickSeqRef.current;
      playingRef.current = true;
      activeSnRef.current = sn;
      seekingUntilRef.current = Date.now() + 2600;
      setActiveSn(sn);
      tvRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      if (!readyRef.current) {
        rebuildIframe(sn);
        return;
      }
      sendCmd({ event: 'command', func: 'seekTo', args: [sn, true] });
      sendCmd({ event: 'command', func: 'playVideo', args: [] });
      window.setTimeout(() => {
        if (token !== clickSeqRef.current) return;
        const t = currentTimeRef.current;
        const st = playerStateRef.current;
        const ok = t >= sn - 1 && t < sn + 30 && (st === 1 || st === 3);
        if (!ok) rebuildIframe(sn);
      }, 2000);
    },
    [rebuildIframe, sendCmd]
  );

  useEffect(() => {
    let tries = 0;
    const timer = window.setInterval(() => {
      if (readyRef.current || ++tries > 30) {
        window.clearInterval(timer);
      } else {
        listenEvents();
      }
    }, 1000);

    const onMessage = (e: MessageEvent) => {
      if (e.origin !== YT_ORIGIN || e.source !== iframeRef.current?.contentWindow) return;
      let data: { event?: string; info?: { playerState?: number; currentTime?: number } };
      try {
        data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
      } catch {
        return;
      }
      if (!data?.event) return;
      if (data.event === 'onReady') readyRef.current = true;
      const info = data.info;
      if (!info) return;
      if (typeof info.playerState === 'number') {
        playerStateRef.current = info.playerState;
        if (info.playerState === 1) playingRef.current = true;
      }
      if (typeof info.currentTime === 'number') {
        readyRef.current = true;
        currentTimeRef.current = info.currentTime;
        if (playingRef.current && Date.now() >= seekingUntilRef.current) {
          markByTime(Math.floor(info.currentTime));
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('message', onMessage);
    };
  }, [listenEvents, markByTime]);

  return (
    <section id="ozellik-turu" className="border-t border-white/5 bg-[#070710] px-6 py-20">
      <div className="mx-auto max-w-7xl">
        <div className="max-w-3xl">
          <div className="text-xs font-semibold uppercase tracking-widest text-purple-400">
            {isTr ? 'Özellik turu' : 'Feature tour'}
          </div>
          <h2 className="mt-3 text-3xl font-bold tracking-tight lg:text-4xl">
            {isTr
              ? "Fasheone Lingerie'nin tamamı, dört dakikada"
              : 'All of Fasheone Lingerie, in four minutes'}
          </h2>
          <p className="mt-3 text-gray-400">
            {isTr
              ? 'Ürün yüklemeden AI model seçimine, renk ve manken ayarlarından ikili model karşılaştırmasına kadar tüm akışı sağdan bölüm seçerek izleyebilirsiniz.'
              : 'Explore image upload, AI model selection, shoot controls, and side-by-side comparison. Pick any chapter on the right to jump straight there.'}
          </p>
        </div>

        <div className="otv mt-10" data-otv>
          <div ref={tvRef} className="otv-tv">
            <div className="otv-tv-ust">
              <span className="otv-rozet">{isTr ? 'TANITIM' : 'TOUR'}</span>
              <span>
                {isTr
                  ? 'Fasheone Lingerie özellik turu · tüm özellikler'
                  : 'Fasheone Lingerie feature tour · all features'}
              </span>
            </div>
            <div className="otv-ekran">
              <iframe
                ref={iframeRef}
                src={playerSrc}
                title={
                  isTr
                    ? 'Fasheone Lingerie özellik turu videosu (YouTube)'
                    : 'Fasheone Lingerie feature tour video (YouTube)'
                }
                allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
                loading="lazy"
                onLoad={listenEvents}
              />
            </div>
            <div className="otv-tv-alt">
              <span>
                {isTr
                  ? "Video YouTube'da oynar · Türkçe anlatım"
                  : 'Plays on YouTube · Turkish narration'}
              </span>
              <a
                className="otv-yt"
                href={`https://youtu.be/${YOUTUBE_ID}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {isTr ? "YouTube'da izle" : 'Watch on YouTube'}{' '}
                <span aria-hidden="true">↗</span>
              </a>
            </div>
          </div>

          <div className="otv-bolum">
            <h3 id="ozellik-turu-bolumler">
              {isTr ? 'Bölümler' : 'Chapters'}
              <small>
                {CHAPTERS.length} {isTr ? 'bölüm' : 'chapters'} · {TOTAL_DURATION}
              </small>
            </h3>
            <div className="otv-bolum-liste">
              <ol ref={listRef} aria-labelledby="ozellik-turu-bolumler">
                {CHAPTERS.map((ch) => (
                  <li key={ch.sn}>
                    <button
                      type="button"
                      data-sn={ch.sn}
                      aria-current={activeSn === ch.sn ? 'true' : undefined}
                      onClick={() => selectChapter(ch.sn)}
                    >
                      <span className="t">{ch.time}</span>
                      <span>{isTr ? ch.tr : ch.en}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
