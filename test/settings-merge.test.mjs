// P2.24: настройки с сервера не подменяют объект целиком.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeSettings } from '../public/settings-merge.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

const base = { authEnabled: false, fetchFull: true, defaultLines: 4, defaultWidth: 100, telegram: {}, fever: null };

test('P2.24: пустой ответ не ломает настройки', () => {
  for (const payload of [null, undefined, {}, { settings: null }, { settings: [] }, 'мусор']) {
    const result = mergeSettings(base, payload);
    assert.equal(result.defaultLines, 4, 'потеряны значения по умолчанию для ' + JSON.stringify(payload));
    assert.deepEqual(result.telegram, {});
  }
});

test('P2.24: известные поля применяются, остальные сохраняются', () => {
  const result = mergeSettings(base, { settings: { defaultLines: 6, user: 'Иван' } });
  assert.equal(result.defaultLines, 6);
  assert.equal(result.user, 'Иван');
  assert.equal(result.defaultWidth, 100, 'потерялось значение по умолчанию');
});

test('P2.24: «lines: много» не превращается в NaN', () => {
  const result = mergeSettings(base, { settings: { defaultLines: 'много', defaultWidth: 999 } });
  assert.equal(result.defaultLines, 4);
  assert.equal(result.defaultWidth, 100);
});

test('P2.24: телеграм и Fever не становятся массивами', () => {
  const result = mergeSettings(base, { settings: { telegram: [], fever: 'токен' } });
  assert.deepEqual(result.telegram, {});
  assert.equal(result.fever, null);
});

test('P2.24: исходный объект не мутируется', () => {
  const snapshot = JSON.stringify(base);
  mergeSettings(base, { settings: { defaultLines: 9 } });
  assert.equal(JSON.stringify(base), snapshot);
});

test('P2.24: клиент использует общий модуль', () => {
  assert.ok(app.includes("from './settings-merge.js'"), 'нет импорта');
  assert.ok(app.includes('mergeSettings(state.settings, payload)'), 'настройки подменяются целиком');
  assert.ok(!'state.settings = payload.settings;'.split('\n').some((line) => app.includes(line)), 'осталось прямое присваивание');
});
