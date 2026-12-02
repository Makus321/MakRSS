// Проверка CSRF для браузерных запросов: чужой Origin или Sec-Fetch-Site: cross-site.
// Вынесено в модуль, чтобы покрыть тестами: сам server.mjs не импортируется.

// Порт по умолчанию для схемы: «https://example.com» и «Host: example.com:443» —
// это один и тот же адрес, но строка сравнения разная.
const DEFAULT_PORTS = { 'http:': '80', 'https:': '443' };

/**
 * Приводит адрес к сравнимому виду: нижний регистр, без завершающей точки,
 * без порта по умолчанию для этой схемы.
 * @param {string} value адрес (host или Host-заголовок)
 * @param {string} protocol схема запроса («https:» или «http:»)
 */
export function normalizeHost(value, protocol) {
  let host = String(value ?? '').trim().toLowerCase();
  if (!host) return '';
  if (host.endsWith('.')) host = host.slice(0, -1);
  const base = DEFAULT_PORTS[String(protocol ?? '').toLowerCase()];
  if (base && host.endsWith(`:${base}`)) host = host.slice(0, -(base.length + 1));
  return host;
}

/** Первое значение из «a, b» — так прокси перечисляет адреса. */
const firstValue = (value) => String(value ?? '').split(',')[0].trim();

/**
 * Браузерный запрос с чужого сайта?
 * Скрипты, curl и клиенты Fever не присылают ни Origin, ни Sec-Fetch-Site — для них false.
 * @param {import('node:http').IncomingMessage} req
 */
export function isCrossSiteRequest(req) {
  const method = String(req.method ?? '').toUpperCase();
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') return false;
  // Браузер сам сообщает, что запрос пришёл с другого сайта. Этот заголовок нельзя
  // подделать из JS, поэтому он надёжнее сравнения Origin.
  const site = String(req.headers?.['sec-fetch-site'] ?? '').toLowerCase();
  if (site === 'cross-site') return true;
  const origin = String(req.headers?.origin ?? '').trim();
  if (!origin) return false;                       // не браузер: curl, скрипты, Fever-клиент
  try {
    const from = new URL(origin);
    const expected = normalizeHost(from.host, from.protocol);
    if (!expected) return true;
    // Наш адрес: то, что пришло в Host, и то, что мог дописать прокси.
    const candidates = [
      normalizeHost(firstValue(req.headers?.host), from.protocol),
      normalizeHost(firstValue(req.headers?.['x-forwarded-host']), from.protocol),
    ].filter(Boolean);
    // Сравнивать не с чем (заголовков нет) — не браузерный случай, не блокируем.
    if (!candidates.length) return false;
    // Раньше сравнивались строки как есть: «Example.COM:443» не совпадало с
    // «example.com», и законный запрос считался чужим.
    return !candidates.includes(expected);
  } catch {
    return true;                                   // мусорный Origin — считаем чужим
  }
}
