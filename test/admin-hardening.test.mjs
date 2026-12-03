// P2.28: админка — диалоги, защита от двойного клика, localStorage, пароль.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const js = readFileSync(path.join(ROOT, 'public/admin.js'), 'utf8');
const html = readFileSync(path.join(ROOT, 'public/admin.html'), 'utf8');

test('P2.28: нативных prompt/confirm больше нет', () => {
  assert.ok(!/\bprompt\(/.test(js), 'остался prompt');
  assert.ok(!/\bconfirm\(/.test(js), 'остался confirm');
  assert.ok(js.includes('function askAdminValue'), 'нет своего окна ввода');
  assert.ok(js.includes('function askAdminConfirm'), 'нет своего окна подтверждения');
});

test('P2.28: диалоги используют настоящие кнопки и закрываются', () => {
  const ask = js.slice(js.indexOf('function askAdminValue'), js.indexOf('async function act'));
  assert.ok(ask.includes('data-answer="cancel"'), 'нет кнопки отмены');
  assert.ok(ask.includes("event.key !== 'Escape'"), 'Escape не закрывает');
  // Поле пароля включается флагом secret: type="password" в шаблоне условный.
  assert.ok(ask.includes("secret ? 'password' : 'text'"), 'пароль вводится открытым текстом');
});

test('P2.28: двойной клик по действию не отправляет две команды', () => {
  const handler = js.slice(js.indexOf("$('#users').addEventListener"), js.indexOf("$('#create-btn')"));
  assert.ok(handler.includes('button.disabled = true'), 'кнопка не блокируется');
  assert.ok(handler.includes('await act('), 'действие не ожидается');
  assert.ok(handler.includes('finally'), 'кнопка не разблокируется');
});

test('P2.28: localStorage под try', () => {
  assert.ok(js.includes('try {\n  const savedTheme = localStorage.getItem'), 'чтение темы без try');
  assert.ok(js.includes('try { localStorage.setItem'), 'запись темы без try');
});

test('P2.28: пароль нового пользователя скрыт', () => {
  assert.ok(html.includes('id="new-pass" type="password"'), 'поле пароля открыто');
  assert.ok(html.includes('.admin-ask {'), 'нет стилей для диалогов');
});
