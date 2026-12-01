# Проверенный аудит `rss-reader` — рабочий список исправлений

**Источник:** `TODO-2026-12-01.md` (91 пункт).
**Проверено:** 2026-12-01, построчно по текущему коду.
**Метод:** каждый пункт сверен с кодом (не с текстом аудита): искал описанную конструкцию по именам функций, переменных и строк, фиксировал фактическое место (`файл:строка`) и дословный фрагмент.
**Тесты на момент проверки:** 104 / 104 (`node --test --test-isolation=none test/*.test.mjs`).

## Итог проверки

| Вердикт | Кол-во | Что значит |
|---|---:|---|
| Подтверждено | 84 | описанное реально есть в коде |
| Частично | 6 | суть верна, но часть подпунктов устарела или последствия преувеличены |
| Неверно | 1 | `P3.8` (часть подпунктов: `ids`, `engines`/`start.sh`) |
| Уже исправлено ранее | 2 подпункта | `P1.33.1` (часть), `P2.7` (часть) |

**Главный вывод:** аудит точный. Ложных срабатываний почти нет, номера строк в основном актуальны. Три пункта — не «старый код», а регрессии от моих недавних правок (`P1.31`, `P1.32`, `P2.12`), их делаю первыми.

## Волна 0 — мои регрессии (3 пункта, делать первыми) — **ЗАКРЫТО 2026-12-01**

Итерация: коммиты `01e0ac7` и `4239e86`, клиент 471 / стили 322 / кэш 438. Тесты: 109 (добавлен `test/regressions-wave0.test.mjs`).
Проверено живьём: сломанное превью → картинка остаётся в DOM, получает класс `ph` и иконку ленты; `backgroundBlocked(читаемая)=true`, `backgroundBlocked(соседняя)=false`, `patchCard(соседняя, background)` применяется; миниатюра и картинка статьи отдаются с `x-content-type-options: nosniff`; несуществующая миниатюра — 404 без `Location`.

- [x] **P1.31.** Глобальный capture-обработчик `error` удаляет `<img data-thumb>` раньше, чем срабатывает моя подстановка иконки ленты.
  - Где: `public/app.js:5298-5307`, проверка `if (img.dataset.thumb) { img.remove(); return; }` (5301).
  - Правка: для изображений с `data-fallback` не удалять, а отдать обработку `fallbackThumbs()`; удалять только превью без запасного адреса.
  - Тест: в браузере подменить `src` превью на битый → должен появиться `a-thumb.ph` с фавиконом, через 10 с вернуться настоящая картинка.

- [x] **P1.32.** `patchCard(..., { background: true })` и `patchComments` никогда не срабатывают: `state.listFrozen` выставляется на каждой отрисовке.
  - Где: `public/app.js:906` (`state.listFrozen = true`), `2334`, `2371` (guard).
  - Правка: разделить заморозку **состава** (список не пересобираем) и **точечное обновление** уже показанных карточек. Фоновые обновления разрешить всем карточкам, кроме выбранной/раскрытой (чтобы не дёргать текст под курсором и не терять выделение).
  - Тест: при открытой ленте изменить счётчик комментариев через API → у невыбранной карточки цифра обновляется, у выбранной — нет; перерисовок списка 0.

- [x] **P2.12.** Мои опечатки в медиа-прокси.
  - Где: `reader-core.mjs:2523` — `/.svg$/i` вместо `/\.svg$/i`; нет `...NOSNIFF` на первой WebP-ветке (2480) и в `serveThumb` (2775); `serveThumb` отдаёт `302 Location: source` (открытый редирект).
  - Правка: экранировать точку, добавить `NOSNIFF`, заменить 302 на 404/502, SVG в `serveThumb` санитизировать как в `serveImage`.
  - Тест: `curl` по SVG/PNG через прокси → правильные типы; тест на `looksLikeSvg` уже есть.

## Волна 1 — P0, безопасность (10 пунктов) — **ЗАКРЫТА 2026-12-01**

