// =========================================================
//  app.js – Ptasi Dziennik – offline-first
//
//  kolejkaDB.dodaj(obiekt)  – dodaje obserwację (obiekt musi mieć pole id)
//  kolejkaDB.wszystkie()    – zwraca tablicę obserwacji w kolejce
//  kolejkaDB.usun(id)       – usuwa obserwację z kolejki
// =========================================================

const $ = (sel) => document.querySelector(sel);
let gatunkiPoId = {};

// ---------- 1. Service Worker ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js', { scope: './' })
    .catch((err) => console.error('[app] Błąd rejestracji SW:', err));

  // SW wysłał kolejkę w tle (Background Sync) → odśwież listę
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.typ === 'kolejka-wyslana') wczytajObserwacje();
  });
}

// ---------- 2. Status sieci ----------
function pokazStatus() {
  const el = $('#status-sieci');
  el.textContent = navigator.onLine ? 'online' : 'offline';
  el.className = `znaczek ${navigator.onLine ? 'online' : 'offline'}`;
}
window.addEventListener('online', pokazStatus);
window.addEventListener('offline', pokazStatus);
pokazStatus();

// TODO 9: gdy sieć wróci – wyślij kolejkę
window.addEventListener('online', () => wyslijKolejke());

function komunikat(tekst, typ = '') {
  const el = $('#komunikat');
  el.textContent = tekst;
  el.className = `komunikat ${typ}`;
}

// ---------- 3. Gatunki (atlas + lista wyboru) ----------
async function wczytajGatunki() {
  const res = await fetch('data/gatunki.json');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const gatunki = await res.json();
  gatunkiPoId = Object.fromEntries(gatunki.map((g) => [g.id, g]));

  $('#gatunek').innerHTML = gatunki
    .map((g) => `<option value="${g.id}">${g.nazwa}</option>`).join('');

  const atlas = $('#gatunki');
  atlas.innerHTML = '';
  for (const g of gatunki) {
    const fig = document.createElement('figure');
    fig.innerHTML = `<img src="${g.obrazek}" alt="" loading="lazy"><figcaption></figcaption>`;
    fig.querySelector('figcaption').innerHTML = `${g.nazwa}<i>${g.lacina}</i>`;
    atlas.append(fig);
  }
}

// ---------- 4. Obserwacje ----------
async function wczytajObserwacje() {
  let zSerwera = [];
  try {
    const res = await fetch('api/obserwacje');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    zSerwera = await res.json();
    $('#ostatnia-aktualizacja').textContent = res.headers.get('X-Z-Cache')
      ? 'Brak połączenia – pokazuję ostatnio zapisane dane.'
      : `Zaktualizowano: ${new Date().toLocaleTimeString('pl-PL')}`;
  } catch {
    $('#ostatnia-aktualizacja').textContent = 'Nie udało się pobrać obserwacji.';
  }

  // TODO 8: obserwacje oczekujące z kolejki
  let oczekujace = [];
  try {
    oczekujace = await kolejkaDB.wszystkie();
  } catch (err) {
    console.error('[app] Nie można odczytać kolejki:', err);
  }

  rysujObserwacje(zSerwera, oczekujace);
  pokazPamiec();
}

