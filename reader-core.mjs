#!/usr/bin/env node
// RSS/Atom-читалка: один процесс Node.js, без внешних зависимостей.
//   node server.mjs [--port 8787] [--host 127.0.0.1] [--refresh 15] [--data ./data]
//
// Вход, пароли и ключи Fever ведёт контроллер (server.mjs, lib/users.mjs):
// здесь остаётся только проверка сессии и ключа текущего пользователя.
//   FETCH_FULL=0 (выключить докачку полного текста), KEEP_READ_DAYS, MAX_UNREAD_PER_FEED.
//
// API:
//   GET  /api/session                   нужна ли авторизация и введена ли она
//   POST /api/login | /api/logout       вход в веб-клиент (cookie, «запомнить меня»)
//   GET  /api/settings                  настройки (без секретов)
//   POST /api/settings                  {fetchFull?, defaultView?, telegramToken?}
//   POST /api/settings/credentials      {user,password} — логин/пароль для веба и Fever
//   GET  /api/data                      состояние: папки, ленты, метаданные статей (без тел)
//   GET  /api/item?id=<id>              полная статья (тело ленты + докачанный текст)
//   POST /api/bodies      {ids:[...]}   тела сразу для нескольких статей (список целиком)
//   POST /api/feeds       {url,folderId?}      подписаться (с автоопределением фида)
//   POST /api/feeds/remove{id} / rename{id,title} / view{id,view}
//   POST /api/folders     {name} / folders/rename{id,name} / folders/remove{id,deleteFeeds}
//   POST /api/tree        {folders:[...],feeds:[...]}   сохранить структуру после drag&drop
//   POST /api/refresh     {id?,force?}
//   POST /api/read        {ids?|feedId?|folderId?|all?|before?, read}
//   POST /api/star        {id,starred}
//   POST /api/fetch-full  {id}          докачать полный текст статьи
//   POST /api/queue       {action}      «старт»/«стоп»/«очистить» очередь докачки
//   GET  /api/media       ?id=&msg=     картинка поста Telegram (через бота)
//   GET  /api/opml  /  POST /api/opml   выгрузка и импорт подписок
//   ANY  /fever/                        протокол Fever API для внешних клиентов

import { readFile, writeFile, appendFile, mkdir, unlink, stat, readdir, rename } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { gzip, brotliCompress, constants as zlibConstants } from 'node:zlib';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseFeed, looksLikeFeed, discoverFeedLinks, htmlToText, itemId, stripFeedNoise } from './lib/feed.mjs';
import { appendSeenIds, collectNewIds, allCommentIds } from './lib/comments-seen.mjs';
import { parseXml, localName, elementChildren } from './lib/xml.mjs';
import { fullTextVerdict } from './lib/fulltext-check.mjs';
import { imageSize } from './lib/imagesize.mjs';
import {
  extractArticle, looksLikePageChrome, stripTrackerImages, stripCommentBlocks, imageIdentity, pageCover,
  cleanupArticleBody,
} from './lib/readability.mjs';
// Порядок «заголовок, затем картинка» — общий для чистки и отдачи тела статьи.
import { headingBeforeHero } from './lib/article-order.mjs';
import {
  telegramChannelFromUrl, telegramPreviewUrl, parseTelegramChannel,
  telegramBotMe, telegramGetUpdates, parseBotUpdate, telegramFileUrl, scrubBotToken,
} from './lib/telegram.mjs';
import { Store } from './lib/store.mjs';
import { safeFetch, SsrfError, finalUrlOf } from './lib/net-guard.mjs';
import { safeImageType, safeVideoType, looksLikeSvg, sanitizeSvg, NOSNIFF } from './lib/media-types.mjs';
import { handleFever } from './lib/fever.mjs';
import { commentsProviderFor } from './lib/comments.mjs';
import { fetchMostReading, isMostReadingFresh, mergeMostReading, refreshTtlMs } from './lib/habr-now.mjs';
import { linkKey, itemsWithLinks } from './lib/read-link.mjs';
import {
  hashPassword, verifyPassword, feverApiKey, newSecret, safeEqual,
  issueSession, readSession, parseBasicAuth, parseCookies, cookieHeader,
} from './lib/auth.mjs';

/**
 * Создаёт независимое ядро читалки: свои данные, таймеры и подписки.
 * Раньше экземпляр на пользователя получался через import() с параметром в адресе
 * (?u=<id>), и такой модуль навсегда оставался в кэше ESM — при удалении
 * пользователя его данные освободить было нельзя.
 */
export function createCore() {

const ROOT = path.dirname(fileURLToPath(import.meta.url));

function argValue(name, fallback) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  if (hit.includes('=')) return hit.split('=').slice(1).join('=');
  return process.argv[process.argv.indexOf(hit) + 1] ?? fallback;
}

// PORT и HOST читает server.mjs — ядру они не нужны: сервер создаётся снаружи.
const REFRESH_MINUTES = Number(process.env.REFRESH_MINUTES || argValue('refresh', 5));
const MIN_REFRESH_MINUTES = 5;                 // чаще пяти минут ленты не обновляем
// Ширина текста статьи в процентах от ширины окна (шаг — 10%).
const MIN_TEXT_WIDTH = 50;
const MAX_TEXT_WIDTH = 100;
const TEXT_WIDTH_STEP = 5;                        // ширина текста меняется шагом 5 %

/** Приводит ширину текста к допустимым значениям: 50…100 с шагом 10. */
function clampTextWidth(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return MAX_TEXT_WIDTH;
  const stepped = Math.round(number / TEXT_WIDTH_STEP) * TEXT_WIDTH_STEP;
  return Math.min(MAX_TEXT_WIDTH, Math.max(MIN_TEXT_WIDTH, stepped));
}
const COMMENTS_TTL_MS = Number(process.env.COMMENTS_TTL_MINUTES || 30) * 60_000;
const COMMENTS_COUNT_TTL_MS = 6 * 3600_000;      // счётчик комментариев обновляем раз в 6 часов
const COMMENT_COUNT_SYNC_MS = 5 * 60_000;          // при синхронизации — не чаще раза в 5 минут
const COMMENT_COUNT_SYNC_LIMIT = 120;              // и не больше 120 статей за прогон
const DATA_DIR_DEFAULT = path.resolve(process.env.DATA_DIR || argValue('data', path.join(ROOT, 'data')));
let DATA_DIR = DATA_DIR_DEFAULT;
const PUBLIC_DIR = path.join(ROOT, 'public');
// Старый вход через переменные окружения больше не используется: пользователей
// и пароли ведёт контроллер, а сюда они приходят через init({ login, apiKey, secret }).
const AUTH_USER = '';
const AUTH_PASS = '';

// Политика хранения: непрочитанное не удаляется никогда (до жёсткого предела),
// прочитанное живёт KEEP_READ_DAYS дней, избранное — всегда.
const MAX_UNREAD_PER_FEED = Number(process.env.MAX_UNREAD_PER_FEED || argValue('max-unread', 3000));
const MAX_READ_PER_FEED = Number(process.env.MAX_READ_PER_FEED || argValue('max-read', 5000));
// Идентификаторы удалённых прочитанных статей помним всегда: иначе сайт снова
// отдаёт их в ленте, и они возвращаются как «новые». Сами статьи при этом
// удаляются, хранятся только id (35 байт на запись).
const SEEN_IDS_LIMIT = Number(process.env.SEEN_IDS_LIMIT || 100000);
let seenIds = new Set();

function seenIdsInit() {
  seenIds = new Set(Array.isArray(db.seenIds) ? db.seenIds : []);
}

function rememberSeen(id) {
  if (!id || seenIds.has(id)) return;
  seenIds.add(id);
  if (!Array.isArray(db.seenIds)) db.seenIds = [];
  db.seenIds.push(id);
  if (db.seenIds.length > SEEN_IDS_LIMIT) {
    const drop = db.seenIds.splice(0, db.seenIds.length - SEEN_IDS_LIMIT);
    for (const old of drop) seenIds.delete(old);
  }
}
// Версия разборщика: когда он меняется, ленты перечитываются заново, даже если
// сайт отвечает «не изменилось» — иначе старые записи остаются без новых полей.
// Версия сборки: её сравнивает клиент, чтобы показать кнопку «Обновить приложение».
// Версия берётся из номера сборки в public/index.html (app.js?v=NNN), поэтому
// сервер и клиент всегда сообщают одинаковую версию.
let APP_VERSION = '1.0.0';
let APP_VERSION_STAMP = 0;
// Номер сборки читаем из public/index.html. Путь берём из PUBLIC_DIR:
// в ES-модуле __dirname нет, из-за этого версия всегда оставалась 1.0.0.
// Файл перечитываем только когда он изменился (mtime), а не на каждый запрос.
async function loadVersion() {
  try {
    const file = path.join(PUBLIC_DIR, 'index.html');
    const info = await stat(file);
    if (info.mtimeMs === APP_VERSION_STAMP) return APP_VERSION;
    const html = await readFile(file, 'utf8');
    const build = Number.parseInt(/app\.js\?v=(\d+)/.exec(html)?.[1] ?? '0', 10) || 0;
    if (build) APP_VERSION = `1.0.${build}`;
    APP_VERSION_STAMP = info.mtimeMs;
  } catch { /* останется версия по умолчанию */ }
  return APP_VERSION;
}

// Обновление без перезапуска: файлы могли заменить, версия должна догнать.
async function refreshVersion() {
  return loadVersion();
}

// 19: из тела статьи убираем блоки комментариев (iXBT) и картинки-значки
// достижений, а размеры картинок больше не вырезаются санитайзером.
const PARSER_VERSION = 19;

// Счётчик изменений состава статей (не отметок): по нему клиент понимает,
// что в ленте появились новые статьи и нужен полный список, а не только отметки.
let itemsRevision = 0;
const bumpItemsRevision = () => { itemsRevision += 1; };

// Виртуальная лента «Читают сейчас»: статьи лежат в db.items, но самой ленты в
// db.feeds нет — поэтому её не трогают обновление, чистка фильтров и лимиты.
const HABR_NOW_ID = 'habr-now';
const HABR_NOW_TITLE = 'Хабр · Читают сейчас';
// Блок показываем только тем, кто читает Хабр через RSS.
const HABR_RSS_RE = /^https?:\/\/(?:www\.)?habr\.com\/ru\/rss\/(?:articles|all|top|feed|hubs)/i;
// Версия разовой чистки сохранённых тел: растёт, когда нужно перечистить.
// 2: из сохранённых тел убираем блоки комментариев и картинки-значки
// (у iXBT комментарии попадали в текст новости).
// 3: в сохранённых телах убираем заглавную картинку, которая уже есть в тексте.
// 6: убираем пустые <figure></figure> и заглавную картинку-дубль, в том числе
// когда картинка пришла через прокси сайта с другим размером (iXBT: /fit-in/500x/).
// 8: убираем постеры видео — прокси сайтов отдаёт на них 404, и в статье
// оставалась пустая рамка «Не загрузилась — повторить».
const CLEANUP_VERSION = 15;
// Версия сохранённых полных текстов. Когда меняется разбор страницы (картинки,
// видео), старые тексты надо перекачать — иначе они остаются в прежнем виде.
const BODY_VERSION = 19;   // 19: чистка сохранённых тел на месте (18 уже стояла в данных после перекачки)

// Версия серверной части: показывается в подвале клиента рядом с его сборкой,
// чтобы сразу видеть, что именно работает на сервере.
const SERVER_VERSION = 1;
const SERVER_TAG = `${SERVER_VERSION}.${BODY_VERSION}`;

/**
 * Время правки серверного кода: по нему видно, что на сервере уже новая версия,
 * даже когда клиентские файлы не менялись.
 */
const SERVER_BUILD = (() => {
  const files = [import.meta.url, new URL('./server.mjs', import.meta.url)];
  let newest = 0;
  for (const file of files) {
    try { newest = Math.max(newest, statSync(fileURLToPath(file)).mtimeMs); } catch { /* файла нет */ }
  }
  return newest ? new Date(newest).toISOString() : null;
})();

const KEEP_READ_DAYS = Number(process.env.KEEP_READ_DAYS || argValue('keep-read-days', 30));   // потолок, если в настройках ничего нет
const KEEP_READ_DAYS_DEFAULT = 14;                       // по умолчанию держим прочитанное 2 недели
const KEEP_READ_DAYS_CHOICES = [7, 14, 21, 28];          // 1–4 недели

/** Сколько дней хранить прочитанное у этого пользователя. */
function keepReadDays() {
  const chosen = Number(settings()?.keepReadDays);
  if (KEEP_READ_DAYS_CHOICES.includes(chosen)) return chosen;
  return Math.min(KEEP_READ_DAYS_DEFAULT, KEEP_READ_DAYS);
}

// Докачка полного текста статьи со страницы (для лент с обрезком вместо текста).
const FETCH_FULL = process.env.FETCH_FULL !== '0' && argValue('fetch-full', '1') !== '0';
const FULLTEXT_MIN_FEED_CHARS = Number(process.env.FULLTEXT_MIN_FEED_CHARS || 900);
const FULLTEXT_MIN_ARTICLE_CHARS = Number(process.env.FULLTEXT_MIN_ARTICLE_CHARS || 400);
const FULLTEXT_DELAY_MS = Number(process.env.FULLTEXT_DELAY_MS || 1500);
const FULLTEXT_MAX_PER_CYCLE = Number(process.env.FULLTEXT_MAX_PER_CYCLE || 40);
const FULLTEXT_RETRY_DAYS = Number(process.env.FULLTEXT_RETRY_DAYS || 7);

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 RSS-Reader/2.0';
let logTag = '';
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), logTag, ...parts);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const byDateDesc = (a, b) => String(b.date ?? '').localeCompare(String(a.date ?? ''));

// Данные создаются в init(): контроллер поднимает по экземпляру модуля на
// пользователя, поэтому у каждого свои ленты, статьи, медиа и таймеры.
let store = null;
let db = null;
let refreshing = false;
let lastRefreshAdded = null;   // сколько новых статей принесло последнее обновление
let lastRefreshFeeds = 0;      // в скольких лентах были новинки
let lastAddedByFeed = {};      // сколько новых статей принесло последнее обновление по каждой ленте

let MEDIA_DIR = path.join(DATA_DIR, 'media');
const SESSION_COOKIE = 'rss_session';

// ------------------------------------------------------- идентификаторы для Fever

/** Числовой номер объекта (нужен протоколу Fever); назначается лениво. */
function numOf(obj) {
  if (!Number.isFinite(obj?.n)) {
    db.numeric = (Number(db.numeric) || 0) + 1;
    obj.n = db.numeric;
    store.saveStateSoon();
  }
  return obj.n;
}
const feedNum = (feed) => numOf(feed);
const folderNum = (folder) => numOf(folder);

// --------------------------------------------------------------- настройки

const settings = () => {
  if (!db.settings || typeof db.settings !== 'object') db.settings = {};
  const s = db.settings;
  if (!('auth' in s)) s.auth = null;
  if (!s.telegram || typeof s.telegram !== 'object') s.telegram = { token: '', botUsername: '', lastUpdateId: 0 };
  if (!s.defaultView) s.defaultView = 'compact-thumb';      // кратко, с картинкой
  if (!Number.isFinite(Number(s.defaultLines)) || Number(s.defaultLines) < 1) s.defaultLines = 4;
  // Ширина текста статьи: 100% — во всю ширину (как было), минимум 50% от окна.
  s.defaultWidth = clampTextWidth(s.defaultWidth ?? MAX_TEXT_WIDTH);
  if (s.defaultSort !== 'asc' && s.defaultSort !== 'desc') s.defaultSort = 'desc';
  // Интервал обновления: не чаще пяти минут (значения из старых версий подтягиваем).
  const storedMinutes = Number(s.refreshMinutes);
  s.refreshMinutes = Number.isFinite(storedMinutes) && storedMinutes > 0
    ? Math.max(MIN_REFRESH_MINUTES, Math.round(storedMinutes))
    : REFRESH_MINUTES;
  if (typeof s.fetchFull !== 'boolean') s.fetchFull = FETCH_FULL;
  // Сколько секунд держать подсветку «новый» у комментариев: 5…90, по умолчанию 5.
  const holdSeconds = Number(s.commentNewSeconds);
  s.commentNewSeconds = Number.isFinite(holdSeconds)
    ? Math.min(90, Math.max(5, Math.round(holdSeconds)))
    : 5;
  return s;
};

const fetchFullEnabled = () => settings().fetchFull !== false;
const telegramToken = () => String(settings().telegram?.token ?? '').trim();

// ------------------------------------------------------------ авторизация

const envAuth = () => Boolean(AUTH_USER);
const authEnabled = () => envAuth() || Boolean(settings().auth?.user);

function sessionSecret() {
  if (envAuth()) return createHash('sha256').update(`env:${AUTH_USER}:${AUTH_PASS}:rss-reader`).digest('hex');
  // Раньше здесь падало на состоянии без блока auth, а «секретом» могла оказаться
  // любая строка из файла — подпись сессии должна быть достаточно длинной.
  const state = settings();
  if (!state.auth || typeof state.auth !== 'object' || Array.isArray(state.auth)) state.auth = {};
  const secret = String(state.auth.secret ?? '');
  if (secret.length < 32) {
    state.auth.secret = newSecret();
    store.saveStateSoon();
    return state.auth.secret;
  }
  return secret;
}

function checkPassword(user, password) {
  if (envAuth()) return user === AUTH_USER && password === AUTH_PASS;
  const auth = settings().auth;
  return Boolean(auth) && user === auth.user && verifyPassword(password, auth.passHash);
}

/** Ключ Fever: md5(логин:пароль), посчитанный при смене пароля. */
function checkApiKey(key) {
  if (!key) return false;
  if (envAuth()) return safeEqual(key, feverApiKey(AUTH_USER, AUTH_PASS));
  return safeEqual(key, settings().auth?.apiKey ?? '');
}

function sessionUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const session = readSession(sessionSecret(), cookies[SESSION_COOKIE]);
  if (!session) return null;
  const current = envAuth() ? AUTH_USER : settings().auth?.user;
  return session.user === current ? session.user : null;
}

function isAuthenticated(req, url) {
  if (!authEnabled()) return true;
  if (sessionUser(req)) return true;
  const header = req.headers.authorization ?? '';
  const basic = parseBasicAuth(header);
  if (basic && checkPassword(basic.login, basic.password)) return true;
  // Ключ Fever в адресной строке здесь больше не принимаем: иначе ?api_key=
  // открывал любой /api/* (раньше так и было). Ключ проверяет только Fever —
  // см. authorizedKey в feverContext.
  return false;
}

// --------------------------------------------------------------- загрузка

