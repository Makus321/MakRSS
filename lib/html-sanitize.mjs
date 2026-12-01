// Санитайзер HTML по allowlist: общий для статей, комментариев, лент и Telegram.
//
// Вынесен из readability.mjs отдельным модулем, чтобы им могли пользоваться
// feed.mjs и telegram.mjs без циклического импорта.
//
// Правила: теги и атрибуты — только из списков ниже; опасные элементы
// вырезаются вместе с содержимым; адреса проверяются по схеме (javascript:,
// data:text/html и data:image/svg+xml не проходят).

// Разрешённые теги. Всё остальное разворачиваем: тег убираем, содержимое
// оставляем (иначе пропадал бы текст внутри незнакомой обёртки).
const ALLOWED_TAGS = new Set([
  'a', 'p', 'br', 'hr', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins',
  'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'img', 'figure', 'figcaption', 'picture', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption',
  'video', 'audio', 'sub', 'sup', 'small', 'mark', 'dl', 'dt', 'dd', 'abbr', 'time', 'cite', 'q',
  'kbd', 'samp', 'var', 'section', 'article', 'aside', 'main',
]);

// Теги, внутри которых не текст статьи: вырезаем вместе с содержимым.
// Раньше здесь был список для парных тегов и отдельный для одиночных, и
// «</svg >» с пробелом не ловился — содержимое svg оставалось в статье.
const DROP_WITH_CONTENT = [
  'script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'applet',
  'svg', 'math', 'canvas', 'form', 'select', 'textarea', 'button', 'frameset', 'frame',
];

// Одиночные теги, от которых нужен только перевод строки или ничего.
const DROP_VOID = /<(?:link|meta|base|param|input|source|track|area|col|wbr)\b[^>]*>/gi;

// Атрибуты: только эти. Никаких on*, style, srcdoc, formaction, id, name, class.
const ALLOWED_ATTRS = new Set([
  'href', 'src', 'srcset', 'poster', 'alt', 'title', 'colspan', 'rowspan', 'datetime',
  'controls', 'preload', 'playsinline', 'muted', 'loop',
  // Размеры картинки: по ним фильтр отличит значок 16×16 от иллюстрации.
  'width', 'height',
]);

const FLAG_ATTRS = new Set(['controls', 'playsinline', 'muted', 'loop']);

