// Учёт трафика: сколько байт отдано по каждому маршруту. Нужен для контроля
// объёма между сервером и приложением; на работу читалки не влияет.
import { rename, unlink, writeFile } from 'node:fs/promises';

let dumpSeq = 0;        // уникальные имена временных файлов статистики
let dumpTimer = null;
let writing = false;    // идёт запись — вторую не начинаем
let dirty = false;      // были изменения после начала записи
let retryTimer = null;
let pendingFile = '';

const stats = { since: new Date().toISOString(), routes: {} };

/** Снимок статистики: только счётчики, без служебных полей. */
function snapshot() {
  const routes = {};
  for (const [route, value] of Object.entries(stats.routes)) {
    routes[route] = { n: value.n, bytes: value.bytes };
  }
  return { since: stats.since, routes };
}

/**
 * Пишет снимок на диск через временный файл. `rename` может не пройти с первого
 * раза (ownCloud, антивирус держат файл) — пробуем несколько раз, иначе
 * статистика терялась бы молча.
 */
async function writeSnapshot(file) {
  const tmp = `${file}.${process.pid}.${(dumpSeq += 1)}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(snapshot()), 'utf8');
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await rename(tmp, file);
        return true;
      } catch (err) {
        if (attempt === 3) throw err;
        await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
      }
    }
    return true;
  } catch (err) {
    // Неудачную запись убираем за собой: иначе в каталоге копятся .tmp.
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

function scheduleRetry(file) {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    scheduleDump(file);
  }, 5000);
  retryTimer.unref?.();
}

function scheduleDump(file) {
  pendingFile = file;
  dirty = true;
  // Одна запись за раз: раньше таймер обнулялся до записи, и при потоке
  // запросов несколько записей шли одновременно, перетирая друг друга.
  if (dumpTimer || writing) return;
  dumpTimer = setTimeout(() => {
    dumpTimer = null;
    void runDump();
  }, 2000);
  dumpTimer.unref?.();
}

async function runDump() {
  if (writing) return;
  writing = true;
  const file = pendingFile;
  dirty = false;
  try {
    await writeSnapshot(file);
  } catch {
    dirty = true;
    scheduleRetry(file);
  } finally {
    writing = false;
    // Пока писали, счётчики выросли — сохраняем ещё раз.
    if (dirty) scheduleDump(file);
  }
}

/**
 * Немедленно сохраняет статистику (вызывается при остановке службы): иначе
 * последние минуты трафика терялись при каждом перезапуске.
 */
export async function flushTraffic() {
  if (dumpTimer) { clearTimeout(dumpTimer); dumpTimer = null; }
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  if (!pendingFile) return false;
  try {
    await writeSnapshot(pendingFile);
    dirty = false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Оборачивает ответ, чтобы посчитать отданные байты.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} file путь для снимка статистики
 */
export function trackTraffic(req, res, file) {
  // Адрес может быть невалидным (битый request-target): статистика не должна
  // ронять обработчик запроса, поэтому разбор защищён и не зависит от Host.
  let pathname = '';
  let search = '';
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    pathname = url.pathname;
    // В ключ включаем параметры запроса: без них не видно, полный список ушёл или страница.
    // Не больше 8 параметров: иначе ключ раздувают запросы с длинным query.
    search = url.search ? '?' + [...url.searchParams.keys()].sort().slice(0, 8).join('&') : '';
  } catch { /* считаем запрос как OTHER */ }
  // Сканеры и случайные адреса давали тысячи ключей и раздували файл:
  // известные маршруты считаем как есть, всё остальное — одной строкой OTHER.
  const raw = `${req.method} ${pathname}${search}`;
  const interesting = Boolean(pathname) && (pathname.startsWith('/api/') || pathname.startsWith('/fever/')
    || pathname === '/admin' || pathname.startsWith('/admin/')
    || /\.(css|js|png|svg|ico|webmanifest|woff2?|ttf)$/.test(pathname));
  // Ключ ограничен по длине: путь может быть в килобайты (сканеры, мусор в
  // адресе), а файл статистики от этого раздувался.
  const route = (interesting ? raw : `${req.method} OTHER`).slice(0, 120);
  let bytes = 0;
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  // Размер куска: строка считается в своей кодировке, буфер и любой ArrayBuffer
  // (Uint8Array из потоков) — по длине. Раньше всё, кроме строк и Buffer,
  // считалось нулём, и потоковые ответы не попадали в статистику.
  const sizeOf = (chunk, encoding) => {
    if (typeof chunk === 'string') return Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : 'utf8');
    if (Buffer.isBuffer(chunk)) return chunk.length;
    if (chunk instanceof Uint8Array) return chunk.byteLength;
    if (chunk instanceof ArrayBuffer) return chunk.byteLength;
    if (ArrayBuffer.isView(chunk)) return chunk.byteLength;
    return 0;
  };
  res.write = function patchedWrite(chunk, encoding, callback) {
    // Второй аргумент бывает функцией обратного вызова: res.write(chunk, cb).
    const enc = typeof encoding === 'string' ? encoding : undefined;
    bytes += sizeOf(chunk, enc);
    return enc === undefined ? write(chunk, callback) : write(chunk, enc, callback);
  };
  res.end = function patchedEnd(chunk, encoding, callback) {
    const enc = typeof encoding === 'string' ? encoding : undefined;
    bytes += sizeOf(chunk, enc);
    return enc === undefined ? end(chunk, callback) : end(chunk, enc, callback);
  };
  res.on('finish', () => {
    const known = stats.routes[route];
    if (!known && Object.keys(stats.routes).length >= 500) return;   // защита от распухания файла
    const entry = known ?? (stats.routes[route] = { n: 0, bytes: 0 });
    entry.n += 1;
    entry.bytes += bytes;
    scheduleDump(file);
  });
}