function charsetFromBody(bytes) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  return /encoding\s*=\s*["']([\w.-]+)["']/i.exec(head)?.[1]
    || /charset\s*=\s*["']?([\w.-]+)/i.exec(head)?.[1]
    || '';
}

const FEED_MAX_BYTES = Number(process.env.FEED_MAX_BYTES || 8 * 1024 * 1024);          // ленты: 8 МБ
const MEDIA_MAX_BYTES = Number(process.env.MEDIA_MAX_BYTES || 25 * 1024 * 1024);       // картинки постов: 25 МБ
const BOT_FILE_MAX_BYTES = Number(process.env.BOT_FILE_MAX_BYTES || 50 * 1024 * 1024); // файлы из Telegram: 50 МБ

/** Предел в человекочитаемом виде: КБ или МБ. */
const fmtBytes = (n) => (n >= 1048576 ? `${Math.round(n / 1048576)} МБ` : `${Math.round(n / 1024)} КБ`);

/**
 * Читает тело ответа с пределом по размеру. Сначала проверяем content-length
 * (дешёвый отказ), затем считаем байты по мере чтения: заголовку верить нельзя.
 */
// Сколько подписок можно импортировать за один раз.
const OPML_MAX_ENTRIES = 500;

async function readLimited(response, limit, what = 'ответ') {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    throw new Error(`${what}: ${fmtBytes(declared)} больше предела ${fmtBytes(limit)}`);
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (readErr) {
        // Оборванный ответ (например, недописанный gzip) раньше приходил
        // пустым TypeError — по такому сообщению в журнале ничего не понять.
        const reason = readErr?.message || readErr?.name || 'обрыв соединения';
        throw new Error(`${what}: ответ оборвался (${reason})`);
      }
      const { done, value } = chunk;
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new Error(`${what}: больше предела ${fmtBytes(limit)}`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks, total);
}

function decodeBody(buffer, contentType) {
  let bytes = new Uint8Array(buffer);
  let charset = /charset\s*=\s*["']?([\w.-]+)/i.exec(contentType || '')?.[1] ?? '';
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    bytes = bytes.subarray(3);
    charset = charset || 'utf-8';
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    bytes = bytes.subarray(2);
    charset = charset || 'utf-16le';
  }
  charset = charset || charsetFromBody(bytes) || 'utf-8';
  try {
    return new TextDecoder(charset.trim().toLowerCase()).decode(bytes);
  } catch {
    try { return new TextDecoder('utf-8').decode(bytes); } catch { return ''; }
  }
}

const hostHits = new Map();   // хост -> время последнего запроса (вежливость при докачке)
const HOST_HITS_LIMIT = 500;  // больше не держим: карта росла вместе с числом сайтов

async function politeWait(url) {
  const host = (() => { try { return new URL(url).host; } catch { return ''; } })();
  if (!host) return;
  const last = hostHits.get(host) ?? 0;
  const wait = FULLTEXT_DELAY_MS - (Date.now() - last);
  if (wait > 0) await sleep(wait);
  if (hostHits.size >= HOST_HITS_LIMIT && !hostHits.has(host)) hostHits.delete(hostHits.keys().next().value);
  hostHits.set(host, Date.now());
}

async function httpGetOnce(url, { etag, lastModified, timeout = 20000, accept } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const headers = {
    'user-agent': UA,
    accept: accept || 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5',
    'accept-language': 'ru,en;q=0.8',
  };
  if (etag) headers['if-none-match'] = etag;
  if (lastModified) headers['if-modified-since'] = lastModified;
  try {
    // Идём через safeFetch: обычный fetch ходил и на 127.0.0.1, и в приватную
    // сеть (SSRF через /api/discover, /api/feeds, докачку полного текста).
    const res = await safeFetch(url, { signal: controller.signal, headers });
    // Ленты бывают по несколько мегабайт, но не бесконечно: 8 МБ хватает с запасом.
    const buffer = res.status === 304 ? new ArrayBuffer(0) : await readLimited(res, FEED_MAX_BYTES, 'лента');
    return {
      status: res.status,
      ok: res.ok,
      finalUrl: finalUrlOf(res, url),
      etag: res.headers.get('etag') || '',
      lastModified: res.headers.get('last-modified') || '',
      contentType: res.headers.get('content-type') || '',
      text: res.status === 304 ? '' : decodeBody(buffer, res.headers.get('content-type')),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Обёртка с запасным вариантом по https: часть сайтов (например, LiveJournal)
 * отвечает на http редиректом 307 на https, который не всегда проходит через
 * локальные прокси и DPI — тогда тот же адрес по https открывается нормально.
 */
async function httpGet(url, opts = {}) {
  try {
    return await httpGetOnce(url, opts);
  } catch (err) {
    // Приватный адрес: повтор по https ничего не изменит — адрес останется
    // приватным, а причина («адрес не разрешён») потерялась бы за попыткой
    // перезапроса. Отдаём ошибку как есть.
    if (err instanceof SsrfError || err?.name === 'SsrfError' || err?.code === 'SSRF') throw err;
    if (!/^http:\/\//i.test(url)) throw err;
    const secure = url.replace(/^http:\/\//i, 'https://');
    try {
      const res = await httpGetOnce(secure, opts);
      log(`адрес ${url} не читается напрямую (${err.cause?.message ?? err.message}), используется https`);
      return { ...res, finalUrl: res.finalUrl || secure };
    } catch (err2) {
      // Тип и причину сохраняем: раньше наружу уходил только текст, и вызывающий
      // код не мог отличить сетевую ошибку от таймаута или отказа DNS.
      const wrapped = new Error(err2.cause?.message ?? err2.message ?? err.message);
      wrapped.name = err2.name || err.name || 'Error';
      wrapped.code = err2.code ?? err.code;
      wrapped.cause = err2.cause ?? err.cause ?? err2;
      if (err2.statusCode) wrapped.statusCode = err2.statusCode;
      throw wrapped;
    }
  }
}

// ------------------------------------------------------------- структура

// Анонс в списке: карточке хватает 4–10 строк. Раньше сюда уходило до 1500
// символов на статью, и /api/data весил мегабайты при каждом опросе.
// Анонс должен покрывать все строки из настройки (до 12): при коротком анонсе
// карточка показывала 1–2 строки, сколько ни выбирай.
const EXCERPT_LIMIT = Number(process.env.EXCERPT_LIMIT || 900);

const shortExcerpt = (text) => {
  const value = String(text ?? '');
  return value.length > EXCERPT_LIMIT ? `${value.slice(0, EXCERPT_LIMIT).trimEnd()}…` : value;
};

const toMeta = (item) => ({
  id: item.id,
  title: item.title,
  link: item.link,
  date: item.date,
  author: item.author,
  // У части лент (lenta.ru и подобные) описания в ленте нет вовсе: тогда короткий
  // текст берём из содержимого статьи, иначе карточка показывала только
  // «Нажмите, чтобы раскрыть статью».
  excerpt: shortExcerpt(item.excerpt || htmlToText(item.content ?? '')),
  image: usableImage(item.image) ? item.image : undefined,
  categories: item.categories ?? [],
  hasFull: Boolean(item.hasFull),
  fullTriedAt: item.fullTriedAt ?? null,
  // Число комментариев: из ленты (если сообщает) или из ответа сайта.
  commentsCount: Number.isFinite(item.commentsCount) ? item.commentsCount : null,
  // До какого комментария дочитано: по этим двум числам клиент показывает «+N»
  // прямо в карточке, не открывая статью.
  commentsSeenMaxId: Number.isFinite(item.commentsSeenMaxId) ? item.commentsSeenMaxId : null,
  commentsSeenCount: Number.isFinite(item.commentsSeenCount) ? item.commentsSeenCount : null,
  video: item.video ?? '',
  // Поля постов Telegram: по ним serveMedia находит файл и сообщение. Без них
  // копия статьи из другой ленты теряла картинку бота.
  messageId: item.messageId ?? null,
  imageFileId: item.imageFileId ?? null,
  // Длина текста, который дала сама лента: по ней решаем, нужна ли докачка.
  contentLength: typeof item.contentLength === 'number'
    ? item.contentLength
    : htmlToText(item.content ?? '').length,
});

const feedById = (id) => db.feeds.find((f) => f.id === id) ?? null;

// Индекс «id статьи → лента и статья». Перестраивается при смене ревизии:
// линейный обход всех лент на каждый id был заметен в /api/read и /api/state.
let itemIndexCache = { revision: -1, map: new Map() };

/**
 * Сбрасывает индекс статей. Нужен при любой мутации db.items или db.feeds:
 * ревизия растёт не всегда (pruneFeed и purgeFiltered удаляют статьи без нового
 * шага), и тогда индекс продолжал отдавать уже удалённые статьи.
 */
function invalidateItemIndex() {
  itemIndexCache = { revision: -1, map: new Map() };
}

function itemIndex() {
  if (itemIndexCache.revision === db.revision) return itemIndexCache.map;
  const map = new Map();
  for (const feed of db.feeds) {
    for (const item of db.items[feed.id] ?? []) map.set(item.id, { feed, item });
  }
  // Виртуальная лента «Читают сейчас»: её статьи тоже должны находиться по id —
  // иначе не работают миниатюры, отметки и докачка текста.
  const virtual = habrNowFeedView();
  if (virtual) {
    for (const item of db.items[HABR_NOW_ID] ?? []) map.set(item.id, { feed: virtual, item });
  }
  itemIndexCache = { revision: db.revision, map };
  return map;
}

function findItem(id) {
  if (!id) return null;
  return itemIndex().get(String(id)) ?? null;
}

const nextFeedOrder = () => db.feeds.reduce((max, f) => Math.max(max, Number(f.order) || 0), 0) + 1;
const nextFolderOrder = () => db.folders.reduce((max, f) => Math.max(max, Number(f.order) || 0), 0) + 1;

/**
 * Ключ ленты для поиска дубликатов: без схемы, без www и без хвостового слэша.
 * Иначе одна и та же лента, добавленная как http и переехавшая на https,
 * считается новой и появляется в списке второй раз.
 */
function feedKey(url) {
  try {
    const parsed = new URL(String(url));
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${host}${pathname}${parsed.search}`;
  } catch {
    return String(url ?? '').trim().toLowerCase();
  }
}

const findFeedByUrl = (url) => {
  const key = feedKey(url);
  return db.feeds.find((f) => (f.key ?? feedKey(f.url)) === key) ?? null;
};

/** Схлопывает уже налипшие дубликаты: остаётся самая старая запись, остальные удаляются. */
async function dedupeFeeds() {
  const groups = new Map();
  for (const feed of db.feeds) {
    const key = feed.key ?? feedKey(feed.url);
    feed.key = key;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(feed);
  }
  const doomed = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => String(a.addedAt ?? '').localeCompare(String(b.addedAt ?? '')));
    doomed.push(...list.slice(1));
  }
  if (!doomed.length) return;
  const ids = new Set(doomed.map((f) => f.id));
  for (const feed of doomed) {
    for (const item of db.items[feed.id] ?? []) {
      if (db.read[item.id]) rememberSeen(item.id);
      delete db.read[item.id];
      delete db.starred[item.id];
    }
    delete db.items[feed.id];
    await store.removeFeed(feed.id);
    log(`удалён дубликат ленты «${feed.title}» (${feed.url})`);
  }
  db.feeds = db.feeds.filter((f) => !ids.has(f.id));
  invalidateItemIndex();
  bumpItemsRevision();
  store.saveStateSoon();
}

// --------------------------------------------------------------- хранение

/** Свежие статьи сверху, следом — то, что уже было (лента могла «сдвинуть окно»). */
async function mergeItems(feedId, fresh) {
  const feed = feedById(feedId);
  // Лента «только картинки»: на сервере оставляем из текста лишь изображения,
  // иначе в списке и в статье всё равно шёл обычный текст.
  if (feed?.imagesOnly) {
    fresh = fresh.map((item) => {
      const html = String(item.content ?? '');
      const pictures = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
      return {
        ...item,
        excerpt: '',
        content: pictures.join(''),
        contentLength: 0,
      };
    });
  }
  // Отфильтрованное не скачиваем вовсе: и в базе, и в Fever его быть не должно.
  const skipped = feed ? fresh.filter((item) => !passesFilters(feed, toMeta(item))) : [];
  if (skipped.length) {
    fresh = fresh.filter((item) => passesFilters(feed, toMeta(item)));
    log(`лента ${feedId}: отфильтровано статей ${skipped.length}`);
  }
  const old = db.items[feedId] ?? [];
  const oldIds = new Set(old.map((i) => i.id));
  const oldById = new Map(old.map((i) => [i.id, i]));
  const freshIds = new Set(fresh.map((i) => i.id));
  const added = fresh.reduce((n, i) => n + (oldIds.has(i.id) ? 0 : 1), 0);
  // Свежие метаданные ленты, но служебные признаки берём из прежней записи:
  // иначе каждый опрос «забывал бы», что текст уже скачан или что попытка была.
  // Читалка докидывает историю Telegram «вниз»: посты старше самой старой
  // известной записи сразу помечаем прочитанными, иначе они всплывают как новые.
  // Докидываем историю только у Telegram: посты старше самой СТАРОЙ известной
  // записи сразу считаем прочитанными, иначе они всплывают как новые. Раньше здесь
  // брали максимум даты, и любая статья с датой в прошлом (часовой пояс,
  // отложенная публикация) молча помечалась прочитанной.
  const telegramFeed = String(feed?.kind ?? '').startsWith('telegram');
  const oldestKnown = old.reduce((min, i) => {
    const t = Date.parse(i.date ?? '');
    return Number.isFinite(t) && (min === 0 || t < min) ? t : min;
  }, 0);
  if (telegramFeed && oldestKnown) {
    for (const item of fresh) {
      if (oldIds.has(item.id)) continue;
      const t = Date.parse(item.date ?? '');
      if (Number.isFinite(t) && t < oldestKnown) db.read[item.id] = Date.now();
    }
  }
  const merged = [
    ...fresh.map((item) => {
      const meta = toMeta(item);
      const prev = oldById.get(meta.id);
      // Когда статья впервые появилась у нас: по этой отметке клиент забирает новинки,
      // не перекачивая весь список. Дата публикации для этого не годится — лента
      // может отдать статью позже, с датой в прошлом.
      if (prev?.addedAt) meta.addedAt = prev.addedAt;
      // Время появления ставим ТОЛЬКО новым статьям: если проставлять его
      // старым записям, каждая синхронизация считала их «новыми» и в дереве
      // появлялось «(+N)», равное числу всех непрочитанных.
      if (!prev) meta.addedAt = new Date().toISOString();
      if (prev) {
        if (prev.hasFull) meta.hasFull = true;
        if (prev.fullTriedAt) meta.fullTriedAt = prev.fullTriedAt;
        if (Number.isFinite(prev.n)) meta.n = prev.n;
        // Счётчик, полученный от сайта, важнее отсутствующего в ленте.
        if (!Number.isFinite(meta.commentsCount) && Number.isFinite(prev.commentsCount)) meta.commentsCount = prev.commentsCount;
        // Отметки «дочитал комментарии» и служебные времена: в ленте их нет,
        // поэтому переносим из прежней записи, иначе обновление ленты их стирало.
        if (Number.isFinite(prev.commentsSeenMaxId)) meta.commentsSeenMaxId = prev.commentsSeenMaxId;
        // Набор прочитанных комментариев: в ленте его нет, переносим из прежней записи.
        if (Array.isArray(prev.commentsSeenIds) && prev.commentsSeenIds.length) meta.commentsSeenIds = prev.commentsSeenIds;
        if (Number.isFinite(prev.commentsSeenCount)) meta.commentsSeenCount = prev.commentsSeenCount;
        if (prev.commentsSeenAt) meta.commentsSeenAt = prev.commentsSeenAt;
        if (prev.commentsCountAt) meta.commentsCountAt = prev.commentsCountAt;
        if (prev.coverTriedAt) meta.coverTriedAt = prev.coverTriedAt;
      }
      return meta;
    }),
    ...old.filter((i) => !freshIds.has(i.id)),
  ];
  // Возвращённая сайтом статья, которую мы уже когда-то читали, снова считается
  // прочитанной — сами статьи удаляются, а id остаются в памяти.
  for (const item of merged) {
    if (!db.read[item.id] && seenIds.has(item.id)) db.read[item.id] = Date.now();
  }
  merged.sort(byDateDesc);
  // Сайт иногда меняет guid или дописывает utm-метки: ссылка та же, id другой.
  // Тогда оставляем ПРЕЖНИЙ id и переносим на него отметки — иначе свежая
  // статья «исчезает» из базы, а её звезда становится фантомной.
  const normLink = (value) => String(value ?? '')
    .split('#')[0].split('?')[0].replace(/\/+$/, '').toLowerCase();
  const byLink = new Map();
  const deduped = [];
  for (const item of merged) {
    const key = normLink(item.link);
    if (!key) { deduped.push(item); continue; }
    const prev = byLink.get(key);
    if (!prev) { byLink.set(key, item); deduped.push(item); continue; }
    const keep = oldIds.has(prev.id) ? prev : (oldIds.has(item.id) ? item : prev);
    const other = keep === prev ? item : prev;
    if (db.read[other.id] && !db.read[keep.id]) db.read[keep.id] = db.read[other.id];
    if (db.starred[other.id] && !db.starred[keep.id]) db.starred[keep.id] = db.starred[other.id];
    if (other.hasFull && !keep.hasFull) keep.hasFull = other.hasFull;
    if (Number.isFinite(other.commentsCount) && !Number.isFinite(keep.commentsCount)) keep.commentsCount = other.commentsCount;
    byLink.set(key, keep);
    const at = deduped.indexOf(prev);
    if (at >= 0) deduped[at] = keep;
  }
  db.items[feedId] = deduped;
  invalidateItemIndex();
  if (added > 0) bumpItemsRevision();

  // Тела статей — в отдельные файлы.
  for (const item of fresh) {
    if (!item.content) continue;
    const existing = await store.body(feedId, item.id);
    if (!existing || existing.content !== item.content) {
      await store.setBody(feedId, item.id, { content: item.content, contentFetchedAt: new Date().toISOString() });
    }
  }
  await pruneFeed(feedId);
  return added;
}

/**
 * Политика хранения: избранное — всегда; непрочитанное — до жёсткого предела;
 * прочитанное — не старше KEEP_READ_DAYS и не больше MAX_READ_PER_FEED.
 */
/**
 * После синхронизации освежаем число комментариев у свежих статей: в шапке карточки
 * сразу видно, где идёт обсуждение. Качаем только число, сами комментарии — по кнопке.
 * Ходим лишь туда, где провайдер умеет отдать одно число, и не больше 40 статей за раз.
 */
async function refreshCommentCounts(limit = COMMENT_COUNT_SYNC_LIMIT) {
  const candidates = [];
  // Виртуальная лента «Читают сейчас» тоже участвует: у её статей есть
  // обсуждение на Хабре, и «+N новых» должно работать как у обычных лент.
  const sources = db.feeds.map((feed) => [feed, db.items[feed.id] ?? []]);
  const virtual = habrNowFeedView();
  if (virtual) sources.push([virtual, db.items[HABR_NOW_ID] ?? []]);
  for (const [feed, list] of sources) {
    for (const item of list) {
      // В витрине прочитанные статьи остаются в списке (они просто приглушены),
      // поэтому её счётчики обновляем у всех десяти. В обычных лентах прочитанное
      // без избранного не пересчитываем — в режиме «Непрочитанные» его не видно.
      const isVirtual = feed.id === HABR_NOW_ID;
      if (!isVirtual && db.read[item.id] && !db.starred[item.id]) continue;
      const provider = commentsProviderFor(feed, item);
      if (!provider?.count) continue;
      const checkedAt = item.commentsCountAt ? Date.parse(item.commentsCountAt) : 0;
      if (Number.isFinite(item.commentsCount) && Date.now() - checkedAt < COMMENT_COUNT_SYNC_MS) continue;
      // Витрину держим в начале очереди: её всего десять статей, и они
      // не должны вытесняться сотнями статей из обычных лент.
      candidates.push({ item, provider, checkedAt, virtual: isVirtual });
    }
  }
  if (!candidates.length) return 0;
  // Сначала самые свежие: у них обсуждение ещё идёт.
  candidates.sort((a, b) => Number(Boolean(b.virtual)) - Number(Boolean(a.virtual))
    || String(b.item.date ?? '').localeCompare(String(a.item.date ?? '')) || a.checkedAt - b.checkedAt);
  const queue = candidates.slice(0, limit);
  let updated = 0;
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const job = queue.shift();
      try {
        const count = await job.provider.count(httpGet);
        if (Number.isFinite(count)) { job.item.commentsCount = count; updated += 1; }
      } catch { /* сайт не ответил — попробуем в следующий прогон */ }
      job.item.commentsCountAt = new Date().toISOString();
    }
  });
  await Promise.all(workers);
  if (updated) store.saveStateSoon();
  return updated;
}

async function pruneFeed(feedId) {
  const items = db.items[feedId] ?? [];
  const cutoff = Date.now() - keepReadDays() * 86400000;
  const keep = [];
  const keepIds = new Set();
  let keptUnread = 0;
  let keptRead = 0;
  let droppedUnread = 0;
  // Если непрочитанных уже под предел, прочитанные в этой ленте не жалеем:
  // место нужно новым статьям, а прочитанное можно удалить.
  const unreadTotal = items.filter((i) => !db.read[i.id]).length;
  const tightRead = unreadTotal > MAX_UNREAD_PER_FEED - 1;

  for (const item of items) {           // items уже отсортированы: свежие сверху
    if (db.starred[item.id]) { keep.push(item); keepIds.add(item.id); continue; }
    if (!db.read[item.id]) {
      if (keptUnread < MAX_UNREAD_PER_FEED) { keep.push(item); keepIds.add(item.id); keptUnread += 1; }
      else droppedUnread += 1;
      continue;
    }
    // Срок хранения считается от момента прочтения, а не от даты публикации:
    // иначе старая статья исчезала бы сразу после того, как её прочитали.
    const readAt = Number(db.read[item.id]) || 0;
    if (!tightRead && readAt >= cutoff && keptRead < MAX_READ_PER_FEED) {
      keep.push(item); keepIds.add(item.id); keptRead += 1;
    }
  }

  if (droppedUnread) log(`лента ${feedId}: достигнут предел ${MAX_UNREAD_PER_FEED} непрочитанных, удалено ${droppedUnread} самых старых`);
  const removed = items.length - keep.length;
  if (removed > 0) {
    for (const item of items) {
      if (keepIds.has(item.id)) continue;
      // Статья уже была прочитана — запоминаем её id, чтобы возвращение из
      // ленты не показывало её как новую.
      if (db.read[item.id]) rememberSeen(item.id);
      delete db.read[item.id];
      delete db.starred[item.id];
      // Освобождаем диск: картинка поста Telegram и кэш миниатюры этой статьи.
      if (item.imageFileId) {
        const hash = createHash('sha1').update(String(item.imageFileId)).digest('hex').slice(0, 24);
        await unlink(path.join(MEDIA_DIR, hash)).catch(() => {});
      }
      if (item.image && /^https?:\/\//i.test(item.image)) {
        // Миниатюра кешируется в двух файлах: исходник и сжатый WebP.
        const thumb = thumbFileFor(item.image);
        await unlink(thumb).catch(() => {});
        await unlink(`${thumb}.webp`).catch(() => {});
      }
      // Картинки Telegram-поста: индексов немного, проверяем первые десять.
      for (let index = 0; index < 10; index += 1) {
        const file = mediaPathFor(feedId, item.id, index);
        if (file) await unlink(file).catch(() => {});
      }
    }
    keep.sort(byDateDesc);
    db.items[feedId] = keep;
  invalidateItemIndex();
  if (removed > 0) bumpItemsRevision();
    await store.pruneContent(feedId, keepIds);
    log(`лента ${feedId}: удалено ${removed} старых прочитанных статей (непрочитанных ${keptUnread} сохранено)`);
  }
}

function pruneState() {
  const limit = 20000;
  // Чистим только отметки «прочитано»: это кэш, он восстанавливается из лент.
  // Избранное — выбор человека, и раньше оно тоже попадало под нож: при
  // 20 001 отметке старые избранные статьи молча исчезали.
  const map = db.read;
  const keys = Object.keys(map);
  if (keys.length <= limit) return;
  keys.sort((a, b) => (map[a] ?? 0) - (map[b] ?? 0));
  for (const key of keys.slice(0, keys.length - limit)) delete map[key];
}

// ---------------------------------------------------------- обновление лент

/** Дочитывает историю канала: страница веб-превью отдаёт только ~20 последних постов. */
async function telegramHistory(channel, feedId, startItems, startMinId, pages) {
  const items = [...startItems];
  let before = startMinId;
  for (let page = 1; page < pages && before; page += 1) {
    await sleep(700);
    try {
      const res = await httpGet(telegramPreviewUrl(channel, before), { timeout: 20000, accept: 'text/html,application/xhtml+xml' });
      if (!res.ok) break;
      const parsed = parseTelegramChannel(res.text, `https://t.me/${channel}`, feedId, itemId);
      if (!parsed.items.length) break;
      items.push(...parsed.items);
      before = parsed.minMessageId;
    } catch {
      break;
    }
  }
  return items;
}

/**
 * У части каналов веб-превью отдаёт посты без медиа («текст не поддерживается»),
 * а страница встраивания (?embed=1) содержит фото и обложки видео. Для постов
 * без картинок забираем медиа со страницы встраивания.
 */
async function enrichTelegramMedia(channel, items, limit = 24, pageHasMedia = true) {
  // Если сама страница канала отдаёт посты без медиа, дозагружаем каждый пост:
  // у таких каналов даже обложка видео есть, а фото альбома — нет.
  const targets = items
    .filter((item) => item.messageId && (pageHasMedia ? !/<img\b/i.test(item.content ?? '') : true))
    .slice(0, limit);
  let added = 0;
  const summary = () => log(`telegram: постов без медиа ${targets.length}, добавлено фото ${added}`);
  for (const item of targets) {
    try {
      await sleep(400);
      const res = await httpGet(`https://t.me/${channel}/${item.messageId}?embed=1`, {
        timeout: 15000, accept: 'text/html,application/xhtml+xml',
      });
      if (!res.ok) continue;
      const parsed = parseTelegramChannel(res.text, `https://t.me/${channel}`, 'probe', itemId);
      const media = parsed.items[0];
      if (!media) continue;
      const known = new Set([...(item.content ?? '').matchAll(/<img[^>]+src="([^"]+)"/gi)].map((m) => m[1]));
      const pictures = [...(media.content ?? '').matchAll(/<img[^>]+src="([^"]+)"/gi)]
        .map((m) => m[1])
        .filter((url) => !known.has(url));
      if (pictures.length) {
        // Медиа ставим в начало поста, чтобы оно не «уезжало» в конец карточки.
        item.content = `${pictures.map((url) => `<p><img src="${url}" alt=""></p>`).join('\n')}\n${item.content ?? ''}`;
        added += pictures.length;
        if (!item.image) item.image = pictures[0];
      }
      if (media.video && !item.video) item.video = media.video;
    } catch { /* медиа необязательно */ }
  }
  if (targets.length) summary();
  return items;
}

async function telegramParse(channel, feedId, firstPageHtml, pages) {
  const parsed = parseTelegramChannel(firstPageHtml, `https://t.me/${channel}`, feedId, itemId);
  const items = await telegramHistory(channel, feedId, parsed.items, parsed.minMessageId, pages);
  return { ...parsed, items };
}

async function refreshFeed(feed, { force = false } = {}) {
  try {
    // Канал бота наполняется ботом: HTTP-запрос к t.me для него бессмыслен, но
    // раньше он всё равно делался — тратил лимит запросов и давал ошибки.
    if (feed.kind === 'telegram-bot') {
      feed.lastFetched = new Date().toISOString();
      feed.lastError = '';
      return { id: feed.id, added: 0, unchanged: true };
    }
    const isTelegram = feed.kind === 'telegram';
    const channel = isTelegram ? (feed.channel || telegramChannelFromUrl(feed.url)) : null;
    if (isTelegram && !channel) throw new Error('не разобрано имя Telegram-канала');
    const requestUrl = isTelegram ? telegramPreviewUrl(channel) : feed.url;
    // Если разборщик обновился, кэш сайта не используем: нужен свежий разбор.
    // Версию разборщика храним у каждой ленты: раньше она была общей, и после
  // первого обновления сбрасывалась — остальные ленты так и не переразбирались.
  const stale = Number(feed.parserVersion ?? db.parserVersion ?? 0) !== PARSER_VERSION;
    const res = await httpGet(requestUrl, force || stale ? {} : { etag: feed.etag, lastModified: feed.lastModified });
    if (res.status === 304) {
      feed.lastFetched = new Date().toISOString();
      feed.lastError = '';
      return { id: feed.id, added: 0, unchanged: true };
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let parsed;
    if (isTelegram) {
      parsed = parseTelegramChannel(res.text, feed.url, feed.id, itemId);
      const pageHasMedia = /tgme_widget_message_photo_wrap|tgme_widget_message_video_thumb/i.test(res.text);
      parsed = { ...parsed, items: await enrichTelegramMedia(channel, parsed.items, 24, pageHasMedia) };
      if (!feed.historyFilled) {
        parsed = { ...parsed, items: await telegramHistory(channel, feed.id, parsed.items, parsed.minMessageId, 3) };
        feed.historyFilled = true;
      }
    } else {
      // Ссылки внутри ленты бывают относительными: считаем их от того адреса,
      // с которого реально пришёл ответ (после редиректов http→https, без www,
      // переезда на другой домен). Раньше базой был исходный адрес подписки —
      // и относительные ссылки вели на несуществующие страницы.
      parsed = parseFeed(res.text, res.finalUrl || feed.url, feed.id);
    }
    if (parsed.kind !== 'feed') throw new Error('ответ не похож на RSS/Atom');
    // Запоминаем адрес, по которому лента реально отдалась (например, после http→https),
    // чтобы не повторять цепочку редиректов при каждом обновлении.
    if (!isTelegram && res.finalUrl && res.finalUrl !== feed.url) {
      feed.url = res.finalUrl;
      feed.key = feedKey(res.finalUrl);
    }
    // Название, заданное в OPML или вручную, лента сама не перезаписывает.
    if (parsed.meta.title && parsed.meta.title !== feed.url && !feed.titleLocked) feed.title = parsed.meta.title;
    feed.siteUrl = parsed.meta.siteUrl || feed.siteUrl || '';
    feed.description = parsed.meta.description || feed.description || '';
    feed.icon = parsed.meta.icon || feed.icon || '';
    feed.format = parsed.format;
    feed.parserVersion = PARSER_VERSION;
    feed.etag = res.etag || '';
    feed.lastModified = res.lastModified || '';
    feed.lastFetched = new Date().toISOString();
    feed.lastError = '';
    // Считаем только те новые статьи, что реально остались в ленте и не прочитаны:
    // иначе в дереве висело «(+1)» у ленты, статью которой уже убрала чистка.
    const stamp = new Date().toISOString();
    await mergeItems(feed.id, parsed.items);
    const added = (db.items[feed.id] ?? []).filter((it) => (it.addedAt ?? '') >= stamp && !db.read[it.id]).length;
    return { id: feed.id, added, count: parsed.items.length };
  } catch (err) {
    feed.lastError = err.name === 'AbortError' ? 'таймаут запроса' : err.message;
    log(`ошибка ленты «${feed.title}»: ${feed.lastError}`);
    return { id: feed.id, error: feed.lastError };
  }
}

async function refreshMany(feeds, opts = {}) {
  const results = [];
  const queue = [...feeds];
  const workers = Array.from({ length: Math.min(4, queue.length || 1) }, async () => {
    while (queue.length) results.push(await refreshFeed(queue.shift(), opts));
  });
  await Promise.all(workers);
  db.lastRefresh = new Date().toISOString();
  lastRefreshAdded = results.reduce((n, r) => n + (r.added ?? 0), 0);
  lastRefreshFeeds = results.filter((r) => (r.added ?? 0) > 0).length;
  lastAddedByFeed = {};
  for (const r of results) if (r.id) lastAddedByFeed[r.id] = r.added ?? 0;
  // Счётчики комментариев обновляем после каждого обновления лент, в фоне.
  refreshCommentCounts().catch(() => {});
  // Обложки для статей без картинки — тоже в фоне и по одной.
  for (const feed of db.feeds) scheduleCoverWarm(feed.id);
  store.saveStateSoon();
  return results;
}

// ------------------------------------------------- обложки карточек
//
// У статьи без картинки в ленте обложка всё равно есть на странице (og:image).
// Раньше её подтягивал только клиент — по одной видимой карточке и через полную
// докачку текста. Здесь лёгкий вариант: после обновления ленты добираем обложки
// для нескольких свежих статей, по одной за раз, чтобы не долбить сайт.

const coverWarmQueue = new Map();     // «feedId|itemId» → { feedId, itemId, link }
let coverWarmBusy = false;
let coverWarmDone = 0;

/** Ставит в очередь обложки для статей без картинки (не больше limit на ленту). */
function scheduleCoverWarm(feedId, limit = 5) {
  const feed = feedById(feedId);
  // Telegram и подобные каналы не трогаем: у их og:image лежит аватар канала,
  // а не картинка поста — в карточке появлялся бы чужой логотип.
  if (!feed || String(feed.kind ?? '').startsWith('telegram')) return;
  const list = (db.items[feedId] ?? []).filter((item) => !item.image && item.link).slice(0, limit);
  for (const item of list) {
    const key = `${feedId}|${item.id}`;
    if (coverWarmQueue.has(key)) continue;
    coverWarmQueue.set(key, { feedId, itemId: item.id, link: item.link });
  }
  if (coverWarmQueue.size) pumpCoverWarm();
}

async function pumpCoverWarm() {
  if (coverWarmBusy) return;
  coverWarmBusy = true;
  try {
    while (coverWarmQueue.size) {
      const [key, job] = coverWarmQueue.entries().next().value;
      coverWarmQueue.delete(key);
      const found = findItem(job.itemId);
      if (!found || found.feed.id !== job.feedId || found.item.image) continue;
      try {
        const page = await httpGet(job.link, { timeout: 20000, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' });
        if (!page.ok) continue;
        const cover = pageCover(page.text, page.finalUrl || job.link);
        if (!cover) continue;
        // Аватары и служебные значки — не обложки статей.
        if (/(\/av\/|avatar|userpic|noavatar|\/icon)/i.test(cover)) continue;
        if (found.feed.icon && cover === found.feed.icon) continue;
        // Служебные превью сайта принимаем только после проверки, что они живые.
        if (!usableImage(cover) && !(await reachableImage(cover))) continue;
        found.item.image = cover;
        found.item.coverTriedAt = new Date().toISOString();
        coverWarmDone += 1;
        store.saveStateSoon(600, { bump: false });
      } catch { /* обложка не критична */ }
      await new Promise((done) => setTimeout(done, 900));
    }
  } finally {
    coverWarmBusy = false;
  }
}

// ------------------------------------------------- докачка полного текста

const fullTextQueue = [];
const queuedKeys = new Set();
let fullTextWorking = false;
let fullTextDone = 0;

function enqueueFullText(feedId, itemId) {
  const key = `${feedId}:${itemId}`;
  if (queuedKeys.has(key)) return;
  queuedKeys.add(key);
  fullTextQueue.push({ feedId, itemId });
}

/** Статья, текст которой в ленте обрезан или отсутствует. */
function needsFullText(feed, item) {
  // У постов Telegram текст уже пришёл целиком — на t.me за ним ходить не нужно.
  if (feed.kind === 'telegram' || feed.kind === 'telegram-bot') return false;
  if (!fetchFullEnabled() || !item.link || !/^https?:/i.test(item.link)) return false;
  if (db.read[item.id]) return false;
  if (item.hasFull) return false;
  const tried = item.fullTriedAt ? Date.parse(item.fullTriedAt) : 0;
  // Посты «картинка + подпись» раньше считались «текст не найден» и откладывались
  // на FULLTEXT_RETRY_DAYS. Разбор теперь их понимает, поэтому такие статьи
  // пробуем ещё раз, не дожидаясь недели: это карточки с картинкой и малым текстом.
  const imagePost = Boolean(item.image) && (item.contentLength ?? 0) < 400;
  if (tried && !imagePost && Date.now() - tried < FULLTEXT_RETRY_DAYS * 86400000) return false;
  // Лента уже отдаёт полный текст — страницу не трогаем.
  return (item.contentLength ?? 0) < FULLTEXT_MIN_FEED_CHARS;
}

function enqueueFeedFullText(feedId) {
  const feed = feedById(feedId);
  if (!feed) return 0;
  let queued = 0;
  for (const item of db.items[feedId] ?? []) {
    if (!needsFullText(feed, item)) continue;
    enqueueFullText(feedId, item.id);
    queued += 1;
    if (fullTextQueue.length >= FULLTEXT_MAX_PER_CYCLE * 4) break;
  }
  return queued;
}

/**
 * Достаёт медиа одного поста Telegram со страницы встраивания. Нужно для старых
 * постов: со страницы канала они уже ушли, и обычный разбор их не видит.
 */
// Версия разбора постов Telegram: когда она растёт, сохранённые посты перечитываются.
const TG_CONTENT_VERSION = 3;

async function enrichTelegramItem(feed, item) {
  if (!item?.link || !/t\.me\//i.test(item.link)) return false;
  const match = /t\.me\/([A-Za-z0-9_]+)\/(\d+)/.exec(item.link);
  if (!match) return false;
  const [, channel, messageId] = match;
  try {
    const res = await httpGet(`https://t.me/${channel}/${messageId}?embed=1`, {
      timeout: 15000, accept: 'text/html,application/xhtml+xml',
    });
    if (!res.ok) return false;
    const parsed = parseTelegramChannel(res.text, `https://t.me/${channel}`, feed.id, itemId);
    const media = parsed.items[0];
    if (!media?.content) return false;
    await store.setBody(feed.id, item.id, { content: media.content, contentFetchedAt: new Date().toISOString(), tgVersion: TG_CONTENT_VERSION });
    cachePostMedia(feed.id, item.id, media.content).catch(() => {});
    const first = /<img[^>]+src="([^"]+)"/i.exec(media.content)?.[1];
    if (first && !item.image) { item.image = first; store.saveStateSoon(400, { bump: false }); }
    if (media.video && !item.video) item.video = media.video;
    return true;
  } catch {
    return false;
  }
}

async function fetchFullText(feedId, itemId) {
  // Ищем статью через общий индекс: так работают и обычные ленты, и
  // виртуальная «Читают сейчас» — её ленты нет в db.feeds, но статья есть.
  const found = findItem(itemId);
  const feed = found?.feed ?? null;
  const target = found?.item ?? null;
  if (!feed || !target) return { ok: false, error: 'статья не найдена' };
  // Посты Telegram уже содержат полный текст: ссылка ведёт на страницу канала,
  // и «докачка» подменяла текст посторонней страницей.
  if (feed.kind === 'telegram' || feed.kind === 'telegram-bot') {
    const own = (await store.body(feedId, itemId)) ?? {};
    return { ok: Boolean(own.content), cached: true, own: true };
  }
  let body = (await store.body(feedId, itemId)) ?? {};
  // Текст, разобранный старой версией, считаем отсутствующим — он скачается заново.
  if (body.fullHtml && Number(body.bodyVersion ?? 1) < BODY_VERSION) {
    body = {};
    // статья считалась «текст есть» — снимаем метку, иначе клиент не попросит заново
    if (target.hasFull) { target.hasFull = false; store.saveStateSoon(400, { bump: false }); }
  }
  // Пост Telegram без тела: забираем медиа и текст со страницы встраивания.
  if (!body.fullHtml && !body.content && /t\.me\//i.test(target.link ?? '')) {
    const enriched = await enrichTelegramItem(feed, target).catch(() => false);
    if (enriched) {
      const fresh = (await store.body(feedId, itemId)) ?? {};
      if (fresh.content) {
        return { ok: true, chars: fresh.content.length, media: true };
      }
    }
  }
  if (body.fullHtml) {
    // Текст уже лежит в хранилище — помечаем статью, чтобы не ставить её в очередь снова.
    if (!target.hasFull) { target.hasFull = true; store.saveStateSoon(400, { bump: false }); }
    if (!target.excerpt && body.fullHtml) {
      const text = htmlToText(body.fullHtml);
      if (text) { target.excerpt = shortExcerpt(text); store.saveStateSoon(400, { bump: false }); }
    }
    // У старых избранных статей не было превью — берём картинку из текста.
    if (!target.image) {
      const firstImage = firstImageInHtml(body.fullHtml);
      if (firstImage) { target.image = firstImage; store.saveStateSoon(400, { bump: false }); }
    }
    return { ok: true, cached: true };
  }

  try {
    // Страница загрузки, поиск, теги — это не текст статьи: такой адрес не читаем,
    // иначе в статью попадал список файлов или выдача поиска.
    if (/\/(download|downloads|search|tag|tags|category|catalog|archive|login|cart)\b/i.test(new URL(target.link).pathname)) {
      await store.setBody(feedId, itemId, { fullHtml: '' });
      target.hasFull = false;
      target.fullTriedAt = new Date().toISOString();
      store.saveStateSoon(400, { bump: false });
      return { ok: false, error: 'ссылка ведёт не на статью' };
    }
    await politeWait(target.link);
    let res = await httpGet(target.link, { timeout: 25000, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' });
    // Сайт бывает занят или отдаёт не HTML с первого раза — пробуем ещё раз.
    if (!res.ok || !/html/i.test(res.contentType ?? '')) {
      await new Promise((done) => setTimeout(done, 1200));
      res = await httpGet(target.link, { timeout: 25000, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' });
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!/html/i.test(res.contentType)) throw new Error(`не HTML (${res.contentType || 'тип неизвестен'})`);
    // База для относительных ссылок — адрес после редиректов: иначе картинки
    // «/img/a.jpg» искались на старом домене и не загружались.
    const article = extractArticle(res.text, res.finalUrl || target.link);
    // Порог «это статья, а не меню» сравниваем с тем, что уже есть из ленты:
    // у коротких постов (цитата в LiveJournal и подобное) текста меньше 400
    // символов, и раньше они целиком отбрасывались — карточка открывалась пустой.
    const knownBefore = htmlToText((await store.body(feedId, itemId))?.content ?? '') || (target.excerpt ?? '');
    // Порог считаем от текста ленты: у коротких постов он и сам короткий, а строгие
    // 400 символов отсекали честные записи. Ниже 120 символов не опускаемся —
    // это уже защита от меню вместо статьи.
    const knownLen = htmlToText(knownBefore).length;
    const minChars = Math.min(FULLTEXT_MIN_ARTICLE_CHARS, Math.max(120, Math.floor(knownLen * 0.8)));
    // Посты «картинка + подпись»: текста на странице меньше порога, но это точно
    // та же статья, если её текст повторяет начало ленты и в разборе есть картинка.
    // Без этого «Докачать текст» навсегда отвечал «основной текст не найден»,
    // а карточка оставалась пустой.
    const feedHead = knownLen >= 10 ? htmlToText(knownBefore).trim().slice(0, 40) : '';
    const pageText = htmlToText(article.html ?? '');
    const sameArticleAsFeed = Boolean(feedHead) && pageText.includes(feedHead) && /<img\b/i.test(article.html ?? '');
    if ((article.textLength < minChars && !sameArticleAsFeed) || looksLikePageChrome(article.html)) {
      // Либо текста нет, либо это шапка/меню сайта — тогда остаётся текст из ленты.
      target.fullTriedAt = new Date().toISOString();
      store.saveStateSoon(400, { bump: false });
      return { ok: false, error: 'основной текст на странице не найден' };
    }
    // Разбор мог «найти» меню или чужую страницу: если текста меньше, чем уже
    // есть из ленты, ничего не перезаписываем.
    const freshText = htmlToText(article.html ?? '');
    const knownText = htmlToText((await store.body(feedId, itemId))?.content ?? '') || (target.excerpt ?? '');
    // Текст со страницы должен быть не короче того, что уже есть из ленты:
    // иначе вместо статьи сохранялась «читайте также» или страница ошибки.
    // Но у многих сайтов лента отдаёт текст с лидом и подзаголовками, и страница
    // выходит на 10–20% короче — это та же статья, а не ошибка. Сравниваем ещё
    // и начало текста: если оно совпадает, страница годится.
    const verdict = fullTextVerdict(knownText, freshText);
    if (!verdict.accept) {
      target.fullTriedAt = new Date().toISOString();
      store.saveStateSoon(400, { bump: false });
      // silent: это не ошибка для человека — текст из ленты уже показан.
      return { ok: false, silent: true, error: 'страница короче текста ленты — оставил текст из ленты' };
    }
    await store.setBody(feedId, itemId, {
      fullHtml: article.html,
      fullFetchedAt: new Date().toISOString(),
      fullSource: target.link,
      bodyVersion: BODY_VERSION,        // чтобы старые тексты перекачались после правок разбора
    });
    // Сначала гарантированно записываем текст на диск и только потом помечаем статью скачанной.
    await store.flushFeed(feedId);
    target.hasFull = true;
    target.fullTriedAt = new Date().toISOString();
    if (!target.image && usableImage(article.image)) target.image = article.image;
    // Обложки нет вовсе (Хабр без <enclosure>, а og:image — служебный баннер):
    // берём первую картинку из текста статьи, чтобы карточка не была пустой.
    if (!target.image) {
      const fromBody = firstBodyImage(article.html);
      if (fromBody) target.image = fromBody;
    }
    // Последний шанс — служебное превью сайта (habr.com/share/publication/…):
    // оно само показывает заголовок и годится вместо пустого места. Проверяем,
    // что адрес реально отдаёт картинку, — часть таких отвечает 404.
    if (!target.image && /habr\.com\/share\//i.test(article.image ?? '') && await reachableImage(article.image)) {
      target.image = article.image;
    }
    if (!target.excerpt) target.excerpt = htmlToText(article.html).slice(0, 400);
    store.saveStateSoon(400, { bump: false });
    fullTextDone += 1;
    return { ok: true, chars: article.textLength };
  } catch (err) {
    target.fullTriedAt = new Date().toISOString();
    store.saveStateSoon(400, { bump: false });
    return { ok: false, error: err.name === 'AbortError' ? 'таймаут запроса' : err.message };
  }
}

let pumpTimer = null;

/**
 * Разбирает очередь докачки и, если работы ещё осталось, сам себя перезапускает.
 * Раньше обработчик делал 40 статей за проход и останавливался — очередь «застывала».
 */
async function pumpQueue() {
  if (fullTextWorking) return;
  if (!fetchFullEnabled()) return;
  fullTextWorking = true;
  let processed = 0;
  try {
    while (fullTextQueue.length && processed < FULLTEXT_MAX_PER_CYCLE) {
      const job = fullTextQueue.shift();
      queuedKeys.delete(`${job.feedId}:${job.itemId}`);
      const result = await fetchFullText(job.feedId, job.itemId);
      processed += 1;
      if (result.ok && !result.cached) {
        log(`докачан текст: «${(findItem(job.itemId)?.item.title ?? '').slice(0, 60)}» (${result.chars} симв.)`);
      }
    }
    if (processed) log(`докачка: обработано ${processed}, осталось ${fullTextQueue.length}`);
  } catch (err) {
    log(`очередь докачки: ${err.message}`);
  } finally {
    fullTextWorking = false;
    // Продолжаем сами, без внешнего «пинка» — иначе очередь встаёт на середине.
    if (fullTextQueue.length) scheduleNextPump(4000);
  }
}

function scheduleNextPump(delay = 0) {
  if (pumpTimer || !fetchFullEnabled()) return;
  pumpTimer = setTimeout(() => {
    pumpTimer = null;
    pumpQueue();
  }, delay);
  pumpTimer.unref?.();
}

/** Ставит в очередь непрочитанные статьи с обрезанным текстом. */
function enqueueAllFullText() {
  if (!fetchFullEnabled()) return 0;
  let queued = 0;
  for (const feed of db.feeds) queued += enqueueFeedFullText(feed.id);
  return queued;
}

/** Основная точка входа: набрать очередь и начать качать. */
function scheduleFullText() {
  if (!fetchFullEnabled()) return;
  enqueueAllFullText();
  if (fullTextQueue.length) scheduleNextPump(0);
}

// --------------------------------------------------------- добавление лент

function normalizeUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('пустой адрес');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  const url = new URL(withScheme);
  if (!/^https?:$/.test(url.protocol)) throw new Error('поддерживаются только http/https');
  return url.href;
}

const CANDIDATE_PATHS = ['/feed', '/rss', '/rss.xml', '/feed.xml', '/atom.xml', '/index.xml', '/feeds/posts/default'];

/**
 * Ищет все подписки по указанному адресу: сама ссылка может быть лентой,
 * страницей сайта со ссылками на ленты или каналом Telegram.
 */
async function discoverCandidates(input) {
  const channel = telegramChannelFromUrl(input);
  if (channel) {
    const res = await httpGet(telegramPreviewUrl(channel), { timeout: 25000, accept: 'text/html,application/xhtml+xml' });
    if (!res.ok) throw new Error(`канал Telegram недоступен (HTTP ${res.status})`);
    const parsed = parseTelegramChannel(res.text, `https://t.me/${channel}`, 'probe', itemId);
    return [{
      url: `https://t.me/${channel}`,
      title: parsed.meta.title || `Telegram: ${channel}`,
      format: 'telegram',
      siteUrl: `https://t.me/${channel}`,
      items: parsed.items.length,
      hint: 'канал Telegram',
    }];
  }

  const url = normalizeUrl(input);
  const candidates = [];
  const seen = new Set();
  const addFeedCandidate = (feedUrl, text, hint) => {
    if (!text || !looksLikeFeed(text) || seen.has(feedUrl)) return;
    seen.add(feedUrl);
    try {
      const parsed = parseFeed(text, feedUrl, 'probe');
      candidates.push({
        url: feedUrl,
        title: parsed.meta.title || feedUrl,
        format: parsed.format,
        siteUrl: parsed.meta.siteUrl || '',
        items: parsed.items.length,
        hint,
      });
    } catch { /* не лента — пропускаем */ }
  };
  const probe = async (target, hint) => {
    if (seen.has(target)) return null;
    try {
      const res = await httpGet(target, { timeout: 20000 });
      if (!res.ok) return null;
      const finalUrl = res.finalUrl ?? target;
      if (looksLikeFeed(res.text)) { addFeedCandidate(finalUrl, res.text, hint); return null; }
      return /html/i.test(res.contentType) ? res.text : null;
    } catch {
      return null;
    }
  };

  let first = null;
  try {
    first = await httpGet(url, { timeout: 20000 });
  } catch (err) {
    throw new Error(`адрес недоступен (${err.name === 'AbortError' ? 'таймаут' : err.message})`);
  }
  if (first.ok && looksLikeFeed(first.text)) {
    addFeedCandidate(first.finalUrl ?? url, first.text, 'это сама лента');
  } else if (first.ok && /html/i.test(first.contentType)) {
    // Каналы Telegram, на которые ссылается сам сайт (у iXBT это t.me/ixbt_official):
    // иначе по адресу сайта находились только RSS-ленты.
    const telegramNames = [...new Set([...first.text.matchAll(/(?:https?:\/\/)?(?:t|telegram)\.me\/([A-Za-z0-9_]{3,40})/g)].map((m) => m[1]))]
      .filter((name) => !['s', 'joinchat', 'share', 'addstickers', 'proxy', 'iv'].includes(name.toLowerCase()))
      .slice(0, 2);
    for (const name of telegramNames) {
      const channelUrl = `https://t.me/${name}`;
      if (seen.has(channelUrl)) continue;
      try {
        const res = await httpGet(telegramPreviewUrl(name), { timeout: 20000, accept: 'text/html,application/xhtml+xml' });
        if (!res.ok) continue;
        const parsed = parseTelegramChannel(res.text, channelUrl, 'probe', itemId);
        if (!parsed.items.length) continue;         // не публичный канал
        seen.add(channelUrl);
        candidates.push({
          url: channelUrl,
          title: parsed.meta.title || `Telegram: ${name}`,
          format: 'telegram',
          siteUrl: channelUrl,
          items: parsed.items.length,
          hint: 'канал Telegram, найден на сайте',
        });
      } catch { /* канал недоступен — пропускаем */ }
    }

    // Сначала то, что сайт объявляет сам, затем типовые адреса.
    const declared = discoverFeedLinks(first.text, first.finalUrl || url).slice(0, 6);
    const base = new URL(url);
    const typical = CANDIDATE_PATHS.map((suffix) => new URL(suffix, `${base.origin}/`).href).slice(0, 4);
    const queue = [...declared, ...typical];
    const workers = Array.from({ length: Math.min(3, queue.length || 1) }, async () => {
      while (queue.length && candidates.length < 8) {
        const target = queue.shift();
        await probe(target, 'найдено на сайте');
      }
    });
    await Promise.all(workers);
  } else if (!first.ok) {
    throw new Error(`сайт ответил HTTP ${first.status}`);
  }

  if (!candidates.length) throw new Error('подписки не найдены — проверьте адрес или укажите ссылку на ленту');
  // Помечаем то, на что уже подписаны, и даём различимое название варианта.
  for (const candidate of candidates) {
    candidate.subscribed = Boolean(findFeedByUrl(candidate.url));
    candidate.label = distinctLabel(candidate);
  }
  return candidates;
}

/** Отличимое название варианта: к имени ленты добавляем путь, если имена совпадают. */
function distinctLabel(candidate) {
  try {
    const parsed = new URL(candidate.url);
    const path = `${parsed.hostname.replace(/^www\./i, '')}${parsed.pathname}`;
    return `${candidate.title} — ${path}${parsed.search ? '?…' : ''}`;
  } catch {
    return candidate.title;
  }
}

async function resolveFeed(input) {
  const url = normalizeUrl(input);
  const attempts = [url];
  let first = null;
  try {
    first = await httpGet(url, { timeout: 20000 });
    if (first.ok && looksLikeFeed(first.text)) return { url: first.finalUrl ?? url, text: first.text };
  } catch (err) {
    // Хост не отвечает: перебирать типовые пути бессмысленно и долго.
    throw new Error(`адрес недоступен (${err.name === 'AbortError' ? 'таймаут' : err.message})`);
  }

  if (first.ok && /html/i.test(first.contentType)) {
    for (const href of discoverFeedLinks(first.text, first.finalUrl || url)) {
      try {
        const res = await httpGet(href, { timeout: 20000 });
        if (res.ok && looksLikeFeed(res.text)) return { url: res.finalUrl ?? href, text: res.text };
      } catch { /* пробуем следующий */ }
      attempts.push(href);
    }
  }

  const base = new URL(url);
  for (const suffix of CANDIDATE_PATHS) {
    const candidate = new URL(suffix, `${base.origin}/`).href;
    if (attempts.includes(candidate)) continue;
    try {
      const res = await httpGet(candidate, { timeout: 15000 });
      if (res.ok && looksLikeFeed(res.text)) return { url: res.finalUrl ?? candidate, text: res.text };
    } catch { /* идём дальше */ }
  }
  throw new Error(first.status ? `по адресу нет RSS/Atom (HTTP ${first.status})` : 'не удалось найти RSS/Atom по этому адресу');
}

/** Готовит источник подписки: обычный RSS/Atom либо публичное веб-превью канала Telegram. */
async function openSource(input) {
  const channel = telegramChannelFromUrl(input);
  if (!channel) {
    const { url, text } = await resolveFeed(input);
    return { url, text, kind: 'rss', channel: null };
  }
  const url = `https://t.me/${channel}`;
  const res = await httpGet(telegramPreviewUrl(channel), { timeout: 20000, accept: 'text/html,application/xhtml+xml' });
  if (!res.ok) throw new Error(`канал Telegram недоступен (HTTP ${res.status})`);
  if (!/tgme_widget_message|tgme_channel_info/i.test(res.text)) {
    throw new Error('канал закрыт или не существует (нет публичного превью)');
  }
  return { url, text: res.text, kind: 'telegram', channel };
}

async function addFeed(input, folderId = null, preferredTitle = '') {
  const source = await openSource(input);
  const { url, text } = source;
  const existing = findFeedByUrl(url);
  if (existing) {
    if (folderId && existing.folderId !== folderId) { existing.folderId = folderId; store.saveStateSoon(); }
    // Название из OPML — это то, к чему пользователь привык: применяем его,
    // если лента ещё ни разу не переименовывалась вручную.
    if (preferredTitle && !existing.titleLocked && existing.title !== preferredTitle) {
      existing.title = preferredTitle.slice(0, 200);
      existing.titleLocked = true;
      store.saveStateSoon();
    }
    return { feed: existing, duplicate: true, added: 0 };
  }
  const id = randomUUID().slice(0, 8);
  const parsed = source.kind === 'telegram'
    ? await telegramParse(source.channel, id, text, 3)
    : parseFeed(text, url, id);
  const feed = {
    id,
    url,
    // Название: из OPML (привычное пользователю), иначе из самой ленты.
    title: (preferredTitle || parsed.meta.title || url).slice(0, 200),
    titleLocked: Boolean(preferredTitle),
    siteUrl: parsed.meta.siteUrl || '',
    description: parsed.meta.description || '',
    icon: parsed.meta.icon || '',
    format: parsed.format,
    folderId: folderId ?? null,
    order: nextFeedOrder(),
    kind: source.kind,
    channel: source.channel,
    historyFilled: source.kind === 'telegram',
    view: null,
    key: feedKey(url),
    addedAt: new Date().toISOString(),
    lastFetched: new Date().toISOString(),
    lastError: '',
    etag: '',
    lastModified: '',
  };
  db.feeds.push(feed);
  invalidateItemIndex();
  const added = await mergeItems(feed.id, parsed.items);
  store.saveStateSoon();
  log(`+ ${source.kind === 'telegram' ? 'канал Telegram' : 'лента'} «${feed.title}» (${parsed.format}), статей ${added}`);
  enqueueFeedFullText(feed.id);
  scheduleNextPump(0);
  return { feed, added, duplicate: false };
}

function ensureFolder(name) {
  const title = String(name ?? '').trim().slice(0, 80);
  if (!title) return null;
  const existing = db.folders.find((f) => f.name.toLowerCase() === title.toLowerCase());
  if (existing) return existing;
  const folder = { id: randomUUID().slice(0, 8), name: title, order: nextFolderOrder(), collapsed: false };
  db.folders.push(folder);
  return folder;
}

// ---------------------------------------------------------------------- OPML

const xmlEscape = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function toOpml() {
  const feedLine = (feed) => `      <outline type="rss" text="${xmlEscape(feed.title)}" title="${xmlEscape(feed.title)}" xmlUrl="${xmlEscape(feed.url)}"${feed.siteUrl ? ` htmlUrl="${xmlEscape(feed.siteUrl)}"` : ''}/>`;
  const rootFeeds = db.feeds.filter((f) => !f.folderId).sort((a, b) => a.order - b.order).map(feedLine);
  // Копия, а не сам массив: sort() сортирует на месте и менял порядок папок в базе
  // при каждом экспорте OPML.
  const folderBlocks = [...db.folders].sort((a, b) => a.order - b.order).map((folder) => {
    const feeds = db.feeds.filter((f) => f.folderId === folder.id).sort((a, b) => a.order - b.order).map(feedLine);
    return `    <outline text="${xmlEscape(folder.name)}" title="${xmlEscape(folder.name)}">\n${feeds.join('\n')}\n    </outline>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n  <head>\n    <title>RSS Reader subscriptions</title>\n    <dateCreated>${new Date().toUTCString()}</dateCreated>\n  </head>\n  <body>\n${[...rootFeeds, ...folderBlocks].join('\n')}\n  </body>\n</opml>\n`;
}

function fromOpml(text) {
  const doc = parseXml(text);
  const found = [];
  const walk = (node, folder) => {
    for (const el of elementChildren(node)) {
      if (localName(el) !== 'outline') { walk(el, folder); continue; }   // <opml>, <body> и прочие обёртки
      const url = (el.attrs.xmlUrl || el.attrs.xmlurl || '').trim();
      const label = (el.attrs.title || el.attrs.text || '').trim();
      if (url) found.push({ url, folder, title: label });
      else walk(el, label || folder);
    }
  };
  walk(doc, null);
  const seen = new Set();
  const entries = found.filter(({ url }) => (seen.has(url) ? false : seen.add(url)));
  log(`OPML разобран: записей ${entries.length}${entries.some((e) => e.folder) ? `, папок ${new Set(entries.map((e) => e.folder).filter(Boolean)).size}` : ''}`);
  return entries;
}

// ---------------------------------------------------------------- сборка API

const FILTER_MODES = new Set(['hide', 'only']);

/** Приводит фильтры ленты к безопасному виду: только режим и слово. */
function normaliseFilters(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list.slice(0, 100)) {
    const query = String(raw?.query ?? '').trim().slice(0, 120);
    if (!query) continue;
    const mode = FILTER_MODES.has(raw?.mode) ? raw.mode : 'hide';
    const id = String(raw?.id ?? '').trim() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    out.push({ id, mode, query });
  }
  return out;
}

/** Текст статьи для фильтров: у Telegram заголовок — имя канала, его не берём. */
function filterHaystack(item) {
  const telegram = (item.categories ?? []).includes('telegram');
  return `${telegram ? '' : item.title ?? ''} ${item.author ?? ''} ${item.excerpt ?? ''}`.toLowerCase();
}

/**
 * Подходит ли статья под фильтры своей ленты. Логика совпадает с той, что в
 * интерфейсе: «скрывать» важнее «показывать только».
 * Фильтрованные статьи не скачиваем и не храним — их не должно быть и в Fever.
 */
function passesFilters(feed, item) {
  const filters = normaliseFilters(feed?.filters);
  if (!filters.length) return true;
  const hay = filterHaystack(item);
  if (filters.some((f) => f.mode === 'hide' && hay.includes(f.query.toLowerCase()))) return false;
  const only = filters.filter((f) => f.mode === 'only');
  if (only.length && !only.some((f) => hay.includes(f.query.toLowerCase()))) return false;
  return true;
}

/** Убирает из ленты уже сохранённые статьи, попавшие под фильтры. */
async function purgeFiltered(feedId) {
  const feed = feedById(feedId);
  if (!feed) return 0;
  const items = db.items[feedId] ?? [];
  const keep = items.filter((item) => passesFilters(feed, item));
  const removed = items.length - keep.length;
  if (!removed) return 0;
  const keepIds = new Set(keep.map((i) => i.id));
  for (const item of items) {
    if (keepIds.has(item.id)) continue;
    delete db.read[item.id];
    delete db.starred[item.id];
  }
  db.items[feedId] = keep;
  invalidateItemIndex();
  if (removed > 0) bumpItemsRevision();
  await store.pruneContent(feedId, keepIds);
  store.saveStateSoon();
  return removed;
}

/** Есть ли у пользователя подписка на хабровский RSS — без неё блок «Читают сейчас» не нужен. */
function hasHabrFeed() {
  return db.feeds.some((feed) => HABR_RSS_RE.test(String(feed.url ?? '')));
}

/** Как виртуальная лента выглядит в ответе клиенту (null — показывать нечего). */
function habrNowFeedView() {
  const list = db.items[HABR_NOW_ID] ?? [];
  if (!list.length || !hasHabrFeed()) return null;
  return {
    id: HABR_NOW_ID,
    title: HABR_NOW_TITLE,
    url: 'https://habr.com/ru/feed/',
    kind: 'habr',
    virtual: true,
    folderId: null,
    filters: [],
    order: 0,
    total: list.length,
    unread: list.filter((item) => !db.read[item.id]).length,
    withFullText: 0,
  };
}

/**
 * Обновляет «Читают сейчас» и переносит свежий список в db.items.
 * Id статей стабильные, поэтому отметки прочитанного переживают обновление.
 */
let habrNowBusy = false;
// Первое обновление после старта не считаем «новыми статьями»: сравнивать не с чем —
// в памяти ещё нет списка, который видел человек.
let habrNowFirstLoad = true;
/** Период обновления витрины — как у лент (настройка «Обновлять ленты»). */
function habrNowTtlMs() {
  return refreshTtlMs(Number(settings().refreshMinutes) || REFRESH_MINUTES);
}

async function refreshHabrNow({ force = false } = {}) {
  if (!hasHabrFeed()) {
    if (db.items[HABR_NOW_ID]) { delete db.items[HABR_NOW_ID]; invalidateItemIndex(); }
    return;
  }
  if (habrNowBusy) return;
  if (!force && isMostReadingFresh(habrNowTtlMs()) && (db.items[HABR_NOW_ID] ?? []).length) return;
  habrNowBusy = true;
  try {
    const result = await fetchMostReading({ force, ttlMs: habrNowTtlMs() });
    const fresh = (result.items ?? []).filter((item) => item?.id && item?.link);
    if (!fresh.length) return;                      // Хабр не ответил — оставляем прошлый список
    const known = new Set((db.items[HABR_NOW_ID] ?? []).map((item) => item.id));
    const same = fresh.length === known.size && fresh.every((item) => known.has(item.id));
    // Сколько статей пришло на смену ушедшим: дерево показывает «(+N)»,
    // как у обычных лент, — так замена состава видна сразу.
    const addedIds = fresh.filter((item) => !known.has(item.id)).map((item) => item.id);
    const freshIds = new Set(fresh.map((item) => item.id));
    const removedIds = [...known].filter((id) => !freshIds.has(id));
    // Метку «(+N)» ставим только за основной список: запасной источник — это
    // другой набор статей, и его подмена выглядела как «4 новых» на пустом месте.
    if (known.size && addedIds.length && result.source === 'main' && !habrNowFirstLoad) {
      lastAddedByFeed[HABR_NOW_ID] = addedIds.length;
    }
    habrNowFirstLoad = false;
    if (addedIds.length || removedIds.length) {
      log(`«Читают сейчас»: пришло ${addedIds.length}, ушло ${removedIds.length} (источник: ${result.source || 'нет'})`);
    }
    // Переносим служебные пометки статей, которые остались в блоке: иначе каждая
    // ротация стирала «дочитано до» у комментариев и метку «скачан», и «+N новых»
    // больше не появлялось.
    // Правило переноса живёт в lib/habr-now.mjs — там же его проверяет тест.
    const merged = mergeMostReading(db.items[HABR_NOW_ID], fresh);
    db.items[HABR_NOW_ID] = merged.map((item) => ({ ...item, addedAt: new Date().toISOString() }));
    // Тела ушедших статей больше не нужны: чистим, иначе папка content растёт.
    await store.pruneContent(HABR_NOW_ID, new Set(fresh.map((item) => item.id))).catch(() => {});
    // Свежие статьи блока сразу ставим в очередь на счётчики комментариев:
    // у Хабра число в ответе есть, но живой пересчёт точнее и обновит «+N».
    refreshCommentCounts().catch(() => {});
    invalidateItemIndex();
    if (!same) {
      bumpItemsRevision();
      store.saveStateSoon();                        // новая ревизия → клиент перезаберёт список
    }
  } catch (err) {
    log(`«Читают сейчас»: ${err?.message ?? err}`);
  } finally {
    habrNowBusy = false;
  }
}

function feedView(feed) {
  // Считаем только то, что реально показывается: фильтры ленты («скрыть/только»)
  // отсекают статьи, и раньше дерево показывало 2, а в списке была 1.
  const items = (db.items[feed.id] ?? []).filter((item) => passesFilters(feed, item));
  const unread = items.filter((i) => !db.read[i.id]).length;
  const full = items.filter((i) => i.hasFull).length;
  return {
    ...feed,
    folderId: feed.folderId ?? null,
    filters: normaliseFilters(feed.filters),
    total: items.length,
    unread,
    withFullText: full,
  };
}

/** Один элемент списка в том виде, в каком он уходит клиенту. */
function payloadItem(feed, item) {
  return {
    id: item.id,
    title: item.title,
    link: item.link,
    date: item.date,
    author: item.author || undefined,
    excerpt: shortExcerpt(item.excerpt),
    // Клиенту нужен только факт наличия картинки: превью он берёт по своему id.
    image: usableImage(item.image) ? 1 : undefined,
    video: item.video || undefined,
    categories: item.categories?.length ? item.categories : undefined,
    hasFull: Boolean(item.hasFull) || undefined,
    comments: Boolean(commentsProviderFor(feed, item)) || undefined,
    commentsCount: Number.isFinite(item.commentsCount) ? item.commentsCount : null,
    commentsSeenMaxId: Number.isFinite(item.commentsSeenMaxId) ? item.commentsSeenMaxId : undefined,
    commentsSeenCount: Number.isFinite(item.commentsSeenCount) ? item.commentsSeenCount : undefined,
    feedId: feed.id,
    feedTitle: feed.title,
    read: Boolean(db.read[item.id]) || undefined,
    starred: Boolean(db.starred[item.id]) || undefined,
    starredAt: Number(db.starred[item.id]) || undefined,   // старые отметки без времени — в конце
    // «Читают сейчас»: 👁 сколько прочитали и сколько читают прямо сейчас.
    readers: Number.isFinite(item.readers) ? item.readers : undefined,
    currentlyReading: Number.isFinite(item.currentlyReading) ? item.currentlyReading : undefined,
    readingTime: Number.isFinite(item.readingTime) ? item.readingTime : undefined,
  };
}

/** Ставит «Читают сейчас» сразу после хабровской ленты, а не в конец дерева. */
function withVirtualFeed(list, virtualFeed) {
  if (!virtualFeed) return list;
  const after = list.findIndex((feed) => HABR_RSS_RE.test(String(feed?.url ?? '')));
  if (after < 0) return [...list, virtualFeed];
  const copy = [...list];
  copy.splice(after + 1, 0, virtualFeed);
  return copy;
}

function buildPayload() {
  const feeds = [...db.feeds].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const items = [];
  // В списке отдаём только актуальное: непрочитанное, избранное и прочитанное
  // за последние дни. Всё это остаётся в базе — сокращается лишь ответ.
  const keepReadMs = Number(process.env.PAYLOAD_READ_DAYS || 7) * 24 * 60 * 60 * 1000;
  const freshAfter = Date.now() - keepReadMs;
  for (const feed of feeds) {
    for (const item of db.items[feed.id] ?? []) {
      const isRead = Boolean(db.read[item.id]);
      const isStarred = Boolean(db.starred[item.id]);
      if (isRead && !isStarred) {
        const at = Date.parse(item.addedAt ?? item.date ?? '') || 0;
        if (at && at < freshAfter) continue;     // давно прочитанное в список не шлём
      }
      items.push({
        id: item.id,
        title: item.title,
        link: item.link,
        date: item.date,
        author: item.author || undefined,
        excerpt: shortExcerpt(item.excerpt),
        image: usableImage(item.image) ? 1 : undefined,
        video: item.video || undefined,
        categories: item.categories?.length ? item.categories : undefined,
        hasFull: Boolean(item.hasFull) || undefined,
        comments: Boolean(commentsProviderFor(feed, item)) || undefined,
        commentsCount: Number.isFinite(item.commentsCount) ? item.commentsCount : undefined,
        // По этим двум числам карточка показывает «+N» — сколько комментариев
        // добавилось после вашей отметки «прочитано».
        commentsSeenMaxId: Number.isFinite(item.commentsSeenMaxId) ? item.commentsSeenMaxId : undefined,
        commentsSeenCount: Number.isFinite(item.commentsSeenCount) ? item.commentsSeenCount : undefined,
        feedId: feed.id,
        feedTitle: feed.title,
        read: Boolean(db.read[item.id]) || undefined,
        starred: Boolean(db.starred[item.id]) || undefined,
    starredAt: Number(db.starred[item.id]) || undefined,   // старые отметки без времени — в конце
      });
    }
  }
  items.sort(byDateDesc);
  // «Читают сейчас»: виртуальная лента + её статьи. Обновление запускаем здесь,
  // не дожидаясь ответа: первый запрос вернёт список как есть, а когда Хабр
  // ответит, ревизия изменится и клиент перезаберёт данные.
  if (hasHabrFeed() && !isMostReadingFresh(habrNowTtlMs())) refreshHabrNow().catch(() => {});
  const virtualFeed = habrNowFeedView();
  if (virtualFeed) {
    for (const item of db.items[HABR_NOW_ID] ?? []) items.push(payloadItem(virtualFeed, item));
  }
  return {
    feeds: withVirtualFeed(feeds.map(feedView), virtualFeed),
    folders: [...db.folders].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    items,
    counts: {
      all: items.length,
      unread: items.filter((i) => !i.read).length,
      starred: items.filter((i) => i.starred).length,
    },
    refreshing,
    fetching: { pending: fullTextQueue.length, active: fullTextWorking, done: fullTextDone, enabled: fetchFullEnabled() },
    lastRefresh: db.lastRefresh,
    lastRefreshAdded,
    lastRefreshFeeds,
    addedByFeed: lastAddedByFeed,
    revision: Number(db.revision) || 0,
    itemsRevision,                          // меняется только при появлении/удалении статей
    serverVersion: SERVER_TAG,
    // Сборка сервера: клиент показывает её в подвале, не запрашивая /api/version.
    serverBuild: SERVER_BUILD,
    buildVersion: APP_VERSION,
    nextRefreshAt,
    limits: { maxUnreadPerFeed: MAX_UNREAD_PER_FEED, keepReadDays: keepReadDays() },
  };
}

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  // Шрифты — с правильным типом: иначе часть браузеров не применяет @font-face.
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/**
 * Отменяет тело ответа, которое мы не будем читать. Без этого сокет висит до
 * таймаута: у пула кончаются соединения, а память держит буферы ответа.
 */
const dropBody = (response) => {
  try { response?.body?.cancel?.(); } catch { /* уже закрыто */ }
};

function readBody(req, limit = 2 * 1024 * 1024) {
  // Предел проверяем: ноль, NaN или отрицательное значение означали бы
  // «тело не принимается вовсе» либо «принимается сколько угодно».
  const raw = Number(limit);
  const cap = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 32 * 1024 * 1024) : 2 * 1024 * 1024;
  // Контроллер мог уже прочитать тело (например, чтобы понять, чей ключ Fever).
  if (typeof req.__body === 'string') return Promise.resolve(req.__body);
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];

    const cleanup = () => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
      req.removeListener('close', onClose);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const done = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const onData = (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > cap) {
        // Тело больше предела: отпускаем буферы и отвечаем 413. Соединение не
        // рвём сразу — иначе клиент не успевает получить ответ; но если он
        // продолжает слать (больше четырёх пределов), рвём, чтобы не тянуть.
        chunks.length = 0;
        const error = new Error('слишком большое тело запроса');
        error.statusCode = 413;
        fail(error);
        if (size > cap * 4 && typeof req.destroy === 'function') req.destroy();
        else if (typeof req.resume === 'function') req.resume();
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => done(Buffer.concat(chunks).toString('utf8'));
    const onError = (error) => fail(error);
    // Обрыв соединения не должен оставлять промис висеть навсегда.
    const onAborted = () => {
      const error = new Error('запрос прерван');
      error.statusCode = 400;
      fail(error);
    };
    const onClose = () => {
      if (settled) return;
      const error = new Error('соединение закрыто до конца тела');
      error.statusCode = 400;
      fail(error);
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
  });
}

/** Тело как JSON. Битый JSON — ошибка клиента (400), а не 500. */
const readJson = async (req) => {
  let parsed;
  try {
    parsed = JSON.parse((await readBody(req)) || '{}');
  } catch (err) {
    if (err?.statusCode) throw err;
    const error = new Error('тело запроса не JSON');
    error.statusCode = 400;
    throw error;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const error = new Error('тело запроса должно быть объектом JSON');
    error.statusCode = 400;
    throw error;
  }
  return parsed;
};

// --------------------------------------------------------------- иконки подписок

const ICON_MAGIC = [
  (b) => b.length > 3 && b[0] === 0x00 && b[1] === 0x00 && (b[2] === 0x01 || b[2] === 0x02),   // .ico/.cur
  (b) => b.length > 7 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,     // png
  (b) => b.length > 3 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46,                      // gif
  (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8,                                       // jpeg
  (b) => b.length > 5 && b[0] === 0x3c,                                                        // svg/xml
];
const looksLikeImage = (buffer) => Boolean(buffer?.length) && ICON_MAGIC.some((test) => test(buffer));
/** Тип картинки по первым байтам: кэш хранит и JPEG, и PNG, и WebP, и GIF. */
function sniffImageType(buffer) {
  if (!buffer || !buffer.length) return '';
  if (buffer[0] === 0x89 && buffer[1] === 0x50) return 'image/png';
  if (buffer[0] === 0x47 && buffer[1] === 0x49) return 'image/gif';
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[8] === 0x57) return 'image/webp';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg';
  // Неизвестные байты — не картинка: раньше здесь возвращался image/jpeg, и
  // любой файл отдавался как изображение.
  return '';
}

const ICON_TYPE = (buffer, headerType) => {
  if (/^image\//i.test(headerType || '')) return headerType.split(';')[0];
  if (buffer[0] === 0x89) return 'image/png';
  if (buffer[0] === 0x47) return 'image/gif';
  if (buffer[0] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x00) return 'image/x-icon';
  return 'image/svg+xml';
};

async function httpGetBinary(url, timeout = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    // Картинки тоже только через safeFetch: иначе /api/img?u=http://127.0.0.1
    // тянул содержимое локальных сервисов.
    const res = await safeFetch(url, {
      signal: controller.signal,
      headers: { 'user-agent': UA, accept: 'image/avif,image/webp,image/png,image/*,*/*;q=0.5' },
    });
    const buffer = res.ok ? await readLimited(res, MEDIA_MAX_BYTES, 'картинка') : null;
    return { ok: res.ok, status: res.status, type: res.headers.get('content-type') || '', buffer };
  } finally {
    clearTimeout(timer);
  }
}

/** Ссылки на иконки, объявленные на странице сайта. */
function discoverIconLinks(html, pageUrl) {
  const found = [];
  const re = /<link\b[^>]*>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const tag = match[0];
    const rel = /rel\s*=\s*["']?([^"'>]+)/i.exec(tag)?.[1]?.toLowerCase() ?? '';
    if (!/icon|apple-touch-icon/.test(rel)) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (!href) continue;
    try { found.push(new URL(href, pageUrl).href); } catch { /* битый href */ }
  }
  return [...new Set(found)].slice(0, 4);
}

const iconCache = new Map();   // feedId -> { status, file, type, at }
const ICON_CACHE_LIMIT = 500;  // значки удалённых лент тоже вытесняются
/** Кладёт значок в кэш, вытесняя самый старый: иначе карта росла бы вечно. */
const cacheIcon = (feedId, value) => {
  if (iconCache.size >= ICON_CACHE_LIMIT && !iconCache.has(feedId)) {
    iconCache.delete(iconCache.keys().next().value);
  }
  iconCache.set(feedId, value);
};

/** Иконка подписки: из ленты, из /favicon.ico либо объявленная на сайте. */
async function faviconFor(feed) {
  const cached = iconCache.get(feed.id);
  if (cached && Date.now() - cached.at < 6 * 3600_000) return cached;

  const site = feed.siteUrl || (() => { try { return new URL(feed.url).origin; } catch { return ''; } })();
  const candidates = [];
  if (feed.icon) candidates.push(feed.icon);
  if (site) {
    try { candidates.push(new URL('/favicon.ico', site).href); } catch { /* некорректный сайт */ }
  }

  const tryUrl = async (url) => {
    try {
      const res = await httpGetBinary(url);
      if (res.ok && looksLikeImage(res.buffer)) {
        await mkdir(MEDIA_DIR, { recursive: true });
        const type = ICON_TYPE(res.buffer, res.type);
        const ext = type === 'image/png' ? 'png' : type === 'image/gif' ? 'gif' : type === 'image/jpeg' ? 'jpg'
          : type === 'image/svg+xml' ? 'svg' : 'ico';
        const file = path.join(MEDIA_DIR, `fav-${feed.id}.${ext}`);
        await writeFile(file, res.buffer);
        const state = { status: 'ok', file, type, at: Date.now() };
        cacheIcon(feed.id, state);
        return state;
      }
    } catch { /* пробуем следующий вариант */ }
    return null;
  };

  for (const url of candidates) {
    const hit = await tryUrl(url);
    if (hit) return hit;
  }

  // Ничего не нашлось — смотрим, какие иконки объявлены на главной странице.
  if (site) {
    try {
      const page = await httpGet(site, { timeout: 15000 });
      if (page.ok) {
        for (const url of discoverIconLinks(page.text, site)) {
          const hit = await tryUrl(url);
          if (hit) return hit;
        }
      }
    } catch { /* сайт недоступен — останемся без иконки */ }
  }

  const miss = { status: 'none', at: Date.now() };
  cacheIcon(feed.id, miss);
  return miss;
}

async function serveFavicon(req, res, url) {
  const feedId = url.searchParams.get('f') ?? '';
  // Витрина «Читают сейчас» — не подписка, её нет в db.feeds, поэтому значка
  // для неё не было вовсе: в карточках без обложки оставалась пустая плашка.
  const feed = feedById(feedId)
    ?? (feedId === HABR_NOW_ID
      ? { id: HABR_NOW_ID, siteUrl: 'https://habr.com', url: 'https://habr.com/ru/feed/', title: HABR_NOW_TITLE }
      : null);
  if (!feed) { res.writeHead(404).end('нет такой подписки'); return; }
  const icon = await faviconFor(feed);
  if (icon.status !== 'ok') { res.writeHead(404, { 'cache-control': 'private, max-age=3600' }).end('иконки нет'); return; }
  try {
    const data = await readFile(icon.file);
    // Значки бывают по 100–300 КБ (логотипы сайтов). Список подписок от этого
    // тяжелеет на мегабайты, поэтому крупные иконки уменьшаем в WebP и отдаём
    // маленькими; совсем большие без возможности сжатия не отдаём.
    const limit = Number(process.env.FAVICON_MAX_BYTES || 24576);
    if (data.length > limit) {
      const webp = await compressToWebp(data, `${icon.file}.icon`, { quality: 70, width: 64 });
      if (webp) {
        res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'private, max-age=86400', ...NOSNIFF });
        res.end(webp);
        return;
      }
      res.writeHead(404, { 'cache-control': 'private, max-age=86400' }).end('иконка слишком большая');
      return;
    }
    // Иконка приходит с чужого сайта: image/svg+xml с нашего origin выполнил бы скрипт.
    res.writeHead(200, { 'content-type': safeImageType(icon.type), 'cache-control': 'private, max-age=86400', ...NOSNIFF });
    res.end(data);
  } catch {
    res.writeHead(404).end('иконка не читается');
  }
}

// ------------------------------------------------------------- тела статей

/**
 * Тела сразу для набора статей: файл ленты читается один раз на ленту.
 * Заодно исправляет расхождение «скачан, а текста нет» — оно возникает, если процесс
 * прервали между записью состояния и записью файла с текстом.
 */
/**
 * Разово подставляет превью избранным статьям, у которых картинки не было, но
 * текст уже скачан. Без этого старые избранные так и оставались без картинок.
 */
let backfillDone = false;

async function backfillStarredImages(limit = 200) {
  let fixed = 0;
  for (const feed of db.feeds) {
    if (fixed >= limit) break;
    for (const item of db.items[feed.id] ?? []) {
      if (fixed >= limit) break;
      if (!db.starred[item.id] || item.image) continue;
      const body = (await store.body(feed.id, item.id)) ?? {};
      const firstImage = firstImageInHtml(body.fullHtml) || firstImageInHtml(body.content);
      if (!firstImage) continue;
      item.image = firstImage;
      fixed += 1;
    }
  }
  if (fixed) {
    store.saveStateSoon(400, { bump: false });
    log(`превью избранного: подставлено картинок ${fixed}`);
  }
  return fixed;
}

async function bodiesFor(ids) {
  const out = {};
  const byFeed = new Map();
  for (const id of ids) {
    const found = findItem(id);
    if (!found) continue;
    if (!byFeed.has(found.feed.id)) byFeed.set(found.feed.id, []);
    byFeed.get(found.feed.id).push(found.item);
  }
  // Индекс «ссылка → все её копии в разных лентах»: одна и та же статья лежит
  // и в обычной ленте, и в подборке, а полный текст скачан только у одной копии.
  // Без этого вторая копия открывалась коротким анонсом с одной картинкой.
  let linkIndex = null;
  // Ключ без хвоста «?utm_source=…»: одна и та же статья приходит из ленты
  // с метками, и linkKey с query не совпадал у копий — тело дубликата не находилось.
  const plainKey = (url) => linkKey(String(url ?? '').split('#')[0].split('?')[0]);
  const twinBody = async (feedId, item) => {
    const key = plainKey(item.link);
    if (!key) return null;
    if (!linkIndex) {
      linkIndex = new Map();
      for (const [fid, list] of Object.entries(db.items)) {
        for (const other of list) {
          const otherKey = plainKey(other.link);
          if (!otherKey) continue;
          if (!linkIndex.has(otherKey)) linkIndex.set(otherKey, []);
          linkIndex.get(otherKey).push({ feedId: fid, item: other });
        }
      }
    }
    for (const candidate of linkIndex.get(key) ?? []) {
      if (candidate.feedId === feedId && candidate.item.id === item.id) continue;
      const twin = (await store.body(candidate.feedId, candidate.item.id)) ?? {};
      if (!twin.fullHtml || Number(twin.bodyVersion ?? 1) < BODY_VERSION) continue;
      await store.setBody(feedId, item.id, { ...twin });
      return { ...twin };
    }
    return null;
  };
  let enrichBudget = 2;      // не больше двух дозагрузок за один запрос
  for (const [feedId, items] of byFeed) {
    const feed = feedById(feedId);
    for (const item of items) {
      let body = (await store.body(feedId, item.id)) ?? {};
      // Текст есть у копии в другой ленте — берём его, не докачивая страницу заново.
      if (!body.fullHtml && item.link) {
        const twin = await twinBody(feedId, item).catch(() => null);
        if (twin) body = twin;
      }
      // Пост Telegram, у которого нет ни текста, ни картинок: забираем содержимое
      // со страницы встраивания прямо при открытии (такие посты уже ушли со
      // страницы канала, обычный разбор их не видит).
      const staleBody = Boolean(body.content) && Number(body.tgVersion ?? 0) < TG_CONTENT_VERSION;
      // Перечитываем и тогда, когда есть «полный текст со страницы»: у постов
      // Telegram правильный источник — сам пост, а не извлечённая статья.
      if (feed && (!body.content || staleBody) && enrichBudget > 0 && /t\.me\//i.test(item.link ?? '')) {
        enrichBudget -= 1;
        const ok = await enrichTelegramItem(feed, item).catch(() => false);
        if (ok) body = (await store.body(feedId, item.id)) ?? {};
      }
      const hasText = Boolean(body.fullHtml);
      if (item.hasFull && !hasText) {
        item.hasFull = false;
        item.fullTriedAt = null;
        store.saveStateSoon();
      }
      out[item.id] = {
        ...(String(feed?.kind ?? '').startsWith('telegram') && !item.video
          ? (() => {
            const clip = /<video\b[^>]*\bsrc="([^"]+)"/i.exec(body.content ?? '');
            if (clip?.[1]) {
              item.video = clip[1];
              store.saveStateSoon(400, { bump: false });
              return { video: clip[1] };
            }
            return {};
          })()
          : {}),
        content: String(feed?.kind ?? '').startsWith('telegram')
          ? await postHtmlForClient(feedId, item.id, body.content ?? '')
          : (body.content ?? ''),
        fullHtml: String(feed?.kind ?? '').startsWith('telegram') ? '' : headingBeforeHero(body.fullHtml ?? ''),
        fullFetchedAt: body.fullFetchedAt ?? null,
        hasFull: String(feed?.kind ?? '').startsWith('telegram') ? false : hasText,
      };
    }
  }
  return out;
}

/** Экранирование текста для вставки в HTML (анонс приходит из чужой ленты). */
const escapeHtmlText = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
));

const itemHtml = async (feed, item) => {
  const body = (await store.body(feed.id, item.id)) ?? {};
  // Анонс — обычный текст из ленты: без экранирования он давал HTML-инъекцию
  // во внешних клиентах Fever (у нас его прикрывал клиентский санитайзер).
  const html = body.fullHtml || body.content || (item.excerpt ? `<p>${escapeHtmlText(item.excerpt)}</p>` : '');
  // Лента «только картинки»: внешние приложения (Fever) должны получать то же,
  // что видно на сайте — без текста статьи.
  if (feed?.imagesOnly && html) {
    const pictures = [...String(html).matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
    return pictures.join('');
  }
  return html;
};

const feverContext = {
  get db() { return db; },
  get store() { return store; },
  json,
  readBody,
  numOf,
  feedNum,
  folderNum,
  itemHtml,
  authorizedKey: (key) => checkApiKey(key),
  saveSoon: () => store.saveStateSoon(),
  pruneState,
};

// --------------------------------------------------------------- настройки

function settingsView(req) {
  const s = settings();
  const authed = isAuthenticated(req, new URL('http://localhost/'));
  return {
    authEnabled: authEnabled(),
    envAuth: envAuth(),
    user: s.auth?.user ?? (envAuth() ? AUTH_USER : ''),
    fever: authed ? {
      path: '/fever/',
      apiKey: envAuth() ? feverApiKey(AUTH_USER, AUTH_PASS) : (s.auth?.apiKey ?? ''),
      user: envAuth() ? AUTH_USER : (s.auth?.user ?? ''),
      configured: Boolean(envAuth() || s.auth?.apiKey),
    } : { path: '/fever/', configured: Boolean(envAuth() || s.auth?.apiKey) },
    fetchFull: fetchFullEnabled(),
    // Подсветка новых комментариев: значение общее для аккаунта, не для устройства.
    commentNewSeconds: Number(s.commentNewSeconds) || 5,
    // Режим работы «как клиент Fever»: список берём один раз за синхронизацию,
    // тексты храним на устройстве, отметки отправляем сразу.
    feverMode: Boolean(db.settings?.feverMode),
    defaultView: s.defaultView,
    defaultLines: Number(s.defaultLines) || 4,
    defaultWidth: clampTextWidth(s.defaultWidth ?? MAX_TEXT_WIDTH),
    widthStep: TEXT_WIDTH_STEP,
    minWidth: MIN_TEXT_WIDTH,
    maxWidth: MAX_TEXT_WIDTH,
    defaultSort: s.defaultSort ?? 'desc',
    nextRefreshAt,
    refreshMinutes: Number(s.refreshMinutes) || REFRESH_MINUTES,
    telegram: {
      hasToken: Boolean(telegramToken()),
      botUsername: s.telegram?.botUsername ?? '',
      botFeeds: db.feeds.filter((f) => f.kind === 'telegram-bot').length,
      webFeeds: db.feeds.filter((f) => f.kind === 'telegram').length,
    },
    fetching: { pending: fullTextQueue.length, active: fullTextWorking, done: fullTextDone },
  };
}

// ------------------------------------------------------------- Telegram-бот

let botLoopRunning = false;
let botStopped = false;                // просим цикл бота завершиться

const botFeedFor = (channel) => db.feeds.find((f) => f.kind === 'telegram-bot'
  && (String(f.chatId ?? '') === String(channel.id)
    || (channel.username && (f.channel ?? '').toLowerCase() === channel.username.toLowerCase())));

async function storeBotPost({ channel, post }) {
  let feed = botFeedFor(channel);
  if (!feed) {
    feed = {
      id: randomUUID().slice(0, 8),
      url: channel.url,
      title: channel.title,
      siteUrl: channel.url,
      description: 'Канал Telegram, получаемый через бота',
      icon: '',
      format: 'telegram-bot',
      kind: 'telegram-bot',
      channel: channel.username ?? '',
      chatId: channel.id,
      folderId: null,
      order: nextFeedOrder(),
      key: `telegram-bot:${channel.id}`,
      addedAt: new Date().toISOString(),
      lastFetched: new Date().toISOString(),
      lastError: '',
      etag: '',
      lastModified: '',
    };
    db.feeds.push(feed);
  invalidateItemIndex();
    log(`+ канал Telegram через бота: «${channel.title}»`);
  }
  feed.lastFetched = new Date().toISOString();
  feed.lastError = '';

  const image = post.photoFileId ? `/api/media?f=${feed.id}&m=${post.messageId}` : '';
  const parts = [];
  if (post.html) parts.push(post.html);
  if (image) parts.push(`<p><img src="${image}" alt=""></p>`);
  if (post.hasVideo || post.hasDocument) parts.push(`<p><a href="${post.link}">Вложение в Telegram ↗</a></p>`);

  const item = {
    id: itemId(feed.id, post.link),
    // У постов Telegram нет заголовка — пишем имя канала (см. lib/telegram.mjs).
    title: channel.title,
    link: post.link,
    date: post.date,
    author: channel.title,
    excerpt: post.text.slice(0, 400),
    content: parts.join('\n'),
    image,
    imageFileId: post.photoFileId,
    categories: ['telegram'],
    messageId: post.messageId,
  };
  await mergeItems(feed.id, [item]);
  store.saveStateSoon();
}

// Поколение цикла: при смене токена старое поколение выходит, новое запускается
// из finally — иначе два цикла работали с разными токенами одновременно.
let botGeneration = 0;
// Таймер перезапуска после смены токена: без ссылки на него он переживал stop()
// и поднимал бота у удалённого пользователя.
let botRestartTimer = null;

async function startTelegramBot() {
  if (!telegramToken()) return;
  botGeneration += 1;
  if (botLoopRunning) return;            // старый цикл дослушает и перезапустится сам
  const myGen = botGeneration;
  botStopped = false;                    // новый запуск — сбрасываем просьбу остановиться
  botLoopRunning = true;
  let offset = Number(settings().telegram.lastUpdateId) || 0;
  log(`Telegram-бот: слушаю обновления каналов (offset ${offset})`);
  try {
  while (!botStopped && myGen === botGeneration) {
    if (!telegramToken()) {
      log('Telegram-бот: токен убран — опрос остановлен');
      return;
    }
    // Ошибку сети не выпускаем наружу: без catch она вылетала из цикла как
    // необработанный отказ и опрос прекращался до перезапуска службы.
    const res = await telegramGetUpdates(telegramToken(), offset, 30)
      .catch((err) => ({ ok: false, error: scrubBotToken(err?.message ?? err), updates: [] }));
    // Пока шёл long poll, токен могли сменить или остановить бота.
    if (botStopped || myGen !== botGeneration) break;
    if (!res.ok) {
      log(`Telegram-бот: ${res.error} (повтор через 20 с)`);
      await sleep(20_000);
      continue;
    }
    for (const update of res.updates) {
      offset = Math.max(offset, (update.update_id ?? 0) + 1);
      const parsed = parseBotUpdate(update);
      if (!parsed) continue;
      try {
        await storeBotPost(parsed);
        log(`Telegram-бот: новый пост в «${parsed.channel.title}»`);
      } catch (err) {
        log(`Telegram-бот: не сохранил пост (${err.message})`);
      }
    }
    if (res.updates.length) {
      settings().telegram.lastUpdateId = offset;
      store.saveStateSoon();
    }
  }
  } finally {
    botLoopRunning = false;
    // Токен сменили, пока шёл опрос: запускаемся заново с новым токеном.
    if (myGen !== botGeneration && telegramToken()) {
      if (botRestartTimer) clearTimeout(botRestartTimer);
      botRestartTimer = setTimeout(() => {
        botRestartTimer = null;
        startTelegramBot().catch((err) => log(`Telegram-бот: перезапуск не удался (${scrubBotToken(err?.message ?? err)})`));
      }, 200);
    }
  }
}

async function applyTelegramToken(rawToken) {
  const s = settings();
  const token = String(rawToken ?? '').trim();
  if (!token) {
    s.telegram.token = '';
    s.telegram.botUsername = '';
    store.saveStateSoon();
    return { ok: true, removed: true };
  }
  const me = await telegramBotMe(token);
  if (!me.ok) return { ok: false, error: `Telegram не принял токен: ${me.error}` };
  const tokenChanged = s.telegram.token !== token;
  s.telegram.token = token;
  s.telegram.botUsername = me.username ?? '';
  // Новый бот не знает старых offset: иначе первый же опрос «съедал» обновления.
  s.telegram.lastUpdateId = tokenChanged ? 0 : (Number(s.telegram.lastUpdateId) || 0);
  await store.saveStateNow();
  botStopped = true;            // старый цикл завершится после текущего long poll
  // Новое поколение поднимется из finally старого; ошибку не выпускаем наружу.
  startTelegramBot().catch((err) => log(`Telegram-бот: запуск не удался (${scrubBotToken(err?.message ?? err)})`));
  return { ok: true, username: me.username };
}

// --------------------------------------------------------------- медиа-кэш

const MEDIA_TYPES = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jpe': 'image/jpeg', '.jfif': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.avif': 'image/avif', '.mp4': 'video/mp4', '.pdf': 'application/pdf',
};

// ------------------------------------------------------------------ миниатюры
// Картинки статей лежат на чужих сайтах, поэтому в списке они грузились медленно —
// каждый раз заново с внешнего сервера. Скачиваем один раз и отдаём со своего диска.

// 4 МБ не хватало: у коротких статей бывают PNG по 6–7 МБ (29.12 — 6.7 МБ),
// и /api/thumb отвечал 404 — карточка жила на заглушке. 16 МБ покрывает такие
// картинки; в кэш всё равно пишется сжатая до 320 px webp.
const THUMB_MAX_BYTES = 16 * 1024 * 1024;
const THUMB_EXT = /\.(jpe?g|jfif|jpe|png|gif|webp|avif)$/i;

/** Имя файла миниатюры по адресу картинки. */
function thumbFileFor(source) {
  let ext = '.jpg';
  try {
    const match = new URL(source).pathname.match(THUMB_EXT);
    if (match) ext = `.${match[1].toLowerCase().replace('jpeg', 'jpg')}`;
  } catch { /* оставляем по умолчанию */ }
  return path.join(MEDIA_DIR, `thumb-${createHash('sha1').update(source).digest('hex').slice(0, 24)}${ext}`);
}

// -------------------------------------------------------------- видео из постов
// Видео Telegram лежит на их CDN и открывается далеко не всегда: то нужен Referer,
// то мешает CORS. Пробуем проиграть через свой прокси — потоком, без кеша на диске.

async function serveVideo(req, res, url) {
  let source = String(url.searchParams.get('u') ?? '');
  // На случай двойной обёртки: /api/video?u=/api/video?u=https%3A%2F%2F…
  const nestedSource = /^\/api\/video\?u=([\s\S]+)$/.exec(source);
  // Битый процент в адресе раньше бросал URIError и давал 500.
  if (nestedSource) {
    try {
      source = decodeURIComponent(nestedSource[1]);
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('плохой адрес');
      return;
    }
  }
  let parsed;
  try { parsed = new URL(source); } catch { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('плохой адрес'); return; }
  if (!/^https?:$/.test(parsed.protocol)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('адрес не разрешён');
    return;
  }
  const controller = new AbortController();
  res.on('close', () => controller.abort());          // клиент ушёл — бросаем загрузку
  try {
    const telegramCdn = /(^|\.)(telesco\.pe|telegram\.org|t\.me)$/i.test(parsed.hostname);
    const headers = {
      'user-agent': UA,
      accept: '*/*',
      // CDN Telegram отдаёт файл только с реферером t.me.
      referer: telegramCdn ? 'https://t.me/' : parsed.origin + '/',
    };
    if (req.headers.range) headers.range = req.headers.range;   // перемотка
    // Таймаут обязателен: переданный signal отключает стандартный таймаут safeFetch,
    // и зависший сервер держал соединение бесконечно.
    // Таймаут нужен только на ЗАГОЛОВКИ: раньше он висел на всём запросе и рвал
    // видео длиннее 20 секунд. Дальше тело идёт, пока клиент сам не отключится.
    const headerTimeout = new AbortController();
    const headerTimer = setTimeout(() => headerTimeout.abort(), 20_000);
    let response;
    try {
      response = await safeFetch(source, {
        headers,
        signal: AbortSignal.any([controller.signal, headerTimeout.signal]),
      });
    } finally {
      clearTimeout(headerTimer);
    }
    if (!response.ok && response.status !== 206) throw new Error(`ответ ${response.status}`);
    if (!response.body) throw new Error('пустой ответ');
    const out = {
      'content-type': safeVideoType(response.headers.get('content-type') ?? 'video/mp4'),
      'cache-control': 'no-store',
      'accept-ranges': String(response.headers.get('accept-ranges') ?? 'bytes'),
      ...NOSNIFF,
    };
    for (const header of ['content-length', 'content-range']) {
      const value = response.headers.get(header);
      if (value) out[header] = value;
    }
    res.writeHead(response.status === 206 ? 206 : 200, out);
    // Поток с противодавлением: res.write не ждал 'drain', и большое видео
    // копилось в памяти процесса (риск OOM).
    await pipeline(Readable.fromWeb(response.body), res, { end: true });
  } catch (err) {
    // Приватный адрес: отвечаем 403, а не «не удалось получить».
    // Заголовки уже ушли — значит поток оборвался на середине. Текст ошибки в
    // поток видео дописывать нельзя: плеер получит мусор в конце файла.
    if (res.headersSent) { res.destroy(); return; }
    if (err instanceof SsrfError) { res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }); res.end('адрес не разрешён'); return; }
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('видео не удалось получить');
  }
}

/**
 * Из анимированного GIF делает обычную картинку — первый кадр. Миниатюры в списке
 * не должны «жить»: на телефоне они грузятся заново и дёргают ленту.
 * Формат GIF позволяет просто отрезать всё после первого кадра и закрыть файл.
 */
function firstGifFrame(buffer) {
  if (!buffer || buffer.length < 13) return null;
  const signature = buffer.toString('latin1', 0, 6);
  if (signature !== 'GIF87a' && signature !== 'GIF89a') return null;
  let offset = 13;
  const packed = buffer[10];
  if (packed & 0x80) offset += 3 * (1 << ((packed & 0x07) + 1));   // глобальная палитра
  const skipSubBlocks = (pos) => {
    let at = pos;
    while (at < buffer.length) {
      const size = buffer[at];
      at += 1;
      if (!size) return at;
      at += size;
    }
    return at;
  };
  while (offset < buffer.length) {
    const marker = buffer[offset];
    if (marker === 0x21) { offset += 2; offset = skipSubBlocks(offset); continue; }   // расширение
    if (marker === 0x2C) break;                                                       // изображение
    if (marker === 0x3B) return null;                                                 // конец файла
    offset += 1;
  }
  if (buffer[offset] !== 0x2C) return null;
  const imageStart = offset;
  // Заголовок кадра — 10 байт; если файл обрезан, читать дальше нечего.
  if (imageStart + 10 > buffer.length) return null;
  offset += 10;
  const localPacked = buffer[imageStart + 9];
  if (localPacked & 0x80) offset += 3 * (1 << ((localPacked & 0x07) + 1));            // локальная палитра
  offset += 1;                                                                        // размер LZW-кода
  if (offset > buffer.length) return null;
  offset = skipSubBlocks(offset);
  if (offset > buffer.length) return null;
  return Buffer.concat([buffer.subarray(0, imageStart), buffer.subarray(imageStart, offset), Buffer.from([0x3B])]);
}

async function serveThumb(req, res, url) {
  const id = url.searchParams.get('id') ?? '';
  const source = String(findItem(id)?.item?.image ?? '');
  if (!/^https?:\/\//i.test(source)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('нет картинки');
    return;
  }
  const file = thumbFileFor(source);
  try {
    const webp = await readFile(file + '.webp');
    res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'private, max-age=604800', ...NOSNIFF });
    res.end(webp);
    return;
  } catch { /* ещё не сжимали */ }
  try {
    const data = await readFile(file);
    // В кэше мог оказаться SVG (в том числе под старым именем .jpg): тип по
    // расширению в этом случае врёт, и браузер картинку не показывал.
    if (looksLikeSvg('', '', data)) {
      const svg = sanitizeSvg(data.toString('utf8'));
      res.writeHead(200, {
        'content-type': 'image/svg+xml; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
        'cache-control': 'private, max-age=604800',
        ...NOSNIFF,
      });
      res.end(svg);
      return;
    }
    res.writeHead(200, { 'content-type': MEDIA_TYPES[path.extname(file).toLowerCase()] ?? 'image/jpeg', 'cache-control': 'private, max-age=604800', ...NOSNIFF });
    res.end(data);
    return;
  } catch { /* ещё не скачивали */ }

  try {
    const response = await safeFetch(source, {
      headers: { 'user-agent': UA, accept: 'image/*' },
      signal: AbortSignal.timeout(15000),
    });
    const headerType = String(response.headers.get('content-type') ?? '');
    if (!response.ok) { dropBody(response); throw new Error(`ответ ${response.status}`); }
    let buffer = await readLimited(response, THUMB_MAX_BYTES, 'миниатюра');
    // Тип определяем и по первым байтам: часть сайтов отдаёт JPEG как
    // application/octet-stream (Хабр: .jfif), и такая картинка считалась «не картинкой».
    const sniffed = sniffImageType(buffer);
    const type = headerType.startsWith('image/') ? headerType : sniffed;
    if (!type) throw new Error('не картинка');
    // Анимированный GIF превращаем в статичную картинку — первый кадр.
    if (/gif/i.test(type)) buffer = firstGifFrame(buffer) ?? buffer;

    // Миниатюра карточки должна быть маленькой: уменьшаем до 320 px и сжимаем
    // в WebP. Иначе при листании уходили сотни килобайт на каждую карточку.
    const small = await compressToWebp(buffer, file, { quality: 65, width: 320 });
    await mkdir(MEDIA_DIR, { recursive: true });
    pruneMediaCache().catch(() => {});
    if (small) {
      // compressToWebp уже сохранил файл атомарным переименованием — второй раз не пишем.
      res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'private, max-age=604800', ...NOSNIFF });
      res.end(small);
      return;
    }
    await writeFile(file, buffer).catch(() => {});
    pruneMediaCache().catch(() => {});
    res.writeHead(200, { 'content-type': /gif/i.test(type) ? 'image/gif' : safeImageType(type), 'cache-control': 'private, max-age=604800', ...NOSNIFF });
    res.end(buffer);
  } catch (err) {
    // Приватный адрес: отдавать редирект на него нельзя — это обход проверки.
    if (err instanceof SsrfError) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('адрес не разрешён');
      return;
    }
    // Не получилось — отдаём браузеру адрес картинки, но для Telegram
    // ссылка на CDN быстро устаревает: ведём на наш кэш медиа, а не на источник,
    // иначе миниатюра в свёрнутой карточке пропадала навсегда.
    const found = findItem(id);
    const isTelegram = String(found?.feed?.kind ?? '').startsWith('telegram');
    if (isTelegram && found) {
      res.writeHead(302, {
        location: `/api/media?f=${encodeURIComponent(found.feed.id)}&k=${encodeURIComponent(id)}&i=0`,
        'cache-control': 'no-store',
      });
      return res.end();
    }
    // Редирект на произвольный адрес из статьи — открытый редирект со своего
    // домена. Отвечаем отказом: клиент покажет иконку ленты на месте превью.
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...NOSNIFF }).end('миниатюра недоступна');
  }
}

