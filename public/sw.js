// Service worker читалки.
//
// Задачи:
//  1) оболочка (страница, стили, скрипт, шрифты, иконки) — из кэша сразу, чтобы
//     приложение открывалось мгновенно и без сети;
//  2) данные читалки (/api/data, /api/bodies) — «сразу из кэша, потом обновим»:
//     при плохой связи список и тексты статей показываются из памяти;
//  3) картинки и видео — тоже в кэш, чтобы прочитанное открывалось без сети;
//  4) всё остальное (вход, админка, Fever, действия) — только через сеть.

const CACHE = 'rss-shell-v584';   // 195: оболочка перезабирается — иначе старый app.js живёт в кэше
// Кэш данных убран: «прогрев» статей никто не запрашивал, а кэш с
// авторизованными данными оставался на диске после выхода.
const MEDIA_CACHE = 'rss-media-v151';

const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  // Страница «нет связи»: её отдаём, когда сервер недоступен.
  '/offline.html',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/fonts/ptsansnarrow-400-cyrillic.woff2',
  '/fonts/ptsansnarrow-400-latin.woff2',
  // /app.js и /style.css НЕ предзагружаем: у них адрес с ?v=NNN, и копия
  // без версии в кэше лишала app.js номера сборки (версия показывалась 1.0).
  // Их сохраняет shellFirst() уже с версией в адресе.
];

// Первая установка (до неё не было активного воркера) не должна перезагружать
// открытую страницу: перезагрузка нужна только при обновлении оболочки.
//
// Флаг держим ещё и в кэше: воркер могут выгрузить между install и activate,
// и тогда память обнулялась — страница не получала сигнал «перезагрузитесь»,
// а человек оставался на старой оболочке.
const META_CACHE = 'rss-meta';
const UPDATE_MARK = '/update-pending';
let isUpdate = false;

async function markUpdate(pending) {
  const cache = await caches.open(META_CACHE);
  if (pending) await cache.put(UPDATE_MARK, new Response('1'));
  else await cache.delete(UPDATE_MARK).catch(() => {});
}

async function takeUpdateMark() {
  const cache = await caches.open(META_CACHE);
  const stored = await cache.match(UPDATE_MARK);
  if (stored) await cache.delete(UPDATE_MARK).catch(() => {});
  return Boolean(stored);
}

self.addEventListener('install', (event) => {
  isUpdate = Boolean(self.registration?.active);
  if (isUpdate) event.waitUntil(markUpdate(true).catch(() => {}));
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => { /* часть файлов может быть недоступна — не критично */ }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Флаг из кэша: воркер мог быть выгружен после install.
    const wasUpdate = isUpdate || await takeUpdateMark().catch(() => false);
    const keep = new Set([CACHE, MEDIA_CACHE, META_CACHE]);
    const names = await caches.keys();
    await Promise.all(names.filter((name) => !keep.has(name)).map((name) => caches.delete(name)));
    await self.clients.claim();
    // Сообщаем открытым страницам только при обновлении: на первой установке
    // перезагружать нечего.
    if (!wasUpdate) return;
    const clients = await self.clients.matchAll({ type: 'window' });
    for (const client of clients) client.postMessage({ type: 'reload', version: CACHE });
  })());
});

  // Список статей НЕ кэшируем: если большой ответ (~8 МБ) обрывался, из кэша
  // возвращалась старая копия, и в ленте оставались карточки удалённых статей.
  // Тела статей кэшируем по-прежнему — иначе не работает чтение офлайн.
const isFavicon = (path) => path === '/api/favicon';   // 404 значка запоминаем, чтобы не спрашивать снова
// Видео НЕ кэшируем: браузер запрашивает файл частями (Range), а cacheFirst
// отдавал целую копию из кэша — из-за этого плеер не начинал воспроизведение.
const isMedia = (path) => path === '/api/img' || path === '/api/thumb';
const isStatic = (path) => /\.(css|js|png|svg|ico|webmanifest|woff2?|ttf)$/.test(path);

/** Сразу отдаём из кэша, а свежее подтягиваем в фоне. */
/** Неудачную картинку запоминаем, чтобы не запрашивать её снова и снова. */
async function negativeCache(request, cacheName, event) {
  const cache = await caches.open(cacheName);
  const stored = await cache.match(request);
  if (stored) return stored;
  const response = await fetch(request);
  // Запись и подрезку кэша привязываем к событию: иначе воркер могут выгрузить
  // сразу после ответа, и в кэш ничего не попадёт.
  const write = async (value) => {
    await cache.put(request, value).catch(() => {});
    await trimMedia(cache).catch(() => {});
  };
  if (response.status === 404) {
    // null, а не '' — Response со статусом 204 не может иметь тело, иначе
    // конструктор бросает TypeError и «отрицательный» кэш не работал.
    const task = write(new Response(null, { status: 204 }));
    if (event?.waitUntil) event.waitUntil(task); else await task;
    return new Response('', { status: 404 });
  }
  if (response.ok) {
    const task = write(response.clone());
    if (event?.waitUntil) event.waitUntil(task); else await task;
  }
  return response;
}

