// Чистые помощники интерфейса: без состояния читалки и без DOM.
// Вынесены из app.js (P3.11), чтобы их можно было проверять тестами и
// переиспользовать в других местах без копирования.

/** Экранирование текста для вставки в HTML. */
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

/** Компактное число для меток: 40447 -> «40 тыс.», 1200 -> «1,2 тыс.», 2500000 -> «2,5 млн». */
export const shortNumber = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '';
  const round = (x) => (Math.round(x * 10) / 10).toString().replace('.', ',');
  if (n < 1000) return String(Math.round(n));
  if (n < 1000000) return `${n >= 100000 ? Math.round(n / 1000) : round(n / 1000)} тыс.`;
  return `${round(n / 1000000)} млн`;
};

/** Русское склонение: plural(2, 'статья', 'статьи', 'статей'). */
export const plural = (n, one, few, many) => {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
};

/** Абсолютный адрес, если он http/https; иначе пустая строка. */
export function safeHttpUrl(value, base) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    const fallback = base || globalThis.location?.href || 'http://localhost/';
    const url = new URL(raw, fallback);
    return /^https?:$/.test(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

/** Сетевые сбои не показываем всплывашкой: при плохой связи их десятки. */
export function isNetworkError(message) {
  return /failed to fetch|networkerror|load failed|fetch failed|aborted|timeout|нет сети и кэша|err_/i.test(String(message ?? ''));
}

/**
 * Заглушка вместо превью: буква ленты на цветном фоне. Цвет считается от id,
 * поэтому не «мигает» между перерисовками.
 */
export function letterSvg(feedId, title) {
  const label = String(title ?? '').trim();
  const letter = (label[0] || '?').toUpperCase();
  let hash = 0;
  for (const ch of String(feedId ?? '')) hash = (hash * 31 + ch.charCodeAt(0)) % 360;
  // preserveAspectRatio="slice": квадратную заглушку можно растянуть на кадр
   // любой пропорции — буква остаётся по центру и не искажается.
   return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"
    preserveAspectRatio="xMidYMid slice">
    <rect width="64" height="64" rx="12" fill="hsl(${hash} 32% 32%)"/>
    <text x="32" y="43" font-family="system-ui, sans-serif" font-size="34" font-weight="600"
      fill="#ffffff" text-anchor="middle">${esc(letter)}</text></svg>`;
}

/**
 * Имя файла картинки: понятное, с правильным расширением.
 * Нужно и для «Поделиться», и для сохранения: раньше файл всегда назывался
 * image.jpg, даже если это был PNG.
 */
// Кириллица в имени файла: часть приложений-получателей не принимает такие
// имена и «поделиться» молча падает. Переводим в латиницу.
const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya',
};
function toLatin(value) {
  return String(value ?? '')
    .toLowerCase()
    .split('')
    .map((ch) => (TRANSLIT[ch] !== undefined ? TRANSLIT[ch] : ch))
    .join('');
}

export function imageFileName(title, type = '', url = '') {
  const mime = String(type || '').split(';')[0].trim().toLowerCase();
  const known = {
    'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
    'image/gif': 'gif', 'image/avif': 'avif', 'image/svg+xml': 'svg', 'image/bmp': 'bmp',
    'image/tiff': 'tiff', 'image/heic': 'heic',
    'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
  };
  // Незнакомый тип: сначала смотрим расширение в адресе, потом тип, потом jpg.
  const fromUrl = /\.([a-z0-9]{2,5})(?:$|[?#])/i.exec(String(url ?? ''))?.[1]?.toLowerCase() ?? '';
  const plausible = /^(jpe?g|jfif|png|gif|webp|avif|svg|bmp|tiff|heic|ico)$/.test(fromUrl) ? fromUrl.replace('jfif', 'jpg') : '';
  const ext = known[mime] || plausible
    || (mime.startsWith('image/') ? mime.slice(6).replace(/[^a-z0-9]/g, '').replace('xicon', 'ico') : '')
    || 'jpg';
  // Только латиница, цифры и дефис: такое имя принимают любые получатели.
  const base = toLatin(title)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'image';
  return `${base}.${ext}`;
}

/**
 * Номер статьи Хабра из ссылки: https://habr.com/ru/articles/1124278/ или
 * https://habr.com/ru/companies/x/articles/1124278/?utm=…
 * Нужен, чтобы не вырезать собственный заголовок статьи как «анонс».
 */
export function habrArticleNumber(url) {
  return /\/articles\/(\d+)/.exec(String(url ?? ''))?.[1] ?? '';
}
