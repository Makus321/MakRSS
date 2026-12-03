// Комментарии к статьям.
//
// Поддержаны два сайта:
//  * Хабр — открытый JSON-API https://habr.com/kek/v2/articles/<id>/comments/;
//  * Mobile-Review — обычный WordPress с открытым REST API
//    (/all/wp-json/wp/v2/comments?post=<id>), идентификатор статьи находим по слагу.
// Для остальных сайтов провайдер не находится, и кнопка не показывается.

import { sanitizeHtml } from './readability.mjs';

const HABR_COMMENTS = (id, limit) => `https://habr.com/kek/v2/articles/${id}/comments/?fl=ru&hl=ru&sort=asc&withDeleted=false&offset=0&limit=${limit}`;
const HABR_ARTICLE = (id) => `https://habr.com/kek/v2/articles/${id}/?fl=ru&hl=ru`;

// Mobile-Review — WordPress с открытым REST API (живёт под /all/).
const WP_API = 'https://mobile-review.com/all/wp-json/wp/v2';

// Tolstoy Comments — виджет комментариев, который стоит на Mobile-Review.
// У него есть обычный REST-адрес, который отдаёт и число комментариев, и сами
// комментарии: /api/chatpage/first?siteid=<сайт>&url=<адрес статьи>&format=1
const TOLSTOY_API = 'https://web.tolstoycomments.com/api/chatpage/first';
const TOLSTOY_SITES = { 'mobile-review.com': 4388 };

/** Хост ссылки: домен проверяем по hostname, а не поиском подстроки во всём адресе. */
const hostOf = (link) => {
  try { return new URL(String(link ?? '')).hostname.toLowerCase(); } catch { return ''; }
};

function tolstoySiteFor(link) {
  try {
    const host = new URL(link).hostname.replace(/^www\./, '');
    return TOLSTOY_SITES[host] ?? null;
  } catch { return null; }
}

/** Tolstoy присылает текст с экранированными сущностями — раскрываем основные. */
// Текст комментария чистим тем же санитайзером, что и статьи: раньше он уходил
// в html как пришёл с сайта, то есть с любыми on* и javascript:.
const decodeEntities = (html) => String(html ?? '')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#0?39;|&apos;/g, "'")
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&');

const tolstoyUrl = (siteid, link) =>
  `${TOLSTOY_API}?siteid=${siteid}&hash=null&url=${encodeURIComponent(link)}&sort=0&format=1`;

async function tolstoyFetch(link, httpGet) {
  const siteid = tolstoySiteFor(link);
  if (!siteid) throw new Error('сайт не поддерживается');
  const res = await httpGet(tolstoyUrl(siteid, link), { accept: 'application/json', timeout: 25000 });
  if (!res.ok) throw new Error(`Tolstoy вернул HTTP ${res.status}`);
  let payload;
  try { payload = JSON.parse(res.text); } catch { throw new Error('Tolstoy вернул не JSON'); }
  return payload?.data ?? {};
}

/** Только число комментариев — для счётчика в шапке статьи. */
async function loadTolstoyCount(link, httpGet) {
  const data = await tolstoyFetch(link, httpGet);
  const total = Number(data?.chat?.count_comment_all);
  if (!Number.isFinite(total)) throw new Error('счётчик комментариев не найден');
  return total;
}

/** Ветки комментариев: корневые плюс первый ответ на каждый. */
async function loadTolstoy(link, httpGet) {
  const data = await tolstoyFetch(link, httpGet);
  const chat = data.chat ?? {};
  const list = Array.isArray(data.comments) ? data.comments : [];
  // Цепочка ответов у Tolstoy бывает длиннее трёх: раньше всё глубже
  // отбрасывалось, и ветка обрывалась на середине. Ограничиваем разумной
  // глубиной и защищаемся от цикла в данных.
  const toNode = (comment, depth, seen = new Set()) => ({
    id: String(comment.id),
    depth,
    author: comment.user?.name || comment.user?.nick || 'гость',
    isPostAuthor: Boolean(comment.user?.admin),
    date: comment.data_create ?? null,
    score: Number(comment.raiting?.val) || 0,
    votes: Number(comment.raiting?.val) || 0,
    html: sanitizeHtml(
      decodeEntities(String(comment.text_template ?? '').replace(/<br\s*\/?>/gi, '<br>')),
      chat.url ?? link,
    ),
    children: comment.answer_comment && depth < 8 && !seen.has(String(comment.answer_comment.id))
      ? [toNode({ ...comment.answer_comment, answer_comment: comment.answer_comment.answer_comment }, depth + 1,
        new Set([...seen, String(comment.id)]))].filter(Boolean)
      : [],
  });
  const threads = list.map((comment) => toNode(comment, 0));
  return {
    provider: 'tolstoy',
    providerTitle: 'Обсуждение на сайте',
    articleId: String(chat.hash ?? ''),
    articleUrl: chat.url ?? link,
    total: Number(chat.count_comment_all) || countNodes(threads),
    count: countNodes(threads),
    threads,
  };
}

