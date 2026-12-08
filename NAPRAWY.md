# NAPRAWY – Ptasi Dziennik offline-first

Autor: Dominik Ruszkiewicz
Wynik panelu testów: **14 z 14** – „Aplikacja jest offline-first!”

Każdy błąd opisany według schematu: **co nie działało → przyczyna → jak naprawiono**.

---

## 1. Aplikacja nie otwierała się bez sieci (brak app shell w cache)

- **Co nie działało:** po wyłączeniu sieci przeglądarka pokazywała swój ekran błędu zamiast aplikacji. Test „App shell jest w cache” – BŁĄD.
- **Przyczyna:** zdarzenie `install` w `sw.js` wywoływało tylko `skipWaiting()`, nic nie było zapisywane w cache. Nie istniały stałe z wersją ani lista plików powłoki.
- **Jak naprawiono:** dodałem stałe `WERSJA`, `CACHE_STATYCZNY`, `CACHE_DANE`, `CACHE_OBRAZY` oraz listę `APP_SHELL` (strona, `offline.html`, CSS, wszystkie pliki JS, `data/gatunki.json`, `img/zastepczy.svg`, manifest, ikony). W `install` pliki trafiają do cache przez `event.waitUntil(cache.addAll(APP_SHELL))`.

## 2. Wszystkie żądania szły prosto do sieci (zła obsługa zdarzenia `fetch`)

- **Co nie działało:** offline nic się nie ładowało – ani strona, ani CSS/JS, ani dane.
- **Przyczyna:** handler `fetch` robił tylko `event.respondWith(fetch(request))`, więc nie było żadnej odpowiedzi z cache przy braku sieci.
- **Jak naprawiono:** napisałem router strategii: `/api/` → network first z limitem czasu, obrazki → cache first z limitem i obrazkiem zastępczym, nawigacja → app shell z cache, pozostałe pliki (CSS, JS, JSON) → cache first.

## 3. Strona startowa z `?source=pwa` nie otwierała się offline

- **Co nie działało:** aplikacja uruchomiona z ikony (adres `./?source=pwa` z `start_url` w manifeście) nie startowała bez sieci, choć `./` był w cache.
- **Przyczyna:** `caches.match()` domyślnie porównuje cały adres razem z parametrami, a w cache był adres bez `?source=pwa`.
- **Jak naprawiono:** w funkcji `nawigacja()` używam `caches.match(request, { ignoreSearch: true })`.

## 4. Brak strony offline dla nieznanych adresów

- **Co nie działało:** nieznana strona bez sieci kończyła się błędem przeglądarki.
- **Przyczyna:** brak fallbacku dla nawigacji.
- **Jak naprawiono:** gdy strony nie ma w cache i `fetch()` rzuci błąd, SW zwraca `caches.match('./offline.html')`. Plik jest w precache, więc działa także offline.

## 5. Stare wersje cache nie były usuwane

- **Co nie działało:** cache `ptasi-statyczny-v0` z poprzedniej wersji zostawał w przeglądarce na zawsze.
- **Przyczyna:** zdarzenie `activate` wywoływało tylko `clients.claim()`, bez sprzątania.
- **Jak naprawiono:** w `activate` przechodzę po `caches.keys()` i usuwam każdy cache, którego nazwy nie ma w tablicy `AKTUALNE`. Ta sama funkcja (`usunStareCache`) odpala się też przy nawigacji, żeby usunąć cache, który pojawił się już po aktywacji.

## 6. Runtime cache obrazków bez limitu

- **Co nie działało:** każdy obejrzany obrazek zostawałby w pamięci na zawsze – cache rósłby bez końca.
- **Przyczyna:** brak osobnego cache na obrazki i brak przycinania.
- **Jak naprawiono:** obrazki trafiają do `ptasi-obrazy-v1`, a po każdym `cache.put()` funkcja `przytnijCache(CACHE_OBRAZY, 10)` usuwa najstarsze wpisy (FIFO – `cache.keys()` zwraca je w kolejności dodania).

## 7. Brak obrazka zastępczego offline

- **Co nie działało:** obrazek, którego nie było w cache, offline zostawiał „dziurę” w układzie.
- **Przyczyna:** brak fallbacku dla żądań z `destination === 'image'`.
- **Jak naprawiono:** przy błędzie sieci (albo odpowiedzi `!res.ok`) SW zwraca `img/zastepczy.svg` z precache.

## 8. Lista obserwacji nie działała offline i „wisiała” przy wolnej sieci (lie-fi)