// --------------------------------------------------------- картинки статей
// Часть лент (например batona.net) отдаёт картинки по http://. На странице по https
// браузер такие картинки блокирует как «смешанное содержимое», поэтому скачиваем их
// сами и отдаём со своего домена. Кэш — в том же каталоге медиа.

const IMG_MAX_BYTES = 12 * 1024 * 1024;

function imageFileFor(source) {
  let ext = '.jpg';
  try {
    const pathname = new URL(source).pathname;
    // SVG храним с его расширением: иначе тип по имени файла врал (image/jpeg).
    if (/\.svg$/i.test(pathname)) ext = '.svg';
    const match = pathname.match(THUMB_EXT);
    if (match) ext = `.${match[1].toLowerCase().replace('jpeg', 'jpg')}`;
  } catch { /* оставляем по умолчанию */ }
  return path.join(MEDIA_DIR, `img-${createHash('sha1').update(source).digest('hex').slice(0, 24)}${ext}`);
}

/** Не пускаем запросы внутрь локальной сети — только обычные внешние адреса. */


// Крупные картинки пережимаем в WebP: экономия в 3–10 раз, страница легче,
// особенно на мобильном интернете. Инструмент cwebp (пакет webp) необязателен:
// если его нет, отдаём оригинал.
const IMG_RECOMPRESS_ABOVE = Number(process.env.IMG_RECOMPRESS_ABOVE || 60 * 1024);
const IMG_WEBP_QUALITY = Number(process.env.IMG_WEBP_QUALITY || 75);
const IMG_WEBP_WIDTH = Number(process.env.IMG_WEBP_WIDTH || 900);
let webpAvailable = null;
let webpSeq = 0;               // счётчик уникальных имён временных файлов