Итерация 4 (P0.5, P0.6, P0.8, P0.10): коммит `c37ff72`, клиент 475 / стили 326 / кэш 442. Санитайзер вынесен в `lib/html-sanitize.mjs` (им пользуются статьи, комментарии, ленты и Telegram — без циклического импорта). `feed.mjs`: только http(s) в ссылках, экранирование текста, санитизация контента. `telegram.mjs`: посты через общий санитайзер, схемы фото/видео, числовой id упоминания. `serveMedia`: nosniff, `sniffImageType` больше не выдаёт неизвестные байты за `image/jpeg`, текст ошибки не уходит клиенту. Клиент: allowlist атрибутов, `/api/` по списку эндпоинтов, `data-rss-embed` с проверкой схемы и хостинга плеера, `sandbox` и `no-referrer` у iframe. Тесты: 138 (добавлен `test/client-sanitize.test.mjs`). Живьём: статья разбирается в 23 299 символов и 7 картинок, ноль `script`/`on*`; ошибок в журнале нет.

Итерация 3 (P0.3 + P0.4): коммит `4ea1b50`, клиент 474 / стили 325 / кэш 441. `cleanBlock` переписан на allowlist: имя тега разбирается как есть (с «_» и «:»), опасные блоки вырезаются с содержимым в три прохода (включая `</svg >` и `<scr<script>ipt>`), атрибуты — по списку, схемы проверяются (`javascript:`, `data:text/html`, `data:image/svg+xml` не проходят), `srcset` собирается только из http(s). Комментарии всех провайдеров проходят через `sanitizeThreads` в реестре. Тесты: 133 (добавлен `test/sanitizer.test.mjs`, 7 проверок с пейлоадами из аудита). Живьём: разбор статьи не изменился (16 691 символ, 7 картинок); комментарии статьи Хабра — 139 узлов, 27 436 символов текста, 16 ссылок, 6 картинок, ноль `script`/`on*`/`javascript:`/`iframe`/`style=`; в браузере тело статьи 1590 символов, 10 картинок, ноль опасной разметки.

Итерация 2: коммит `c32217a`, клиент 473 / стили 324 / кэш 440. Тесты: 126 (добавлены `test/redirect-host.test.mjs` и `test/xss-escapes.test.mjs`). Проверено живьём: запрос с `Host: evil.com` получает 301 на `https://rss.letsplay.today/` (домен из PUBLIC_HOST, не из заголовка); статья с `link: javascript:alert(1)` рисуется без ссылки в заголовке, обычная ссылка остаётся `https:`.

Итерация P0.1: коммит `d61e474`, клиент 472 / стили 323 / кэш 439. Новый модуль `lib/http-client.mjs`: имя резолвится один раз в `lookup` самого соединения, проверяются все адреса, литеральные IP проверяются до подключения. `safeFetch` переведён на него. Тесты: 119 (добавлен `test/pinned-http.test.mjs`, 10 проверок: тело/заголовки, gzip, json, отказ на запрещённый адрес, редиректы с проверкой каждого шага, отказ на localhost/169.254.169.254/file:/ftp:, проверка всех адресов имени). Живьём: картинки, текст статьи, витрина и 48 лент обновляются; таймауты только у livejournal.com, который с сервера не отвечает вовсе (curl тоже: `http=000`).

- [x] **P0.1.** SSRF через DNS Rebinding: `assertPublicUrl` резолвит домен, `fetch` резолвит заново.
  - Где: `lib/net-guard.mjs:160` (`dns.lookup`), `186` (`fetch`).
  - Правка: свой HTTP-клиент на `node:http`/`node:https` с опцией `lookup`: резолвим один раз, проверяем **все** адреса через `isBlockedAddress`, подключаемся к проверенному IP (сохраняя `Host` и `servername` для TLS). Зависимостей не добавляем.
  - Тест: юнит на клиент (подмена `lookup`), кейсы: домен → 127.0.0.1, домен → 169.254.169.254, публичный домен, редирект на приватный адрес.

- [x] **P0.2.** Open Redirect при пустом `PUBLIC_HOST`.
  - Где: `server.mjs:541-550`.
  - Правка: требовать явный `PUBLIC_HOST` (или белый список), иначе `400`; из `Host` адрес не строить вообще.
  - Тест: юнит на чистую функцию выбора хоста; в проде `curl -H 'Host: evil.com'` → 400.

- [x] **P0.3.** Обход серверного HTML-санитайзера.
  - Где: `lib/readability.mjs:63, 72, 82-83, 221, 304`.
  - Правка: строгий allowlist тегов и атрибутов; матчить любые имена `/<([a-z][^\s/>]*)([^>]*)>/gi` и закрывающие `</[^>]*\s*>`; `data:image/*` только в `img[src]`; экранировать значения в `addMissedMedia`, `markEmbeds`, `markPlayers`.
  - Тест: набор XSS-пейлоадов из аудита (`<x_y onfocus>`, `<a:b onclick>`, `</svg >`, `<scr<script>ipt>`, `javascript:` в href) → в выходе нет `on*` и `javascript:`.

