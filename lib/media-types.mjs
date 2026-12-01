// Безопасные типы для медиа-прокси: что можно отдавать с нашего origin.
//
// Зачем отдельный модуль: иначе проверить эти правила тестами нельзя — reader-core
// тянет за собой всё хранилище. Здесь только чистые функции.

/** Растровые форматы и иконки: SVG в список не входит — он может нести скрипт. */
export const SAFE_IMAGE_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif',
  // Иконки сайтов: не скриптуемые форматы, иначе часть лент осталась бы без значка.
  'image/x-icon', 'image/vnd.microsoft.icon', 'image/bmp',
]);

/** Тип картинки из allowlist; всё остальное отдаём потоком байт. */
export function safeImageType(raw) {
  const type = String(raw ?? '').split(';')[0].trim().toLowerCase();
  return SAFE_IMAGE_TYPES.has(type) ? type : 'application/octet-stream';
}

/** Видео: только video/* или поток байт — text/html с нашего origin был бы XSS. */
export function safeVideoType(raw) {
  const type = String(raw ?? '').split(';')[0].trim().toLowerCase();
  return /^video\/[a-z0-9.+-]+$/.test(type) ? type : 'application/octet-stream';
}

/**
 * Похоже ли на SVG. Нужно потому, что часть сайтов (например, habrastorage)
 * отдаёт SVG как application/octet-stream, и проверка «тип начинается с image/»
 * отбрасывала такую картинку — в статье она не загружалась даже по «Повторить».
 */
export function looksLikeSvg(type, url, buffer) {
  if (/svg/i.test(String(type ?? ''))) return true;
  if (/\.svg(?:$|[?#])/i.test(String(url ?? ''))) return true;
  if (!buffer || !buffer.length) return false;
  const head = buffer.slice(0, 200).toString('utf8').trimStart().toLowerCase();
  return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
}

/**
 * Очищает SVG от всего, что может выполниться: скрипты, обработчики событий,
 * javascript:-ссылки, встроенные документы. Отдаём результат как картинку с
 * CSP, поэтому даже при открытии файла напрямую скрипты не сработают.
 */
export function sanitizeSvg(text) {
  return String(text ?? '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<(iframe|object|embed|audio|video)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|xlink:href)\s*=\s*(["'])\s*javascript:[\s\S]*?\2/gi, '')
    .replace(/javascript:/gi, '')
    .trim();
}

/** Заголовок, запрещающий браузеру угадывать тип содержимого. */
export const NOSNIFF = { 'x-content-type-options': 'nosniff' };
