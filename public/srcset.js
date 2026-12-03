/**
 * Разбор `srcset` на кандидатов.
 *
 * Простой `value.split(',')` ломается на адресах с запятой — а они бывают:
 * data-URL (`data:image/png;base64,…`) и адреса вида `/img/a,b.jpg`.
 * Разбираем как в спецификации: адрес — до первого пробела, затем дескрипторы
 * (1x, 480w) до запятой, которая и разделяет кандидатов.
 *
 * @param {string} value значение атрибута srcset
 * @returns {string[]} кандидаты в исходном виде, без пустых
 */
export function splitSrcset(value) {
  const text = String(value ?? '');
  const parts = [];
  let i = 0;
  while (i < text.length) {
    // Пропускаем разделители: запятые и пробелы между кандидатами.
    while (i < text.length && (text[i] === ',' || /[\s]/.test(text[i]))) i += 1;
    if (i >= text.length) break;

    let url = '';
    while (i < text.length && !/\s/.test(text[i])) {
      url += text[i];
      i += 1;
    }
    // Запятые в конце адреса — это уже разделители кандидатов.
    url = url.replace(/,+$/, '');

    let descriptor = '';
    while (i < text.length && text[i] !== ',') {
      descriptor += text[i];
      i += 1;
    }
    if (i < text.length) i += 1;   // съедаем запятую-разделитель

    const trimmed = descriptor.trim();
    const item = trimmed ? `${url} ${trimmed}` : url;
    // Отбрасываем мусорные кандидаты: сервер мог сохранить остаток сущности
    // (\u0026#10; — перевод строки в разметке Хабра) или управляющий символ.
    // Браузер шёл по такому адресу и показывал битую картинку рядом с настоящей.
    if (!url || /&#|&amp;|[\u0000-\u001f]/.test(url)) continue;
    if (item.trim()) parts.push(item.trim());
  }
  return parts;
}