- [x] **P0.4.** Комментарии провайдеров Habr/WP/iXBT/LJ отдают сырой HTML.
  - Где: `lib/comments.mjs:80` (единственный вызов `sanitizeHtml`), остальные провайдеры без него. Клиент санитизирует (`public/app.js:1488`), поэтому severity ниже, но контракт сервера нарушен.
  - Правка: единая обёртка результата провайдера: `html: sanitizeHtml(raw, baseUrl)`.
  - Тест: каждый провайдер на пейлоаде → чистый HTML.

- [x] **P0.5.** Обход `cleanPostHtml` и инъекция в `telegramTextToHtml`.
  - Где: `lib/telegram.mjs:76, 187-194, 285`.
  - Правка: прогонять `cleanPostHtml` через общий `sanitizeHtml`; `photos`/`videos` только `https?:`; `entity.user.id` через `/^\d+$/` + `attr()`.
  - Тест: пейлоады с одинарными кавычками, без кавычек, `javascript:`, `<iframe>`.

- [x] **P0.6.** `lib/feed.mjs`: сырой HTML и `javascript:` в ссылках.
  - Где: `lib/feed.mjs:70-74` (`absolutize`), `108`, `145` (ветки без явного `type`).
  - Правка: в `absolutize` разрешать только `http(s)`; plain text всегда экранировать; итоговый `content` — через `sanitizeHtml`.
  - Тест: лента с `javascript:` в `<link>`/`<img src>`, с `<tag>` в тексте.

- [x] **P0.7.** Неэкранированный `item.excerpt` в Fever-HTML.
  - Где: `reader-core.mjs:2101`.
  - Правка: экранировать `& < > " '`.
  - Тест: юнит на хелпер сборки HTML (вынести в `lib/`).

- [x] **P0.8.** `serveMedia`: нет `NOSNIFF`, принимается любой тип, `err.message` уходит клиенту.
  - Где: `reader-core.mjs:2806-3002` (5 ветвей отдачи), `2998` (`502` с `err.message`).
  - Правка: `...NOSNIFF` во все ответы; проверять `content-type` и магические байты при сохранении/отдаче; SVG — только санитизированный с CSP; наружу — обобщённый текст ошибки.
  - Тест: запрос `/api/media` с подменённым файлом (HTML) → не отдаётся как изображение без nosniff.

- [x] **P0.9.** Заголовок карточки строит ссылку без проверки схемы.
  - Где: `public/app.js:1966-1968`.
  - Правка: `safeHttpUrl(item.link)`, при небезопасной схеме — заголовок без ссылки.
  - Тест: браузер — статья с `link: javascript:alert(1)` → ссылки нет.

- [x] **P0.10.** Клиентский `sanitize()`: чёрный список атрибутов и доверие к `data-rss-embed`/`/api/`.
  - Где: `public/app.js:5826-5854`.
  - Правка: allowlist атрибутов по тегам (убрать `id`, `name`, `class`, `autofocus`, `popover`); `.embed-box` строить после очистки (свой атрибут не из статьи); `/api/` разрешать только `/api/media?`, `/api/img?u=`, `/api/video?u=`; в `setupEmbeds` добавить `sandbox` и `referrerPolicy`.
  - Тест: статья с `<div id="toast">`, `<img src="/api/comments?...">`, `<div class="embed-box" data-rss-embed="...">` → в DOM ничего из этого не остаётся.

## Волна 2 — P1, целостность данных (9 пунктов)

- [ ] **P1.5.** `Store.close()` теряет отложенный `state.json`.
  - Где: `lib/store.mjs:357-366`. Правка: перед `clearTimeout` — `await this.saveStateNow({ bump: false })`.
  - Тест: пометить статью прочитанной и сразу закрыть → в файле есть отметка.
- [ ] **P1.6.** Гонка `#saveFeed()` и `setBody()`: новый снимок теряется.
  - Где: `lib/store.mjs:331-339`. Правка: счётчик мутаций по `feedId`, снимать `dirtyFeeds`/таймер/`openFeeds` только при неизменной версии.
  - Тест: параллельно `setBody` и `#saveFeed` → оба тела на диске.