// Разрешённые схемы: http(s), растровые data:, почта, якорь. javascript:, vbscript:,
// data:text/html и прочее отсекаются ещё до вывода атрибута.
const SAFE_URL = /^(?:https?:|data:image\/(?:png|jpe?g|gif|webp|avif)[;,]|mailto:|#)/i;

function absolutize(url, base) {
  const raw = String(url ?? '').trim();
  if (!raw || /^(data:|mailto:|#)/i.test(raw)) return raw;
  try { return new URL(raw, base).href; } catch { return raw; }
}

/** Чистит HTML блока: убирает опасное, оставляет только безопасные атрибуты. */
/**
 * Санитайзер готового HTML: выкидывает опасные теги и атрибуты.
 * Экспортируется, чтобы комментарии чистились теми же правилами.
 */
export function sanitizeHtml(html, base) {
  return cleanBlock(html, base);
}

const decodeAmpersand = (value) => String(value).replace(/&amp;/gi, '&');

const escapeAttr = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/"/g, '&quot;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

/**
 * Чистит HTML по allowlist.
 *
 * Раньше это был чёрный список: регэксп тегов не матчил имена с «_» и «:»
 * (<x_y onfocus=…>, <a:b onclick=…>), а закрывающий тег с пробелом (</svg >)
 * не снимался — вместе с атрибутами выживали обработчики. Теперь имя тега
 * разбирается как есть, неизвестное — разворачивается, опасное — вырезается
 * вместе с содержимым, а атрибуты сверяются со списком.
 */
function cleanBlock(html, base) {
  let out = String(html ?? '').replace(/<!--[\s\S]*?-->/g, ' ');

  // Ссылка вокруг картинки — просто обёртка: иначе картинка «схлопывается».
  out = out.replace(/<a\b[^>]*>\s*(<img\b[^>]*>)\s*<\/a>/gi, '$1');

  // Шаг 1: разбор тегов и атрибутов по allowlist. Опасные теги пока оставляем
  // голыми (без атрибутов) — их содержимое вырежем шагом 2. Так значения
  // атрибутов уже обезврежены и не могут притвориться тегами.
  out = out.replace(/<(\/?)([a-z][^\s/<>]*)((?:"[^"]*"|'[^']*'|[^>"'<])*)>/gi, (match, closing, rawTag, rawAttrs = '') => {
    const tag = rawTag.toLowerCase();
    if (DROP_WITH_CONTENT.includes(tag)) return closing ? `</${tag}>` : `<${tag}>`;
    if (!ALLOWED_TAGS.has(tag)) return ' ';
    if (closing) return `</${tag}>`;
    const attrs = [];
    const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/g;
    let m;
    while ((m = attrRe.exec(rawAttrs)) !== null) {
      const name = m[1].toLowerCase();
      if (!ALLOWED_ATTRS.has(name)) continue;
      if (FLAG_ATTRS.has(name)) { attrs.push(name); continue; }
      const value = decodeAmpersand(m[3] ?? m[4] ?? m[5] ?? '').trim();
      if (name === 'href' || name === 'src' || name === 'poster') {
        const abs = absolutize(value, base);
        if (!SAFE_URL.test(abs)) continue;
        // data: разрешаем только картинкам: в href это была бы страница со скриптом.
        if (name === 'href' && /^data:/i.test(abs)) continue;
        attrs.push(`${name}="${escapeAttr(abs)}"`);
        continue;
      }
      if (name === 'srcset') {
        // Запятые внутри адресов ломают наивный split: собираем только http(s).
        const safe = value.split(',')
          .map((part) => part.trim())
          .filter(Boolean)
          .map((part) => {
            const [url, ...descriptors] = part.split(/\s+/);
            const abs = absolutize(url, base);
            return /^https?:/i.test(abs) ? [abs, ...descriptors].join(' ') : '';
          })
          .filter(Boolean);
        if (safe.length) attrs.push(`srcset="${escapeAttr(safe.join(', '))}"`);
        continue;
      }
      if (name === 'width' || name === 'height') {
        // Только цифры и только у картинок: иначе размер превращался в способ
        // растянуть элемент на весь экран.
        if (tag === 'img' && /^[0-9]{1,5}$/.test(String(value).trim())) attrs.push(`${name}="${String(value).trim()}"`);
        continue;
      }
      if (name === 'colspan' || name === 'rowspan') {
        const number = Math.min(1000, Math.max(1, Number.parseInt(value, 10) || 1));
        attrs.push(`${name}="${number}"`);
        continue;
      }
      attrs.push(`${name}="${escapeAttr(value)}"`);
    }
    return `<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`;
  });

  // Шаг 2: опасные элементы вместе с содержимым. Три прохода — после первой
  // замены «рваные» конструкции вроде <scr<script>ipt> собираются в тег.
  const DANGER = 'script|style|noscript|iframe|svg|math|template|form|select|textarea|button';
  for (let pass = 0; pass < 3; pass += 1) {
    const before = out;
    for (const tag of DROP_WITH_CONTENT) {
      out = out.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), ' ');
    }
    out = out.replace(new RegExp(`<(?:${DANGER})\\b[^>]*>[\\s\\S]*$`, 'i'), ' ');
    out = out.replace(new RegExp(`<(?:${DANGER})\\b[^>]*>`, 'gi'), ' ');
    out = out.replace(DROP_VOID, ' ');
    if (out === before) break;
  }

  // Шаг 3: остатки разметки — незакрытый «огрызок» тега и одиночные «<».
  out = out.replace(/<[a-z][^>]*$/i, ' ');
  out = out.replace(/<(?![/a-z!])/gi, '&lt;');

  return out.replace(/[ \t]{2,}/g, ' ').trim();
}


export { ALLOWED_TAGS, ALLOWED_ATTRS };