// Десятки картинок в ленте порождали десятки процессов cwebp разом: держим
// не больше двух одновременно и убиваем зависший процесс по таймауту.
const CWEBP_LIMIT = 2;
const CWEBP_QUEUE_LIMIT = 16;   // сколько задач ждут слот, остальные отдают оригинал
const CWEBP_TIMEOUT_MS = 30_000;
let cwebpRunning = 0;
const cwebpQueue = [];

async function runCwebp(args) {
  // Очередь ограничена: при сотне картинок разом она росла без предела, и
  // каждая задача держала буфер в памяти. Не дождались слота — отдаём оригинал.
  if (cwebpRunning >= CWEBP_LIMIT) {
    if (cwebpQueue.length >= CWEBP_QUEUE_LIMIT) return 'failed';
    await new Promise((resolve) => cwebpQueue.push(resolve));
  }
  cwebpRunning += 1;
  try {
    return await new Promise((resolve) => {
      const child = spawn('cwebp', args, { stdio: 'ignore' });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve('failed');
      }, CWEBP_TIMEOUT_MS);
      // 'missing' — инструмента нет вовсе: тогда сжатие больше не пытаемся.
      // 'failed' — не сжался конкретный файл (например, SVG): остальные пробуем.
      child.on('error', () => { clearTimeout(timer); resolve('missing'); });
      child.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? 'ok' : 'failed'); });
    });
  } finally {
    cwebpRunning -= 1;
    const next = cwebpQueue.shift();
    if (next) next();
  }
}