- [ ] **P1.7.** `pruneContent()` читает диск мимо `#loadFeed`.
  - Где: `lib/store.mjs:414-425`. Правка: через `#loadFeed()` и общий `feedLoads`.
  - Тест: `pruneContent` во время `setBody` → тело не теряется.
- [ ] **P1.8.** `#loadFeed()` глотает ошибку чтения и кладёт `{}`.
  - Где: `lib/store.mjs:268-272`. Правка: ретраи как в `#readStateFile`, при неустранимой ошибке — исключение.
  - Тест: эмуляция `EBUSY` → `setBody` не перезаписывает файл одной статьёй.
- [ ] **P1.9.** `Users` мутирует состояние до успешной записи.
  - Где: `lib/users.mjs:176-181` и др. Правка: применять к клону, коммитить после `rename`, откат в `catch`.
  - Тест: сбой `save()` → в памяти старое значение.
- [ ] **P1.10.** Fail-open при нечитаемом `users.json`.
  - Где: `lib/users.mjs:33-55`. Частично закрыто (3 ретрая, `users.json.broken-<ts>`), но фатального выхода нет.
  - Правка: при существующем, но нечитаемом файле — завершать запуск с ошибкой (fail-closed), `admin/admin` не создавать.
  - Тест: битый `users.json` → процесс не стартует.
- [ ] **P1.11.** `pruneState` удаляет избранное сверх 20 000.
  - Где: `reader-core.mjs:818-825`. Правка: чистить только `db.read`; `db.starred` не трогать.
  - Тест: 20 001 отметка → избранное не изменилось.
- [ ] **P1.12.** `toMeta()` теряет `messageId`/`imageFileId`, а `usableImage` отсекает `/api/media`.
  - Где: `reader-core.mjs:457-482`. Правка: добавить поля; разрешить внутренний `/api/media?` в `usableImage`.
  - Тест: пост бота → `/api/media?f=…&m=…` отдаёт файл.
- [ ] **P1.13.** Семафор `runCwebp` превышается, очередь без предела.
  - Где: `reader-core.mjs:2544-2609`. Правка: ограничить очередь (при переполнении отдавать оригинал), передавать слот без освобождения.
  - Тест: юнит на счётчик при параллельных вызовах.

## Волна 3 — P1, сервер и сеть (12 пунктов)

- [ ] **P1.1.** `clientIp()` берёт первый адрес `X-Forwarded-For` → обход лимита входа.
  - Где: `server.mjs:845`, `deploy/nginx.conf.example`. Правка: читать справа налево, пропуская доверенные прокси; в nginx — `$remote_addr`.
- [ ] **P1.2.** Basic Auth без лимита и с синхронным `scryptSync`.
  - Где: `server.mjs:270-274`, `lib/auth.mjs:15, 24`. Правка: подключить `loginBlocked`/`loginFailed`; перейти на асинхронный `scrypt` с ограничением параллелизма.
- [ ] **P1.3.** Остатки legacy-авторизации в ядре.
  - Где: `reader-core.mjs:301-309` (`api_key` в query для любых `/api/*`), `3056` (`POST /api/settings/credentials` без проверки `current`).
  - Правка: удалить маршрут и ветку; `api_key` принимать только для `/fever/`.
- [ ] **P1.4.** `sanitizeSvg` обходится однопроходными регэкспами.
  - Где: `lib/media-types.mjs:43-55`. Правка: отдавать сторонние SVG как `application/octet-stream` **или** перейти на разбор XML с allowlist.
- [ ] **P1.14.** Утечка сокетов: на ранних выходах нет `response.body?.cancel()`.
  - Где: `reader-core.mjs:338-340, 1895, 2364, 2468, 2665-2672, 2752, 2815, 2837, 2937`, `lib/habr-now.mjs:105`.
  - Правка: `await response.body?.cancel().catch(() => {})` на всех ранних выходах.
- [ ] **P1.15.** `serveVideo` рвёт видео дольше 20 с и дописывает текст в поток.
  - Где: `reader-core.mjs:2362`. Правка: таймаут только на заголовки; при `res.headersSent` — `res.destroy()`.
- [ ] **P1.16.** `readBody`/`readRawBody`: дочитывание вхолостую и возможное зависание.
  - Где: `reader-core.mjs:1825-1827`, `server.mjs:223`. Правка: флаг `settled`, `req.destroy()` при переполнении, обработка `aborted`/`close`.
