// Свой HTTP-клиент с привязкой к проверенному IP.
//
// Зачем: fetch (undici) резолвит имя заново уже после проверки, поэтому домен
// с TTL=0 мог отдать публичный адрес на проверке и 127.0.0.1 на соединении
// (DNS rebinding). Здесь имя резолвится РОВНО ОДИН РАЗ — в опции lookup самого
// соединения: проверяем все адреса и передаём в сокет уже выбранный IP.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';

/**
 * Ошибка «адрес не разрешён» (SSRF). Свой класс не заводим: у net-guard он уже
 * есть, и вызывающий код проверяет именно его. Помечаем ошибку кодом.
 */
export const ssrfError = (message) => Object.assign(new Error(message), { code: 'SSRF' });

const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * lookup для сокета: резолвит имя один раз, проверяет ВСЕ адреса и отдаёт тот,
 * с которым будет установлено соединение.
 * @param {(address: string) => boolean} isBlocked
 */
export function pinnedLookup(isBlocked) {
  return (hostname, options, callback) => {
    const done = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'object' && options ? options : {};
    dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) return done(err);
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length) return done(ssrfError('имя не разрешается'));
      for (const entry of list) {
        if (isBlocked(entry.address)) return done(ssrfError('адрес в приватной сети'));
      }
      // options.all просит весь список — отдаём его, иначе один адрес.
      if (opts.all) return done(null, list);
      return done(null, list[0].address, list[0].family);
    });
  };
}

/**
 * Соединяет ответ с распаковщиком, не позволяя обрезанному телу уронить процесс.
 *
 * Без обработчика 'error' поток zlib бросает исключение прямо в event loop:
 * 08.12.2026 сайт отдал недописанный gzip, служба упала с «Unhandled 'error'
 * event … Z_BUF_ERROR: unexpected end of file» и после пяти перезапусков
 * осталась лежать (сработал StartLimitBurst).
 */
function pipeDecoded(source, decoder) {
  source.on('error', (err) => decoder.destroy(err));
  decoder.on('error', () => { try { source.destroy(); } catch { /* уже закрыт */ } });
  return source.pipe(decoder);
}

/** Тело ответа как web-поток с учётом content-encoding. */
function decodedBody(response) {
  const encoding = String(response.headers['content-encoding'] ?? '').toLowerCase().trim();
  let stream = response;
  if (encoding === 'gzip' || encoding === 'x-gzip') stream = pipeDecoded(response, zlib.createGunzip());
  else if (encoding === 'deflate') stream = pipeDecoded(response, zlib.createInflate());
  else if (encoding === 'br') stream = pipeDecoded(response, zlib.createBrotliDecompress());
  else if (encoding) return { stream: response, decoded: false };
  return { stream, decoded: stream !== response };
}

/** Заголовки ответа в объект Headers (без учёта регистра, как у fetch). */
function toHeaders(raw) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw ?? {})) {
    if (value === undefined || value === null) continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
  }
  // Тело уже распаковано: длина и кодировка от исходного ответа больше не верны.
  headers.delete('content-encoding');
  headers.delete('content-length');
  return headers;
}

/**
 * Один запрос без редиректов. Возвращает объект, совместимый с Response
 * (ok, status, headers, body, text, json, arrayBuffer).
 */
export function httpRequest(input, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = null,
    signal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    isBlocked = () => true,        // по умолчанию всё запрещено: безопасный дефолт
  } = options;

  const url = input instanceof URL ? input : new URL(String(input));
  const isHttps = url.protocol === 'https:';
  if (!isHttps && url.protocol !== 'http:') {
    return Promise.reject(ssrfError('разрешены только http(s)'));
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');

  // Литеральный IP проверяем сразу: для него соединение идёт без lookup,
  // и приватный адрес проскочил бы мимо проверки в pinnedLookup.
  if (net.isIP(host) && isBlocked(host)) return Promise.reject(ssrfError('адрес в приватной сети'));

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const lib = isHttps ? https : http;
    const request = lib.request({
      protocol: url.protocol,
      hostname: host,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method,
      headers: { 'accept-encoding': 'gzip, deflate, br', ...headers },
      // Главное: имя резолвится здесь, адрес проверяется до соединения.
      lookup: pinnedLookup(isBlocked),
      servername: isHttps ? host : undefined,
      timeout: timeoutMs,
    }, (response) => {
      if (settled) { response.destroy(); return; }
      settled = true;
      const { stream } = decodedBody(response);
      const status = Number(response.statusCode ?? 0);
      const noBody = method === 'HEAD' || status === 204 || status === 304 || status < 200;
      const reply = new Response(noBody ? null : Readable.toWeb(stream), {
        status,
        statusText: response.statusMessage ?? '',
        headers: toHeaders(response.headers),
      });
      resolve(reply);
    });

    request.on('timeout', () => request.destroy(new Error('таймаут запроса')));
    request.on('error', fail);

    if (signal) {
      if (signal.aborted) {
        request.destroy(new Error('запрос отменён'));
        fail(new Error('запрос отменён'));
        return;
      }
      signal.addEventListener('abort', () => request.destroy(new Error('запрос отменён')), { once: true });
    }

    if (body) request.end(body);
    else request.end();
  });
}

/**
 * fetch-подобная функция с проверкой адреса на каждом шаге редиректа и с
 * привязкой соединения к проверенному IP.
 * @param {(address: string) => boolean} isBlocked
 */
export async function guardedFetch(input, options, isBlocked) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const signal = options.signal ?? AbortSignal.timeout(timeoutMs);
  let current = input instanceof URL ? input : new URL(String(input));

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await httpRequest(current, { ...options, signal, isBlocked });
    if (response.status < 300 || response.status >= 400) return { response, finalUrl: current.toString() };
    const location = response.headers.get('location');
    if (!location) return { response, finalUrl: current.toString() };
    try { await response.body?.cancel(); } catch { /* уже закрыто */ }
    const next = new URL(location, current);
    if (!/^https?:$/.test(next.protocol)) throw ssrfError('разрешены только http(s)');
    current = next;
  }
  throw ssrfError('слишком много перенаправлений');
}
