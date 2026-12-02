// Сверка статей по ссылке: одна и та же статья может лежать и в обычной ленте
// Хабра, и в блоке «Читают сейчас». Отметки «прочитано» не должны расходиться.

/**
 * Ключ статьи для сверки копий: схема, www и хвостовой слэш не важны.
 *
 * Регистр понижаем ТОЛЬКО у хоста: путь в адресе зависит от регистра
 * (/Article и /article — разные страницы), и раньше ключи склеивались,
 * из-за чего две разные статьи считались одной. Порт тоже важен:
 * site.com:8080/a и site.com/a — разные адреса.
 */
export function linkKey(url) {
  try {
    const parsed = new URL(String(url ?? ''));
    if (!/^https?:$/i.test(parsed.protocol)) return '';
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    const port = parsed.port ? `:${parsed.port}` : '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${host}${port}${pathname}${parsed.search}`;
  } catch {
    return '';
  }
}

/** Все статьи из списков, чьи ссылки совпали с набором ключей. */
export function itemsWithLinks(lists, keys) {
  const found = [];
  if (!keys || !keys.size) return found;
  for (const list of lists) {
    for (const item of list ?? []) {
      if (!item?.link) continue;
      if (keys.has(linkKey(item.link))) found.push(item);
    }
  }
  return found;
}
