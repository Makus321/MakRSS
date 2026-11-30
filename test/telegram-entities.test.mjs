// Тесты: порядок закрывающих тегов в тексте Telegram и экранирование атрибутов.
import test from 'node:test';
import assert from 'node:assert/strict';
import { telegramTextToHtml, parseBotUpdate } from '../lib/telegram.mjs';

test('вложенные сущности закрываются в обратном порядке (LIFO)', () => {
  // «жирный + курсив» на одном слове: правильный результат <b><i>слово</i></b>.
  const entities = [
    { type: 'bold', offset: 0, length: 5 },
    { type: 'italic', offset: 0, length: 5 },
  ];
  const html = telegramTextToHtml('слово', entities);
  assert.equal(html, '<b><i>слово</i></b>');
});

test('три вложенных сущности тоже закрываются изнутри наружу', () => {
  const entities = [
    { type: 'bold', offset: 0, length: 4 },
    { type: 'italic', offset: 0, length: 4 },
    { type: 'underline', offset: 0, length: 4 },
  ];
  const html = telegramTextToHtml('тест', entities);
  assert.equal(html, '<b><i><u>тест</u></i></b>');
});

test('соседние сущности: закрывающий раньше открывающего', () => {
  const entities = [
    { type: 'bold', offset: 0, length: 3 },
    { type: 'italic', offset: 3, length: 3 },
  ];
  const html = telegramTextToHtml('abcxyz', entities);
  assert.equal(html, '<b>abc</b><i>xyz</i>');
});

test('кавычка в ссылке не выходит из атрибута', () => {
  const entities = [{ type: 'text_link', offset: 0, length: 4, url: 'https://example.com/?q="onmouseover=' }];
  const html = telegramTextToHtml('тест', entities);
  assert.match(html, /&quot;/);
  assert.doesNotMatch(html, /href="[^"]*"onmouseover/);
});

test('текст поста не содержит HTML-сущностей', () => {
  const update = {
    channel_post: {
      message_id: 1,
      date: 1764000000,
      chat: { id: -1001234567890, type: 'channel', title: 'Канал', username: 'kanal' },
      text: 'a & b',
      entities: [],
    },
  };
  const parsed = parseBotUpdate(update);
  assert.equal(parsed.post.text, 'a & b');
});