- [ ] **P1.17.** `startTelegramBot` без `catch`, гонки смены токена, таймеры после `stop()`.
  - Где: `reader-core.mjs:2241-2296, 4056, 4091, 4127`. Правка: `catch`, в `applyTelegramToken('')` — `botStopped`/`botGeneration`, отмена таймеров в `stop()`, проверки `stopped` в циклах.
- [ ] **P1.18.** `refreshFeed` делает HTTP-запрос для `telegram-bot` до проверки типа.
  - Где: `reader-core.mjs:906, 913`. Правка: проверять `kind` в начале.
- [ ] **P1.19.** `getFile` без таймаута и `r.ok`; токен в текстах ошибок; `telegramFileUrl` без валидации `filePath`.
  - Где: `reader-core.mjs:2988, 3000`, `lib/telegram.mjs:24, 238`. Правка: таймаут, проверка `r.ok`, вырезать токен из ошибок, `signal` в `getUpdates`, валидация пути.
- [ ] **P1.20.** `POST /api/opml` без предела числа подписок.
  - Где: `reader-core.mjs:3822-3832`. Правка: не больше 500 записей или 400.
- [ ] **P1.21.** Утечка SSE-подписок, перекрытие `pushRevisions()`.
  - Где: `server.mjs:570-578, 441-462`. Правка: проверять `res.destroyed`/`writableEnded`, флаг `inFlight`, удалять сокет при ошибке записи.
- [ ] **P1.22.** Graceful shutdown: нет `shuttingDown`, серверы не закрываются.
  - Где: `server.mjs:787-803`. Правка: флаг, `server.close()`, затем ядра и `flushAllStores()`.
- [ ] **P1.23.** `traffic.json`: длина ключа не ограничена.
  - Где: `lib/traffic.mjs:49, 54-57, 76`. Правка: ограничить длину ключа и число параметров, учитывать только известные маршруты.

## Волна 4 — P1, фронтенд и деплой (10 пунктов)

- [ ] **P1.24.** `ENTITIES[code]` без `hasOwn` в `lib/habr-now.mjs:51` → `&constructor;`.
  - Правка: `Object.create(null)` или `Object.hasOwn`. Тест: `&constructor;` остаётся текстом.
- [ ] **P1.25.** `{}` как карта комментариев, отсутствие `visited`, `parent === id`.
  - Где: `lib/comments.mjs:145-158, 187-207, 322-335, 397-426`. Правка: `new Map()`, `visited`, игнорировать циклы.
- [ ] **P1.26.** `habr-now`: после очистки списка остаётся `etag` → вечный `304`.
  - Где: `lib/habr-now.mjs:183-188, 202`. Правка: сбрасывать `state.etag` вместе с `items`.
- [ ] **P1.27.** Парсеры: `break` в `stripJunkBlocks` и удаление хвоста, O(P²) в telegram.
  - Где: `lib/readability.mjs:160-190`, `lib/telegram.mjs:135, 265`. Правка: не удалять до конца документа, `Set` вместо `some`, карта UTF-16 один раз.
- [ ] **P1.28.** `sw.js`: `new Response('', { status: 204 })` бросает `TypeError`.
  - Где: `public/sw.js:78`. Правка: `new Response(null, { status: 204 })`.
- [ ] **P1.29.** `flushPendingReads` удаляет отметку без сверки значения.
  - Где: `public/app.js:3201`. Правка: удалять при совпадении значения.
- [ ] **P1.30.** Бесконечные `/api/bodies` при пустом ответе.
  - Где: `public/app.js:2944`. Правка: `if (isBodyLoaded(id)) continue;` (или проверка `payload.bodies`).
- [ ] **P1.33.** Гонки `switchView`/`loadData`, таймеры без авторизации, `?reset=1`.
  - Где: `public/app.js:1872-1887, 5044-5200, 5651-5695, 5617`. Правка: `mySeq` во всех `.then/.catch`, счётчик для `loadData`, проверка авторизации в таймерах, не стартовать при `resetRequested`.
- [ ] **P1.34.** Безопасность `install-vps.sh`/`install.sh`.
  - Где: `deploy/install-vps.sh:95-101, 150-179, 195-203`; `deploy/install.sh:79-111`. Правка: `mktemp -d` + `trap`, `$CURL`, `sha256sum -c` по `SHASUMS256.txt`, валидация `DOMAIN`/`APP_USER`, `(umask 077; cat > "$ENV_FILE")`, `printf '%q'`.