/** Слаг статьи из адреса вида …/all/articles/<раздел>/<слаг>/ */
function wpSlugOf(link) {
  try {
    const parts = new URL(link).pathname.split('/').filter(Boolean);
    return parts.at(-1) ?? '';
  } catch {
    return '';
  }
}

const wpText = (html) => String(html ?? '').trim();

async function loadWpComments(link, httpGet) {
  const slug = wpSlugOf(link);
  if (!slug) throw new Error('не разобрать адрес статьи');
  const found = await httpGet(`${WP_API}/posts?slug=${encodeURIComponent(slug)}&_fields=id,link`, { accept: 'application/json', timeout: 20000 });
  if (!found.ok) throw new Error(`Сайт вернул HTTP ${found.status}`);
  let posts;
  try { posts = JSON.parse(found.text); } catch { throw new Error('Сайт вернул не JSON'); }
  const post = Array.isArray(posts) ? posts[0] : null;
  if (!post?.id) throw new Error('статья не найдена в API сайта');

  const res = await httpGet(`${WP_API}/comments?post=${post.id}&per_page=100&orderby=date&order=asc`, { accept: 'application/json', timeout: 25000 });
  if (!res.ok) throw new Error(`Комментарии: HTTP ${res.status}`);
  let list;
  try { list = JSON.parse(res.text); } catch { throw new Error('Комментарии вернулись не в JSON'); }

  const byId = new Map();
  for (const comment of Array.isArray(list) ? list : []) {
    byId.set(String(comment.id), {
      id: String(comment.id),
      parent: String(comment.parent ?? 0),
      author: comment.author_name || 'гость',
      date: comment.date ?? null,
      html: wpText(comment.content?.rendered),
    });
  }
  const childrenOf = new Map();
  const roots = [];
  for (const comment of byId.values()) {
    if (comment.parent !== '0' && comment.parent !== comment.id && byId.has(comment.parent)) {
      if (!childrenOf.has(comment.parent)) childrenOf.set(comment.parent, []);
      childrenOf.get(comment.parent).push(comment.id);
    } else roots.push(comment.id);
  }
  const build = (ids, depth) => (depth > 8 ? [] : ids.map((id) => {
    const comment = byId.get(id);
    return {
      id: comment.id,
      depth,
      author: comment.author,
      isPostAuthor: false,
      date: comment.date,
      score: 0,
      votes: 0,
      html: comment.html,
      children: build(childrenOf.get(id) ?? [], depth + 1),
    };
  }));
  const threads = build(roots, 0);
  return {
    provider: 'wordpress',
    providerTitle: 'сайт статьи',
    articleId: String(post.id),
    articleUrl: post.link ?? link,
    total: countNodes(threads),
    count: countNodes(threads),
    threads,
  };
}

const asIds = (value) => {
  if (Array.isArray(value)) return value.map((x) => String(typeof x === 'object' ? x?.id : x)).filter(Boolean);
  if (value && typeof value === 'object') {
    if (Array.isArray(value.ids)) return value.ids.map(String);
    return Object.keys(value);
  }
  return [];
};

const votesOf = (comment) => {
  const raw = comment?.votesCount ?? comment?.votes;
  if (typeof raw === 'number') return raw;
  if (raw && typeof raw === 'object') return (Number(raw.plus) || 0) + (Number(raw.minus) || 0);
  return 0;
};

/**
 * Рекурсивно чистит HTML комментариев. Провайдеры отдают разметку сайта как
 * есть (кроме Tolstoy), поэтому единая очистка стоит на выходе каждого.
 */
export function sanitizeThreads(nodes, link) {
  for (const node of Array.isArray(nodes) ? nodes : []) {
    node.html = sanitizeHtml(typeof node.html === 'string' ? node.html : String(node.html ?? ''), link);
    if (node.children?.length) sanitizeThreads(node.children, link);
  }
  return nodes;
}

/** Обёртка результата провайдера: HTML комментариев всегда очищен. */
const withCleanHtml = (result, link) => {
  if (result?.threads) sanitizeThreads(result.threads, link);
  return result;
};

