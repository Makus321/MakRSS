// Извлечение основного текста статьи из HTML-страницы.
// Специально без DOM-парсера: HTML в интернете редко корректный XML, поэтому
// работает «сбор урожая» — берём осмысленные блоки (абзацы, списки, цитаты,
// заголовки), отбрасываем навигацию и рекламу, сохраняя порядок документа.

import { decodeEntities } from './xml.mjs';
import { stripFeedNoise } from './feed.mjs';

/** Текст без разметки: нужен для отбора блоков и оценки длины. */
const htmlToText = (html) => decodeEntities(String(html ?? '')
  .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/\s+/g, ' '))
  .trim();

/** Абсолютный адрес относительно страницы (только http(s)). */
function absolutize(url, base) {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw, base);
    return /^https?:$/.test(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

const BLOCK_RE = /<(p|h1|h2|h3|h4|h5|blockquote|pre|ul|ol|table|figure)\b([^>]*)>([\s\S]*?)<\/\1>/gi;

// Навигация, подвалы и прочий «обвес» страницы. Точные совпадения — для коротких
// пунктов меню, префиксные — для рекламных врезок в начале абзаца.
const JUNK_EXACT = /^\s*(сейчас на главной|на главной сейчас|сейчас читают|читают сейчас|популярное|самое читаемое|читайте также|главное за день|новости партнёров|реклама|читать также|читайте также|материалы по теме|подписывайтесь|подпишитесь|комментарии|поделиться|источник|share|advertisement|sponsored|related articles|sign up|subscribe|читайте нас:?|приложения жж|компания|продукты|комьюнити|выбрать язык|политика конфиденциальности|пользовательское соглашение|на информационном ресурсе применяются рекомендательные технологии в соответствии с правилами|помощь|зарегистрироваться|войти|войти по cбер id|нет аккаунта\?|категория:?|жж видео|lj video|главная|топ|интересное|english|deutsch|follow us:?|applications|products|community|choose language|adult content|recommend this entry|has been recommended|send news|читайте ещё материалы по теме:?|ещё материалы по теме:?|добавить в google)\s*$/i;
const JUNK_PREFIX = /^\s*(реклама|читать также|читайте также|материалы по теме|новости партнёров|подписывайтесь|подпишитесь|комментари|обсуждени|поделиться|источник|share|advertisement|sponsored|related articles|sign up|subscribe|если у вас не работает один из способов авторизации|читайте ещё материалы по теме|ещё материалы по теме|не пропускайте наши новости|добавьте сайт в предпочитаемые источники)/i;


// Фразы-маркеры «обвеса» страницы (шапка, меню языков, подвал). Достаточно
// специфичные, чтобы не задеть предложения самой статьи.
const JUNK_SENTENCE = /(длительность\s*\d+\s*час|время чтения\s*\d+|follow us:|applications\s+products|products\s+community|choose language|выбрать язык|приложения жж|компания\s+продукты|комьюнити|privacy policy.{0,40}user agreement|политика конфиденциальности.{0,60}пользовательское соглашение|if this type of authorization|если у вас не работает один из способов авторизации|рекомендательные технологии в соответствии с правилами|нет аккаунта\?|no account\?|зарегистрироваться\s+войти|recommend this entry|has been recommended|send news|journal information|adult content notice|to continue, you must confirm|if you don't want to see this message again|warn me before displaying|информация об этом журнале|цена размещения|социальный капитал|в друзьях у|минимальная ставка|посмотреть все предложения|жж видео|lj video|читайте ещё материал|не пропускайте наши новости|добавьте сайт в предпочитаемые источники|добавить в google)/i;

/** Выбрасывает из готовых блоков «обвес»: целиком — заголовки меню, по предложениям — абзацы. */
function stripJunkSentences(html) {
  return String(html).replace(/<(p|h[1-6]|li|blockquote)\b([^>]*)>([\s\S]*?)<\/\1>/gi, (whole, tag, attrs, inner) => {
    const text = htmlToText(inner);
    if (!text) return whole;
    if (JUNK_EXACT.test(text)) return '';                      // блок целиком — пункт меню
    if (!JUNK_SENTENCE.test(text)) return whole;
    if (/^h[1-6]$/i.test(tag)) return '';                      // заголовок-обвес убираем целиком
    const kept = text
      .split(/(?<=[.!?…])\s+/)
      .filter((sentence) => !JUNK_SENTENCE.test(sentence) && sentence.trim().length > 15);
    const rest = kept.join(' ').trim();
    // Текст пришёл из htmlToText (сущности раскрыты), поэтому при сборке
    // абзаца экранируем обратно: иначе «&lt;» в тексте снова становился тегом.
    const escaped = rest.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return rest.length >= 40 ? `<p>${escaped}</p>` : '';
  });
}

import { sanitizeHtml, normalizeSrcset } from './html-sanitize.mjs';
import { headingBeforeHero } from './article-order.mjs';

export { sanitizeHtml };

// Внутри модуля чистим тем же санитайзером.
const cleanBlock = (html, base) => sanitizeHtml(html, base);

const linkTextLength = (html) => {
  let total = 0;
  const re = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) total += htmlToText(m[1]).length;
  return total;
};

function isUsefulBlock(tag, html) {
  const text = htmlToText(html);
  if (JUNK_EXACT.test(text) || JUNK_PREFIX.test(text)) return false;
  const hasImage = /<img\b/i.test(html);
  if (tag === 'figure' || tag === 'table') return text.length >= 60 || hasImage;
  // Заголовки оставляем даже короткие («ИИнга», «Итоги»): раньше порог в 8
  // символов съедал названия разделов.
  if (/^h[1-5]$/.test(tag)) return text.length >= 1 && text.length <= 200;
  // Список ссылок (меню, языки, «читайте нас») — не текст статьи.
  const linkLength = linkTextLength(html);
  if (text.length && linkLength / text.length > 0.6) return false;
  const links = (html.match(/<a\b/gi) ?? []).length;
  if (links >= 6 && text.length < 200) return false;
  if (tag === 'ul' || tag === 'ol') return text.length >= 150;
  if (text.length < 40 && !hasImage) return false;
  return true;
}

/** Похоже ли извлечённое на «обвес» страницы (меню, шапка, подвал), а не на статью. */
export function looksLikePageChrome(html) {
  const text = htmlToText(html);
  if (!text) return true;
  const markers = /(Главная Топ Интересное|Follow us:|CHOOSE LANGUAGE|ВЫБРАТЬ ЯЗЫК|Цена размещения|Длительность \d+ час|LJ Video|ЖЖ Видео|Информация об этом журнале|Политика конфиденциальности|Recommend this entry|Journal information|Приложения ЖЖ|рекомендательные технологии)/i;
  if (!markers.test(text)) return false;
  // Если «обвес» занимает заметную долю текста — доверять такому извлечению нельзя.
  const junkShare = text.split(/(?<=[.!?…])\s+/).filter((s) => markers.test(s)).join(' ').length / text.length;
  return text.length < 1200 || junkShare > 0.25;
}

/** Блоки-«анонсы» на страницах статей: чужие карточки, похожие материалы, подписки.
 *  Их разметку узнаём по классам и убираем до извлечения текста — иначе в читалку
 *  попадают заголовки и описания других статей (так было на Mobile-Review).
 *  Берём только заведомо «анонсные» классы: слишком общие (banner, advert, social)
 *  могут оказаться обёрткой вокруг всей статьи. */
const JUNK_BLOCK = /class="[^"]*(external-links|simple-block|related-posts|yarpp|teaser|newsletter|now-reading|nowreading|popular|trending|read-also|read-more(?:-box|-block)?|read-more-row|most-read|aentry-post__(?:header|socials|footer|read-time|tags|share)|b-singlepost-(?:author|buttons|tags))[^"]*"/i;
/** Блок крупнее этого — почти наверняка обёртка, а не анонс: не трогаем. */
const JUNK_MAX_BYTES = 30000;

// Комментарии, ответы и обсуждения — это не текст статьи. Убираем их даже
// когда блок большой: у новости с сотней комментариев он весит куда больше
// предела, который защищает от удаления обёртки всей страницы.
const JUNK_COMMENTS = /class="[^"]*(?:comments?(?:-header|-static-list|-list|-block|-section|-area|-wrap)?|comment-tone|b-comments?|commentaries|discussion(?:-list|-block)?|responses(?:-list)?)[^"]*"/i;
const JUNK_COMMENTS_MAX = 2 * 1024 * 1024;

/** Убирает блок комментариев вместе с содержимым. */
export function stripCommentBlocks(html) {
  let result = html;
  let from = 0;
  for (let guard = 0; guard < 6; guard += 1) {
    const found = JUNK_COMMENTS.exec(result.slice(from));
    if (!found) break;
    const blockAt = from + found.index;
    const start = result.lastIndexOf('<', blockAt);
    if (start < 0) { from = blockAt + 1; continue; }
    const openTag = /^<([a-zA-Z0-9]+)/.exec(result.slice(start));
    if (!openTag) { from = blockAt + 1; continue; }
    const tag = openTag[1].toLowerCase();
    const openRe = new RegExp(`<${tag}\\b`, 'gi');
    const closeRe = new RegExp(`</${tag}\\s*>`, 'gi');
    let depth = 0;
    let end = result.length;
    let cursor = start;
    while (cursor < result.length) {
      openRe.lastIndex = cursor;
      closeRe.lastIndex = cursor;
      const nextOpen = openRe.exec(result);
      const nextClose = closeRe.exec(result);
      if (!nextClose) break;
      if (nextOpen && nextOpen.index < nextClose.index) { depth += 1; cursor = nextOpen.index + 1; } else {
        depth -= 1;
        cursor = nextClose.index + nextClose[0].length;
        if (depth === 0) { end = cursor; break; }
      }
    }
    if (end - start > JUNK_COMMENTS_MAX) { from = blockAt + 1; continue; }
    result = result.slice(0, start) + result.slice(Math.min(end, result.length));
    from = start;
  }
  return result;
}

function stripJunkBlocks(html) {
  let result = html;
  // Ищем с этой позиции: если блок оказался обёрткой (слишком большой), раньше
  // стоял break и очистка обрывалась целиком — остальные анонсы оставались.
  let from = 0;
  for (let guard = 0; guard < 40; guard += 1) {
    const found = JUNK_BLOCK.exec(result.slice(from));
    if (!found) break;
    const match = { index: from + found.index };
    const blockStart = found.index + from;
    // Находим начало элемента с этим классом и его закрывающий тег с учётом вложенности.
    const start = result.lastIndexOf('<', blockStart);
    // Если '<' не нашлось (совпадение в тексте, а не в теге), lastIndexOf вернёт -1,
    // и slice(0, -1) + slice(0) дублировал строку — до 40 раз, то есть OOM.
    if (start < 0) { from = blockStart + 1; continue; }
    const openTag = /^<([a-zA-Z0-9]+)/.exec(result.slice(start));
    if (!openTag) { result = result.slice(0, start) + result.slice(start + 1); continue; }
    const tag = openTag[1].toLowerCase();
    const openRe = new RegExp(`<${tag}\\b`, 'gi');
    const closeRe = new RegExp(`</${tag}\\s*>`, 'gi');
    let depth = 0;
    let end = result.length;
    let cursor = start;
    while (cursor < result.length) {
      openRe.lastIndex = cursor;
      closeRe.lastIndex = cursor;
      const nextOpen = openRe.exec(result);
      const nextClose = closeRe.exec(result);
      if (!nextClose) break;
      if (nextOpen && nextOpen.index < nextClose.index) { depth += 1; cursor = nextOpen.index + 1; } else {
        depth -= 1;
        cursor = nextClose.index + nextClose[0].length;
        if (depth === 0) { end = cursor; break; }
      }
    }
    if (end - start > JUNK_MAX_BYTES) { from = blockStart + 1; continue; }   // обёртка — ищем дальше
    result = result.slice(0, start) + result.slice(Math.min(end, result.length));
    from = start;
  }
  return result;
}

const TAIL_TEXT_LIMIT = 120;

/**
 * Убирает «хвост-анонс»: картинку и заголовок чужой статьи, оставшиеся после
 * последнего настоящего абзаца. Пример — карточка игры в конце новости iXBT:
 * от неё оставались обложка и название, а текст карточки отбрасывался.
 * Трогаем только маленький хвост без единого длинного абзаца.
 */
function stripTeaserTail(html) {
  const source = String(html ?? '');
  // Позиция конца последнего абзаца с настоящим текстом.
  let lastParagraphEnd = -1;
  for (const match of source.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    if (htmlToText(match[1]).length >= 40) lastParagraphEnd = match.index + match[0].length;
  }
  if (lastParagraphEnd < 0) return source;
  const tail = source.slice(lastParagraphEnd);
  if (!tail.trim()) return source;
  const tailText = htmlToText(tail).trim();
  if (/<p\b/i.test(tail)) return source;                    // абзацы в хвосте — не трогаем
  // Признак анонса — заголовок чужой статьи. Одна картинка в конце статьи
  // анонсом не считается: её оставляем.
  if (!/<h[1-6]\b/i.test(tail)) return source;
  // Длинный хвост — обычно ещё текст статьи… но если он почти целиком состоит
  // из ссылок, это список «читайте также» (Хабр): такие ссылки тоже убираем.
  if (tailText.length > TAIL_TEXT_LIMIT) {
    const linkShare = linkTextLength(tail) / Math.max(1, tailText.length);
    if (linkShare < 0.75) return source;
  }
  return source.slice(0, lastParagraphEnd);
}

/**
 * Убирает вставленную ранее заглавную картинку, если статья и так начинается
 * с картинки: раньше в хранилище попадали оба кадра — обложка из og:image и
 * первая картинка текста, и статья открывалась двумя одинаковыми картинками.
 */
function stripDuplicatedHero(html, coverUrl = '') {
  const source = String(html ?? '');
  const cover = String(coverUrl ?? '').trim();
  if (!source || !cover) return source;
  const leading = /^\s*<figure>\s*<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/figure>\s*/i.exec(source);
  if (!leading) return source;
  if (leading[1].replace(/&amp;/g, '&') !== cover.replace(/&amp;/g, '&')) return source;
  const rest = source.slice(leading[0].length);
  // Дальше по тексту есть ещё картинка — значит, наша вставка была лишней.
  if (!/<img\b/i.test(rest.slice(0, 2000))) return source;
  return rest;
}

/**
 * Чистит готовое тело статьи: анонсы по классам и фразам, затем санитайзер
 * (он же приводит srcset к безопасному виду). Идемпотентна — можно применять
 * повторно к уже сохранённым текстам.
 */
export function cleanupArticleBody(html, base = '', coverUrl = '') {
  let out = String(html ?? '');
  if (!out) return out;
  out = stripDuplicatedHero(out, coverUrl);
  out = stripJunkBlocks(out);
  out = stripJunkSentences(out);
  out = stripTeaserTail(out);
  out = headingBeforeHero(out);
  out = sanitizeHtml(out, base);
  // Пустые рамки от вырезанных блоков.
  return out.replace(/<figure>\s*<\/figure>\s*/gi, '').replace(/<p>\s*<\/p>\s*/gi, '');
}

/**
 * Достаёт заголовок и основной текст страницы.
 * @returns {{ title: string, html: string, textLength: number, image: string }}
 */
/**
 * Дополняет разобранный текст тем, что разбор пропустил:
 *  — картинки, лежащие в <div> (а не в абзацах) — иначе у сайтов вроде ixbt.games
 *    в статье остаются единицы изображений;
 *  — встроенные видео: прямой адрес .mp4 из данных страницы (играется нашим плеером,
 *    в том числе через прокси).
 */
/**
 * Сайты часто кладут картинку в <div>, а разбор понимает только <figure>. Такой
 * блок превращаем в <figure> прямо в исходной странице — тогда картинка встаёт
 * на своё место в тексте, а не сваливается в конец.
 */
function promoteImageBlocks(html) {
  return html.replace(/<div\b([^>]*)>((?:(?!<div\b)[\s\S])*?)<\/div>/gi, (whole, attrs, inner) => {
    if (!/<img\b/i.test(inner)) return whole;
    if (/<p\b|<h[1-6]\b|<ul\b|<table\b|<figure\b/i.test(inner)) return whole;
    const textOnly = inner.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').trim();
    if (textOnly.length > 40) return whole;                 // подпись/текст — не только картинка
    if (/logo|icon|avatar|sprite|pixel/i.test(inner)) return whole;
    return `<figure${attrs}>${inner}</figure>`;
  });
}

/**
 * Опознаёт файл картинки независимо от размера в адресе.
 * В ленте бывает «…-800x629.jpg» (миниатюра WordPress), а в тексте — тот же
 * файл без суффикса; у Хабра размер задаётся префиксом «/r/w1200/».
 * Без этого заглавная картинка добавлялась в начало, хотя уже была в тексте,
 * и статья показывала её дважды.
 * @param {string} url адрес картинки
 * @returns {string} ключ файла (хост + путь без размера), либо '' если не разобрали
 */
const IMAGE_IDENTITY_MAX_DEPTH = 3;

// Сегменты адреса, которые задают размер или формат картинки, а не сам файл:
// «1600x900», «500x», «fit-in», «smart», «jpeg», «webp», «resize»…
const IMAGE_SIZE_TOKEN = /^\/(?:fit-in|smart|resize|crop|watermark|jpe?g|png|webp|avif|jxl|gif|\d{1,5}x\d{0,5})(?=\/)/i;

/** Убирает из начала пути все сегменты размера и формата. */
function stripSizePrefixes(pathname) {
  let result = String(pathname ?? '');
  for (let step = 0; step < 8; step += 1) {
    const next = result.replace(IMAGE_SIZE_TOKEN, '');
    if (next === result) break;
    result = next;
  }
  return result;
}

/**
 * Ключ файла картинки: хост + путь без упоминания размера.
 * Прокси-адреса вида `media.ixbt.com/1600x900/smart/jpeg/<исходный адрес>`
 * разворачиваем в исходный адрес — иначе одна и та же фотография в ленте и в
 * тексте выглядела как две разные, и заглавная картинка дублировалась.
 */
export function imageIdentity(url, depth = 0) {
  const raw = String(url ?? '').replace(/&amp;/g, '&').trim();
  if (!raw || depth > IMAGE_IDENTITY_MAX_DEPTH) return '';
  try {
    const u = new URL(raw);
    // Внутри пути бывает полный адрес первоисточника: берём его.
    const inner = /(https?:\/\/.+)$/i.exec(u.pathname);
    if (inner) {
      const nested = imageIdentity(inner[1], depth + 1);
      if (nested) return nested;
    }
    const file = stripSizePrefixes(u.pathname)
      .replace(/\/r\/w\d+\//i, '/')                          // Хабр: /r/w1200/
      .replace(/[-_](\d{1,4})x(\d{1,4})(?=\.)/g, '')          // WordPress: -800x629
      .toLowerCase();
    return `${u.hostname.replace(/^www\./, '')}${file}`;
  } catch {
    return '';
  }
}

/**
 * Приводит адреса картинок и ссылок к абсолютным относительно базы.
 * Без этого относительные адреса («/pics/a.jpg») клиент считал от адреса
 * статьи из ленты, а после редиректа страница живёт на другом домене или пути —
 * картинка не находилась и оставалась пустой рамкой.
 */
function absolutizeLinks(html, base) {
  if (!base) return html;
  return String(html ?? '')
    .replace(/<(img|source)\b[^>]*>/gi, (tag) => tag
      .replace(/(\bsrc=["'])([^"']+)(["'])/gi, (m, pre, url, post) => pre + (absolutize(url, base) || url) + post)
      // Список кандидатов собираем общим помощником: иначе сущность вида &#10;
    // (перевод строки в разметке Хабра) принималась за адрес картинки.
    .replace(/(\bsrcset=["'])([^"']+)(["'])/gi, (m, pre, list, post) => pre + normalizeSrcset(list, base) + post))
    .replace(/<a\b[^>]*>/gi, (tag) => tag
      .replace(/(\bhref=["'])([^"']+)(["'])/i, (m, pre, url, post) => pre + (absolutize(url, base) || url) + post));
}

function addMissedMedia(html, source, base, heroImage = '') {
  // Собираем всё, что уже есть в тексте: src, srcset и одинарные кавычки.
  const seen = new Set();
  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = match[0];
    const src = /\bsrc=["']([^"']+)["']/i.exec(tag)?.[1];
    if (src) seen.add(src.replace(/&amp;/g, '&'));
    const srcset = /\bsrcset=["']([^"']+)["']/i.exec(tag)?.[1];
    if (srcset) {
      for (const part of srcset.split(',')) {
        const url = part.trim().split(/\s+/)[0];
        if (url) seen.add(url.replace(/&amp;/g, '&'));
      }
    }
  }
  const seenKeys = new Set([...seen].map(imageIdentity).filter(Boolean));
  const extras = [];

  // Адрес видео лежит в данных страницы в JSON — со слэшами, экранированными как \/.
  // Заглавная картинка (og:image) часто лежит вне текста статьи: если её нет
  // в разобранном тексте, показываем в начале — иначе статья без иллюстрации.
  let hero = '';
  // Первая картинка близко к началу — значит, статья уже проиллюстрирована,
  // и og:image почти наверняка та же самая картинка (так у Хабра: обложка
  // книги приходит и в og:image, и первой картинкой текста).
  // Картинка стоит ДО первого настоящего абзаца — статья уже открывается
  // иллюстрацией, и второй такой же кадр сверху не нужен.
  const afterHeading = html.replace(/^\s*<h1\b[\s\S]*?<\/h1>\s*/i, '');
  const firstImageAt = afterHeading.search(/<img\b/i);
  const firstParagraphAt = afterHeading.search(/<p\b/i);
  const alreadyIllustrated = firstImageAt >= 0 && firstImageAt < 3000
    && (firstParagraphAt < 0 || firstImageAt < firstParagraphAt);
  if (heroImage && !alreadyIllustrated) {
    const src = absolutize(heroImage, base);
    const heroKey = imageIdentity(src);
    // Сравнение по файлу: «…-800x629.jpg» и «….jpg» — одна и та же картинка.
    const alreadyShown = seen.has(src) || (heroKey && seenKeys.has(heroKey));
    if (/^https?:/i.test(src) && !alreadyShown) {
      // Заглавная картинка ставится ПЕРВОЙ: иначе при раскрытии она оказывалась
      // в конце статьи и «перескакивала» вниз.
      hero = `<figure><img src="${src.replace(/"/g, '&quot;')}" alt=""></figure>\n`;
    }
  }

  const rawVideo = /"(?:video_url|streaming_url|mp4_url)"\s*:\s*"([^"]+\.mp4[^"]*)"/i.exec(source)?.[1];
  if (rawVideo) {
    const src = rawVideo.replace(/\\\//g, '/').replace(/^\/\//, 'https://');
    if (/^https?:/i.test(src) && !html.includes(src)) {
      extras.push(`<figure><video controls preload="none" playsinline src="${src}"></video></figure>`);
    }
  }

  if (!extras.length && !hero) return html;
  // Заглавную картинку ставим ПОСЛЕ заголовка статьи: раньше она оказывалась
  // над ним, и статья открывалась фотографией без названия.
  let head = '';
  let rest = html;
  if (hero) {
    const heading = /^\s*(<h1\b[^>]*>[\s\S]*?<\/h1>)\s*/i.exec(html);
    if (heading) {
      head = heading[1];
      rest = html.slice(heading[0].length);
    }
  }
  const composed = `${head}${hero}${rest}\n${extras.join('\n')}`;
  // Порядок «заголовок, затем заглавная картинка» — на всякий случай: если
  // разметка пришла с картинкой впереди, заголовок всё равно должен быть первым.
  return headingBeforeHero(composed);
}

/** Находит закрывающий </div> для открытого на позиции start (с учётом вложенности). */
function matchingDivEnd(html, start) {
  let depth = 0;
  const re = /<div\b|<!--[\s\S]*?-->|<\/div>/gi;
  re.lastIndex = start;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (m[0].startsWith('<!--')) continue;
    // Регэксп регистронезависимый: '</DIV>' тоже должен закрывать блок.
    if (m[0].toLowerCase() === '</div>') {
      depth -= 1;
      if (depth === 0) return m.index + m[0].length;
    } else depth += 1;
  }
  return -1;
}

/**
 * Тело записи LiveJournal: современная вёрстка держит текст в
 * <div class="aentry-post__text">, старая — в <div class="b-singlepost-body">.
 * Возвращает фрагмент вместе с закрывающим тегом (учитывая вложенность).
 */
function ljBodyContainer(html) {
  const re = /<div[^>]+class=["'][^"']*(?:aentry-post__text|b-singlepost-body|entry-text)[^"']*["'][^>]*>/gi;
  const m = re.exec(html);
  if (!m) return '';
  const end = matchingDivEnd(html, m.index);
  return end > m.index ? html.slice(m.index, end) : '';
}

/**
 * Убирает служебные рубрики вместе с их содержимым: «Сейчас на главной»,
 * «Читайте также» и подобные — под ними сайты показывают сетку чужих анонсов.
 */
function stripHeadingSections(html) {
  let result = html;
  const headingRe = /<h[1-4]\b[^>]*>\s*(сейчас на главной|на главной сейчас|сейчас читают|читают сейчас|самое читаемое|самое популярное|читайте также|читайте по теме|ещё по теме|еще по теме|другие новости|новости по теме|новости партнёров|вам может понравиться)\s*:?\s*<\/h[1-4]>/i;
  let from = 0;
  for (let guard = 0; guard < 6; guard += 1) {
    const found = headingRe.exec(result.slice(from));
    if (!found) break;
    const heading = { index: from + found.index, 0: found[0] };
    // После заголовка идёт сетка карточек — её и убираем вместе с заголовком.
    const after = heading.index + heading[0].length;
    // Ищем именно тег <div: «indexOf('<div')» находил и «<divider>», и «<divx>».
    const gridMatch = /<div\b/i.exec(result.slice(after));
    const gridAt = gridMatch ? after + gridMatch.index : -1;
    // Не подошло — ищем следующий заголовок, а не обрываем очистку целиком.
    if (gridAt < 0) { from = heading.index + 1; continue; }
    // Сетка должна идти сразу за заголовком (между ними только пробелы).
    if (result.slice(after, gridAt).trim()) { from = heading.index + 1; continue; }
    const end = matchingDivEnd(result, gridAt);
    if (end < 0) { from = heading.index + 1; continue; }
    result = result.slice(0, heading.index) + result.slice(end);
    from = heading.index;
  }
  return result;
}

// Адреса однопиксельных счётчиков и «поделиться», которые попадают в текст статьи.
const TRACKER_IMG = /(\/(share|pixel|pixel\.gif|counter|count|stat|stats|track|tracker|analytics|beacon|1x1)[\/._-]|(^|\/\/)(mc\.yandex|top-fwz1|tns-counter|www\.tns-counter|b\.scorecardresearch|px\.|counter\.|informer\.))/i;

/**
 * Выкидывает картинки-маячки: у них либо размер 1–2 px, либо адрес счётчика.
 * Иначе в статье остаётся пустая рамка с кнопкой «не загрузилась».
 */
// Служебные превью-миниатюры: Хабрастураж отдаёт /r/w48/, /r/w60/ — это аватар
// статьи в 48 px, а не иллюстрация. В читалке он разворачивался в пустую рамку
// «Не загрузилась — повторить» (прокси отдаёт по таким адресам 404).
const SERVICE_PREVIEW = /\/r\/w(?:[1-9]\d?)0?\//i;

// Значки достижений и аватары: iXBT вставляет их рядом с именами пользователей,
// в том числе в комментариях. В статье они выглядели как огромные картинки.
const DECOR_IMG = /(\/(?:achievement|badges?|smilies?|emojis?|emoticons?|reactions?|avatars?|icons?)\/|noavatar|userpic)/i;

// Постер видео — кадр из ролика (i.ytimg.com/vi/<id>/<имя>.jpg). Он дублирует
// кнопку «Смотреть видео» и часто битый: файла uhddefault.jpg у YouTube нет,
// а прокси сайта отдаёт 404 — в статье оставалась пустая рамка
// «Не загрузилась — повторить». Ловим и прямые адреса, и обёрнутые в прокси
// (внутри пути бывает полный адрес).
const VIDEO_POSTER = /(?:^|\/\/)(?:i\.ytimg\.com|img\.youtube\.com)\/vi[_\w]*\//i;

export function stripTrackerImages(html) {
  return String(html ?? '').replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /src=["']([^"']*)["']/i.exec(tag)?.[1] ?? '';
    const width = Number(/\bwidth=["']?(\d+)/i.exec(tag)?.[1] ?? 0);
    const height = Number(/\bheight=["']?(\d+)/i.exec(tag)?.[1] ?? 0);
    if ((width > 0 && width <= 2) || (height > 0 && height <= 2)) return '';
    if (width > 0 && width < 60 && height > 0 && height < 60) return '';
    if (SERVICE_PREVIEW.test(src)) return '';
    if (DECOR_IMG.test(src)) return '';
    if (VIDEO_POSTER.test(src)) return '';
    if (TRACKER_IMG.test(src)) return '';
    return tag;
  });
}

/**
 * Содержимое <meta> по имени свойства. Порядок атрибутов не важен:
 * «content=… property=og:image» встречается не реже, чем обратный, и раньше
 * такая разметка не находилась вовсе.
 */
function metaContent(html, keys) {
  const wanted = keys.map((key) => key.toLowerCase());
  for (const match of String(html ?? '').matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const name = (/(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? '').toLowerCase();
    if (!wanted.includes(name)) continue;
    const value = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const content = value?.[1] ?? value?.[2] ?? '';
    if (content) return content;
  }
  return '';
}

/**
 * Обложка страницы без полного разбора статьи: og:image (или twitter:image).
 * Нужна, чтобы подтянуть картинку карточке, у которой в ленте её нет.
 */
export function pageCover(pageHtml, baseUrl = '') {
  const raw = metaContent(pageHtml, ['og:image', 'og:image:url', 'twitter:image']);
  return raw ? absolutize(raw, baseUrl) : '';
}

export function extractArticle(pageHtml, baseUrl = '') {
  const markEmbeds = (raw) => String(raw).replace(
    /<[^>]+\bdata-(?:embed-url|video-src)="([^"]+)"[^>]*>/gi,
    (match, url) => {
      const id = /(?:youtube\.com\/embed\/|youtu\.be\/|youtube\.com\/watch\?v=)([\w-]{6,})/i.exec(url)?.[1];
      if (id) return `<p>Видео к этой новости: смотреть видео youtube:${id}</p>`;
      return /^https?:/i.test(url) ? `<p>Видео к этой новости: смотреть видео embed:${url}</p>` : match;
    },
  );
  // Плееры: <iframe>/<video> вырезаются при очистке, поэтому заранее оставляем
  // от них текстовую заметку — клиент превращает её в кнопку «открыть видео».
  const markPlayers = (raw) => String(raw)
    .replace(/<iframe\b[^>]*\bsrc=["']([^"']+)["'][^>]*>(?:[\s\S]*?<\/iframe>)?/gi, (match, url) => {
      const href = String(url).replace(/&#0*38;|&amp;/gi, '&');
      if (/adriver|doubleclick|googlesyndication|an\.yandex\.ru/i.test(href)) return ' ';
      const id = /(?:youtube\.com\/embed\/|youtube-nocookie\.com\/embed\/|youtu\.be\/)([\w-]{6,})/i.exec(href)?.[1];
      if (id) return `<p>Видео к этой новости: смотреть видео youtube:${id}</p>`;
      return /^https?:/i.test(href) ? `<p>Видео к этой новости: смотреть видео embed:${href}</p>` : ' ';
    })
    .replace(/<video\b[^>]*>[\s\S]*?<\/video>/gi, (block) => {
      const href = /\bsrc=["']([^"']+)["']/i.exec(block)?.[1]
        ?? /<source\b[^>]*\bsrc=["']([^"']+)["']/i.exec(block)?.[1]
        ?? '';
      return /^https?:/i.test(href) ? `<p>Видео к этой новости: смотреть видео embed:${href}</p>` : ' ';
    });
  const source = promoteImageBlocks(stripJunkBlocks(stripCommentBlocks(stripHeadingSections(markPlayers(markEmbeds(pageHtml ?? ''))))));
  const title = htmlToText(metaContent(source, ['og:title', 'twitter:title']))
    || htmlToText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(source)?.[1] ?? '');
  const image = (() => {
    const raw = metaContent(source, ['og:image', 'twitter:image', 'og:image:url']);
    return raw ? absolutize(raw, baseUrl) : '';
  })();

  const body = source
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|template|nav|footer|header|aside|form)\b[\s\S]*?<\/\1>/gi, ' ')
    // Снимаем обёртки <div>: так абзацы перестают быть вложенными друг в друга
    // и извлекаются независимо, без риска «съесть» содержимое.
    .replace(/<\/?div\b[^>]*>/gi, ' ');

  const kept = [];
  let totalText = 0;
  BLOCK_RE.lastIndex = 0;
  let match;
  while ((match = BLOCK_RE.exec(body)) !== null) {
    const [raw, tag, , inner] = match;
    const text = htmlToText(inner);
    totalText += text.length;
    if (!isUsefulBlock(tag.toLowerCase(), inner)) continue;
    kept.push({ index: match.index, html: cleanBlock(`<${tag}>${inner}</${tag}>`, baseUrl), text });
  }

  // Текст, лежащий прямо в <div> без абзацев: берём отдельные текстовые узлы —
  // это естественные строки страницы, поэтому меню и подвал отсеиваются по длине.
  let leftover = '';
  if (kept.reduce((n, b) => n + b.text.length, 0) < totalText * 0.6) {
    const withoutBlocks = body.replace(BLOCK_RE, ' ');
    const segments = withoutBlocks
      .replace(/<[^>]+>/g, '\u0000')
      .split('\u0000')
      .map((chunk) => htmlToText(chunk))
      .filter((chunk) => chunk.length >= 60
        && !JUNK_EXACT.test(chunk)
        && !JUNK_PREFIX.test(chunk)
        && /[.!?…]/.test(chunk));
    if (segments.length) leftover = segments.map((chunk) => `<p>${chunk.replace(/[<>]/g, '')}</p>`).join('\n');
  }

  const useful = kept;

  // Подряд идущие картинки собираем в один блок .img-row: вёрстка раскладывает их
  // в несколько колонок, если по ширине помещается больше одной. Без этого узкие
  // кадры шли по одному и статью приходилось долго прокручивать.
  const grouped = [];
  let run = [];
  const flushRun = () => {
    if (run.length >= 2) {
      grouped.push(`<div class="img-row">${run.join('')}</div>`);
    } else {
      grouped.push(...run);
    }
    run = [];
  };
  for (const block of useful) {
    const onlyImage = /<img\b/i.test(block.html) && block.text.length === 0;
    if (onlyImage) run.push(block.html);
    else { flushRun(); grouped.push(block.html); }
  }
  flushRun();

  let html = stripTeaserTail(stripJunkSentences(stripFeedNoise(grouped.join('\n') + (leftover ? `\n${leftover}` : ''))));

  // Запасной разбор: у части сайтов (например, LiveJournal) текст лежит внутри
  // <article> с обёртками, и основной проход отбрасывает его целиком. Тогда
  // берём абзацы и картинки прямо из статьи.
  if (htmlToText(html).length < 200) {
    // Тело записи LiveJournal ищем отдельно: внутри <article> лежат ещё заголовок,
    // теги и кнопки «поделиться», и они попадали в текст статьи. Пробуем два
    // источника (очищенную страницу и исходный HTML) и берём первый, где есть
    // картинка или осмысленный текст: в очищенной версии контейнер иногда пустой.
    const ljCandidates = [ljBodyContainer(source), ljBodyContainer(pageHtml)].filter(Boolean);
    let ljHtml = '';
    for (const raw of ljCandidates) {
      // Только чистка тегов: stripFeedNoise вырезает из контейнера картинку,
      // и тело статьи оставалось без изображения.
      const whole = cleanBlock(raw, baseUrl);
      if (/<img\b/i.test(whole) || htmlToText(whole).length >= 20) { ljHtml = whole; break; }
    }
    if (ljHtml) {
      html = ljHtml;
    } else {
      const container = /<article\b[\s\S]*?<\/article>/i.exec(source)?.[0]
        ?? /<div[^>]+class=["'][^"']*(?:entry-content|post-content|article-body|story-body)[^"']*["'][\s\S]*?<\/div>/i.exec(source)?.[0]
        ?? '';
      if (container) {
        const blocks = [...container.matchAll(/<(p|h2|h3|blockquote|figure|img)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi)]
          .map((m) => m[0]);
        const cleaned = blocks
          .map((block) => cleanBlock(block, baseUrl))
          .filter((block) => /<img\b/i.test(block) || htmlToText(block).length >= 40);
        const fallback = stripJunkSentences(stripFeedNoise(cleaned.join('\n')));
        if (htmlToText(fallback).length > htmlToText(html).length) html = fallback;
      }
    }
  }

  const withMedia = absolutizeLinks(stripTrackerImages(addMissedMedia(html, source, baseUrl, image)), baseUrl)
    // Пустая <figure> остаётся после того, как служебную картинку вырезали:
    // в статье это выглядит как пустая рамка в начале текста.
    .replace(/<figure>\s*<\/figure>\s*/gi, '');
  const textLength = htmlToText(html).length;
  return { title, html: withMedia, textLength, image };
}
