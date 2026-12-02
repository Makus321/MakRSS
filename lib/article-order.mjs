// Порядок в начале статьи: заголовок, затем заглавная картинка.
//
// Раньше картинка из og:image вставлялась перед <h1>, и статья открывалась
// фотографией без названия.

/**
 * Переставляет заголовок перед картинкой, если текст начинается с
 * `<figure><img …></figure>`, а сразу за ним идёт `<h1>…</h1>`.
 * В остальных случаях возвращает текст без изменений.
 */
export function headingBeforeHero(html) {
  const text = String(html ?? '');
  const found = /^(<figure>\s*<img\b[^>]*>\s*<\/figure>\s*)(<h1\b[\s\S]*?<\/h1>\s*)/i.exec(text);
  return found ? found[2] + found[1] + text.slice(found[0].length) : text;
}
