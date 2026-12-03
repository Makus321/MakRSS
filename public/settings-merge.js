/**
 * Слияние настроек с сервера с текущими.
 *
 * Раньше клиент делал `state.settings = payload.settings`: если сервер отвечал
 * без настроек (или отдавал null), весь остальной код падал на
 * `settings.defaultLines`. Здесь берём только объект, только известные поля и
 * приводим числа к разумным значениям.
 *
 * @param {object} base текущие настройки (значения по умолчанию)
 * @param {object} incoming ответ сервера — `{ settings: {...} }` или сами настройки
 * @returns {object} новые настройки (base не меняется)
 */
export function mergeSettings(base, incoming) {
  const source = incoming && typeof incoming === 'object' && !Array.isArray(incoming)
    ? (incoming.settings ?? incoming)
    : null;
  const current = base && typeof base === 'object' && !Array.isArray(base) ? base : {};
  if (!source || typeof source !== 'object' || Array.isArray(source)) return { ...current };

  const next = { ...current };
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    next[key] = value;
  }

  const clamp = (value, min, max, fallback) => {
    const num = Number(value);
    return Number.isFinite(num) ? Math.min(max, Math.max(min, Math.round(num))) : fallback;
  };
  next.defaultLines = clamp(next.defaultLines, 1, 12, 4);
  next.defaultWidth = clamp(next.defaultWidth, 40, 100, 100);
  if (!next.telegram || typeof next.telegram !== 'object' || Array.isArray(next.telegram)) next.telegram = {};
  if (next.fever !== null && (typeof next.fever !== 'object' || Array.isArray(next.fever))) {
    next.fever = current.fever ?? null;
  }
  return next;
}
