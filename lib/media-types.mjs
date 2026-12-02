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
  // Окно 4 КБ: у SVG перед <svg> бывает длинный комментарий или DOCTYPE со
  // ссылками на пространства имён, и в 200 байт корневой тег не попадал.
  const head = buffer.slice(0, 4096).toString('utf8').trimStart().toLowerCase();
  return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
}

/**
 * Очищает SVG от всего, что может выполниться: скрипты, обработчики событий,
 * javascript:-ссылки, встроенные документы. Отдаём результат как картинку с
 * CSP, поэтому даже при открытии файла напрямую скрипты не сработают.
 */
export function sanitizeSvg(text) {
  // Однопроходные регэкспсы обходились: </script > (пробел в закрывающем теге),
  // <scr<script>ipt>, <svg/onload=…>, <use href="data:…">, &#106;avascript:.
  // Чистим в несколько проходов, пока результат не перестанет меняться, и
  // вырезаем всё, что может исполниться.
  const removeBlocks = (value) => value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/?>/gi, '')
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/<(iframe|object|embed|audio|video|use)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    // <image> оставляем: это обычная картинка внутри SVG. Её href проверяется
    // ниже — data:image/svg+xml и javascript: отсекаются.
    .replace(/<(iframe|object|embed|audio|video|use)\b[^>]*\/?>/gi, '');

  const stripAttributes = (value) => value
    // Обработчики событий в любых кавычках и без них.
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    // Ссылки с исполняемыми схемами: javascript:, data:text/html, vbscript:.
    .replace(/\s(href|xlink:href|src)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (match, name, raw) => {
      const value = String(raw).replace(/^["']|["']$/g, '').trim().toLowerCase();
      if (/^(javascript|vbscript|data:text\/html|data:image\/svg)/i.test(value)) return '';
      if (value.startsWith('data:') || value.startsWith('http')) return match;
      return '';          // относительные ссылки в SVG нам не нужны
    })
    .replace(/javascript\s*:/gi, '');

  let value = String(text ?? '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    // Числовые и текстовые сущности, которыми маскируют javascript:.
    .replace(/&#(x?[0-9a-f]+);?/gi, (whole, code) => {
      const num = /^x/i.test(code) ? Number.parseInt(code.slice(1), 16) : Number.parseInt(code, 10);
      return Number.isFinite(num) && num > 0 && num <= 0x10ffff ? String.fromCodePoint(num) : whole;
    });

  for (let pass = 0; pass < 4; pass += 1) {
    const before = value;
    value = stripAttributes(removeBlocks(value));
    if (value === before) break;
  }
  return value.trim();
}

/** Заголовок, запрещающий браузеру угадывать тип содержимого. */
export const NOSNIFF = { 'x-content-type-options': 'nosniff' };
