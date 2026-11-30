// Product-local analytics preference. The site keeps both the choice and its daily browser ID.
(() => {
  'use strict';
  const config = document.currentScript?.dataset;
  if (!config || location.origin !== config.siteOrigin || window.top !== window ||
      document.getElementById('site-visit-preference')) return;
  const publicPaths = (config.publicPaths || '').split(',');
  const publicPage = () => publicPaths.includes(location.pathname.replace(/\/+$/, '') || '/');
  if (!publicPage()) return;
  const choiceKey = 'site-visits:analytics-choice:v1';
  const loadClient = () => import('/.well-known/site-visits/client.mjs');
  const withdrawalKey = choiceKey + ':withdrawn';
  let withdrawn = false;
  const privacySignal = () => navigator.globalPrivacyControl === true || navigator.doNotTrack === '1';
  function allowed() {
    try {
      if (withdrawn || sessionStorage.getItem(withdrawalKey) || localStorage.getItem(choiceKey) !== 'yes' || privacySignal()) return false;
      localStorage.setItem(choiceKey, 'yes');
      return true;
    } catch { return false; }
  }
  const labels = document.documentElement.lang?.startsWith('en') ? {
    title: 'Visit measurement', allow: 'Allow this site to count this browser once per day',
    detail: 'The daily identifier stays on this site. Only totals go to the reporting panel. You can change this choice here.',
    blocked: 'Your browser privacy setting disables measurement.'
  } : {
    title: 'Ziyaret ölçümü', allow: 'Bu sitede tarayıcımın günde bir kez sayılmasına izin veriyorum',
    detail: 'Günlük kimlik bu sitede kalır. Rapor paneline yalnızca toplamlar gider. Tercihinizi burada değiştirebilirsiniz.',
    blocked: 'Tarayıcınızın gizlilik tercihi ölçümü kapatıyor.'
  };
  const section = document.createElement('details');
  section.id = 'site-visit-preference';
  const summary = document.createElement('summary');
  summary.textContent = labels.title;
  const label = document.createElement('label');
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  label.append(toggle, document.createTextNode(' ' + labels.allow));
  const description = document.createElement('p');
  description.textContent = labels.detail;
  section.append(summary, label, description);
  document.body.append(section);
  let revision = 0;
  let client;
  const syncChoice = () => {
    toggle.checked = allowed();
    toggle.disabled = privacySignal();
    description.textContent = privacySignal() ? labels.blocked : labels.detail;
  };
  function localSessionAbsent() {
    const keys = config.sessionKeys?.split(',').filter(Boolean) || [];
    if (keys.some(key => localStorage.getItem(key) !== null)) return false;
    if (config.supabase === 'true') {
      for (let i = 0; i < localStorage.length; ++i) {
        if (/^sb-.+-auth-token(?:\.\d+)?$/.test(localStorage.key(i) || '')) return false;
      }
    }
    return true;
  }
  async function record() {
    const current = ++revision;
    syncChoice();
    section.hidden = !publicPage();
    if (section.hidden || !allowed() || document.visibilityState !== 'visible' || navigator.webdriver) return;
    try {
      if (!localSessionAbsent()) return;
      if (config.context === 'server') {
        // This route sees the existing session locally. It returns only a status, never an identity.
        const check = await fetch('/api/site-visit-context', { credentials: 'same-origin', cache: 'no-store',
          redirect: 'error', referrerPolicy: 'no-referrer' });
        if (check.status !== 204) return;
      }
      if (current !== revision || !allowed() || !publicPage()) return;
      client = await loadClient();
      await client.recordPageVisit({ hasAnalyticsConsent: () => current === revision && publicPage() && allowed(),
        isOwner: () => !localSessionAbsent() });
    } catch { /* Blocked storage, unknown identity or an unavailable collector leaves the site usable. */ }
  }
  function revoke() {
    ++revision;
    syncChoice();
    try {
      if (client) client.clearVisitIdentifier();
      else localStorage.removeItem('site-sayaci:istanbul-day:v1');
    } catch { /* Site measurement may be disabled. */ }
  }
  toggle.addEventListener('change', () => {
    withdrawn = !toggle.checked || privacySignal();
    try {
      if (withdrawn) sessionStorage.setItem(withdrawalKey, 'yes');
      else sessionStorage.removeItem(withdrawalKey);
      localStorage.setItem(choiceKey, withdrawn ? 'no' : 'yes');
    } catch {
      withdrawn = true;
      try { localStorage.removeItem(choiceKey); } catch {}
    }
    if (withdrawn) revoke(); else void record();
  });
  window.addEventListener('storage', event => {
    if (event.key !== choiceKey && event.key !== null) {
      if (config.sessionKeys?.split(',').includes(event.key) || (config.supabase === 'true' && event.key.startsWith('sb-'))) void record();
      return;
    }
    if (allowed()) void record(); else void revoke();
  });
  window.addEventListener('pageshow', record);
  window.addEventListener('popstate', record);
  window.addEventListener('pagehide', () => { ++revision; });
  document.addEventListener('visibilitychange', record);
  void record();
})();