// Оболочка версионируется через ?v=: кэшируем под точным адресом запроса.
// Версионные файлы ищем ТОЛЬКО точным совпадением: раньше второй поиск шёл с
// ignoreSearch и на новый /app.js?v=400 отдавал из кэша старый /app.js?v=399 —
// поэтому после деплоя браузер продолжал работать на прежней сборке.
async function shellFirst(request, event) {
  const url = new URL(request.url);
  const versioned = url.searchParams.has('v');
  const cache = await caches.open(CACHE);
  const exact = await cache.match(request);
  if (exact) return exact;
  if (!versioned) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
  }
  const fresh = await fetch(request);
  // Редирект не кэшируем: за ним может быть страница входа, и тогда вместо
  // скрипта из кэша отдавалась бы чужая страница.
  if (fresh && fresh.ok && !fresh.redirected) {
    const task = (async () => {
      await cache.put(request, fresh.clone()).catch(() => {});
      if (versioned) await dropOldVersions(cache, url).catch(() => {});
    })();
    if (event?.waitUntil) event.waitUntil(task); else await task;
  }
  return fresh;
}

/** Убирает из кэша другие версии того же файла: /app.js?v=399 при запросе v=400. */
async function dropOldVersions(cache, url) {
  const keys = await cache.keys();
  for (const key of keys) {
    const known = new URL(key.url);
    if (known.pathname !== url.pathname) continue;
    if (known.search === url.search) continue;
    await cache.delete(key).catch(() => {});
  }
}

async function cacheFirst(request, cacheName, event) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) {
    // В кэше мог оказаться пустой ответ или не-картинка (старые версии клали
    // всё подряд): такой «кадр» показывался пустым местом без заглушки.
    const cachedType = String(cached.headers.get('content-type') ?? '');
    const cachedLength = Number(cached.headers.get('content-length') ?? -1);
    if (cachedType.startsWith('image/') && cachedLength !== 0) return cached;
    await cache.delete(request).catch(() => {});
  }
  const fresh = await fetch(request);
  const type = String(fresh?.headers.get('content-type') ?? '');
  const length = Number(fresh?.headers.get('content-length') ?? -1);
  const usable = Boolean(fresh?.ok) && type.startsWith('image/') && length !== 0;
  if (usable) {
    // Копию сохраняем под тем же событием: без waitUntil воркер могли выгрузить
    // до записи, и картинка не попадала в кэш.
    const task = cache.put(request, fresh.clone()).then(() => trimMedia(cache)).catch(() => {});
    if (event?.waitUntil) event.waitUntil(task); else await task;
  }
  return fresh;
}

// Предел медиа-кэша: картинки неделями не вытеснялись и занимали сотни мегабайт.
const MEDIA_LIMIT = 400;

/** Оставляет в медиа-кэше не больше MEDIA_LIMIT записей (старые — первыми). */
async function trimMedia(cache) {
  const keys = await cache.keys();
  if (keys.length <= MEDIA_LIMIT) return;
  for (const key of keys.slice(0, keys.length - MEDIA_LIMIT)) await cache.delete(key);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Вход, админка, Fever и всё остальное «действия» — без кэша.
  if (/^\/(fever|admin)/.test(url.pathname)) return;
  // Неудачные значки запоминаем: иначе битый фавикон запрашивался при каждой отрисовке.
  if (isFavicon(url.pathname)) {
    event.respondWith(negativeCache(request, MEDIA_CACHE, event).catch(() => Response.error()));
    return;
  }
  // Остальные /api/ идут в сеть напрямую: у них своя логика обновления.
  if (/^\/api\//.test(url.pathname) && !isMedia(url.pathname)) return;

  if (isMedia(url.pathname)) {
    event.respondWith(cacheFirst(request, MEDIA_CACHE, event).catch(() => Response.error()));
    return;
  }

  // Оболочка: файлы — из кэша, страницы — с обновлением в фоне.
  event.respondWith((async () => {
    if (request.mode === 'navigate') {
      // Сначала сеть: иначе установленное приложение может долго показывать
      // старую оболочку (страница берётся из кэша, а свежая кладётся «на потом»).
      try {
        const fresh = await fetch(request);
        // В /index.html кладём только саму оболочку: раньше сюда попадал любой
        // ответ (в том числе чужая страница после редиректа), и приложение
        // открывалось с чужого адреса.
        const isShellPage = !fresh?.redirected
          && (url.pathname === '/' || url.pathname === '/index.html')
          && String(fresh?.headers.get('content-type') ?? '').includes('text/html');
        if (fresh && fresh.ok && isShellPage) {
          const cache = await caches.open(CACHE);
          // Запись оболочки — под waitUntil: иначе воркер могли выгрузить сразу
          // после ответа, и свежая страница не попадала в кэш.
          const task = (async () => {
            await cache.put('/index.html', fresh.clone()).catch(() => {});
            await cache.put(request, fresh.clone()).catch(() => {});
          })();
          if (event?.waitUntil) event.waitUntil(task); else await task;
        }
        return fresh;
      } catch {
        // Сервер недоступен: раньше браузер показывал свою страницу «сайт
        // недоступен». Теперь отдаём свою — в оформлении читалки, с темой
        // пользователя и кнопкой «Повторить».
        const offline = await caches.match('/offline.html', { ignoreSearch: true });
        if (offline) return offline;
        const shell = await caches.match('/index.html', { ignoreSearch: true }) ?? await caches.match('/', { ignoreSearch: true }) ?? await caches.match(request, { ignoreSearch: true });
        if (shell) return shell;
        throw new Error('нет сети и кэша');
      }
    }
    if (isStatic(url.pathname)) {
      try {
        return await shellFirst(request, event);
      } catch {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        throw new Error('нет сети и кэша');
      }
    }
    return fetch(request);
  })());
});

// «Прогрев» статей убран: клиент его никогда не запрашивал, а кэш данных
// оставался единственным местом, куда попадали авторизованные ответы.