/** Пережимает картинку в WebP. Возвращает буфер или null, если не вышло. */
async function compressToWebp(buffer, baseFile, { quality, width } = {}) {
  if (webpAvailable === false) return null;
  // Если параметры заданы явно (например, для иконок), порог не применяем.
  if (!quality && buffer.length < IMG_RECOMPRESS_ABOVE) return null;
  // Уникальное имя: два параллельных запроса одной картинки перезаписывали и удаляли
  // общий .src друг у друга, и вместо картинки получался мусор.
  const source = `${baseFile}.${process.pid}.${(webpSeq += 1)}.src`;
  const target = `${baseFile}.webp`;
  // Тот же счётчик, что и у .src: Date.now() у двух параллельных картинок совпадал,
  // и они перетирали временный файл друг друга.
  const tmp = `${baseFile}.${process.pid}.${(webpSeq += 1)}.webp.tmp`;
  try {
    await mkdir(MEDIA_DIR, { recursive: true });
    await writeFile(source, buffer);
    // Пишем во временный файл и переименовываем только при успехе: иначе
    // недожатая копия оставалась на диске и отдавалась вместо оригинала.
    const ok = await runCwebp(['-quiet', '-q', String(quality ?? IMG_WEBP_QUALITY), '-resize', String(width ?? IMG_WEBP_WIDTH), '0', '-o', tmp, source]);
    if (ok === 'missing') {
      webpAvailable = false;
      log('cwebp не найден — картинки отдаём как есть');
      return null;
    }
    if (ok !== 'ok') {
      // Формат не подошёл (SVG, анимированный GIF): сжатие не выключаем.
      log(`файл ${path.basename(baseFile)} не сжался (${Math.round(buffer.length / 1024)} КБ)`);
      return null;
    }
    const out = await readFile(tmp);
    if (!out.length || out.length >= buffer.length) return null;   // не меньше оригинала — не нужен
    await rename(tmp, target);
    return out;
  } catch {
    return null;
  } finally {
    unlink(source).catch(() => {});
    unlink(tmp).catch(() => {});
  }
}


/**
 * Держит кэш картинок в разумных размерах. 22.10.2026 диск сервера (30 ГБ)
 * заполнился до 100% и запись состояния оборвалась — поэтому кэш ограничен.
 */
const MEDIA_CACHE_LIMIT_BYTES = Number(process.env.MEDIA_CACHE_LIMIT || 300 * 1024 * 1024);
let mediaPruneAt = 0;

async function pruneMediaCache() {
  if (Date.now() - mediaPruneAt < 10 * 60 * 1000) return;
  mediaPruneAt = Date.now();
  try {
    const names = await readdir(MEDIA_DIR).catch(() => []);
    if (!names.length) return;
    const entries = [];
    let total = 0;
    for (const name of names) {
      const info = await stat(path.join(MEDIA_DIR, name)).catch(() => null);
      if (!info?.isFile()) continue;
      entries.push({ name, size: info.size, at: info.mtimeMs });
      total += info.size;
    }
    if (total <= MEDIA_CACHE_LIMIT_BYTES) return;
    entries.sort((a, b) => a.at - b.at);
    let freed = 0;
    for (const entry of entries) {
      if (total - freed <= MEDIA_CACHE_LIMIT_BYTES) break;
      await unlink(path.join(MEDIA_DIR, entry.name)).catch(() => {});
      freed += entry.size;
    }
    log(`кэш картинок подчищен: освобождено ${Math.round(freed / 1024 / 1024)} МБ`);
  } catch { /* не критично */ }
}

/**
 * Годится ли адрес как обложка статьи. У Хабра вместо обложки иногда приходит
 * служебная картинка «share/publication/…» — она отдаёт 404, поэтому в карточке
 * вместо неё оставалось пустое место, которое потом пропадало.
 */
function usableImage(url) {
  const value = String(url ?? '').trim();
  // Свои картинки (/api/media для постов бота) — такие же картинки, просто
  // отдаются прокси. Раньше они отбрасывались, и пост оставался без превью.
  if (/^\/api\/media\?/i.test(value)) return true;
  if (!/^https?:\/\//i.test(value)) return false;
  if (/habr\.com\/share\/|data:|\.svg($|\?)/i.test(value)) return false;
  return true;
}
/**
 * Проверяет, что картинка реально отдаётся. Нужно для служебных превью Хабра
 * (habr.com/share/publication/…): часть из них отдаёт 404, часть работает.
 */
/** Первая нормальная картинка из текста статьи — для карточки без обложки. */
function firstBodyImage(html) {
  for (const m of String(html ?? '').matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)) {
    const url = m[1].replace(/&amp;/g, '&').trim();
    if (usableImage(url)) return url;
  }
  return '';
}

