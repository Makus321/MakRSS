// P2.16: ссылка на канал, id поста, цитата и границы сущностей.
import test from 'node:test';
import assert from 'node:assert/strict';
import { telegramChannelFromUrl, parseTelegramChannel, telegramTextToHtml } from '../lib/telegram.mjs';

const idFactory = (feedId, link) => `${feedId}:${link}`;

test('P2.16: chat.me не считается ссылкой на Telegram', () => {
  assert.equal(telegramChannelFromUrl('https://chat.me/abcdefg'), null, 'чужой сайт принят за канал');
  assert.equal(telegramChannelFromUrl('https://t.me/abcdefg'), 'abcdefg');
  assert.equal(telegramChannelFromUrl('t.me/abcdefg'), 'abcdefg');
  assert.equal(telegramChannelFromUrl('ещё текст https://t.me/s/abcdefg?before=5'), 'abcdefg');
});

test('P2.16: служебные ссылки не становятся каналом', () => {
  for (const url of ['https://t.me/joinchat/abcdef', 'https://t.me/share/url', 'https://t.me/s/iv']) {
    assert.equal(telegramChannelFromUrl(url), null, 'служебная ссылка принята за канал: ' + url);
  }
});

const page = (posts) => `<html><body><div class="tgme_channel_info_header_title"><span>Канал</span></div>${posts}</body></html>`;

test('P2.16: пост без числового id не создаёт ссылку /NaN', () => {
  const html = page(`
    <div class="tgme_widget_message" data-post="kanal/abc"><div class="tgme_widget_message_text">Плохой</div></div>
    <div class="tgme_widget_message" data-post="kanal/42"><div class="tgme_widget_message_text">Хороший</div></div>`);
  const parsed = parseTelegramChannel(html, 'https://t.me/kanal', 'f1', idFactory);
  assert.equal(parsed.items.length, 1, 'пост без id не отфильтрован');
  assert.match(parsed.items[0].link, /\/42$/);
  assert.ok(Number.isFinite(parsed.items[0].messageId));
});

test('P2.16: без цитаты основной текст не дублируется', () => {
  const html = page(`
    <div class="tgme_widget_message" data-post="kanal/7">
      <div class="tgme_widget_message_text js-message_text">Основной текст поста</div>
    </div>`);
  const parsed = parseTelegramChannel(html, 'https://t.me/kanal', 'f1', idFactory);
  const content = parsed.items[0].content;
  assert.equal((content.match(/Основной текст поста/g) || []).length, 1, 'текст повторился: ' + content);
  assert.ok(!content.includes('<blockquote>'), 'появилась пустая цитата');
});

test('P2.16: цитата отдельной врезкой, текст — один раз', () => {
  const html = page(`
    <div class="tgme_widget_message" data-post="kanal/8">
      <a class="tgme_widget_message_reply" href="https://t.me/kanal/5">
        <span class="tgme_widget_message_author_name">Автор</span>
        <div class="tgme_widget_message_text">Цитируемый текст</div>
      </a>
      <div class="tgme_widget_message_text js-message_text">Ответ на цитату</div>
    </div>`);
  const parsed = parseTelegramChannel(html, 'https://t.me/kanal', 'f1', idFactory);
  const content = parsed.items[0].content;
  assert.ok(content.includes('<blockquote>'), 'нет цитаты');
  assert.equal((content.match(/Цитируемый текст/g) || []).length, 1);
  assert.equal((content.match(/Ответ на цитату/g) || []).length, 1);
});

test('P2.16: отрицательные и выходящие за текст смещения не ломают разметку', () => {
  const text = 'Привет мир';
  const out = telegramTextToHtml(text, [
    { type: 'bold', offset: -5, length: 3 },
    { type: 'italic', offset: 3, length: 500 },
  ]);
  assert.equal((out.match(/<i>/g) || []).length, 1, 'теги разъехались: ' + out);
  assert.equal((out.match(/<\/i>/g) || []).length, 1, 'теги разъехались: ' + out);
  // Теги стоят внутри текста, поэтому сравниваем содержимое без разметки.
  assert.equal(out.replace(/<\/?[ibu]>/g, ''), 'Привет мир', 'текст потерян или переставлен');
});