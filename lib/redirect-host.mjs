// Хост для перевода http → https.
//
// Host приходит от клиента, и строить из него адрес редиректа нельзя: запрос
// с «Host: evil.com» получал 301 на чужой домен (open redirect, к тому же
// кэшируемый). Домен берём только из PUBLIC_HOST — если он не задан, честно
// отвечаем ошибкой, а не угадываем.

/**
 * @param {string} publicHost значение PUBLIC_HOST из окружения
 * @returns {string|null} hostname или null, если настройка пуста/некорректна
 */
export function redirectHost(publicHost) {
  const raw = String(publicHost ?? '').trim();
  if (!raw) return null;
  // Разрешаем «домен», «домен:порт» и необязательную схему https:// — но не путь.
  const value = raw.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(value)) return null;
  try {
    return new URL('https://' + value).hostname;
  } catch {
    return null;
  }
}