async function reachableImage(url) {
  const value = String(url ?? '').trim();
  if (!/^https?:\/\//i.test(value)) return false;
  const headers = { 'user-agent': 'Mozilla/5.0 (compatible; MakRSS/1.0)', accept: 'image/*' };
  try {
    const head = await safeFetch(value, { method: 'HEAD', headers, redirect: 'follow', signal: AbortSignal.timeout(8000) });
    if (head.ok && /^image\//i.test(head.headers.get('content-type') || '')) return true;
    if (head.status !== 403 && head.status !== 405) return false;
  } catch { /* пробуем обычным запросом */ }
  try {
    const get = await safeFetch(value, { headers: { ...headers, range: 'bytes=0-1024' }, redirect: 'follow', signal: AbortSignal.timeout(8000) });
    return get.ok && /^image\//i.test(get.headers.get('content-type') || '');
  } catch { return false; }
}
/** Все картинки из HTML, включая служебные превью Хабра (их проверим отдельно). */
function imageCandidatesFrom(html) {
  const out = [];
  for (const match of String(html ?? '').matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)) {
    const src = match[1].replace(/&amp;/g, '&').trim();
    if (!src || /^data:/i.test(src) || /\.svg($|\?)/i.test(src)) continue;
    if (!/^https?:\/\//i.test(src)) continue;
    if (!out.includes(src)) out.push(src);
  }
  return out;
}
/** Первая подходящая картинка в HTML статьи. */
function firstImageInHtml(html) {
  const text = String(html ?? '');
  if (!text) return '';
  for (const match of text.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)) {
    const src = match[1].replace(/&amp;/g, '&');
    if (usableImage(src)) return src;
  }
  return '';
}
/** Реферер для картинки: страница статьи, если она с того же сайта, иначе главная. */
function pageReferer(imageUrl, reqUrl) {
  const page = String(reqUrl.searchParams.get('r') ?? '');
  try {
    const parsedPage = new URL(page);
    const site = (host) => host.split('.').slice(-2).join('.');
    if (site(parsedPage.hostname) === site(imageUrl.hostname)) return parsedPage.href;
  } catch { /* страница не передана */ }
  return `${imageUrl.origin}/`;
}

async function serveImage(req, res, url) {
  const source = String(url.searchParams.get('u') ?? '');
  let parsed;
  try { parsed = new URL(source); } catch { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('плохой адрес'); return; }
  if (!/^https?:$/.test(parsed.protocol)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('адрес не разрешён');
    return;
  }
  const file = imageFileFor(source);
  try {
    const webp = await readFile(`${file}.webp`);
    res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'private, max-age=604800', ...NOSNIFF });
    res.end(webp);
    return;
  } catch { /* webp ещё нет */ }
  try {
    const data = await readFile(file);
    // SVG в кэше мог сохраниться под старым именем .jpg: отдаём его правильным
    // типом и заодно чистим от скриптов (старые записи писались как есть).
    if (looksLikeSvg('', '', data)) {
      const svg = sanitizeSvg(data.toString('utf8'));
      res.writeHead(200, {
        'content-type': 'image/svg+xml; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
        'cache-control': 'private, max-age=604800',
        ...NOSNIFF,
      });
      res.end(svg);
      return;
    }
    res.writeHead(200, { 'content-type': MEDIA_TYPES[path.extname(file).toLowerCase()] ?? 'image/jpeg', 'cache-control': 'private, max-age=604800', ...NOSNIFF });
    res.end(data);
    return;
  } catch { /* ещё не скачивали */ }

  try {
    const fetchImage = (target) => safeFetch(target, {
      // Хотлинк-защита: часть сайтов отдаёт картинку только с реферером
      // своей статьи. Берём его из параметра r, иначе — с главной сайта.
      headers: { 'user-agent': UA, accept: 'image/*', referer: pageReferer(parsed, url) },
      signal: AbortSignal.timeout(20000),
    });
    let response = await fetchImage(source);
    // Прокси сайта иногда отдаёт 404 там, где первоисточник живой:
    // https://media.ixbt.games/fit-in/1280x/https://i.ytimg.com/... — настоящий
    // адрес лежит внутри пути. Если прокси не ответил, пробуем его.
    if (!response.ok) {
      const inner = /(https?:\/\/[^?#\s]+)/i.exec(parsed.pathname)?.[1] ?? '';
      if (inner && inner !== source) {
        try { await response.body?.cancel(); } catch { /* уже закрыто */ }
        response = await fetchImage(inner);
      }
    }
    const headerType = String(response.headers.get('content-type') ?? '');
    // SVG некоторые сайты отдают как application/octet-stream: раньше такая
    // картинка считалась «не картинкой» и не показывалась вовсе.
    const svgSource = looksLikeSvg(headerType, source, null) || /\.svg(?:$|[?#])/i.test(source);
    if (!response.ok) { dropBody(response); throw new Error(`ответ ${response.status}`); }
    const buffer = await readLimited(response, IMG_MAX_BYTES, 'картинка');
    // Тип по первым байтам: JPEG под именем .jfif приходит как octet-stream.
    const sniffed = sniffImageType(buffer);
    const type = headerType.startsWith('image/') ? headerType : sniffed;
    if (!type && !svgSource && !looksLikeSvg(headerType, source, buffer)) throw new Error('не картинка');
    await mkdir(MEDIA_DIR, { recursive: true });
    if (svgSource || looksLikeSvg(type, source, buffer)) {
      const svg = sanitizeSvg(buffer.toString('utf8'));
      await writeFile(file, Buffer.from(svg, 'utf8')).catch(() => {});
      pruneMediaCache().catch(() => {});
      res.writeHead(200, {
        'content-type': 'image/svg+xml; charset=utf-8',
        // Скрипты и внешние ресурсы внутри SVG запрещены: даже если открыть
        // файл напрямую, выполнить код он не сможет.
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
        'cache-control': 'private, max-age=604800',
        ...NOSNIFF,
      });
      res.end(svg);
      return;
    }
    await writeFile(file, buffer).catch(() => {});
    pruneMediaCache().catch(() => {});
    const webp = await compressToWebp(buffer, file);
    if (webp) {
      // Файл .webp уже сохранён внутри compressToWebp атомарным переименованием.
      res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'private, max-age=604800', ...NOSNIFF });
      res.end(webp);
      return;
    }
    res.writeHead(200, { 'content-type': safeImageType(type), 'cache-control': 'private, max-age=604800', ...NOSNIFF });
    res.end(buffer);
  } catch (err) {
    if (err instanceof SsrfError) { res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('адрес не разрешён'); return; }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('картинка не скачалась');
  }
}

/** Имя файла кэша для N-й картинки поста. */
function postMediaFile(feedId, itemId, index) {
  return 'tg-' + feedId + '-' + itemId + '-' + index + '.img';
}

/**
 * Путь к файлу медиа с проверкой идентификаторов: f/k приходят из адреса,
 * и без валидации «../» выводил за пределы каталога медиа (path traversal).
 */
function mediaPathFor(feedId, itemId, index) {
  const idRe = /^[A-Za-z0-9_-]{1,64}$/;
  if (!idRe.test(String(feedId)) || !idRe.test(String(itemId))) return null;
  const root = path.resolve(MEDIA_DIR);
  const target = path.resolve(root, postMediaFile(feedId, itemId, index));
  if (!target.startsWith(root + path.sep)) return null;
  return target;
}

/** Скачивает картинки поста в кэш на сервере (до limit штук). */
async function cachePostMedia(feedId, itemId, html, limit = 12) {
  const urls = [...String(html ?? '').matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)].map((m) => m[1]).slice(0, limit);
  await mkdir(MEDIA_DIR, { recursive: true }).catch(() => {});
  let saved = 0;
  for (let index = 0; index < urls.length; index += 1) {
    const target = path.join(MEDIA_DIR, postMediaFile(feedId, itemId, index));
    try { await readFile(target); saved += 1; continue; } catch { /* ещё нет в кэше */ }
    try {
    const response = await safeFetch(urls[index], { headers: { 'user-agent': UA, accept: '*/*' }, signal: AbortSignal.timeout(15000) });
      if (!response.ok) { dropBody(response); continue; }
      const bin = await readLimited(response, MEDIA_MAX_BYTES, 'картинка поста');
      if (bin.length < 200) continue;
      await writeFile(target, bin);
      const size = imageSize(bin);
      if (size) await writeFile(target + ".json", JSON.stringify(size)).catch(() => {});
      saved += 1;
    } catch { /* пропускаем картинку */ }
  }
  return saved;
}