- [ ] **P1.32 (продолжение).** См. волну 0.

## Волна 5 — P2 (36 пунктов)

### Сервер, API, Fever
- [ ] **P2.1.** `userStats`: `!item.read` вместо `!state.read[item.id]` (`server.mjs:296`).
- [ ] **P2.2.** Смена своего пароля разлогинивает (`server.mjs:656-677`): выдавать новую cookie с новым `sessionVersion`, лимитировать проверку `current`.
- [ ] **P2.3.** CSRF: `Host` с регистром/портом (`lib/csrf.mjs:19-21`) — нормализовать.
- [ ] **P2.4.** `safeFetch`: обернуть `new URL(location)`, нормализовать заголовки (`new Headers`), `AbortSignal.any`, дополнить `V6_BLOCKS` (`fec0::/10`, `::ffff:0:0:0/96`), окно `looksLikeSvg` до 4–8 КБ.
- [ ] **P2.5.** Fever: `isWrite` без `unread_recently_read`, `form.get(...)==='1'` вместо `has`, JSON-тело не читается.
- [ ] **P2.6.** `linkKey`: `.toLowerCase()` на всём ключе (`lib/read-link.mjs:11`) — только `host`, плюс `port`.
- [ ] **P2.7.** Утечка ESM-кэша (`server.mjs:125`) — фабрика `createCore` (см. P3.11). Вторая половина пункта устарела.
- [ ] **P2.8.** `?api_key=` работает на `/api/admin/*`, 500 отдаёт `err.message` (`server.mjs:275-279, 318, 734`).
- [ ] **P2.9.** `traffic.mjs`: таймер сбрасывается до записи, нет ретраев `rename`/`flush()`, `sizeOf` без `encoding` и для `Uint8Array`.
- [ ] **P2.10.** `Users.rename` не пересчитывает `apiKey` (Fever при этом не ломается — см. уточнения).
- [ ] **P2.11.** `httpGet`: повтор по `https` при `SsrfError`, потеря типа ошибки (`reader-core.mjs:428-442`).
- [ ] **P2.13.** Относительные ссылки резолвятся от исходного URL, а не `finalUrl` (`1327-1329, 1375, 1384-1386, 1968`).
- [ ] **P2.14.** Пять обработчиков: `before` → `NaN`, `habr-now` в read/view, `passesFilters`, `counts.starred`, дублирование `comments.count`, `rememberSeen` при удалении ленты.
- [ ] **P2.15.** `feed.mjs`: `commentsCount: 0`, `<author>Текст</author>`, сущности в `pickImage` (подпункт про `discoverFeedLinks` устарел).
- [ ] **P2.16.** `telegram.mjs`: `chat.me` матчится как `t.me`, дубль цитаты, `messageId = NaN`, границы `offset`/`length`, `<divider`.
- [ ] **P2.17.** `xml.mjs`: `attrs` на `Object.create(null)`, регистр закрывающих тегов, `<tag / >`, `&` в `serializeChildren`, суррогаты.
- [ ] **P2.18.** `imagesize.mjs`: `FF FF`, остановка на `0xDA`, `offset + 9 <= length`, PNG `IHDR` и `> 0`.
- [ ] **P2.19.** `comments.mjs`: `JSON.parse` без `try`, усечение глубины Tolstoy, вечный `hasMore` в LJ.
- [ ] **P2.20.** `readability.mjs`: порядок атрибутов `<meta>`, `<div\b` в `stripHeadingSections`, экранирование в `stripJunkSentences`.
- [ ] **P2.21.** `habr-now.mjs`: `Array.isArray(ref.hubs)`, валидация `id`, копия `cachedMostReading()` без `inFlight`.

