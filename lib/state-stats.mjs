// Статистика по лентам: отметки «прочитано» живут в отдельной карте state.read,
// а не в самих статьях. Раньше считалось по item.read, которого в данных нет,
// поэтому «непрочитанных» в админке всегда было столько же, сколько статей.

/**
 * @param {Array<{id: string}>} items статьи
 * @param {Record<string, number>|undefined} read карта «id → когда прочитано»
 * @returns {number} сколько статей не прочитано
 */
export function countUnread(items, read) {
  const marks = read && typeof read === 'object' ? read : {};
  let unread = 0;
  for (const item of Array.isArray(items) ? items : []) {
    if (!marks[item?.id]) unread += 1;
  }
  return unread;
}
