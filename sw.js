// =========================================================
//  ▼▼▼ NIE USUWAJ – symulacja sieci dla panelu testów ▼▼▼
//  Panel może „wyłączyć sieć” albo ją spowolnić. Działa to na
//  każde wywołanie fetch() w tym pliku, więc testuje TWOJE strategie.
// =========================================================
let symulacja = { offline: false, opoznienieMs: 0 };
const prawdziwyFetch = self.fetch.bind(self);
self.fetch = async (...argumenty) => {
  if (symulacja.offline) throw new TypeError('Symulowany brak sieci (panel testów)');
  if (symulacja.opoznienieMs) await new Promise((r) => setTimeout(r, symulacja.opoznienieMs));
  return prawdziwyFetch(...argumenty);
};
const prawdziweRespondWith = FetchEvent.prototype.respondWith;
FetchEvent.prototype.respondWith = function (odpowiedz) {
  this.__obsluzone = true;
  return prawdziweRespondWith.call(this, odpowiedz);
};
self.addEventListener('message', (event) => {
  if (event.data?.typ === 'symulacja') {
    symulacja = { offline: Boolean(event.data.offline), opoznienieMs: Number(event.data.opoznienieMs) || 0 };
    event.ports[0]?.postMessage('ok');
  }
});
// ▲▲▲ koniec bloku NIE USUWAJ ▲▲▲

// =========================================================
//  sw.js – Ptasi Dziennik – offline-first
// =========================================================

importScripts('./js/db.js'); // kolejkaDB w Service Workerze (Background Sync)

// ---------- TODO 1: stałe ----------
const WERSJA = 'v1';
const CACHE_STATYCZNY = `ptasi-statyczny-${WERSJA}`;
const CACHE_DANE = `ptasi-dane-${WERSJA}`;
const CACHE_OBRAZY = `ptasi-obrazy-${WERSJA}`;
const AKTUALNE = [CACHE_STATYCZNY, CACHE_DANE, CACHE_OBRAZY];
const LIMIT_OBRAZKOW = 10;
const LIMIT_CZASU_MS = 3000;
const OBRAZEK_ZASTEPCZY = './img/zastepczy.svg';
const STRONA_OFFLINE = './offline.html';

const APP_SHELL = [
  './',
  './index.html',
  './offline.html',
  './manifest.webmanifest',
  './css/style.css',
  './js/app.js',
  './js/db.js',
  './js/panel-testow.js',
  './data/gatunki.json',
  './img/zastepczy.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

// ---------- TODO 2: install – precache app shell ----------
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_STATYCZNY);
    await cache.addAll(APP_SHELL);
    await self.skipWaiting();
  })());
});

// ---------- TODO 3: activate – sprzątanie starych wersji ----------
async function usunStareCache() {
  for (const nazwa of await caches.keys()) {
    if (!AKTUALNE.includes(nazwa)) await caches.delete(nazwa);
  }
}

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    await usunStareCache();
    await self.clients.claim();
  })());
});

// ---------- TODO 4: fetch – router strategii ----------
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(networkFirstZLimitem(request));
  } else if (request.destination === 'image') {
    event.respondWith(obrazyCacheFirst(request));
  } else if (request.mode === 'navigate') {
    // przy okazji otwarcia strony dosprzątaj cache, które pojawiły się już po activate
    event.waitUntil(usunStareCache());
    event.respondWith(nawigacja(request));
  } else {
    event.respondWith(cacheFirst(request, CACHE_STATYCZNY));
  }
});

// Strony: app shell z cache (ignoreSearch) → sieć → offline.html
async function nawigacja(request) {
  const zCache = await caches.match(request, { ignoreSearch: true });
  if (zCache) return zCache;
  try {
    return await fetch(request);
  } catch {
    return (await caches.match(STRONA_OFFLINE)) || Response.error();
  }
}

// CSS, JS, JSON: cache first, brakujące dopisz do cache statycznego
async function cacheFirst(request, nazwaCache) {
  const zCache = await caches.match(request);
  if (zCache) return zCache;
  const res = await fetch(request);
  if (res.ok) {
    const cache = await caches.open(nazwaCache);
    await cache.put(request, res.clone());
  }
  return res;
}

// Obrazki: cache first + limit wpisów + obrazek zastępczy
async function obrazyCacheFirst(request) {
  const zCache = await caches.match(request);
  if (zCache) return zCache;
  try {
    const res = await fetch(request);
    if (!res.ok) return (await caches.match(OBRAZEK_ZASTEPCZY)) || res;
    const cache = await caches.open(CACHE_OBRAZY);
    await cache.put(request, res.clone());
    await przytnijCache(CACHE_OBRAZY, LIMIT_OBRAZKOW);
    return res;
  } catch {
    return (await caches.match(OBRAZEK_ZASTEPCZY)) || Response.error();
  }
}

// ---------- TODO 5: limit wpisów (FIFO – najstarsze wypadają) ----------
async function przytnijCache(nazwa, max) {
  const cache = await caches.open(nazwa);
  const klucze = await cache.keys(); // od najstarszego
  const nadmiar = klucze.length - max;
  for (let i = 0; i < nadmiar; i++) {
    await cache.delete(klucze[i]);
  }
}

// ---------- TODO 6: network first z limitem czasu 3 s ----------
async function networkFirstZLimitem(request) {
  const cache = await caches.open(CACHE_DANE);
  const zSieci = fetch(request).then(async (res) => {
    if (res.ok) await cache.put(request, res.clone()); // tylko udane odpowiedzi
    return res;
  });
  zSieci.catch(() => {}); // przegrany wyścig nie zaśmieca konsoli

  try {
    const limit = new Promise((_, odrzuc) =>
      setTimeout(() => odrzuc(new Error('timeout')), LIMIT_CZASU_MS));
    const res = await Promise.race([zSieci, limit]);
    if (!res.ok) throw new Error(`HTTP ${res.status}`); // 503 → spróbuj kopii
    return res;
  } catch {
    const zCache = await cache.match(request);
    if (zCache) {
      const naglowki = new Headers(zCache.headers);
      naglowki.set('X-Z-Cache', '1');
      return new Response(await zCache.blob(), {
        status: zCache.status,
        statusText: zCache.statusText,
        headers: naglowki,
      });
    }
    return new Response('[]', { headers: { 'Content-Type': 'application/json' } });
  }
}

// ---------- BONUS: Background Sync ----------
self.addEventListener('sync', (event) => {
  if (event.tag === 'wyslij-kolejke') {
    event.waitUntil(wyslijKolejkeZSW());
  }
});

async function wyslijKolejkeZSW() {
  for (const o of await kolejkaDB.wszystkie()) {
    const res = await fetch('./api/obserwacje', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(o),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`); // odrzucenie = ponowienie później
    await kolejkaDB.usun(o.id);
  }
  // powiedz otwartym kartom, żeby odświeżyły listę
  for (const klient of await self.clients.matchAll({ type: 'window' })) {
    klient.postMessage({ typ: 'kolejka-wyslana' });
  }
}

// =========================================================
//  ▼▼▼ NIE USUWAJ – musi zostać NA KOŃCU pliku ▼▼▼
//  Żądania, których nie obsłużył Twój kod, w trybie symulacji
//  offline kończą się błędem sieci – tak jak naprawdę bez internetu.
// =========================================================
self.addEventListener('fetch', (event) => {
  if (symulacja.offline && !event.__obsluzone && new URL(event.request.url).origin === self.location.origin) {
    event.respondWith(Response.error());
  }
});
// ▲▲▲ koniec bloku NIE USUWAJ ▲▲▲