### Фронтенд и PWA
- [ ] **P2.22.** Двойное экранирование URL в `imagesOnly`, `&amp;` в `<video>`, `srcset` с запятыми (`app.js:1392-1395, 5770-5784, 5856`).
- [ ] **P2.23.** `goRelative()` не вызывает `renderList()` и оставляет `.a-actions` скрытыми (`3107-3129`).
- [ ] **P2.24.** `state.settings = payload.settings` без проверки (`4712, 4775`).
- [ ] **P2.25.** 13 подпунктов UI-состояния (см. таблицу проверки): пустое дерево недостижимо, нет `if (!feed) return`, нет `resetSnapshot` после удаления, нет `renderSidebar` после DnD, утечка `dragScrollTimer`, `snapshot.ids.delete` при ошибке звезды, `try/catch` в `#set-fetch-full`, `#queue-*` без обновления `fetching`, `#menu-unread` без `resetHistory`, `patchCard` без `fallbackThumbs`, OPML без `res.ok`.
- [ ] **P2.26.** Свайпы поверх модалок и `<pre>`, нет `touchcancel`; каскад `.modal-head`/`.who-badge`; `padding-right` в `.a-head`; `.a-actions button` без `.icon-btn`.
- [ ] **P2.27.** `sw.js`: `isUpdate` в памяти, `cache.put`/`trimMedia` вне `waitUntil`, `negativeCache` без `trimMedia`, `!fresh.redirected` в `shellFirst`.
- [ ] **P2.28.** Админка: `localStorage` без `try`, `type="text"` для пароля, нет защиты от двойного клика, нативные `prompt`/`confirm` (4 шт.).
- [ ] **P2.29.** `offline.html`: первый таймер не сохраняется, нет `inFlight`/`AbortController` на вызов.

### Инфраструктура и утилиты
- [ ] **P2.30.** `nginx.conf.example`: убрать `proxy_buffering off` из `location /`, `chunked_transfer_encoding off` из SSE.
- [ ] **P2.31.** `install-vps.sh`: `$(find)` без `-print0`, `awk` не проверяет `http_done/tls_done` и врёт об успехе, повторный запуск без `DOMAIN`, `install.sh` игнорирует `HOST`/`PORT`, healthcheck без `die`.
- [ ] **P2.32.** `publish.ps1`: бамп версии до проверки diff, `git fetch` без падения, `Remove-Item` без проверки пути, сканер не исключает `.git` и не смотрит `.env/.yml/.conf/.pem/.key/.webmanifest`.
- [ ] **P2.33.** `fix-encoding.mjs`: `looksNormal` по 3 словам, запись при 0 шагах, нет проверки аргументов.
- [ ] **P2.34.** `measure-article.mjs`: санитизация двумя регэкспами, `height: none`, нет проверки аргументов.
- [ ] **P2.35.** `cdp-traffic.mjs`: `send()` без таймаута, `close()` не отклоняет `pending`, скрипт необратимо меняет данные (`view:'full'`, звезда).
- [ ] **P2.36.** `start.cmd` в LF вместо CRLF, нет `.gitattributes`.

## Волна 6 — P3 (11 пунктов)

- [ ] **P3.1.** systemd hardening (`deploy/rss-reader.service`): `PrivateDevices`, `ProtectKernel*`, `ProtectClock`, `ProtectHostname`, `CapabilityBoundingSet=`, `RestrictAddressFamilies`, `UMask=0027`, `StartLimitIntervalSec/Burst`.
- [ ] **P3.2.** `sed` с `|` без экранирования (`install.sh:115-119`, `install-vps.sh:184-188`); мёртвый `ADMIN_PASS` только в `install.sh:83`.
- [ ] **P3.3.** a11y: `role="dialog"`, `aria-modal`, `aria-labelledby`, `role="status"`, `aria-label`, формы, `:focus-visible` в `offline.html` (в `index.html` сейчас 0 вхождений `role="dialog"`).
- [ ] **P3.4.** Рост `Map`/`Set`, `feed.id` без `encodeURIComponent`, мёртвый `videoList`, `countsRequested` без удаления в `catch`, `manualRead.set` в горячей клавише `m`, пауза 1.5 с.
- [ ] **P3.5.** Последний админ, `.on('error')` у серверов, `nosniff` для статики, атомарность `migrateLegacy`, `saveStateSoon().catch`, валидация `BODY_LIMIT`, не поднимать ядро на 404. (ACME и «лишний DNS» — устарели.)
- [ ] **P3.6.** `reader-core.mjs`: валидация `POST /api/tree`, `toOpml` без мутации `db.folders`, границы в `firstGifFrame`, защита `sessionSecret`, неиспользуемые переменные.
- [ ] **P3.7.** Мёртвый код парсеров: ветка `type === 'text'` в `atomContent`, `decodeHtmlEntities` дублирует `xml.mjs`, WP-код вне реестра, `emojiFromHex`, `Uint8Array` в `imageSize`.
- [ ] **P3.8.** `admin.js` (NaN в `when`, маскирование `apiKey`), дубль `.a-body .img-row`, `bump-version --set`, `statSync` в `check-syntax`, селекторы `cdp-traffic`, `.gitignore` (`node_modules/`, `*.tmp`, `.env*`). Часть пунктов неверна: `engines`/`start.sh` согласованы, переменной `ids` нет.
- [ ] **P3.9.** Тесты: нет на `server.mjs`, `reader-core.mjs`, `public/app.js` (`sanitize`), `public/sw.js` (`users`/`fever` покрыты).
- [ ] **P3.10.** Перенести 8 исторических файлов в `docs/archive/` и исключить их в `publish.ps1`.
- [ ] **P3.11.** Техдолг: `createCore` вместо `import(?u=)`, модули, SSE вместо опроса (сейчас `server.mjs:467`), разбить `app.js` (6024 строки).