function buildThreads(comments, rootIds, depth = 0, visited = new Set()) {
  if (depth > 8) return [];
  const nodes = [];
  for (const id of rootIds) {
    const key = String(id);
    // comments бывает обычным объектом: без hasOwn ключ «constructor» или
    // «__proto__» возвращал функцию из прототипа, и в дерево попадал мусор.
    if (!Object.hasOwn(comments, key)) continue;
    const comment = comments[key];
    if (!comment || typeof comment !== 'object') continue;
    // Ветки могут ссылаться друг на друга (сайт отдаёт цикл) — второй раз не идём.
    if (visited.has(key)) continue;
    visited.add(key);
    const children = asIds(comment.children ?? comment.replyList).filter((child) => String(child) !== key);
    nodes.push({
      id: key,
      depth,
      author: comment.author?.alias ?? comment.author?.fullname ?? 'гость',
      isPostAuthor: Boolean(comment.isPostAuthor),
      date: comment.timePublished ?? null,
      score: Number(comment.score) || 0,
      votes: votesOf(comment),
      html: comment.message ?? '',
      children: buildThreads(comments, children, depth + 1, visited),
    });
  }
  return nodes;
}

const countNodes = (nodes) => nodes.reduce((n, node) => n + 1 + countNodes(node.children), 0);

async function loadHabr(articleId, httpGet) {
  const res = await httpGet(HABR_COMMENTS(articleId, 200), { accept: 'application/json', timeout: 25000 });
  if (!res.ok) throw new Error(`Хабр вернул HTTP ${res.status}`);
  let payload;
  try {
    payload = JSON.parse(res.text);
  } catch {
    throw new Error('Хабр вернул не JSON (возможно, изменился API)');
  }
  const comments = payload.comments ?? {};
  const roots = Array.isArray(payload.threads) && payload.threads.length
    ? payload.threads.map(String)
    : Object.keys(comments).filter((id) => !comments[id]?.parentId);

  let total = null;
  try {
    const info = await httpGet(HABR_ARTICLE(articleId), { accept: 'application/json', timeout: 20000 });
    if (info.ok) total = JSON.parse(info.text)?.statistics?.commentsCount ?? null;
  } catch { /* счётчик не критичен */ }

  const threads = buildThreads(comments, roots);
  return {
    provider: 'habr',
    providerTitle: 'Хабр',
    articleId,
    articleUrl: `https://habr.com/ru/articles/${articleId}/`,
    total,
    count: countNodes(threads),
    threads,
  };
}

/** Только количество комментариев — для кнопки «показать/не показывать». */
async function loadHabrCount(articleId, httpGet) {
  const info = await httpGet(HABR_ARTICLE(articleId), { accept: 'application/json', timeout: 20000 });
  if (!info.ok) throw new Error(`Хабр вернул HTTP ${info.status}`);
  let payload;
  try {
    payload = JSON.parse(info.text);
  } catch {
    throw new Error('Хабр вернул не JSON (возможно, изменился API)');
  }
  const count = payload?.statistics?.commentsCount;
  if (!Number.isFinite(count)) throw new Error('счётчик комментариев не найден');
  return count;
}

// iXBT — открытый JSON-API комментариев. Нужен номер публикации (target_id),
// он лежит в разметке самой статьи как "publication_id".
const IXBT_TOPIC = 'ixbt_article_announce';
const ixbtTargets = new Map();          // ссылка на статью → номер публикации

function isIxbt(link) {
  try { return /(^|\.)(ixbt\.com|ixbt\.games)$/i.test(new URL(link).hostname); } catch { return false; }
}

async function ixbtTargetId(link, httpGet) {
  const cached = ixbtTargets.get(link);
  if (cached) return cached;
  const res = await httpGet(link, { accept: 'text/html', timeout: 25000 });
  if (!res.ok) throw new Error(`iXBT вернул HTTP ${res.status}`);
  // На ixbt.com тип публикации — ixbt_article_announce, у ixbt.games —
  // universal_publication; берём оба вместе с номером, чтобы не угадывать.
  const id = /"publication_id"\s*:\s*(\d+)/.exec(res.text)?.[1];
  const type = /"publication_type"\s*:\s*"([a-z_]+)"/i.exec(res.text)?.[1] ?? IXBT_TOPIC;
  if (!id) throw new Error('не удалось найти номер публикации iXBT');
  if (ixbtTargets.size > 500) ixbtTargets.clear();
  ixbtTargets.set(link, { id, type });
  return { id, type };
}

