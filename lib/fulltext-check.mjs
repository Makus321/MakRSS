// Сравнение текста страницы с текстом ленты: годится ли докачанный текст.
//
// Раньше требовалось «страница не короче 90% ленты», иначе докачка считалась
// неудачей. У многих сайтов лента отдаёт текст с лидом и подзаголовком, поэтому
// страница законно выходит короче — читалка ругалась «текст короче» на нормальных
// статьях (например, у iXBT: 1 431 против 1 627 символов).

/** Минимальная доля длины ленты, при которой текст страницы уже считается своим. */
const SAME_LENGTH_RATIO = 0.9;
/** Доля для случая «это та же статья, просто лента длиннее». */
const SAME_ARTICLE_RATIO = 0.5;
/** Сколько символов начала сравниваем, чтобы понять «та же статья». */
const HEAD_CHARS = 40;

/**
 * @param {string} feedText текст из ленты
 * @param {string} pageText текст, разобранный со страницы
 * @returns {{accept: boolean, reason: string, ratio: number}}
 */
export function fullTextVerdict(feedText, pageText) {
  const feed = String(feedText ?? '');
  const page = String(pageText ?? '');
  if (!feed.trim()) return { accept: true, reason: 'нет текста ленты', ratio: 1 };
  if (!page.trim()) return { accept: false, reason: 'пустой текст страницы', ratio: 0 };
  const ratio = page.length / feed.length;
  if (ratio >= SAME_LENGTH_RATIO) return { accept: true, reason: 'не короче ленты', ratio };
  const feedHead = feed.trim().slice(0, HEAD_CHARS);
  const pageHead = page.trim().slice(0, HEAD_CHARS);
  const sameArticle = Boolean(feedHead)
    && (pageHead === feedHead || page.includes(feedHead) || feed.includes(pageHead));
  if (sameArticle && ratio >= SAME_ARTICLE_RATIO) return { accept: true, reason: 'та же статья', ratio };
  return { accept: false, reason: 'страница короче текста ленты', ratio };
}
