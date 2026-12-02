// Волна 3, часть 4–5: P1.17–P1.19 (бот), P1.23 (traffic), P1.25 (комментарии), P1.27 (парсеры).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrubBotToken } from '../lib/telegram.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const core = read('reader-core.mjs');

test('P1.19: токен бота не попадает в текст ошибки', () => {
  const secret = 'bot123456:AAHfakeTokenValue_1234567890';
  assert.ok(!scrubBotToken(`fetch failed for ${secret}/getMe`).includes('AAHfakeTokenValue'));
  assert.ok(scrubBotToken(`fetch failed for ${secret}`).includes('bot<скрыт>'));
});

test('P1.19: getFile с таймаутом и проверкой статуса', () => {
  const at = core.indexOf('getFile?file_id=');
  assert.ok(at > 0, 'нет вызова getFile');
  const block = core.slice(Math.max(0, at - 400), at + 700);
  assert.ok(block.includes('safeFetch('), 'getFile без safeFetch');
  assert.ok(block.includes('AbortSignal.timeout'), 'getFile без таймаута');
  assert.ok(block.includes('infoResponse.ok'), 'getFile без проверки статуса');
});

test('P1.18: канал бота не делает HTTP-запрос', () => {
  const start = core.indexOf('async function refreshFeed');
  const body = core.slice(start, start + 2000);
  const botCheck = body.indexOf("feed.kind === 'telegram-bot'");
  const httpCall = body.indexOf('httpGet(requestUrl');
  assert.ok(botCheck > 0, 'нет раннего выхода для канала бота');
  assert.ok(botCheck < httpCall, 'проверка стоит после HTTP-запроса');
});

test('P1.17: цикл бота не падает на ошибке сети и снимает таймер', () => {
  const start = core.indexOf('async function startTelegramBot');
  const body = core.slice(start, start + 2600);
  assert.ok(body.includes('.catch((err) => ({ ok: false'), 'ошибка сети не обрабатывается');
  assert.ok(body.includes('botRestartTimer'), 'таймер перезапуска не отслеживается');
  // Ядро теперь фабрика: stop() объявлена без export, внутри createCore().
  const stopStart = core.indexOf('function stop() {');
  assert.ok(core.slice(stopStart, stopStart + 700).includes('botRestartTimer'), 'stop() не снимает таймер перезапуска');
});

test('P1.23: ключ статистики ограничен', () => {
  const traffic = read('lib/traffic.mjs');
  assert.ok(traffic.includes('.slice(0, 120)'), 'длина ключа не ограничена');
  assert.ok(traffic.includes('.slice(0, 8)'), 'число параметров не ограничено');
});

test('P1.25: дерево комментариев без циклов и без прототипа', () => {
  const comments = read('lib/comments.mjs');
  assert.ok(comments.includes('Object.hasOwn(comments, key)'), 'нет проверки собственного ключа');
  assert.ok(comments.includes('visited'), 'нет защиты от циклов');
  assert.ok(comments.includes("comment.parent !== comment.id"), 'parent === id не обрабатывается');
  assert.ok(comments.includes('Object.create(null)'), 'карта ЖЖ с прототипом');
});

test('P1.27: парсеры не обрывают очистку на первом промахе', () => {
  const readability = read('lib/readability.mjs');
  const junkAt = readability.indexOf('function stripJunkBlocks');
  assert.ok(junkAt > 0, 'нет stripJunkBlocks');
  const junk = readability.slice(junkAt, junkAt + 2500);
  assert.ok(junk.includes('from = blockStart + 1'), 'stripJunkBlocks обрывает цикл');
  assert.ok(!junk.includes('if (end - start > JUNK_MAX_BYTES) break;'), 'остался break на большой обёртке');
  const headingAt = readability.indexOf('function stripHeadingSections');
  assert.ok(headingAt > 0, 'нет stripHeadingSections');
  const heading = readability.slice(headingAt, headingAt + 2000);
  assert.ok(heading.includes('from = heading.index + 1'), 'рубрики не ищутся дальше');
  assert.ok(read('lib/telegram.mjs').includes('seenPosts'), 'нет Set для позиций постов');
});