async function ixbtPayload(link, httpGet) {
  const target = await ixbtTargetId(link, httpGet);
  // Домен берём из hostname, а не из конца ссылки: у статьи вида
  // https://ixbt.games/news/123 проверка /ixbt\.games$/i по полному URL не
  // срабатывала, и комментарии ixbt.games запрашивались у www.ixbt.com.
  let host = 'www.ixbt.com';
  try { host = /(^|\.)ixbt\.games$/i.test(new URL(link).hostname) ? 'ixbt.games' : 'www.ixbt.com'; } catch { /* оставляем основной домен */ }
  const url = `https://${host}/api/comments?target_id=${target.id}&target_type=${target.type}`;
  const res = await httpGet(url, { accept: 'application/json', timeout: 25000 });
  if (!res.ok) throw new Error(`Комментарии iXBT: HTTP ${res.status}`);
  let payload;
  try { payload = JSON.parse(res.text); } catch { throw new Error('iXBT вернул не JSON'); }
  return payload?.data ?? {};
}

async function loadIxbtCount(link, httpGet) {
  const data = await ixbtPayload(link, httpGet);
  const count = Number(data.count ?? data.comments?.length ?? 0);
  if (!Number.isFinite(count)) throw new Error('счётчик комментариев не найден');
  return count;
}

async function loadIxbt(link, httpGet) {
  const data = await ixbtPayload(link, httpGet);
  const list = Array.isArray(data.comments) ? data.comments : [];
  const byId = new Map();
  for (const comment of list) {
    byId.set(String(comment.comment_id), {
      id: String(comment.comment_id),
      parent: comment.comment_pid ? String(comment.comment_pid) : null,
      author: comment.author?.name || comment.author?.nick || 'гость',
      isPostAuthor: Boolean(comment.user_is_author),
      date: comment.comment_date ?? null,
      score: Number(comment.comment_rating) || 0,
      html: String(comment.comment_text ?? ''),
    });
  }
  const childrenOf = new Map();
  const roots = [];
  for (const comment of byId.values()) {
    // parent === id превращал комментарий в собственного ребёнка: рекурсия до
    // предела глубины и дубли в дереве.
    if (comment.parent && comment.parent !== comment.id && byId.has(comment.parent)) {
      if (!childrenOf.has(comment.parent)) childrenOf.set(comment.parent, []);
      childrenOf.get(comment.parent).push(comment.id);
    } else roots.push(comment.id);
  }
  const build = (ids, depth) => (depth > 8 ? [] : ids.map((id) => {
    const comment = byId.get(id);
    return {
      id: comment.id,
      depth,
      author: comment.author,
      isPostAuthor: comment.isPostAuthor,
      date: comment.date,
      score: comment.score,
      votes: comment.score,
      html: comment.html,
      children: build(childrenOf.get(id) ?? [], depth + 1),
    };
  }));
  const threads = build(roots, 0);
  return {
    provider: 'ixbt',
    providerTitle: 'Обсуждение на iXBT',
    articleId: '',
    articleUrl: link,
    total: Number(data.count) || countNodes(threads),
    count: countNodes(threads),
    threads,
  };
}

/** Подбирает провайдера комментариев для статьи; null — если такого нет. */