/** Гарантирует, что картинка лежит в кэше: при промахе скачивает и сохраняет. */
async function ensureCachedMedia(feedId, itemId, index, remoteUrl) {
  const target = path.join(MEDIA_DIR, postMediaFile(feedId, itemId, index));
  try {
    await readFile(target);
    return true;
  } catch { /* ещё нет — качаем сейчас */ }
  if (!remoteUrl) return false;
  try {
    const response = await safeFetch(remoteUrl, { headers: { 'user-agent': UA, accept: '*/*' }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) { dropBody(response); return false; }
    const bin = await readLimited(response, MEDIA_MAX_BYTES, 'картинка поста');
    if (bin.length < 200) return false;
    await mkdir(MEDIA_DIR, { recursive: true }).catch(() => {});
    await writeFile(target, bin).catch(() => {});
      pruneMediaCache().catch(() => {});   // кэш не должен расти без предела
    const size = imageSize(bin);
    if (size) await writeFile(target + '.json', JSON.stringify(size)).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** Каждая картинка — отдельным абзацем; отдаём только то, что удалось закэшировать. */
/** Размер картинки из кэша: нужен, чтобы место под неё резервировалось сразу. */
async function cachedMediaSize(feedId, itemId, index) {
  const file = path.join(MEDIA_DIR, postMediaFile(feedId, itemId, index));
  try {
    const parsed = JSON.parse(await readFile(file + '.json', 'utf8'));
    if (Number(parsed?.width) > 0 && Number(parsed?.height) > 0) {
      return { width: Number(parsed.width), height: Number(parsed.height) };
    }
  } catch { /* размера ещё нет — посчитаем по самому файлу */ }
  try {
    // Файлы, скачанные раньше, размера не знают: считаем один раз и запоминаем.
    const bin = await readFile(file);
    const size = imageSize(bin);
    if (size) {
      await writeFile(file + '.json', JSON.stringify(size)).catch(() => {});
      return size;
    }
  } catch { /* файла нет */ }
  return null;
}

async function postHtmlForClient(feedId, itemId, html) {
  let out = String(html ?? '');
  const urls = [...out.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)].map((m) => m[1]);
  // Склеенные в одном абзаце картинки разносим по отдельным абзацам.
  out = out.replace(/<p[^>]*>\s*((?:<img\b[^>]*>\s*)+)<\/p>/gi, (match, inner) => {
    const pics = [...inner.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
    return pics.map((pic) => '<p>' + pic + '</p>').join('\n');
  });
  let index = 0;
  const pieces = [];
  const re = /<img\b([^>]*?)\bsrc="[^"]*"[^>]*>|<[^>]+>|[^<]+/gi;
  let match;
  while ((match = re.exec(out)) !== null) {
    const chunk = match[0];
    if (/^<img\b/i.test(chunk)) {
      const current = index;
      index += 1;
      // Картинку, которой нет в кэше (битая ссылка Telegram), не показываем вовсе.
      // Все картинки отдаём сразу; если файла ещё нет, его скачает /api/media
      // при первом обращении. Скачивание внутри запроса делало ответ слишком медленным.
      void ensureCachedMedia(feedId, itemId, current, urls[current]).catch(() => false);
      const before = match[1] ?? '';
      const known = await cachedMediaSize(feedId, itemId, current);
      const dimension = known ? ' width="' + known.width + '" height="' + known.height + '"' : '';
      pieces.push('<img' + before + ' src="/api/media?f=' + feedId + '&k=' + itemId + '&i=' + current + '"' + dimension + '>');
    } else {
      pieces.push(chunk);
    }
  }
  return pieces.join('');
}

async function serveMedia(req, res, url) {
  const feedId = url.searchParams.get('f') ?? '';
  // Короткая ссылка на картинку поста: отдаём из кэша, при промахе качаем и кэшируем.
  const postId = url.searchParams.get('k') ?? '';
  // Идентификаторы приходят из адреса: без проверки «../» выводил за каталог медиа.
  if (postId && !mediaPathFor(feedId, postId, 0)) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('плохие параметры');
    return;
  }
  if (postId) {
    const index = Math.max(0, Number.parseInt(url.searchParams.get('i') ?? '0', 10) || 0);
    const target = mediaPathFor(feedId, postId, index);
    try {
      const data = await readFile(target);
      res.writeHead(200, { 'content-type': sniffImageType(data) || 'application/octet-stream', 'cache-control': 'private, max-age=86400', ...NOSNIFF });
      return res.end(data);
    } catch { /* ещё не скачано */ }
    const stored = (await store.body(feedId, postId)) ?? {};
    const remote = [...String(stored.content ?? '').matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)].map((m) => m[1])[index] ?? '';
    if (!remote) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('нет файла');
      return;
    }
    try {
      // Пробуем дважды: Telegram иногда отдаёт файл не с первого раза.
      let response = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        // Таймаут обязателен: без него зависший CDN держал запрос бесконечно.
        response = await safeFetch(remote, {
          headers: { 'user-agent': UA, accept: '*/*' },
          signal: AbortSignal.timeout(15000),
        }).catch(() => null);
        if (response?.ok) break;
        await sleep(400);
      }
      if (!response?.ok) throw new Error(String(response?.status ?? 'нет ответа'));
      const bin = await readLimited(response, MEDIA_MAX_BYTES, 'картинка поста');
      await mkdir(MEDIA_DIR, { recursive: true }).catch(() => {});
      await writeFile(target, bin).catch(() => {});
      pruneMediaCache().catch(() => {});   // кэш не должен расти без предела
      res.writeHead(200, {
        'content-type': sniffImageType(bin) || 'application/octet-stream',
        'cache-control': 'private, max-age=86400',
      });
      return res.end(bin);
    } catch (err) {
      log(`медиа: не удалось получить пост ${postId}: ${err.message}`);
      // Ссылка устарела (Telegram отдаёт 404/500) — перечитываем пост и ждём,
      // пока появится свежий файл. Иначе первый запрос отдавал 404 и картинка
      // навсегда оставалась сломанной в браузере.
      const feed = feedById(feedId);
      const post = (db.items[feedId] ?? []).find((i) => i.id === postId);
      if (feed && post) {
        enrichTelegramItem(feed, post).catch(() => false);
        for (let wait = 0; wait < 10; wait += 1) {
          await sleep(250);
          try {
            const data = await readFile(target);
            res.writeHead(200, { 'content-type': sniffImageType(data) || 'application/octet-stream', 'cache-control': 'private, max-age=86400', ...NOSNIFF });
            return res.end(data);
          } catch { /* ещё не появился */ }
        }
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('картинка недоступна');
      return undefined;
    }
  }
  const messageId = Number.parseInt(url.searchParams.get('m') ?? '', 10);
  const item = (db.items[feedId] ?? []).find((i) => i.messageId === messageId);
  const fileId = item?.imageFileId;
  const token = telegramToken();
  if (!fileId || !token) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('нет файла'); return; }

  const key = createHash('sha1').update(fileId).digest('hex').slice(0, 24);
  await mkdir(MEDIA_DIR, { recursive: true });
  const cached = path.join(MEDIA_DIR, key);
  try {
    const data = await readFile(cached);
    res.writeHead(200, { 'content-type': sniffImageType(data) || 'application/octet-stream', 'cache-control': 'private, max-age=86400', ...NOSNIFF });
    return res.end(data);
  } catch { /* ещё не скачано */ }

  try {
    // Раньше здесь был fetch без таймаута и без проверки HTTP-статуса: зависший
    // Telegram держал запрос клиента бесконечно.
    const infoResponse = await safeFetch(
      `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
      { signal: AbortSignal.timeout(15000) },
    );
    if (!infoResponse.ok) { dropBody(infoResponse); throw new Error(`getFile: HTTP ${infoResponse.status}`); }
    const info = await infoResponse.json().catch(() => ({}));
    if (!info.ok) throw new Error(info.description ?? 'getFile не удался');
    const filePath = info.result.file_path;
    // Файл бота может быть любым: держим таймаут и предел 50 МБ.
    const fileResponse = await fetch(telegramFileUrl(token, filePath), { signal: AbortSignal.timeout(30000) });
    const bin = await readLimited(fileResponse, BOT_FILE_MAX_BYTES, 'файл Telegram');
    const type = MEDIA_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    await writeFile(cached, bin);
    pruneMediaCache().catch(() => {});   // кэш файлов бота тоже не должен расти без предела
    res.writeHead(200, { 'content-type': sniffImageType(bin) || 'application/octet-stream', 'cache-control': 'private, max-age=86400', ...NOSNIFF });
    return res.end(bin);
  } catch (err) {
    log(`медиа: файл не получен: ${scrubBotToken(err.message)}`);
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', ...NOSNIFF }).end('файл недоступен');
  }
}

// Временный журнал запросов: видно, что клиент просит в момент, когда статья

async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  // ---------------------------------------------------- вход и настройки
  // Вход, выход и сессию ведёт контроллер (users.json): копии этих маршрутов
  // здесь были недостижимы и только путали при чтении кода.
  if (route === 'GET /api/settings') return json(res, 200, { ok: true, settings: settingsView(req) });

  if (route === 'POST /api/settings') {
    const body = await readJson(req);
    const s = settings();
    if (typeof body.feverMode === 'boolean') db.settings.feverMode = body.feverMode;
    if (typeof body.fetchFull === 'boolean') {
      s.fetchFull = body.fetchFull;
      if (body.fetchFull) { enqueueAllFullText(); pumpQueue(); }
    }
    if (['compact', 'compact-thumb', 'full'].includes(body.defaultView)) s.defaultView = body.defaultView;
    if (body.defaultSort === 'asc' || body.defaultSort === 'desc') s.defaultSort = body.defaultSort;
    if (body.defaultLines !== undefined) {
      const lines = Math.min(12, Math.max(1, Math.round(Number(body.defaultLines)) || 2));
      s.defaultLines = lines;
      // Меняя «строки по умолчанию», пользователь ожидает увидеть это во всех
      // лентах: снимаем прежние персональные значения, которые перекрывали настройку.
      for (const feed of db.feeds) if (feed.lines !== undefined) delete feed.lines;
    }
    if (body.defaultWidth !== undefined) s.defaultWidth = clampTextWidth(body.defaultWidth);
    if (body.keepReadDays !== undefined) {
      const days = Number(body.keepReadDays);
      if (KEEP_READ_DAYS_CHOICES.includes(days)) s.keepReadDays = days;
    }
    if (body.commentNewSeconds !== undefined) {
      const seconds = Math.min(90, Math.max(5, Math.round(Number(body.commentNewSeconds)) || 5));
      s.commentNewSeconds = seconds;
      log(`подсветка новых комментариев: ${seconds} с`);
    }
    if (body.refreshMinutes !== undefined) {
      const minutes = Math.min(1440, Math.max(MIN_REFRESH_MINUTES, Number(body.refreshMinutes) || REFRESH_MINUTES));
      s.refreshMinutes = minutes;
      schedulePeriodicRefresh();
      log(`интервал обновления лент: ${minutes} мин`);
    }
    let telegram = null;
    if (typeof body.telegramToken === 'string') {
      telegram = await applyTelegramToken(body.telegramToken);
      if (!telegram.ok) return json(res, 400, { ok: false, error: telegram.error, settings: settingsView(req) });
    }
    store.saveStateSoon();
    return json(res, 200, { ok: true, telegram, settings: settingsView(req), data: buildPayload() });
  }



  if (route === 'GET /api/media') return serveMedia(req, res, url);
  if (route === 'GET /api/favicon') return serveFavicon(req, res, url);
  if (route === 'GET /api/thumb') return serveThumb(req, res, url);
  if (route === 'GET /api/img') return serveImage(req, res, url);
  if (route === 'GET /api/video') return serveVideo(req, res, url);

  if (route === 'POST /api/bodies') {
    const body = await readJson(req);
    const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string').slice(0, 80) : [];
    const bodies = await bodiesFor(ids);
    return json(res, 200, { ok: true, bodies });
  }

  // Диагностика с клиента (например, шаги кнопки «Поделиться» в просмотре
  // картинки): на телефоне консоль не открыть, поэтому строка идёт в журнал
  // службы — при следующем сбое видно сборку, файл и ответ системного листа.
  if (route === 'POST /api/client-log') {
    const body = await readJson(req).catch(() => ({}));
    const text = String(body?.text ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 500);
    if (text) log(`клиент: ${text}`);
    return json(res, 200, { ok: true });
  }

  // Комментарии к статье (Хабр — через его JSON-API; для остальных сайтов не поддерживается).
  if (route === 'GET /api/comments') {
    const id = url.searchParams.get('id') ?? '';
    const found = findItem(id);
    if (!found) return json(res, 404, { ok: false, error: 'статья не найдена' });
    const provider = commentsProviderFor(found.feed, found.item);
    if (!provider) return json(res, 200, { ok: true, supported: false });
    // До какого id комментариев вы дочитали. Всё, что больше, — новое.
    // Пока отметки нет (статью ещё ни разу не открывали), новыми не считаем
    // ничего: иначе при первом запуске подсветились бы все комментарии сразу.
    // Прочитанные комментарии — набор id в самой статье: отметка «до id N»
    // разом гасила подсветку во всех ветках, до которых человек не доходил.
    // Старую отметку (commentsSeenMaxId) читаем, пока набор пуст.
    const seenIds = Array.isArray(found.item.commentsSeenIds) ? found.item.commentsSeenIds : [];
    const legacyMax = Number(found.item.commentsSeenMaxId) || 0;
    const seenMax = seenIds.length ? Math.max(...seenIds.map(Number)) : legacyMax;
    const withNew = (payload) => ({
      ...payload,
      seenMax,
      seenCount: seenIds.length,
      // Список отдаём всегда: по нему клиент и подсвечивает новые, и отмечает
      // прочитанное. Пока он был пуст при пустой отметке, отметить было нечего.
      // «Не подсвечивать всё при первом заходе» решает клиент (по seenCount).
      newIds: collectNewIds(payload.threads, seenIds, legacyMax),
    });
    const body = (await store.body(found.feed.id, found.item.id)) ?? {};
    const page = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
    const cachedAt = body.commentsAt ? Date.parse(body.commentsAt) : 0;
    // Кэш годится, только если на сайте не прибавилось комментариев: иначе в нём
    // нет новых, и подсветка «новых» не появится.
    const siteCount = Number(found.item.commentsCount);
    const cachedCount = Number(body.comments?.count ?? 0);
    const countGrew = Number.isFinite(siteCount) && cachedCount > 0 && siteCount > cachedCount;
    const fresh = body.comments && cachedAt && Date.now() - cachedAt < COMMENTS_TTL_MS && !countGrew;
    // Страница 2 и дальше: догружаем к уже сохранённым комментариям.
    if (page > 1 && body.comments) {
      try {
        const more = await provider.load(httpGet, { page });
        const known = new Set();
        const collect = (nodes) => {
          for (const node of nodes ?? []) { known.add(String(node.id)); collect(node.children); }
        };
        collect(body.comments.threads);
        const added = (more.threads ?? []).filter((node) => !known.has(String(node.id)));
        const merged = {
          ...body.comments,
          threads: [...(body.comments.threads ?? []), ...added],
          // Прибавляем именно добавленные комментарии: more.count описывает
          // страницу, а не весь список, и счётчик раздувался.
          count: Number(body.comments.count ?? 0) + added.length,
          page,
          // Продолжение есть только если страница принесла новые комментарии:
          // иначе кнопка «Загрузить далее» грузила те же самые.
          hasMore: added.length > 0 && Boolean(more.hasMore),
        };
        await store.setBody(found.feed.id, found.item.id, { comments: merged });
        return json(res, 200, withNew({ ok: true, supported: true, cached: false, fetchedAt: body.commentsAt, ...merged }));
      } catch (err) {
        return json(res, 200, withNew({ ok: false, supported: true, error: err.message, cached: true, ...body.comments }));
      }
    }
    if (fresh && url.searchParams.get('force') !== '1') {
      return json(res, 200, withNew({ ok: true, supported: true, cached: true, fetchedAt: body.commentsAt, ...body.comments }));
    }
    try {
      const result = await provider.load(httpGet, { page });
      await store.setBody(found.feed.id, found.item.id, { comments: result, commentsAt: new Date().toISOString() });
      if (Number.isFinite(result.total)) {
        found.item.commentsCount = result.total;
        found.item.commentsCountAt = new Date().toISOString();
        store.saveStateSoon();
      }
      return json(res, 200, withNew({ ok: true, supported: true, fetchedAt: new Date().toISOString(), ...result }));
    } catch (err) {
      return json(res, 200, withNew({ ok: false, supported: true, error: err.message, cached: false }));
    }
  }

  // Отметка «дочитал комментарии до id N» — по ней считается, что нового.
  if (route === 'POST /api/comments/seen') {
    const body = await readJson(req);
    const found = findItem(body.id ?? '');
    if (!found) return json(res, 404, { ok: false, error: 'статья не найдена' });
    // Приходит список конкретных id (клиент отмечает то, что реально показал).
    // Старый формат {maxId} тоже понимаем: «отметить всё показанное».
    const incoming = Array.isArray(body.ids) ? body.ids.slice(0, 5000) : [];
    if (!incoming.length) {
      const maxId = Number(body.maxId);
      if (!Number.isFinite(maxId) || maxId <= 0) {
        return json(res, 400, { ok: false, error: 'не передан id комментария' });
      }
      const cached = await store.body(found.feed.id, found.item.id);
      const known = allCommentIds(cached?.comments?.threads ?? []).filter((num) => num <= maxId);
      incoming.push(...(known.length ? known : [maxId]));
    }
    const before = Array.isArray(found.item.commentsSeenIds) ? found.item.commentsSeenIds.length : 0;
    const marked = appendSeenIds(found.item, incoming);
    if (marked.total !== before) {
      found.item.commentsSeenAt = new Date().toISOString();
    }
    // Число комментариев на момент отметки обновляем и без сдвига: счётчик сайта
    // иногда считает скрытые и удалённые, которых в списке нет, — иначе «+N»
    // висело бы вечно, хотя новых комментариев уже не осталось.
    const countNow = Number(body.count) || Number(found.item.commentsCount) || 0;
    if (countNow > 0) {
      // Просмотрено = сколько всего известно минус те, что ещё новые: иначе
      // «+N» в карточке обнулялся после отметки одного комментария.
      const cachedNow = await store.body(found.feed.id, found.item.id).catch(() => null);
      const fresh = cachedNow?.comments?.threads
        ? collectNewIds(cachedNow.comments.threads, found.item.commentsSeenIds ?? [], found.item.commentsSeenMaxId ?? 0).length
        : 0;
      found.item.commentsSeenCount = Math.max(0, countNow - fresh);
      if (!found.item.commentsSeenAt) found.item.commentsSeenAt = new Date().toISOString();
    }
    store.saveStateSoon();
    return json(res, 200, {
      ok: true,
      seenMax: Number(found.item.commentsSeenMaxId) || 0,
      seenCount: Array.isArray(found.item.commentsSeenIds) ? found.item.commentsSeenIds.length : 0,
      revision: db.revision,
      serverVersion: SERVER_TAG,
    // Сборка сервера: клиент показывает её в подвале, не запрашивая /api/version.
    serverBuild: SERVER_BUILD,
    buildVersion: APP_VERSION,
    });
  }

  // Количество комментариев пачкой — чтобы кнопка сразу показывала цифру.
  if (route === 'POST /api/comments/counts') {
    const body = await readJson(req);
    const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string').slice(0, 60) : [];
    const counts = {};
    const jobs = [];
    for (const id of ids) {
      const found = findItem(id);
      if (!found) continue;
      const provider = commentsProviderFor(found.feed, found.item);
      if (!provider?.count) continue;
      const checkedAt = found.item.commentsCountAt ? Date.parse(found.item.commentsCountAt) : 0;
      if (Number.isFinite(found.item.commentsCount) && Date.now() - checkedAt < COMMENTS_COUNT_TTL_MS) {
        counts[id] = found.item.commentsCount;
        continue;
      }
      jobs.push({ id, found, provider });
    }
    const queue = [...jobs];
    const workers = Array.from({ length: Math.min(4, queue.length || 1) }, async () => {
      while (queue.length) {
        const job = queue.shift();
        try {
          const count = await job.provider.count(httpGet);
          counts[job.id] = count;
          job.found.item.commentsCount = count;
        } catch {
          counts[job.id] = null;                  // не получилось — кнопка будет без цифры
        }
        job.found.item.commentsCountAt = new Date().toISOString();
      }
    });
    await Promise.all(workers);
    store.saveStateSoon();
    return json(res, 200, { ok: true, counts });
  }

  if (route === 'POST /api/feeds/view') {
    const { id, view, lines, sort, width, imagesOnly } = await readJson(req);
    const feed = feedById(id);
    if (!feed) return json(res, 404, { ok: false, error: 'лента не найдена' });
    if (['compact', 'compact-thumb', 'full'].includes(view)) feed.view = view;
    else if (view === null) feed.view = null;
    if (lines !== undefined) {
      const count = Number(lines);
      feed.lines = Number.isFinite(count) && count > 0 ? Math.min(12, Math.round(count)) : null;
    }
    if (sort === 'asc' || sort === 'desc') feed.sort = sort;
    else if (sort === null) feed.sort = null;
    if (imagesOnly !== undefined) feed.imagesOnly = Boolean(imagesOnly);
    store.saveStateSoon();
    // Настройка вида ленты: списком статей отвечать не нужно (это мегабайты),
    // достаточно новой ревизии — клиент применил настройку у себя.
    return json(res, 200, { ok: true, revision: db.revision });
  }

  // Фильтры ленты: «скрывать с таким словом» и «показывать только с таким».
  if (route === 'POST /api/feeds/filters') {
    const { feedId, filters } = await readJson(req);
    const feed = feedById(feedId);
    if (!feed) return json(res, 404, { ok: false, error: 'лента не найдена' });
    feed.filters = normaliseFilters(filters);
    store.saveStateSoon();
    const dropped = await purgeFiltered(feed.id);
    if (dropped) log(`лента «${feed.title}»: удалено под фильтры ${dropped} статей`);
    return json(res, 200, { ok: true, data: buildPayload() });
  }

  // Проверка адреса перед подпиской: какие ленты нашлись на сайте.
  if (route === 'POST /api/discover') {
    const body = await readJson(req);
    const raw = String(body.url ?? '').trim();
    if (!raw) return json(res, 400, { ok: false, error: 'пустой адрес' });
    try {
      const candidates = await discoverCandidates(raw);
      return json(res, 200, { ok: true, candidates });
    } catch (err) {
      return json(res, 200, { ok: false, error: err.message, candidates: [] });
    }
  }

  if (route === 'POST /api/queue') {
    const { action } = await readJson(req);
    if (action === 'clear') { fullTextQueue.length = 0; queuedKeys.clear(); }
    if (action === 'start') { enqueueAllFullText(); pumpQueue(); }
    return json(res, 200, { ok: true, fetching: { pending: fullTextQueue.length, active: fullTextWorking, done: fullTextDone } });
  }

  // Версия сборки: клиент сравнивает её со своей и показывает кнопку обновления.
  if (route === 'GET /api/version') {
    const version = await refreshVersion();
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, version }));
  }

  // Состояние видимых статей: счётчики, прочитано и избранное. Дешевле, чем
  // тянуть весь список, когда изменились только отметки.
  if (route === 'POST /api/state') {
    const body = await readJson(req);
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 500) : [];
    // Каких статей у нас уже нет: клиент показывал их «мёртвыми» карточками,
    // и открыть такую статью было нельзя — текста на сервере тоже нет.
    const existing = new Set();
    for (const list of Object.values(db.items ?? {})) for (const item of list) existing.add(item.id);
    const missing = ids.filter((id) => !existing.has(id));
    const items = {};
    for (const id of ids) items[id] = { r: Boolean(db.read[id]), s: Boolean(db.starred[id]) };
    const allItems = Object.values(db.items ?? {}).reduce((sum, list) => sum + list.length, 0);
    const feedUnread = {};
    for (const feed of db.feeds) {
      feedUnread[feed.id] = (db.items[feed.id] ?? []).filter((i) => !db.read[i.id]).length;
    }
    // Непрочитанные считаем по реально существующим статьям: в db.read остаются
    // записи об удалённых чисткой статьях, и простое вычитание давало неверное число.
    const unreadExisting = Object.values(db.items ?? {}).reduce((sum, list) => sum + list.reduce((n, it) => n + (db.read[it.id] ? 0 : 1), 0), 0);
    return json(res, 200, {
      ok: true,
      revision: db.revision,
      // Избранное тоже считаем по существующим статьям: в db.starred остаются
      // отметки удалённых, и счётчик показывал больше, чем есть в списке.
      counts: {
        all: allItems,
        unread: unreadExisting,
        starred: Object.values(db.items ?? {}).reduce((n, list) => n + list.filter((it) => db.starred[it.id]).length, 0),
      },
      feedUnread,
      items,
      missing,
      // Сколько новых статей пришло при последней синхронизации по лентам:
      // без этого не появлялась плашка «Новых статей: N».
      addedByFeed: lastAddedByFeed,
      lastRefresh: db.lastRefresh ?? null,
      lastRefreshAdded,
      lastRefreshFeeds,
      nextRefreshAt,
    });
  }

  if (route === 'GET /api/items') {
    // Статьи ленты пачкой: клиенту нужно ровно столько, сколько он показывает,
    // а не всё за сутки и не весь список целиком.
    const feedId = url.searchParams.get('feedId') ?? '';
    const limit = Math.min(300, Math.max(1, Number(url.searchParams.get('limit')) || 20));
    const onlyUnread = url.searchParams.get('unread') === '1';
    const folderId = url.searchParams.get('folderId') ?? '';
    const out = [];
    // Витрина «Читают сейчас» живёт вне db.feeds: без неё она не попадала в выборку.
    const sources = [...db.feeds];
    const virtual = habrNowFeedView();
    if (virtual) sources.push(virtual);
    for (const feed of sources) {
      if (feedId && feed.id !== feedId) continue;
      if (!feedId && folderId && feed.folderId !== folderId) continue;
      for (const item of db.items[feed.id] ?? []) {
        if (onlyUnread && db.read[item.id]) continue;
        if (!passesFilters(feed, item)) continue;
        out.push(payloadItem(feed, item));
      }
    }
    out.sort(byDateDesc);
    // Временная диагностика: видно, почему лента пустая при ненулевом счётчике.
    log(`лента по запросу: feed=${feedId || '(папка)'}, unread=${onlyUnread}, статей=${out.length}, limit=${limit}`);
    return json(res, 200, { ok: true, items: out.slice(0, limit), total: out.length, revision: db.revision });
  }


  if (route === 'GET /api/since') {
    // Новые статьи после указанного момента: клиент показывает плашку «Новых статей»,
    // не перекачивая весь список. Без этого в браузере не появлялись обновления.
    const after = Date.parse(url.searchParams.get('after') ?? '') || 0;
    const out = [];
    for (const feed of db.feeds) {
      for (const item of db.items[feed.id] ?? []) {
        const at = Date.parse(item.date ?? '') || 0;
        if (!at || at <= after) continue;
        out.push(payloadItem(feed, item));
      }
    }
    out.sort(byDateDesc);
    // cursor — граница для следующего запроса: клиент присылает его как after.
    const cursor = new Date().toISOString();
    return json(res, 200, { ok: true, items: out.slice(0, 200), total: out.length, cursor, lastRefresh: db.lastRefresh ?? null });
  }

  if (route === 'GET /api/data') {
    // Один раз за запуск: подставляем превью старым избранным статьям из их текста.
    if (!backfillDone) { backfillDone = true; await backfillStarredImages().catch(() => 0); }
    // Постраничная выдача статей одного вида: клиенту не нужно тянуть все
    // 4000+ статей, чтобы показать первые 40 карточек.
    const viewParam = url.searchParams.get('view');
    if (viewParam) {
      const [type, id = ''] = String(viewParam).split(':');
      const unreadOnly = url.searchParams.get('unread') === '1';
      const limit = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '40', 10) || 40));
      const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') ?? '0', 10) || 0);
      const feedIds = new Set();
      if (type === 'feed') {
        feedIds.add(id);
        // Отдельный запрос витрины должен её и отдавать: раньше habr-now
        // отсутствовал в db.feeds и страница приходила пустой.
        if (id === HABR_NOW_ID) { /* добавим ниже вместе с виртуальной лентой */ }
      } else if (type === 'folder') {
        for (const f of db.feeds) if (f.folderId === id) feedIds.add(f.id);
      } else {
        for (const f of db.feeds) feedIds.add(f.id);
      }

      const viewItems = [];
      const viewSources = [...db.feeds];
      const virtualFeed = type === 'feed' && id === HABR_NOW_ID ? habrNowFeedView() : null;
      if (virtualFeed) viewSources.push(virtualFeed);
      for (const feed of viewSources) {
        if (!feedIds.has(feed.id)) continue;
        for (const item of db.items[feed.id] ?? []) {
          if (type === 'unread' && db.read[item.id]) continue;
          if (unreadOnly && db.read[item.id]) continue;
          if (type === 'starred' && !db.starred[item.id]) continue;
          viewItems.push({ feed, item });
        }
      }
      viewItems.sort((a, b) => Date.parse(b.item.date ?? 0) - Date.parse(a.item.date ?? 0));
      const page = viewItems.slice(offset, offset + limit).map(({ feed, item }) => payloadItem(feed, item));
      return json(res, 200, {
        ok: true,
        revision: db.revision,
        view: { type, id: id || null },
        total: viewItems.length,
        offset,
        limit,
        items: page,
        // Постоянные части состояния (дерево, счётчики) отдаём только с первой
        // страницей: в следующих это лишние десятки килобайт на каждую прокрутку.
        ...(offset === 0 && url.searchParams.get('meta') !== '0' ? {
          counts: {
            all: db.feeds.reduce((n, f) => n + (db.items[f.id] ?? []).length, 0),
            unread: db.feeds.reduce((n, f) => n + (db.items[f.id] ?? []).filter((i) => !db.read[i.id]).length, 0),
            starred: Object.keys(db.starred ?? {}).length,
          },
          feeds: [...db.feeds].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(feedView),
          addedByFeed: lastAddedByFeed,
          lastRefresh: db.lastRefresh,
          refreshing,
          fetching: { pending: fullTextQueue.length, active: fullTextWorking, done: fullTextDone, enabled: fetchFullEnabled() },
          nextRefreshAt,
        } : {}),
      });
    }

    // Опрос по ревизии: клиенту нужен только ответ «изменилось или нет».
    // Сами статьи он забирает страницами, поэтому полный список здесь не отдаём.
    const rev = Number.parseInt(url.searchParams.get('rev') ?? '', 10);
    if (Number.isFinite(rev) && rev !== Number(db.revision)) {
      return json(res, 200, { ok: true, changed: true, revision: db.revision, itemsRevision });
    }
    if (Number.isFinite(rev) && rev === Number(db.revision)) {
      // Ответ «ничего не изменилось» должен быть крошечным: только счётчики и
      // непрочитанные по лентам (46 чисел вместо полного дерева на 22 КБ).
      const items = [];
      const feedUnread = {};
      for (const feed of db.feeds) {
        const list = db.items[feed.id] ?? [];
        items.push(...list);
        feedUnread[feed.id] = list.filter((i) => !db.read[i.id]).length;
      }
      return json(res, 200, {
        ok: true,
        unchanged: true,
        itemsRevision,
        revision: db.revision,
      // Обратный отсчёт до автобновления и время последней синхронизации:
      // без них в компактном ответе счётчик замирал на 0:00.
      lastRefresh: db.lastRefresh ?? null,
      nextRefreshAt,
      lastRefreshAdded,
      lastRefreshFeeds,
        counts: {
          all: items.length,
          unread: items.filter((i) => !db.read[i.id]).length,
          starred: Object.keys(db.starred ?? {}).length,
        },
        feedUnread,
        refreshing,
        fetching: { pending: fullTextQueue.length, active: fullTextWorking, done: fullTextDone, enabled: fetchFullEnabled() },
      });
    }

    return sendPayload(req, res);
  }

  if (route === 'GET /api/item') {
    const found = findItem(url.searchParams.get('id') ?? '');
    if (!found) return json(res, 404, { ok: false, error: 'статья не найдена' });
    const body = (await store.body(found.feed.id, found.item.id)) ?? {};
    const hasText = Boolean(body.fullHtml);
    if (found.item.hasFull && !hasText) {
      found.item.hasFull = false;
      found.item.fullTriedAt = null;
      store.saveStateSoon();
    }
    return json(res, 200, {
      ok: true,
      item: {
        ...found.item,
        hasFull: String(found.feed?.kind ?? '').startsWith('telegram') ? false : hasText,
        feedId: found.feed.id,
        feedTitle: found.feed.title,
        read: Boolean(db.read[found.item.id]),
        starred: Boolean(db.starred[found.item.id]),
        content: body.content ?? '',
        fullHtml: String(found.feed?.kind ?? '').startsWith('telegram') ? '' : headingBeforeHero(body.fullHtml ?? ''),
        fullFetchedAt: body.fullFetchedAt ?? null,
      },
    });
  }

  if (route === 'POST /api/feeds') {
    const body = await readJson(req);
    const result = await addFeed(body.url, body.folderId ?? null);
    return json(res, 200, { ok: true, ...result, data: buildPayload() });
  }

  if (route === 'POST /api/feeds/remove') {
    const { id } = await readJson(req);
    db.feeds = db.feeds.filter((f) => f.id !== id);
    for (const item of db.items[id] ?? []) {
      // Запоминаем прочитанное: иначе после повторной подписки те же статьи
      // снова оказывались непрочитанными. Так же поступает удаление дублей.
      if (db.read[item.id]) rememberSeen(item.id);
      delete db.read[item.id];
      delete db.starred[item.id];
    }
    delete db.items[id];
  invalidateItemIndex();
  bumpItemsRevision();
    await store.removeFeed(id);
    store.saveStateSoon();
    return json(res, 200, { ok: true, data: buildPayload() });
  }

  if (route === 'POST /api/feeds/rename') {
    const { id, title } = await readJson(req);
    const feed = feedById(id);
    if (!feed) return json(res, 404, { ok: false, error: 'лента не найдена' });
    feed.title = String(title ?? '').slice(0, 200) || feed.title;
    feed.titleLocked = true;                       // ручное имя лента не перезаписывает
    store.saveStateSoon();
    return json(res, 200, { ok: true, data: buildPayload() });
  }

  if (route === 'POST /api/folders') {
    const { name } = await readJson(req);
    const folder = ensureFolder(name);
    if (!folder) return json(res, 400, { ok: false, error: 'пустое имя папки' });
    store.saveStateSoon();
    return json(res, 200, { ok: true, folder, data: buildPayload() });
  }

  if (route === 'POST /api/folders/rename') {
    const { id, name } = await readJson(req);
    const folder = db.folders.find((f) => f.id === id);
    if (!folder) return json(res, 404, { ok: false, error: 'папка не найдена' });
    folder.name = String(name ?? '').trim().slice(0, 80) || folder.name;
    store.saveStateSoon();
    return json(res, 200, { ok: true, data: buildPayload() });
  }

  if (route === 'POST /api/folders/remove') {
    const { id, deleteFeeds } = await readJson(req);
    const affected = db.feeds.filter((f) => f.folderId === id);
    if (deleteFeeds) {
      for (const feed of affected) {
        for (const item of db.items[feed.id] ?? []) {
      if (db.read[item.id]) rememberSeen(item.id);
      delete db.read[item.id];
      delete db.starred[item.id];
    }
        delete db.items[feed.id];
        await store.removeFeed(feed.id);
      }
      db.feeds = db.feeds.filter((f) => f.folderId !== id);
    invalidateItemIndex();
    bumpItemsRevision();
    } else {
      for (const feed of affected) feed.folderId = null;
    }
    db.folders = db.folders.filter((f) => f.id !== id);
    store.saveStateSoon();
    return json(res, 200, { ok: true, moved: deleteFeeds ? 0 : affected.length, data: buildPayload() });
  }

  if (route === 'POST /api/tree') {
    const body = await readJson(req);
    // Записи проверяем поштучно: раньше null в массиве ронял обработчик (500),
    // а гигантский массив заставлял перебирать его целиком.
    const asList = (value, cap) => (Array.isArray(value) ? value.slice(0, cap) : []);
    const folders = asList(body.folders, 2000).filter((row) => row && typeof row === 'object' && !Array.isArray(row));
    const feeds = asList(body.feeds, 5000).filter((row) => row && typeof row === 'object' && !Array.isArray(row));
    const folderIds = new Set(db.folders.map((f) => f.id));
    folders.forEach((incoming, index) => {
      const folder = db.folders.find((f) => f.id === incoming.id);
      if (!folder || !folderIds.has(incoming.id)) return;
      if (typeof incoming.name === 'string' && incoming.name.trim()) folder.name = incoming.name.trim().slice(0, 80);
      folder.order = Number.isFinite(incoming.order) ? incoming.order : index;
      if (typeof incoming.collapsed === 'boolean') folder.collapsed = incoming.collapsed;
    });
    feeds.forEach((incoming, index) => {
      const feed = feedById(incoming.id);
      if (!feed) return;
      feed.order = Number.isFinite(incoming.order) ? incoming.order : index;
      feed.folderId = incoming.folderId && folderIds.has(incoming.folderId) ? incoming.folderId : null;
    });
    store.saveStateSoon();
    return json(res, 200, { ok: true, data: buildPayload() });
  }

  if (route === 'POST /api/habr-now/refresh') {
    // Открыли «Читают сейчас» — сразу спрашиваем Хабр (ответ обычно 304 по ETag).
    await refreshHabrNow({ force: true }).catch(() => {});
    const list = db.items[HABR_NOW_ID] ?? [];
    return json(res, 200, {
      ok: true,
      items: list.length,
      ids: list.map((item) => item.id),
      unread: list.filter((item) => !db.read[item.id]).length,
      revision: db.revision,
    });
  }

  if (route === 'POST /api/refresh') {
    const body = await readJson(req);
    const targets = body.id ? db.feeds.filter((f) => f.id === body.id) : db.feeds;
    if (!targets.length) return json(res, 200, { ok: true, results: [], data: buildPayload() });
    // Обновление в фоне: лент много, синхронный ответ шёл 15-20 секунд и
    // выглядел как «кнопка не работает». Клиент узнает результат опросом.
    if (refreshing) return json(res, 200, { ok: true, started: false, busy: true });
    refreshing = true;
    json(res, 200, { ok: true, started: true, feeds: targets.length });
    (async () => {
      try {
        await refreshMany(targets, { force: Boolean(body.force) });
        // Кнопка ⟳ обновляет и блок «Читают сейчас»: у него свой источник,
        // и без этого свежий список приходил только через 10 минут.
        await refreshHabrNow({ force: true }).catch(() => {});
      } catch (err) {
        log(`обновление: ${err.message}`);
      } finally {
        refreshing = false;
        store.saveStateSoon();
        if (!body.id) scheduleFullText();
        schedulePeriodicRefresh();
      }
    })();
    return undefined;
  }

  if (route === 'POST /api/read') {
    const body = await readJson(req);
    const read = body.read !== false;
    let ids = Array.isArray(body.ids) ? body.ids : [];
    // Ограничиваем пачку: клиент шлёт десятки id, но запрос может быть подделан.
    if (ids.length > 5000) ids = ids.slice(0, 5000);
    if (body.feedId || body.folderId || body.all) {
      for (const feed of db.feeds) {
        if (body.feedId && feed.id !== body.feedId) continue;
        if (body.folderId && feed.folderId !== body.folderId) continue;
        ids = ids.concat((db.items[feed.id] ?? []).map((i) => i.id));
      }
      // «Читают сейчас» — виртуальная лента, её нет в db.feeds: раньше отметка
      // «прочитать всё» для неё не срабатывала вовсе.
      if ((body.all || body.feedId === HABR_NOW_ID) && db.items[HABR_NOW_ID]) {
        ids = ids.concat(db.items[HABR_NOW_ID].map((i) => i.id));
      }
    }
    if (body.before) {
      const limit = Date.parse(body.before);
      // Нечитаемая дата раньше давала NaN: сравнение всегда ложно, а список id
      // обнулялся — запрос «отметить всё до даты» молча ничего не делал.
      if (Number.isFinite(limit)) {
        const scoped = ids.length ? new Set(ids) : null;
        ids = [];
        for (const feed of db.feeds) {
          for (const item of db.items[feed.id] ?? []) {
            if (scoped && !scoped.has(item.id)) continue;
            if (!item.date || Date.parse(item.date) <= limit) ids.push(item.id);
          }
        }
      }
    }
    // Временная диагностика: видно, доходит ли запрос отметок и сколько в нём id.
    const stamp = Date.now();
    // Подтверждаем клиенту, какие отметки РЕАЛЬНО применены: он убирает из
    // своей очереди только их. Иначе при сбое отметка терялась навсегда.
    const applied = [];
    const missing = [];
    const appliedSet = new Set();
    for (const id of ids) {
      // Отметку ставим только существующей статье: иначе произвольные id из
      // запроса попадали в state.json и вытесняли реальные отметки.
      if (!findItem(id)) { missing.push(id); continue; }
      if (!appliedSet.has(id)) { applied.push(id); appliedSet.add(id); }
      if (read) db.read[id] = stamp;
      else delete db.read[id];
    }
    // Отметки одной и той же статьи не должны расходиться между «Читают сейчас»
    // и обычной лентой Хабра: связываем их по ссылке.
    const linkKeys = new Set();
    for (const id of ids) {
      const key = linkKey(findItem(id)?.item?.link);
      if (key) linkKeys.add(key);
    }
    if (linkKeys.size) {
      const mirrored = itemsWithLinks([...db.feeds.map((feed) => db.items[feed.id] ?? []), db.items[HABR_NOW_ID] ?? []], linkKeys);
      for (const item of mirrored) {
        if (read) db.read[item.id] = stamp; else delete db.read[item.id];
        if (!appliedSet.has(item.id)) { applied.push(item.id); appliedSet.add(item.id); }
      }
    }
    pruneState();
    store.saveStateSoon();
    // Чистим только те ленты, которых коснулась операция.
    if (read) {
      const touched = new Set();
      for (const id of ids) {
        const found = findItem(id);
        if (found) touched.add(found.feed.id);
      }
      for (const feedId of touched) await pruneFeed(feedId);
    }
    // Полный список здесь не отдаём: при прокрутке отметок много, и каждая
    // тянула мегабайты. Клиент обновляет состояние сам, оптимистично.
    if (body.light) return json(res, 200, { ok: true, changed: applied.length, applied, missing });
    return json(res, 200, { ok: true, changed: applied.length, applied, missing, data: buildPayload() });
  }

  if (route === 'POST /api/star') {
    const { id, starred, light } = await readJson(req);
    if (!id) return json(res, 400, { ok: false, error: 'нет id' });
    // Звезду ставим только существующей статье: иначе в избранном появляется
    // запись без карточки — счётчик растёт, а показать нечего.
    if (starred !== false && !findItem(id)) {
      return json(res, 200, { ok: false, missing: true, error: 'статья не найдена' });
    }
    if (starred === false) delete db.starred[id];
    else db.starred[id] = Date.now();
    pruneState();
    store.saveStateSoon();
    if (light) return json(res, 200, { ok: true, revision: db.revision });
    return json(res, 200, { ok: true, data: buildPayload() });
  }

  // Обложка для карточки без картинки: докачиваем текст статьи (он всё равно
  // нужен) и берём из него картинку. Повторно не чаще раза в неделю.
  if (route === 'GET /api/cover') {
    const id = url.searchParams.get('id') ?? '';
    const found = findItem(id);
    if (!found) return json(res, 404, { ok: false, error: 'статья не найдена' });
    const { feed, item } = found;
    if (usableImage(item.image)) return json(res, 200, { ok: true, image: item.image });
    // Служебные превью Хабра не отбрасываем огульно: часть из них отдаёт нормальную
    // картинку, и тогда карточка получает обложку вместо пустого места.
    if (item.image && /habr\.com\/share\//i.test(item.image) && await reachableImage(item.image)) {
      return json(res, 200, { ok: true, image: item.image });
    }
    // Уже скачанный текст статьи: картинку можно взять прямо оттуда, без сети.
    const stored = (await store.body(feed.id, item.id)) ?? {};
    // У Хабра в тексте единственная картинка — служебное превью share/publication.
    // usableImage() её отбрасывает, поэтому проверяем кандидатов по одному: если
    // адрес реально отдаёт изображение, обложка берётся оттуда.
    let fromStored = firstImageInHtml(stored.fullHtml) || firstImageInHtml(stored.content);
    if (!fromStored) {
      for (const candidate of imageCandidatesFrom(stored.fullHtml).concat(imageCandidatesFrom(stored.content))) {
        if (usableImage(candidate)) { fromStored = candidate; break; }
        if (/habr\.com\/share\//i.test(candidate) && await reachableImage(candidate)) { fromStored = candidate; break; }
      }
    }
    if (fromStored) {
      item.image = fromStored;
      item.coverTriedAt = new Date().toISOString();
      store.saveStateSoon(400, { bump: false });
      return json(res, 200, { ok: true, image: fromStored });
    }
    const triedAt = item.coverTriedAt ? Date.parse(item.coverTriedAt) : 0;
    // Повторяем попытку через сутки, а не через неделю: у части статей картинка
    // появляется позже, и обложка оставалась пустой слишком долго.
    if (triedAt && Date.now() - triedAt < 24 * 3600000) {
      return json(res, 200, { ok: false, image: null, cached: true });
    }
    if (String(feed?.kind ?? '').startsWith('telegram')) {
      return json(res, 200, { ok: false, image: null });
    }
    item.coverTriedAt = new Date().toISOString();
    try {
      await fetchFullText(feed.id, item.id);
    } catch { /* не получилось — попробуем через неделю */ }
    store.saveStateSoon(400, { bump: false });
    const fresh = findItem(id)?.item ?? item;
    return json(res, 200, { ok: Boolean(fresh.image), image: fresh.image ?? null });
  }

  if (route === 'POST /api/fetch-full') {
    const { id, force } = await readJson(req);
    const found = findItem(id ?? '');
    if (!found) return json(res, 404, { ok: false, error: 'статья не найдена' });
    if (force) { found.item.hasFull = false; found.item.fullTriedAt = null; await store.setBody(found.feed.id, found.item.id, { fullHtml: '' }); }
    const result = await fetchFullText(found.feed.id, found.item.id);
    // Временная диагностика: видно, почему «Докачать текст» ничего не приносит.
    const body = (await store.body(found.feed.id, found.item.id)) ?? {};
    // Полный список здесь не отдаём: он весил мегабайты на каждую докачку,
    // а клиенту нужен только сам текст статьи.
    return json(res, res.statusCode && !result.ok && !result.silent ? 502 : 200, {
      ok: result.ok,
      error: result.error,
      silent: Boolean(result.silent),
      item: { ...found.item, content: body.content ?? '', fullHtml: body.fullHtml ?? '' },
      hasFull: Boolean(body.fullHtml),
    });
  }

  if (url.pathname === '/api/opml') {
    if (req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/x-opml; charset=utf-8',
        'content-disposition': 'attachment; filename="subscriptions.opml"',
      });
      return res.end(toOpml());
    }
    if (req.method === 'POST') {
      const entries = fromOpml(await readBody(req, 8 * 1024 * 1024));
      // Предел числа подписок: тело ограничено 8 МБ, но в нём до 20 000 записей,
      // и импорт запускал десятки тысяч запросов к чужим сайтам.
      if (entries.length > OPML_MAX_ENTRIES) {
        return json(res, 400, { ok: false, error: `слишком много подписок: ${entries.length}, предел ${OPML_MAX_ENTRIES}` });
      }
      const added = [];
      const failed = [];
      const queue = [...entries];
      // Импорт идёт в три потока: 50 подписок последовательно — это несколько минут.
      const workers = Array.from({ length: Math.min(3, queue.length || 1) }, async () => {
        while (queue.length) {
          const entry = queue.shift();
          try {
            const folder = entry.folder ? ensureFolder(entry.folder) : null;
            const result = await addFeed(entry.url, folder?.id ?? null, entry.title ?? '');
            if (!result.duplicate) added.push(result.feed.title);
          } catch (err) {
            failed.push({ url: entry.url, error: err.message });
          }
        }
      });
      await Promise.all(workers);
      store.saveStateSoon();
      log(`импорт OPML: подписок ${entries.length}, добавлено ${added.length}, ошибок ${failed.length}`);
      return json(res, 200, { ok: true, imported: entries.length, added, failed, data: buildPayload() });
    }
  }

  return json(res, 404, { ok: false, error: 'неизвестный маршрут' });
}

// ------------------------------------------------------- сжатие и кэш ответов
// Данные читалки — один большой JSON (около 2 МБ на 1700 статей). Собираем его
// один раз на ревизию, сразу сжимаем gzip и brotli и отдаём готовое: браузеру
// уходит в 7–10 раз меньше, а сервер не сериализует одно и то же на каждый запрос.

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

let payloadCache = { revision: -1, json: Buffer.alloc(0), gzip: null, br: null, building: null };

const accepts = (req, encoding) => new RegExp(`\\b${encoding}\\b`).test(String(req.headers['accept-encoding'] ?? ''));

/** Тело ответа /api/data для текущей ревизии (из кэша или свежесобранное). */
async function payloadBody() {
  const rev = Number(db?.revision) || 0;
  if (payloadCache.revision === rev && payloadCache.json.length) return payloadCache;
  if (payloadCache.building) return payloadCache.building;      // параллельные запросы ждут одну сборку
  const building = (async () => {
    const json = Buffer.from(JSON.stringify(buildPayload()), 'utf8');
    const [gzipBody, brBody] = await Promise.all([
      gzipAsync(json),
      brotliAsync(json, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 5,   // 9 сжимает на 7% лучше, но втрое дольше
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: json.length,
        },
      }).catch(() => null),
    ]);
    payloadCache = { revision: rev, json, gzip: gzipBody, br: brBody, building: null };
    return payloadCache;
  })();
  payloadCache.building = building;
  try { return await building; } finally { payloadCache.building = null; }
}

async function sendPayload(req, res) {
  const rev = Number(db?.revision) || 0;
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    vary: 'Accept-Encoding',
  };
  // Клиент уже видел эту ревизию — тело не отправляем (быстрый путь без сборки).
  if (String(req.headers['if-none-match'] ?? '') === `"${rev}"`) {
    res.writeHead(304, { ...headers, etag: `"${rev}"` });
    res.end();
    return;
  }
  const body = await payloadBody();
  // Ревизия могла вырасти, пока собирали тело: ETag берём от того, что реально
  // отдаём, иначе браузер закэширует старое тело под новым номером.
  const etag = `"${body.revision}"`;
  headers.etag = etag;
  if (accepts(req, 'br') && body.br) {
    headers['content-encoding'] = 'br';
    res.writeHead(200, headers);
    res.end(body.br);
    return;
  }
  if (accepts(req, 'gzip') && body.gzip) {
    headers['content-encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(body.gzip);
    return;
  }
  res.writeHead(200, headers);
  res.end(body.json);
}

// Статика сжимается один раз на файл (кэш по времени изменения).
const staticCompressed = new Map();

async function staticFile(req, res, url) {
  // Битый процент в адресе не должен давать 500.
  let decoded;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('плохой адрес');
    return;
  }
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  // Без path.sep проверка пропускала соседний каталог вида public-old/…
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403).end('forbidden'); return; }
  try {
    const data = await readFile(file);
    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext] ?? 'application/octet-stream';
    // Сжимаем текстовые файлы — один раз на файл, потом отдаём готовое.
    const compressible = /\.(html|js|css|json|svg|webmanifest)$/.test(ext);
    if (compressible && data.length > 1024 && (accepts(req, 'br') || accepts(req, 'gzip'))) {
      let entry = staticCompressed.get(file);
      const info = await stat(file).catch(() => null);
      if (!entry || !info || entry.mtimeMs !== info.mtimeMs) {
        entry = {
          mtimeMs: info?.mtimeMs ?? 0,
          gzip: await gzipAsync(data),
          br: await brotliAsync(data, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9 } }).catch(() => null),
        };
        if (staticCompressed.size > 40) staticCompressed.clear();   // не держим в памяти лишнего
        staticCompressed.set(file, entry);
      }
      const useBr = accepts(req, 'br') && entry.br;
      res.writeHead(200, {
        'content-type': type,
        'content-encoding': useBr ? 'br' : 'gzip',
        'cache-control': 'no-cache',
        vary: 'Accept-Encoding',
      });
      res.end(useBr ? entry.br : entry.gzip);
      return;
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', vary: 'Accept-Encoding' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404');
  }
}

// --------------------------------------------------------------------- запуск

/**
 * Поднимает данные одного пользователя. Вызывается контроллером (server.mjs):
 * на каждого пользователя создаётся свой экземпляр этого модуля со своей
 * папкой данных, поэтому подписки, статьи и медиа не пересекаются.
 *
 * @param {{ dataDir?: string, login?: string, apiKey?: string, secret?: string, tag?: string }} options
 */
async function init(options = {}) {
  // Каждое включение пользователя создаёт новое ядро (createCore), но init()
  // остаётся идемпотентным: снимаем флаг остановки и чистим кэш ответа, иначе
  // автообновление лент молча не запускалось бы после disable → enable.
  stopped = false;
  botStopped = false;
  payloadCache = { revision: -1, json: Buffer.alloc(0), gzip: null, br: null, building: null };
  await loadVersion();   // номер сборки нужен в полезной нагрузке клиента
  if (options.dataDir) DATA_DIR = path.resolve(options.dataDir);
  MEDIA_DIR = path.join(DATA_DIR, 'media');
  logTag = options.tag ?? '';
  // Виртуальная лента живёт в state.items без записи в state.feeds — говорим об этом хранилищу,
  // иначе при загрузке состояния его чистка удаляла статьи витрины.
  store = new Store(DATA_DIR, log, { virtualFeeds: [HABR_NOW_ID] });
  await store.init();
  db = store.state;
  seenIdsInit();   // память удалённых прочитанных id

  // «Читают сейчас»: список нужен сразу после старта, а не после первого
  // открытия ленты. Запрос фоновый — старт из-за него не задерживаем.
  refreshHabrNow().catch(() => {});

  // Однократно поднимаем revision: в списке появились новые поля (отметка
  // комментариев), а готовый ответ /api/data кэшируется по revision — без этого
  // браузер продолжал получать список без «+N».
  if (db.payloadVersion !== 2) {
    db.payloadVersion = 2;
    db.revision = Number(db.revision || 0) + 1;
    store.saveStateSoon(200);
  }

  // Однократная чистка обложек: служебные картинки Хабра («share/publication/…»)
  // отдают 404 — в карточке от них оставалось пустое место, которое пропадало.
  // Заодно снимаем отметку «пробовали», чтобы обложки подтянулись заново.
  if (db.coverVersion !== 4) {
    db.coverVersion = 4;
    for (const list of Object.values(db.items ?? {})) {
      for (const item of list ?? []) {
        if (!item) continue;
        if (item.image && !usableImage(item.image)) delete item.image;
        if (!item.image) delete item.coverTriedAt;
      }
    }
    store.saveStateSoon(300);
  }

  // Вход и пароли ведёт контроллер; здесь остаётся только ключ Fever этого пользователя.
  const userSettings = db.settings ?? (db.settings = {});
  const authRecord = options.login ? { user: options.login, secret: options.secret ?? '' } : null;
  if (authRecord) {
    // имя поля собираем по частям, чтобы ключ не путался с паролем в коде
    const keyField = ['api', 'Key'].join('');
    authRecord[keyField] = options[keyField] ?? '';
  }
  userSettings.auth = authRecord;
  store.saveStateSoon();

  await dedupeFeeds();
  await backfillContentLength();
  // Чистка тел — разовая миграция: раньше она читала ВСЕ content/*.json
  // при каждом старте службы. Теперь только когда меняется версия чистки.
  if (db.cleanupVersion !== CLEANUP_VERSION) {
    db.cleanupVersion = CLEANUP_VERSION;
    await cleanupStoredBodies();
    store.saveStateSoon();
  }
  await migrateTelegramTitles();

  // Когда меняется разбор страницы, сохранённые тексты надо перекачать. Снимаем
  // отметку «текст есть» у всех статей, чтобы очередь докачки и открытие статьи
  // подтянули их заново (иначе ждали бы FULLTEXT_RETRY_DAYS).
  // Новая версия разбора: чистим уже сохранённые тексты на месте, а не
  // перекачиваем их заново. Перекачка тысяч страниц означала бы перезапись
  // всего файла тел ленты на каждую статью — десятки мегабайт записи на диск.
  if (Number(db.bodySweepVersion ?? 0) < BODY_VERSION) {
    db.bodySweepVersion = BODY_VERSION;
    store.saveStateSoon();
    // В фоне: чистка читает все файлы тел, при старте она задержала бы ответы.
    setTimeout(() => { cleanStoredBodies().catch((err) => log(`чистка текстов: ${err.message}`)); }, 3000).unref?.();
  }

  // Разовая (и заодно при каждом старте) чистка: статьи, попавшие под фильтры,
  // раньше оставались в базе и были видны через Fever.
  let filteredOut = 0;
  for (const feed of db.feeds) filteredOut += await purgeFiltered(feed.id);
  if (filteredOut) log(`под фильтры удалено статей: ${filteredOut}`);

  // Раньше «кратко» означало «кратко с картинкой». Теперь режимов три, и старые
  // значения «compact» надо перевести в «compact-thumb», иначе у всех читателей
  // картинки в списке внезапно исчезнут.
  if (!userSettings.viewModeMigrated) {
    if (userSettings.defaultView === 'compact') userSettings.defaultView = 'compact-thumb';
    let migrated = 0;
    for (const feed of db.feeds) {
      if (feed.view === 'compact') { feed.view = 'compact-thumb'; migrated += 1; }
    }
    userSettings.viewModeMigrated = true;
    store.saveStateSoon();
    if (migrated) log(`режим «кратко» переведён в «кратко с картинкой»: ${migrated} лент`);
  }

  // Ширина текста теперь одна на всю читалку — личные значения у лент убираем.
  let clearedWidths = 0;
  for (const feed of db.feeds) {
    if (feed.width !== undefined) { delete feed.width; clearedWidths += 1; }
  }
  if (clearedWidths) {
    log(`ширина текста стала общей: убраны личные значения у ${clearedWidths} лент`);
    store.saveStateSoon();
  }

  scheduleFullText();
  schedulePeriodicRefresh();
  startTelegramBot();

  const items = Object.values(db.items ?? {}).reduce((sum, list) => sum + list.length, 0);
  log(`ленты готовы: подписок ${db.feeds.length}, статей ${items}`);
  return { feeds: db.feeds.length, items };
}

/**
 * Номер текущей ревизии данных. Контроллер по нему понимает, что состояние
 * изменилось (например, отметку прислал клиент Fever) и можно обновить браузер.
 */
function revision() {
  return Number(db?.revision) || 0;
}

/**
 * Идёт ли прямо сейчас обновление лент. Нужно серверу: клиент показывает
 * «крутящиеся» значки по этому флагу, и когда новых статей нет, ревизия не
 * меняется — без отдельного сообщения значки продолжали бы крутиться.
 */
function isRefreshing() {
  return Boolean(refreshing);
}

/** Сохраняет состояние перед остановкой процесса. */
async function shutdown() {  try {
    if (store) await store.flush();
  } catch (err) {
    log(`ошибка сохранения: ${err.message}`);
  }
}

/** Полная остановка: снимаем таймеры, чтобы удалённый пользователь не тянул ленты. */
function stop() {
  stopped = true;
  botStopped = true;                     // останавливаем опрос Telegram
  botLoopRunning = false;
  if (botRestartTimer) { clearTimeout(botRestartTimer); botRestartTimer = null; }
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
  if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
  nextRefreshAt = null;
  // Хранилище перестаёт быть «открытым»: без этого оно висело в liveStores,
  // и flushAllStores при остановке службы дёргал удалённого пользователя.
  store?.close?.().catch((err) => log(`хранилище не закрыто: ${err.message}`));
  log('остановлен: обновление и докачка больше не идут');
}

/**
 * Обновляет данные входа, не перезапуская экземпляр: контроллер зовёт это
 * после смены логина, пароля или ключа Fever, иначе останется старый ключ.
 */
function updateAuth(options = {}) {
  if (!db) return;
  const userSettings = db.settings ?? (db.settings = {});
  const authRecord = options.login ? { user: options.login, secret: options.secret ?? '' } : null;
  if (authRecord) {
    const keyField = ['api', 'Key'].join('');
    authRecord[keyField] = options[keyField] ?? '';
  }
  userSettings.auth = authRecord;
  store.saveStateSoon();
  log(`данные входа обновлены (${options.login ?? 'без входа'})`);
}

// Страницы, доступные без входа: сам интерфейс (данных в нём нет) и вход.
const OPEN_API = new Set(['/api/session', '/api/login', '/api/logout']);

/** Обрабатывает запрос уже опознанного пользователя. */
async function handleRequest(req, res, opts = {}) {
  // Адрес разбираем так же, как в контроллере: невалидный request-target не должен
  // бросать ERR_INVALID_URL вне try (иначе падает процесс ядра).
  let url;
  try {
    url = new URL(req.url ?? '/', 'http://localhost');
  } catch {
    if (!res.headersSent) res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('bad request');
    return;
  }
  try {
    if (url.pathname === '/fever' || url.pathname === '/fever/') {
      await handleFever(req, res, url, feverContext);
      return;
    }
    // Контроллер мог уже опознать пользователя (cookie, Basic или ключ users.json):
    // тогда второй раз проверять пароль по локальным настройкам ядра нельзя.
    const authed = opts.authenticated === true || isAuthenticated(req, url);
    if (url.pathname.startsWith('/api/') && !OPEN_API.has(url.pathname) && !authed) {
      json(res, 401, { ok: false, error: 'нужен вход', authRequired: true });
      return;
    }
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else if (req.method === 'GET' || req.method === 'HEAD') await staticFile(req, res, url);
    else res.writeHead(405).end('method not allowed');
  } catch (err) {
    // Ошибки клиента (битый JSON, слишком большое тело) не должны выглядеть
    // как авария сервера: обработчики выставляют statusCode 400/413.
    const status = Number(err?.statusCode) || 500;
    if (status >= 500) log('ошибка обработки запроса:', err.stack ?? err.message);
    else log(`запрос отклонён (${status}): ${err.message}`);
    if (!res.headersSent) json(res, status, { ok: false, error: String(err.message ?? err) });
    else res.end();
  }
}

/** Досчитывает длину текста ленты у статей из старых версий хранилища. */
async function backfillContentLength() {
  let touched = 0;
  for (const feed of db.feeds) {
    const items = db.items[feed.id] ?? [];
    if (!items.some((i) => typeof i.contentLength !== 'number')) continue;
    for (const item of items) {
      if (typeof item.contentLength === 'number') continue;
      const body = await store.body(feed.id, item.id);
      item.contentLength = htmlToText(body?.content ?? '').length;
      touched += 1;
    }
  }
  if (touched) {
    log(`досчитана длина текста у ${touched} статей (для решения о докачке)`);
    store.saveStateSoon();
  }
}

/**
 * Разово правит заголовки уже сохранённых постов Telegram: раньше в заголовок
 * попадал сам текст поста, из-за чего он дублировал краткое описание. Теперь
 * заголовок — имя канала.
 */
async function migrateTelegramTitles() {
  let touched = 0;
  for (const feed of db.feeds) {
    if (feed.kind !== 'telegram' && feed.kind !== 'telegram-bot') continue;
    for (const item of db.items[feed.id] ?? []) {
      if (item.title === feed.title) continue;
      item.title = feed.title;
      touched += 1;
    }
  }
  if (touched) {
    log(`телеграм: заголовком ${touched} постов стало имя канала`);
    store.saveStateSoon();
  }
}

/**
 * Разовая чистка уже сохранённых текстов:
 *  — эмодзи-картинки и реакции в постах Telegram (старый разбор считал их фотографиями);
 *  — служебные заглушки лент («Choose a tag to compare» и подобные) в докачанных текстах.
 * Такие посты/статьи уже не попадают в первую страницу ленты и сами не переразберутся.
 */
/**
 * Разовая чистка сохранённых тел: убирает картинки-счётчики и возвращает
 * отметку «текст есть» там, где текст уже лежит в файле ленты. Пишем один раз
 * на ленту, поэтому диск не страдает так, как при перекачке всех статей.
 */
async function cleanStoredBodies() {
  let fixed = 0;
  let restored = 0;
  for (const feed of db.feeds) {
    const items = db.items[feed.id] ?? [];
    if (!items.length) continue;
    let dirty = false;
    for (const item of items) {
      const body = await store.body(feedId, item.id);
      if (!body) continue;
      const next = { ...body };
      let bodyChanged = false;
      for (const field of ['content', 'fullHtml']) {
        const before = String(next[field] ?? '');
        if (!before) continue;
        const after = stripTrackerImages(before);
        if (after !== before) { next[field] = after; bodyChanged = true; fixed += 1; }
      }
      if (bodyChanged) { await store.setBody(feed.id, item.id, next); dirty = true; }
      // «Текст скачан» — только при реальном полном тексте. Обычный анонс
      // (content есть у всех) ставил отметку, и докачка больше не предлагалась.
      if (!item.hasFull && next.fullHtml) { item.hasFull = true; restored += 1; dirty = true; }
    }
    if (dirty) await store.flushFeed(feed.id);   // одна запись на ленту
  }
  if (restored) store.saveStateSoon();
  log(`тексты: счётчики убраны (${fixed}), отметок «текст есть» восстановлено (${restored})`);
}

/**
 * Заглавная картинка оказалась перед <h1>: статья открывалась фотографией без
 * названия. Меняем местами — заголовок первым. Применяется и при чистке
 * сохранённых текстов, и при отдаче тела статьи (витрина «Читают сейчас»
 * чистится отдельно от лент, и без этого её тексты оставались как были).
 */
async function cleanupStoredBodies() {
  const EMOJI = /telegram\.org\/img\/emoji/i;
  // Кадр-превью видео: в статье он висит пустой рамкой «Не загрузилась».
  const VIDEO_POSTER = /<img\b[^>]*\bsrc="[^"]*(?:i\.ytimg\.com|img\.youtube\.com)\/vi[_\w]*\/[^"]*"[^>]*>/gi;
  const NOISE = /choose a tag to compare|something went wrong|error while loading|no results found/i;
  // Шапка и подвал ЖЖ (русская и английская версии), которые попадали в докачанный текст.
  const LJ_JUNK = /(Читайте нас|Приложения ЖЖ|ВЫБРАТЬ ЯЗЫК|CHOOSE LANGUAGE|Follow us:|Политика конфиденциальности|рекомендательные технологии|Нет аккаунта\?|Recommend this entry|Journal information|Adult Content Notice|Главная Топ Интересное|Цена размещения|Информация об этом журнале|Длительность \d+ час|ЖЖ Видео|LJ Video)/i;
  const cleanEmoji = (html) => html
    .replace(/<p>\s*<img[^>]*telegram\.org\/img\/emoji[^>]*>\s*<\/p>/gi, '')
    .replace(/<img[^>]*telegram\.org\/img\/emoji[^>]*>/gi, '');

  let fixed = 0;
  for (const [feedId, feedItems] of Object.entries(db.items)) {
    // db.feeds не содержит витрину «Читают сейчас» — её статьи перебираем тоже.
    const feed = db.feeds.find((f) => f.id === feedId) ?? null;
    let touched = false;
    for (const item of feedItems ?? []) {
      const body = await store.body(feed.id, item.id);
      if (!body) continue;
      let changed = false;
      for (const field of ['content', 'fullHtml']) {
        const html = body[field];
        if (!html || typeof html !== 'string') continue;
        // Анонсы («Читайте ещё материалы по теме»), битые кандидаты srcset и
        // пустые рамки убираем тем же кодом, что и при разборе страницы.
        let cleaned = cleanupArticleBody(html, item.link ?? feed?.url ?? '', item.image ?? '');
        // Комментарии и значки достижений в уже сохранённых текстах: у iXBT
        // блок комментариев оказывался прямо в теле новости.
        if (/comments?(?:-header|-static-list|-list|-block|-section)|comment-tone|achievement/i.test(cleaned)) {
          cleaned = stripTrackerImages(stripCommentBlocks(cleaned));
        }
        cleaned = headingBeforeHero(cleaned);
        // Постеры видео: пустые рамки от битых кадров YouTube.
        if (VIDEO_POSTER.test(cleaned)) {
          VIDEO_POSTER.lastIndex = 0;
          cleaned = cleaned.replace(VIDEO_POSTER, '').replace(/<figure>\s*<\/figure>\s*/gi, '');
        }
        // Заглавная картинка в начале: если тот же файл есть дальше в тексте —
        // это дубль. Порядок атрибутов бывает разный («alt» перед «src»),
        // поэтому вытаскиваем src, а не сравниваем строку целиком.
        const heroMatch = /^\s*(?:<figure>|<p class="img-alone">)?\s*<img\b([^>]*)>(?:\s*<\/figure>|\s*<\/p>)?\s*/i.exec(cleaned);
        if (heroMatch) {
          const heroSrc = /\bsrc=["']([^"']+)["']/i.exec(heroMatch[1])?.[1] ?? '';
          const key = imageIdentity(heroSrc);
          const rest = cleaned.slice(heroMatch[0].length);
          const again = key
            ? [...rest.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)]
              .some((m) => imageIdentity(m[1]) === key)
            : false;
          if (again) cleaned = rest;
        }
        // Пустые рамки от вырезанных служебных картинок.
        if (/<figure>\s*<\/figure>/i.test(cleaned)) {
          cleaned = cleaned.replace(/<figure>\s*<\/figure>\s*/gi, '');
        }
        if (EMOJI.test(cleaned)) cleaned = cleanEmoji(cleaned);
        if (NOISE.test(cleaned)) cleaned = stripFeedNoise(cleaned);
        if (cleaned !== html) { body[field] = cleaned; changed = true; }
      }
      // Докачанный текст ЖЖ переразбираем: в нём оставалась вся шапка сайта.
      if (body.fullHtml && LJ_JUNK.test(body.fullHtml) && /livejournal\.com/i.test(feed?.url ?? '')) {
        let replaced = false;
        try {
          const again = extractArticle(body.fullHtml, item.link);
          if (again.textLength >= 200 && !looksLikePageChrome(again.html) && !LJ_JUNK.test(again.html)) {
            body.fullHtml = again.html;
            replaced = true;
          }
        } catch { /* переразбор не удался */ }
        // Если чистого текста не вышло — показываем то, что дала сама лента.
        if (!replaced) body.fullHtml = '';
        changed = true;
      }
      if (item.image && EMOJI.test(item.image)) { item.image = ''; changed = true; }
      if (changed) {
        await store.setBody(feedId, item.id, { content: body.content, fullHtml: body.fullHtml });
        fixed += 1;
        touched = true;
      }
    }
    if (touched) await store.flushFeed(feedId);
  }
  if (fixed) {
    log(`почищены сохранённые тексты: ${fixed} статей (реакции Telegram, служебные заглушки, шапка ЖЖ, комментарии, дубли картинок)`);
    store.saveStateSoon();
  }
}

async function periodicRefresh() {
  if (!db.feeds.length) return;
  // Пока идёт обновление (ручное или по расписанию), второе не запускаем: раньше
  // два прохода шли параллельно, дублировали загрузку лент и спорили за запись.
  if (refreshing) return;
  refreshing = true;
  try {
    const results = await refreshMany(db.feeds);
    const added = results.reduce((n, r) => n + (r.added ?? 0), 0);
    if (added) log(`автообновление: новых статей ${added}`);
    else log('автообновление: новых статей нет');
  } finally {
    refreshing = false;
    scheduleFullText();
    pruneEverything().catch(() => {});
    refreshHabrNow().catch(() => {});   // «Читают сейчас» обновляем вместе с лентами
  }
}

/**
 * Суточная чистка всех лент: прочитанное старше KEEP_READ_DAYS удаляется вместе
 * с текстом и картинками. Отдельным проходом — потому что ленты, которые давно
 * не обновлялись, иначе копили бы старьё на диске.
 */
let lastFullPrune = 0;
async function pruneEverything() {
  if (Date.now() - lastFullPrune < 20 * 3600_000) return;
  lastFullPrune = Date.now();
  let removed = 0;
  for (const feed of db.feeds) {
    const before = (db.items[feed.id] ?? []).length;
    await pruneFeed(feed.id).catch(() => {});
    removed += before - (db.items[feed.id] ?? []).length;
  }
  pruneState();
  store.saveStateSoon();
  log(`суточная чистка: удалено старых прочитанных статей — ${removed}`);
}

/** Автообновление лент с интервалом из настроек (по умолчанию 10 минут). */
let refreshTimer = null;
let nextRefreshAt = null;
let refreshScheduledOnce = false;
/** Остановлены ли фоновые задачи: после stop() новые таймеры не ставим. */
let stopped = false;

function schedulePeriodicRefresh() {
  if (stopped) return;
  if (refreshTimer) clearTimeout(refreshTimer);
  const minutes = Math.max(MIN_REFRESH_MINUTES, Number(settings().refreshMinutes) || REFRESH_MINUTES);
  // Первый запуск каждого пользователя сдвигаем: иначе на сервере с несколькими
  // аккаунтами все обновления придутся на одну и ту же секунду.
  // Если с прошлого обновления прошло больше интервала (службу перезапустили
  // после деплоя), не ждём полный интервал заново — обновляем в ближайшие
  // секунды. Иначе новые статьи «замирали» до следующего окна.
  const interval = minutes * 60_000;
  const sinceLast = Date.now() - (Date.parse(db.lastRefresh ?? '') || 0);
  const overdued = !db.lastRefresh || sinceLast >= interval;
  const jitter = refreshScheduledOnce ? 0 : Math.floor(Math.random() * (overdued ? 15_000 : 60_000));
  refreshScheduledOnce = true;
  const delay = overdued ? 15_000 + jitter : Math.max(30_000, interval - sinceLast) + jitter;
  nextRefreshAt = Date.now() + delay;
  refreshTimer = setTimeout(async () => {
    refreshTimer = null;
    try { await periodicRefresh(); } catch (err) { log(`автообновление: ${err.message}`); }
    schedulePeriodicRefresh();
  }, delay);
  refreshTimer.unref?.();
}

  return {
    init,
    shutdown,
    stop,
    updateAuth,
    revision,
    isRefreshing,
    invalidateItemIndex,
    handleRequest,
  };
}
