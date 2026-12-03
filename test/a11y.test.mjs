// P3.3: доступность — роли окон, объявления статуса, видимый фокус.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const offline = readFileSync(path.join(ROOT, 'public/offline.html'), 'utf8');

const modals = ['confirm-modal', 'prompt-modal', 'settings-modal', 'filters-modal', 'add-modal', 'login-modal', 'lightbox'];

test('P3.3: каждое окно объявлено как модальный диалог', () => {
  for (const id of modals) {
    const at = html.indexOf(`id="${id}"`);
    assert.ok(at > 0, 'нет окна: ' + id);
    const tag = html.slice(html.lastIndexOf('<', at), html.indexOf('>', at) + 1);
    assert.ok(tag.includes('role="dialog"'), 'нет role=dialog: ' + id);
    assert.ok(tag.includes('aria-modal="true"'), 'нет aria-modal: ' + id);
    assert.ok(/aria-(labelledby|label)=/.test(tag), 'нет подписи для скринридера: ' + id);
  }
});

test('P3.3: aria-labelledby ссылается на существующий заголовок', () => {
  for (const match of html.matchAll(/aria-labelledby="([^"]+)"/g)) {
    const id = match[1];
    assert.ok(html.includes(`id="${id}"`), 'нет элемента с id=' + id);
  }
});

test('P3.3: статусы объявляются скринридером', () => {
  assert.match(html, /id="toast" role="status" aria-live="polite"/, 'тост не объявляется');
  assert.match(html, /id="add-result" role="status"/, 'результат добавления ленты не объявляется');
  assert.match(html, /id="login-error" role="alert"/, 'ошибка входа не объявляется');
  assert.match(offline, /id="status" role="status" aria-live="polite"/, 'статус страницы «нет связи» не объявляется');
});

test('P3.3: у поля в окне ввода есть подпись', () => {
  const prompt = html.slice(html.indexOf('id="prompt-modal"'), html.indexOf('id="settings-modal"'));
  assert.ok(prompt.includes('<label class="row-line">Значение'), 'поле без подписи');
});

test('P3.3: видимый фокус на странице «нет связи»', () => {
  assert.ok(offline.includes('button:focus-visible'), 'нет стиля фокуса');
  assert.ok(offline.includes('prefers-reduced-motion'), 'нет учёта уменьшения анимации');
});