## Где аудит неточен (учесть при исправлении)

| Пункт | Уточнение |
|---|---|
| P0.3 | Теги `svg`/`form`/`button` и др. **есть** в блочном вырезе; `<svg>…</svg >` выживает из-за незакрытого `\s*` в регэкспе, а не из-за списка. П. 4 — не XSS, а отсутствие валидации (кавычку внедрить нельзя). |
| P0.4 | Наш клиент санитизирует комментарии (`app.js:1488`), поэтому «stored XSS в интерфейсе» — преувеличение; остаётся нарушение контракта сервера. |
| P0.6 | Явный `type="text"` уже экранируется (`feed.mjs:91-95`); проблемные ветки — без `type` и `rssContent`. |
| P0.10 | П. 2 преувеличен: `setupEmbeds` уже проверяет `safeHttpUrl` + `PLAYER_HOSTS`; остались `sandbox`/`referrerPolicy` и подделка эмбеда известного плеера. |
| P1.10 | Битый `users.json` переименовывается в `.broken-<ts>`, а `admin/admin` создаётся только без `ADMIN_PASS`. Остаётся именно fail-open. |
| P1.23 | Потолок 500 ключей уже есть (`traffic.mjs:76`); растёт длина ключа, а не число. |
| P2.7 | «Остановленный экземпляр» после `enable` — уже исправлено (`init()` снимает `stopped`). |
| P2.10 | Старый `apiKey` продолжает работать (`byApiKey`), Fever-клиенты не ломаются — расходится только формула. |
| P2.14 | «500 вместо 404» неверно: `removeFeed` глушит ошибки `unlink`, неизвестный `id` даёт 200. |
| P2.15 | Подпункт про `discoverFeedLinks` устарел: `\b` и `[^\s"'>]+` уже в коде. |
| P2.28 | Второй `confirm` по тексту так и задуман («Отмена — оставить папку»); это UX-спорность, а не баг. |
| P3.2 | Мёртвый `ADMIN_PASS` — только в `install.sh:83`; в `install-vps.sh` переменная используется. |
| P3.5 | Лимиты Fever: 2 МБ (ядро) против 4 МБ (контроллер), а не 1 МБ; ACME уже `path.basename()`; «лишний DNS» не найден. |
| P3.8 | `engines: >=18` и `start.sh` согласованы; переменной `ids` нет. |
| P3.9 | `lib/users.mjs` и `lib/fever.mjs` покрыты тестами. |
| P3.11 | Строк: `reader-core.mjs` 4396, `public/app.js` 6024. |

## Уже закрыто / не требует работы

- **P1.33.1** — проверка `mySeq !== viewSeq` в ветке `habr-now/refresh` уже есть (`app.js:1823`); остальные ветки — нет.
- **P2.7 (часть)** — `init()` снимает `stopped` и чистит `payloadCache`.
- **P3.5 (часть)** — ACME использует `path.basename()`.

## Правила работы по этому списку

1. Одна волна = одна ветка правок: код → тест → `node --test` (сейчас 104) → деплой → проверка в браузере/на сервере → публикация → отметка здесь.
2. Каждый пункт P0/P1 закрывается **вместе с регрессионным тестом**; без теста пункт не считается закрытым.
3. Пункты, где правка меняет поведение API, помечать отдельно и проверять `curl`-ом до и после.
4. После каждой волны сверять деплой по MD5 файлов и `systemctl is-active`.
5. Если пункт при проверке окажется неверным — фиксировать здесь с обоснованием, а не молча пропускать.
