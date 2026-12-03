#!/usr/bin/env node
// Один номер сборки на всё: адрес app.js, адрес style.css, имя кэша оболочки
// в sw.js и метка shell-version в index.html.
//
//   node tools/bump-version.mjs            поднять номер на 1
//   node tools/bump-version.mjs --check    показать текущий номер
//   node tools/bump-version.mjs --set 560  выставить конкретный номер
//
// Раньше счётчиков было три (клиент, стили, кэш), и они росли вместе, но
// начинались с разных чисел — в подвале и в отчётах это путало. Теперь номер
// один: источник правды — public/index.html (app.js?v=NNN), всё остальное
// выводится из него.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX = path.join(ROOT, 'public', 'index.html');
const SW = path.join(ROOT, 'public', 'sw.js');

const args = process.argv.slice(2);
const check = args.includes('--check');

const getNum = (flag) => {
  const at = args.indexOf(flag);
  if (at < 0) return null;
  const raw = args[at + 1] ?? '';
  const value = Number.parseInt(raw, 10);
  // Флаг передали, а число не разобралось: молча поднимать на единицу нельзя —
  // человек ждал конкретный номер.
  if (!Number.isFinite(value) || value <= 0) {
    console.error(`${flag}: нужно положительное целое число, получено «${raw}»`);
    process.exit(1);
  }
  return value;
};

if (args.includes('--style')) {
  console.error('--style больше не нужен: номер сборки один на клиент, стили и кэш оболочки');
  process.exit(1);
}

const index = await readFile(INDEX, 'utf8');
const sw = await readFile(SW, 'utf8');

const appMatch = /app\.js\?v=(\d+)/.exec(index);
if (!appMatch) {
  console.error('не нашёл номер сборки: проверьте public/index.html (app.js?v=NNN)');
  process.exit(1);
}
const current = Number(appMatch[1]);

if (check) {
  console.log(`номер сборки: ${current}`);
  process.exit(0);
}

const next = getNum('--set') ?? current + 1;

const nextIndex = index
  .replace(/app\.js\?v=\d+/, `app.js?v=${next}`)
  .replace(/style\.css\?v=\d+/, `style.css?v=${next}`)
  // Метка версии оболочки должна совпадать с CACHE в sw.js: по ней страница
  // понимает, что уже получила свежие файлы, и не перезагружается зря.
  .replace(/(<meta name="shell-version" content=")\d+(")/, `$1${next}$2`);
const nextSw = sw.replace(/const CACHE = 'rss-shell-v\d+'/, `const CACHE = 'rss-shell-v${next}'`);

if (!/app\.js\?v=\d+/.test(nextIndex) || !/style\.css\?v=\d+/.test(nextIndex)) {
  console.error('в index.html не нашлись адреса app.js/style.css');
  process.exit(1);
}
if (!/const CACHE = 'rss-shell-v\d+'/.test(nextSw)) {
  console.error('в sw.js не нашлось имя кэша');
  process.exit(1);
}

await writeFile(INDEX, nextIndex, 'utf8');
await writeFile(SW, nextSw, 'utf8');

console.log(`было:  сборка ${current}`);
console.log(`стало: сборка ${next} (клиент, стили, кэш оболочки)`);
