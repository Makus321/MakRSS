// Период обновления витрины берётся из настройки, а не из константы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshTtlMs } from '../lib/habr-now.mjs';

test('период витрины: значение из настроек', () => {
  assert.equal(refreshTtlMs(5), 5 * 60_000);
  assert.equal(refreshTtlMs(15), 15 * 60_000);
  assert.equal(refreshTtlMs(30), 30 * 60_000);
});

test('период витрины: не чаще пяти минут и не реже суток', () => {
  assert.equal(refreshTtlMs(1), 5 * 60_000, 'минимальный период — 5 минут');
  assert.equal(refreshTtlMs(0), 5 * 60_000);
  assert.equal(refreshTtlMs(-10), 5 * 60_000);
  assert.equal(refreshTtlMs(5000), 1440 * 60_000, 'максимум — сутки');
});

test('период витрины: мусор в настройке даёт запасные 5 минут', () => {
  assert.equal(refreshTtlMs(undefined), 5 * 60_000);
  assert.equal(refreshTtlMs(null), 5 * 60_000);
  assert.equal(refreshTtlMs('abc'), 5 * 60_000);
  assert.equal(refreshTtlMs(Number.NaN), 5 * 60_000);
});

test('период витрины: дробные минуты округляются', () => {
  assert.equal(refreshTtlMs(7.4), 7 * 60_000);
  assert.equal(refreshTtlMs(7.6), 8 * 60_000);
});
