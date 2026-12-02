// Докачка полного текста: когда страница «короче ленты», а когда это та же статья.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fullTextVerdict } from '../lib/fulltext-check.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('полный текст страницы принимается всегда', () => {
  const verdict = fullTextVerdict('короткий текст', 'короткий текст и ещё много подробностей статьи');
  assert.equal(verdict.accept, true);
  assert.equal(verdict.reason, 'не короче ленты');
});

test('страница на 12% короче ленты, но это та же статья (случай iXBT)', () => {
  const feed = 'Новые контейнеры отличаются увеличенной вместимостью и усовершенствованной системой защиты. '
    + '«Росатом» запустил серийное производство транспортно-упаковочных комплектов нового поколения ТУК-137Т.';
  const page = '«Росатом» запустил серийное производство транспортно-упаковочных комплектов нового поколения ТУК-137Т. '
    + 'Комплекты предназначены для перевозки отработавшего ядерного топлива.';
  const verdict = fullTextVerdict(feed, page);
  assert.equal(verdict.accept, true, 'нормальная статья отвергнута: ' + verdict.reason);
  assert.equal(verdict.reason, 'та же статья');
  assert.ok(verdict.ratio > 0.5 && verdict.ratio < 0.9);
});

test('чужая страница (меню, ошибка) не принимается', () => {
  const feed = 'Длинный текст статьи про ядерные контейнеры и их устройство. '.repeat(20);
  const page = 'Главная Новости Статьи Контакты Войти Регистрация';
  const verdict = fullTextVerdict(feed, page);
  assert.equal(verdict.accept, false);
  assert.equal(verdict.reason, 'страница короче текста ленты');
});

test('пустая страница не принимается, пустая лента — принимается', () => {
  assert.equal(fullTextVerdict('какой-то текст', '').accept, false);
  assert.equal(fullTextVerdict('', 'текст со страницы').accept, true);
});

test('ядро использует общее решение и молчит при отказе', () => {
  const core = readFileSync(path.join(ROOT, 'reader-core.mjs'), 'utf8');
  assert.ok(core.includes('fullTextVerdict(knownText, freshText)'), 'проверка не вынесена в функцию');
  assert.ok(core.includes('silent: true'), 'отказ не помечен как тихий');
  assert.ok(!core.includes('freshText.length < knownText.length * 0.9'), 'осталась старая проверка 90%');
});