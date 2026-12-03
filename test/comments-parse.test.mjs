// P2.19: разбор комментариев — JSON, глубина ветвей, «есть ещё».
import test from 'node:test';
import assert from 'node:assert/strict';
import { commentsProviderFor, loadHabr } from '../lib/comments.mjs';

/** Заглушка httpGet: отдаёт заранее заданные ответы по порядку. */
const stub = (...replies) => {
  let i = 0;
  return async () => {
    const reply = replies[Math.min(i, replies.length - 1)];
    i += 1;
    return { ok: true, status: 200, text: typeof reply === 'string' ? reply : JSON.stringify(reply), contentType: 'application/json' };
  };
};

test('P2.19: Tolstoy отдаёт ветку глубже трёх уровней', async () => {
  const chain = (depth) => ({
    id: 100 + depth,
    user: { name: 'Автор' },
    text_template: `уровень ${depth}`,
    answer_comment: depth < 5 ? chain(depth + 1) : null,
  });
  const payload = { data: { chat: { url: 'https://mobile-review.com/x', count_comment_all: 6 }, comments: [chain(0)] } };
  const provider = commentsProviderFor({ url: 'https://mobile-review.com/feed' }, { link: 'https://mobile-review.com/x' });
  assert.ok(provider, 'провайдер не найден');
  const result = await provider.load(stub(payload));
  let node = result.threads[0];
  let levels = 1;
  while (node.children.length) { node = node.children[0]; levels += 1; }
  assert.equal(levels, 6, 'ветка оборвалась на уровне ' + levels);
});

test('P2.19: цикл в ответах Tolstoy не вешает разбор', async () => {
  const inner = { id: 1, user: { name: 'A' }, text_template: 'текст', answer_comment: null };
  const payload = { data: { chat: { url: 'https://mobile-review.com/y' }, comments: [{ ...inner, answer_comment: { ...inner } }] } };
  const provider = commentsProviderFor({ url: 'https://mobile-review.com/feed' }, { link: 'https://mobile-review.com/y' });
  const result = await provider.load(stub(payload));
  assert.equal(result.threads.length, 1);
  const child = result.threads[0].children[0];
  assert.ok(child, 'первый ответ потерян');
  assert.equal(child.children.length, 0, 'цикл не остановлен на втором уровне');
});

test('P2.19: не-JSON от счётчика Хабра даёт понятную ошибку', async () => {
  const provider = commentsProviderFor({ url: 'https://habr.com/ru/rss/' }, { link: 'https://habr.com/ru/articles/123456/' });
  await assert.rejects(() => provider.count(stub('<html>ошибка</html>')), /не JSON/);
});

test('P2.19: Хабр разбирает ответ API', async () => {
  const payload = {
    comments: {
      1: { id: '1', timePublished: '2026-12-01T10:00:00Z', message: '<p>первый</p>', author: { alias: 'a' }, children: ['2'] },
      2: { id: '2', parentId: '1', timePublished: '2026-12-01T10:05:00Z', message: '<p>ответ</p>', author: { alias: 'b' }, children: [] },
    },
    threads: ['1'],
  };
  const result = await loadHabr('123456', stub(payload, { statistics: { commentsCount: 2 } }));
  assert.equal(result.count, 2);
  assert.equal(result.total, 2);
  assert.equal(result.threads[0].children.length, 1);
});