// Rysuje listę: najpierw oczekujące (data-status="oczekuje"), potem te z serwera
function rysujObserwacje(zSerwera, oczekujace) {
  const lista = $('#lista-obserwacji');
  lista.innerHTML = '';
  const idSerwera = new Set(zSerwera.map((o) => o.id));
  const czekajace = oczekujace.filter((o) => !idSerwera.has(o.id));
  const wszystkie = [
    ...czekajace.map((o) => ({ ...o, oczekuje: true })),
    ...zSerwera,
  ];
  for (const o of wszystkie) {
    const g = gatunkiPoId[o.gatunek];
    const li = document.createElement('li');
    li.dataset.status = o.oczekuje ? 'oczekuje' : 'wyslana';
    li.innerHTML = `<img src="${g ? g.obrazek : 'img/zastepczy.svg'}" alt="">
      <div><strong></strong><div class="szczegoly"></div></div>
      ${o.oczekuje ? '<span class="stan">oczekuje na wysłanie</span>' : ''}`;
    li.querySelector('strong').textContent = `${g ? g.nazwa : o.gatunek} × ${o.liczba}`;
    li.querySelector('.szczegoly').textContent =
      `${o.miejsce} · ${new Date(o.data).toLocaleString('pl-PL')}`;
    lista.append(li);
  }
  if (!wszystkie.length) lista.innerHTML = '<li>Brak obserwacji.</li>';

  // BONUS: licznik oczekujących
  $('#licznik-kolejki').textContent = czekajace.length
    ? `W kolejce: ${czekajace.length}`
    : '';
}

// ---------- 5. Zapis obserwacji ----------
function noweId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

$('#formularz').addEventListener('submit', async (e) => {
  e.preventDefault();
  const obserwacja = {
    id: noweId(), // TODO 10: stałe id nadane przy tworzeniu – chroni przed duplikatami
    gatunek: $('#gatunek').value,
    liczba: Number($('#liczba').value),
    miejsce: $('#miejsce').value.trim(),
    data: new Date().toISOString(),
  };
  const przycisk = e.submitter || $('#formularz button');
  przycisk.disabled = true;
  try {
    await wyslij(obserwacja);
    komunikat('Zapisano obserwację.', 'ok');
  } catch {
    // TODO 7: obserwacja nie przepada – trafia do kolejki
    try {
      await kolejkaDB.dodaj(obserwacja);
      komunikat('Brak połączenia – obserwacja czeka w kolejce i wyśle się sama.', 'ok');
      await zaplanujSync();
    } catch (err) {
      console.error('[app] Błąd zapisu do kolejki:', err);
      komunikat('Nie udało się zapisać obserwacji nawet lokalnie.', 'blad');
    }
  } finally {
    przycisk.disabled = false;
  }
  $('#miejsce').value = '';
  await wczytajObserwacje();
});

async function wyslij(obserwacja) {
  const res = await fetch('api/obserwacje', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obserwacja),
  });
  // TODO 7: 503 to dla fetch() „sukces” – trzeba sprawdzić res.ok
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ---------- TODO 9: wysyłanie kolejki ----------
let wysylanieTrwa = false;
async function wyslijKolejke() {
  if (wysylanieTrwa) return; // nie wysyłaj dwa razy naraz
  wysylanieTrwa = true;
  try {
    for (const o of await kolejkaDB.wszystkie()) {
      await wyslij(o);              // błąd przerywa pętlę
      await kolejkaDB.usun(o.id);   // usuń dopiero po sukcesie
    }
  } catch {
    /* reszta poczeka na następną okazję */
  } finally {
    wysylanieTrwa = false;
    await wczytajObserwacje();
  }
}

// ---------- BONUS: Background Sync ----------
async function zaplanujSync() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    if ('sync' in reg) await reg.sync.register('wyslij-kolejke');
  } catch (err) {
    console.warn('[app] Background Sync niedostępny:', err);
  }
}

// ---------- BONUS: zajętość pamięci ----------
async function pokazPamiec() {
  if (!navigator.storage?.estimate) return;
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    const mb = (b) => (b / 1024 / 1024).toFixed(2);
    $('#pamiec').textContent = `Zajęta pamięć: ${mb(usage)} MB z ${mb(quota)} MB dostępnych.`;
  } catch { /* brak danych – pomijamy */ }
}

// ---------- Start ----------
(async () => {
  try {
    await wczytajGatunki();
  } catch {
    komunikat('Nie udało się wczytać listy gatunków.', 'blad');
  }
  await wczytajObserwacje();
  await wyslijKolejke(); // coś mogło zostać w kolejce z poprzedniej sesji
  navigator.storage?.persist?.().catch(() => {});
})();
