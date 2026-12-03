// Отметки прочитанных комментариев: набор id на статью, а не «водяной знак».
//
// Раньше хранилось одно число «дочитано до id N», и всё, что меньше, считалось
// прочитанным — включая комментарии в ветках, до которых человек не доходил.
// Теперь помним конкретные id, а живут они в самой статье: удалили статью при
// чистке — вместе с ней ушли и отметки, отдельного хранилища нет.

/** Сколько id комментариев держим на статью: старые всё равно уйдут со статьёй. */
export const SEEN_IDS_LIMIT = 500;

/** Приводит сохранённое значение к массиву положительных чисел без повторов. */
export function normaliseSeenIds(value) {
  const source = Array.isArray(value) ? value : [];
  const set = new Set();
  for (const raw of source) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) set.add(Math.trunc(num));
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Добавляет прочитанные id к статье (мутирует запись статьи).
 * @returns {{ added: number, max: number, total: number }}
 */
export function appendSeenIds(item, ids, limit = SEEN_IDS_LIMIT) {
  const before = normaliseSeenIds(item?.commentsSeenIds);
  const set = new Set(before);
  for (const raw of Array.isArray(ids) ? ids : [ids]) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) set.add(Math.trunc(num));
  }
  const sorted = [...set].sort((a, b) => a - b);
  // Держим самые новые: счётчики Хабра растут со временем, старые id уже не нужны.
  const kept = sorted.slice(-Math.max(1, limit));
  if (item) item.commentsSeenIds = kept;
  const max = kept.length ? kept[kept.length - 1] : 0;
  if (item && max > (Number(item.commentsSeenMaxId) || 0)) item.commentsSeenMaxId = max;
  return { added: kept.length - before.length, max, total: kept.length };
}

/**
 * Комментарии, которых нет в наборе прочитанных.
 * `legacyMax` — отметка прежнего формата («дочитано до id N»): пока набор пуст,
 * работаем по ней, чтобы после обновления старые отметки не «вспыхнули» снова.
 */
export function collectNewIds(threads, seenIds, legacyMax = 0) {
  const seen = new Set(normaliseSeenIds(seenIds));
  const limit = Number(legacyMax) > 0 ? Math.trunc(Number(legacyMax)) : 0;
  const useLegacy = seen.size === 0 && limit > 0;
  const out = [];
  const walk = (nodes) => {
    for (const node of nodes ?? []) {
      const num = Number(node?.id);
      if (Number.isFinite(num)) {
        const known = seen.has(Math.trunc(num)) || (useLegacy && Math.trunc(num) <= limit);
        if (!known) out.push(String(node.id));
      }
      walk(node?.children);
    }
  };
  walk(threads);
  return out;
}

/** Все id комментариев из дерева — нужны для команды «отметить прочитанными всё». */
export function allCommentIds(threads) {
  const out = [];
  const walk = (nodes) => {
    for (const node of nodes ?? []) {
      const num = Number(node?.id);
      if (Number.isFinite(num)) out.push(Math.trunc(num));
      walk(node?.children);
    }
  };
  walk(threads);
  return out;
}