- **Co nie działało:** bez sieci lista była pusta, a przy wolnym łączu (opóźnienie 6 s) użytkownik czekał na spinner.
- **Przyczyna:** odpowiedzi API nie były zapisywane w cache i nie było limitu czasu na żądanie.
- **Jak naprawiono:** funkcja `networkFirstZLimitem()` – udaną odpowiedź (`res.ok`) zapisuje w cache przez `res.clone()`, a `Promise.race()` z limitem 3 s oddaje kopię z cache, gdy sieć milczy lub zwraca błąd. Kopia dostaje nagłówek `X-Z-Cache: 1`, więc aplikacja pokazuje „pokazuję ostatnio zapisane dane”. Bez kopii i bez sieci – pusta lista `[]` zamiast wyjątku. Dodałem `zSieci.catch(() => {})`, żeby przegrany wyścig nie dawał „Uncaught (in promise)”.

## 9. Odpowiedź 503 udawała sukces – obserwacja przepadała

- **Co nie działało:** przy awarii serwera aplikacja pisała „Zapisano”, a obserwacji nigdzie nie było.
- **Przyczyna:** `fetch()` rzuca wyjątek tylko przy braku sieci; odpowiedź 503 jest dla niego „sukcesem”. Funkcja `wyslij()` nie sprawdzała `res.ok`.
- **Jak naprawiono:** w `wyslij()` dodałem `if (!res.ok) throw new Error(...)`. To samo sprawdzenie dodałem przy wczytywaniu gatunków i obserwacji.

## 10. Brak zapisu offline – obserwacja ginęła przy błędzie

- **Co nie działało:** komunikat „Obserwacja przepadła” – dane użytkownika były tracone.
- **Przyczyna:** w bloku `catch` przy zapisie nie było żadnej kolejki.
- **Jak naprawiono:** w `catch` obserwacja trafia do IndexedDB przez `kolejkaDB.dodaj()`. `wczytajObserwacje()` pobiera też kolejkę (`kolejkaDB.wszystkie()`) i rysuje oczekujące obserwacje z `data-status="oczekuje"` oraz etykietą „oczekuje na wysłanie” (optymistyczny interfejs).

## 11. Kolejka nie była wysyłana po powrocie sieci

- **Co nie działało:** obserwacje zostawały w kolejce na zawsze.
- **Przyczyna:** brak funkcji wysyłającej kolejkę i brak reakcji na zdarzenie `online`.
- **Jak naprawiono:** funkcja `wyslijKolejke()` wysyła obserwacje po kolei i usuwa każdą z kolejki **dopiero po sukcesie**; pierwszy błąd przerywa pętlę. Flaga `wysylanieTrwa` blokuje dwa równoległe wysyłania. Funkcja jest podpięta pod `window.addEventListener('online', …)` i wywoływana też przy starcie aplikacji.

## 12. Ponowne wysłanie tworzyłoby duplikaty

- **Co nie działało:** obserwacja nie miała `id`, więc każde ponowienie byłoby dla serwera nową obserwacją (a `kolejkaDB` wymaga pola `id`).
- **Przyczyna:** `id` nie było nadawane w formularzu.
- **Jak naprawiono:** przy tworzeniu obserwacji nadaję stałe `id: crypto.randomUUID()` (z zapasowym generatorem). Serwer rozpoznaje to samo `id` i nie zapisuje go drugi raz (idempotencja).

## 13. Bonus: Background Sync, licznik kolejki, zajętość pamięci

- **Co nie działało:** kolejka wysyłała się tylko przy otwartej karcie, użytkownik nie widział, ile czeka, ani ile miejsca zajmuje aplikacja.
- **Przyczyna:** brak tych funkcji.
- **Jak naprawiono:**
  - po dodaniu do kolejki `reg.sync.register('wyslij-kolejke')`; w `sw.js` `importScripts('./js/db.js')` i obsługa zdarzenia `sync`, która wysyła kolejkę i powiadamia kartę przez `postMessage` (tylko Chromium – zdarzenie `online` zostaje jako plan B),
  - licznik „W kolejce: N” w `#licznik-kolejki`,
  - `navigator.storage.estimate()` pokazuje zajętość w MB w `#pamiec`; dodatkowo `navigator.storage.persist()`.

## Sprawdzone bez zmian

- **Rejestracja SW i zakres:** `register('./sw.js')` – plik leży w katalogu głównym, więc zakres `./` obejmuje całą aplikację (dopisałem jawnie `{ scope: './' }`).
- **`manifest.webmanifest`:** ma `name`, `short_name`, `start_url: ./?source=pwa`, `scope`, `display: standalone`, kolory i ikony 192 i 512 px – kompletny. Problem z `start_url` był po stronie SW (punkt 3).
- **Zapis i odczyt danych lokalnych:** dane aplikacji (kolejka) trzymam w IndexedDB, a nie w `localStorage`, bo IndexedDB jest asynchroniczne i dostępne w Service Workerze.