// --- LiveJournal -------------------------------------------------------
// Отдельного публичного API у ЖЖ нет: XML-RPC getcomments требует входа,
// внутренний /__api/ отвечает "Auth Missed". Зато в HTML страницы поста уже
// лежит массив комментариев — его и разбираем. Запрос только по кнопке.
const ljPageUrl = (link, page = 1) => {
  const clean = String(link ?? '').replace(/#.*$/, '');
  const extra = 'format=light' + (page > 1 ? '&page=' + page : '');
  return clean + (clean.includes('?') ? '&' : '?') + extra;
};

/** Достаёт массив комментариев из HTML: "comments": [ … ]. */
function ljCommentsJson(html) {
  const text = String(html ?? "");
  // Ищем "comments" : [ — с пробелами и без: минифицированный JSON пишется
  // как "comments":[…], а форматированный разносит двоеточие и скобку.
  const marker = /"comments"\s*:\s*\[/.exec(text);
  if (!marker) return [];
  const start = marker.index + marker[0].length - 1;
  if (start < 0) return [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (!depth) {
        try {
          const parsed = JSON.parse(text.slice(start, i + 1));
          return Array.isArray(parsed) ? parsed : [];
        } catch { return []; }
      }
    }
  }
  return [];
}

/** Приводит комментарии ЖЖ к общему виду (автор, дата, текст, ветки). */
function ljCommentMap(items) {
  // Объект без прототипа: ключи вида «constructor» больше не дают чужих значений.
  const map = Object.create(null);
  for (const item of items ?? []) {
    const id = String(item?.talkid ?? "");
    if (!id || item?.deleted) continue;
    map[id] = {
      id,
      // «poster» — автор ПОСТА, а не комментария. Ник комментатора лежит в
      // uname / dname / username[0].username. Из-за этой ошибки все
      // комментарии подписывались именем автора поста.
      author: {
        alias: String(
          item.uname
          || item.dname
          || (Array.isArray(item.username) ? item.username[0]?.username : item.username)
          || "гость",
        ),
      },
      isPostAuthor: Boolean(item.commenter_is_poster),
      timePublished: item.ctime || null,
      message: String(item.article ?? ""),
      children: [],
      parent: String(item.parent ?? 0),
    };
  }
  for (const node of Object.values(map)) {
    const parent = map[node.parent];
    if (parent) parent.children.push(node.id);
  }
  return map;
}

/** Общее число комментариев со страницы поста. */
function ljTotal(html) {
  // Берём самую большую цифру рядом со словом «комментариев»: в разметке
  // встречаются и «1 комментарий», и общий счётчик поста.
  let best = null;
  for (const match of String(html ?? "").matchAll(/(\d[\d\s]*)\s*(?:коммент|comment)/gi)) {
    const value = Number(match[1].replace(/\s/g, ""));
    if (Number.isFinite(value) && (best === null || value > best)) best = value;
  }
  return best;
}

async function loadLivejournal(link, httpGet, page = 1) {
  const res = await httpGet(ljPageUrl(link, page), { accept: "text/html,application/xhtml+xml", timeout: 30000 });
  if (!res.ok) throw new Error("ЖЖ вернул HTTP " + res.status);
  const items = ljCommentsJson(res.text);
  const comments = ljCommentMap(items);
  const roots = Object.values(comments)
    .filter((node) => !node.parent || node.parent === "0" || !comments[node.parent])
    .map((node) => node.id);
  const threads = buildThreads(comments, roots);
  // «Есть ещё» только если загружено меньше, чем всего на сайте: раньше условие
  // было «страница меньше 30» и кнопка «Загрузить далее» висела всегда.
  const ljLoaded = Object.keys(comments).length;
  const ljTotalCount = (() => {
    const parsed = ljTotal(res.text);
    return Number.isFinite(parsed) && parsed >= ljLoaded ? parsed : ljLoaded;
  })();
  return {
    provider: "livejournal",
    providerTitle: "ЖЖ",
    articleId: link,
    articleUrl: String(link ?? ""),
    page,
    hasMore: ljLoaded > 0 && ljLoaded < ljTotalCount && page < 30,
    total: ljTotalCount,
    count: countNodes(threads),
    threads,
  };
}

export function commentsProviderFor(feed, item) {
  const link = String(item?.link ?? '');
  const linkHost = hostOf(link);
  const feedHost = hostOf(feed?.url);
  if (/(^|\.)habr\.com$/.test(linkHost) || /(^|\.)habr\.com$/.test(feedHost)) {
    const id = /(?:articles|post)\/(\d+)/.exec(link)?.[1] ?? /(?:articles|post)\/(\d+)/.exec(feed?.url ?? '')?.[1];
    if (id) {
      return {
        name: 'habr',
        articleId: id,
        load: async (httpGet) => withCleanHtml(await loadHabr(id, httpGet), link),
        count: (httpGet) => loadHabrCount(id, httpGet),
      };
    }
  }
  if (/(^|\.)livejournal\.(com|ru)$/.test(linkHost)) {
    return {
      name: "livejournal",
      articleId: link,
      load: async (httpGet, options) => withCleanHtml(await loadLivejournal(link, httpGet, Number(options?.page) || 1), link),
    };
  }
  if (isIxbt(link)) {
    return {
      name: 'ixbt',
      articleId: link,
      load: async (httpGet) => withCleanHtml(await loadIxbt(link, httpGet), link),
      count: (httpGet) => loadIxbtCount(link, httpGet),
    };
  }
  if (tolstoySiteFor(link)) {
    return {
      name: 'tolstoy',
      articleId: link,
      load: async (httpGet) => withCleanHtml(await loadTolstoy(link, httpGet), link),
      count: (httpGet) => loadTolstoyCount(link, httpGet),
    };
  }
  // Ветки WordPress для mobile-review здесь нет намеренно: этот домен уже
  // перехвачен проверкой tolstoySiteFor выше, и прежняя копия была недостижима.
  return null;
}

export { loadHabr };
