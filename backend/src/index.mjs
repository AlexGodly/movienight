// Movie Night API — Neon Function
import postgres from 'postgres';
import crypto from 'node:crypto';
import webpush from 'web-push';

const sqlc = postgres(process.env.DATABASE_URL, { max: 5, idle_timeout: 20, connect_timeout: 15, prepare: false, ssl: /localhost/.test(process.env.DATABASE_URL || '') ? false : 'require', onnotice: () => {} });
const wrap = s => ({ query: async (text, params = []) => ({ rows: await s.unsafe(text, params) }) });
const pool = wrap(sqlc);

/* ---------- helpers ---------- */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...CORS } });
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const uid = () => crypto.randomBytes(9).toString('base64url');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const clean = (v, max = 500) => (v == null ? null : String(v).trim().slice(0, max) || null);
const cleanUrl = v => { const s = clean(v, 2000); if (!s) return null; return /^https?:\/\//i.test(s) ? s : fail(400, 'Picture links must start with http:// or https://'); };
const normUser = u => String(u || '').trim().toLowerCase().replace(/\s+/g, '');
const COLORS = ['#f2c46d', '#ff7a8a', '#7cc7ff', '#a98bff', '#5fd49a', '#ff9f5a', '#f78fe0', '#6ee7e0', '#d4e157', '#ffb3a7', '#9fb4ff', '#c7a17a'];

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
function checkPassword(pw, stored) {
  if (!stored || !pw) return false;
  const [, salt, key] = stored.split('$');
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), 64);
  const want = Buffer.from(key, 'base64');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
function validPassword(pw) {
  if (!pw || String(pw).length < 6) fail(400, 'Password must be at least 6 characters');
  return String(pw);
}
function validUsername(u) {
  const n = normUser(u);
  if (!/^[a-z0-9_.-]{2,24}$/.test(n)) fail(400, 'Usernames are 2–24 letters, numbers, dots, dashes or underscores');
  return n;
}

// simple brute-force protection for password logins
const failures = new Map();
function throttle(key) {
  const f = failures.get(key);
  if (f && f.count >= 5 && Date.now() - f.at < 60_000) fail(429, 'Too many tries — wait a minute and try again');
}
function noteFail(key) { const f = failures.get(key) || { count: 0, at: 0 }; f.count++; f.at = Date.now(); failures.set(key, f); }

/* ---------- generic row writes with undo info ---------- */
const TABLES = {
  users: { name: 'mn_users', cols: ['id', 'username', 'display_name', 'avatar_url', 'color', 'bio', 'role', 'password_hash', 'blocked', 'sort_order', 'created_at'] },
  items: { name: 'mn_items', cols: ['id', 'title', 'year', 'poster_url', 'note', 'recommended_by', 'rec_seen', 'notify', 'series', 'status', 'collection_id', 'position', 'sort_order', 'queue_pos', 'ratings', 'invites', 'seen_by', 'added_by', 'added_at', 'watched_at'] },
  settings: { name: 'mn_settings', cols: ['id', 'value'] },
  collections: { name: 'mn_collections', cols: ['id', 'name', 'poster_url', 'note', 'recommended_by', 'rec_seen', 'notify', 'on_wheel', 'sort_order', 'queue_pos', 'added_by', 'added_at'] },
};
const stripSecret = (t, row) => { if (!row || t !== 'users') return row; const { password_hash, ...rest } = row; return rest; };

async function getRow(c, t, id) {
  const { rows } = await c.query(`SELECT * FROM ${TABLES[t].name} WHERE id = $1`, [id]);
  return rows[0] ? normalizeRow(rows[0]) : null;
}
function normalizeRow(r) {
  const o = {};
  for (const [k, v] of Object.entries(r)) o[k] = v instanceof Date ? v.toISOString() : v;
  return o;
}
// write row (null = delete). Only keys present are updated.
async function rawWrite(c, t, id, row) {
  const T = TABLES[t];
  if (row == null) { await c.query(`DELETE FROM ${T.name} WHERE id = $1`, [id]); return; }
  const keys = Object.keys(row).filter(k => T.cols.includes(k));
  const vals = keys.map(k => (k === 'ratings' || k === 'invites' || k === 'seen_by' || k === 'value' ? (row[k] || {}) : row[k]));
  const updates = keys.filter(k => k !== 'id').map(k => `${k} = EXCLUDED.${k}`);
  await c.query(
    `INSERT INTO ${T.name} (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')})
     ON CONFLICT (id) DO ${updates.length ? 'UPDATE SET ' + updates.join(',') : 'NOTHING'}`, vals);
}
class Tx {
  constructor(c, user) { this.c = c; this.user = user; this.changes = []; }
  async set(t, id, patch) { // patch null = delete; object = merge into existing (or create)
    const before = await getRow(this.c, t, id);
    if (patch == null && !before) return null;
    const next = patch == null ? null : { ...(before || {}), ...patch, id };
    await rawWrite(this.c, t, id, next);
    const after = patch == null ? null : await getRow(this.c, t, id);
    this.changes.push({ t, id, before: stripSecret(t, before), after: stripSecret(t, after) });
    return after;
  }
  async log(kind, summary) {
    if (!this.changes.length) return;
    await this.c.query('INSERT INTO mn_log (user_id, kind, summary, changes) VALUES ($1,$2,$3,$4)', [this.user?.id || null, kind, summary, this.changes]);
  }
}
async function bump(c) { await c.query(`UPDATE mn_meta SET v = v + 1 WHERE k = 'version'`); }
async function tx(fn) {
  return sqlc.begin(async s => { const c = wrap(s); const r = await fn(c); await bump(c); return r; });
}

/* ---------- auth ---------- */
async function authUser(req) {
  const h = req.headers.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return null;
  const { rows } = await pool.query(
    `UPDATE mn_sessions s SET last_seen = now() FROM mn_users u WHERE s.token_hash = $1 AND u.id = s.user_id AND NOT u.blocked RETURNING u.*`, [sha(token)]);
  return rows[0] ? { ...normalizeRow(rows[0]), _tok: sha(token) } : null;
}
async function newSession(c, user, ua) {
  const token = crypto.randomBytes(32).toString('base64url');
  await c.query('INSERT INTO mn_sessions (token_hash, user_id, user_agent) VALUES ($1,$2,$3)', [sha(token), user.id, clean(ua, 200)]);
  return token;
}
const publicUser = u => u && ({ id: u.id, username: u.username, display_name: u.display_name, avatar_url: u.avatar_url, color: u.color, bio: u.bio, role: u.role, blocked: !!u.blocked, sort_order: u.sort_order, created_at: u.created_at, has_password: !!u.password_hash });

/* ---------- state ---------- */
async function version() { const { rows } = await pool.query(`SELECT v FROM mn_meta WHERE k='version'`); return Number(rows[0]?.v || 0); }
async function fullState(me) {
  const [v, users, items, cols, log, settings] = await Promise.all([
    version(),
    pool.query('SELECT * FROM mn_users ORDER BY sort_order, created_at'),
    pool.query('SELECT * FROM mn_items ORDER BY sort_order, added_at'),
    pool.query('SELECT * FROM mn_collections ORDER BY sort_order, added_at'),
    pool.query('SELECT id, at, user_id, kind, summary, reverted, reverted_by, reverted_at, jsonb_array_length(changes) > 0 AS undoable, ref FROM mn_log ORDER BY id DESC LIMIT 400'),
    pool.query('SELECT id, value FROM mn_settings'),
  ]);
  return {
    version: v,
    users: users.rows.map(r => { const u = publicUser(normalizeRow(r)); if (me && me.role !== 'admin' && u.id !== me.id) { delete u.username; delete u.has_password; } return u; }),
    items: items.rows.map(normalizeRow),
    collections: cols.rows.map(normalizeRow),
    log: log.rows.map(r => ({ ...normalizeRow(r), id: Number(r.id) })),
    settings: Object.fromEntries(settings.rows.map(r => [r.id, r.value])),
    push_key: VAPID_PUBLIC || null,
  };
}

/* ---------- web push (system notifications, even with the site closed) ---------- */
const VAPID_PUBLIC = process.env.VAPID_PUBLIC || '', VAPID_PRIVATE = process.env.VAPID_PRIVATE || '';
if (VAPID_PUBLIC && VAPID_PRIVATE) webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:movienight@example.com', VAPID_PUBLIC, VAPID_PRIVATE);
const pushHash = endpoint => crypto.createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 40);
// send to every saved device of the given users; drops devices the browser says are gone
async function sendPush(userIds, payload) {
  if (!VAPID_PUBLIC || !VAPID_PRIVATE || !userIds.length) return 0;
  const { rows } = await pool.query('SELECT id, user_id, sub FROM mn_push WHERE user_id = ANY($1)', [userIds]);
  let sent = 0;
  await Promise.all(rows.map(async r => {
    try {
      await webpush.sendNotification(r.sub, JSON.stringify(payload), { TTL: 3600, urgency: 'high', timeout: 8000 });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await pool.query('DELETE FROM mn_push WHERE id=$1', [r.id]).catch(() => {});
      else console.error('push failed', e.statusCode || e.message);
    }
  }));
  return sent;
}
async function spinTargets(spinner, itemId) {
  const [{ rows: users }, { rows: prefs }, item] = await Promise.all([
    pool.query('SELECT id FROM mn_users WHERE NOT blocked AND id <> $1', [spinner]),
    pool.query("SELECT id, value FROM mn_settings WHERE id LIKE 'notify:%'"),
    itemId ? getRow(pool, 'items', itemId) : null,
  ]);
  const mode = Object.fromEntries(prefs.map(r => [r.id.slice(7), r.value?.mode || 'all']));
  const invited = new Set(Object.keys(item?.invites || {}));
  if (item?.recommended_by && item.notify !== false) invited.add(item.recommended_by);
  return users.map(u => u.id).filter(id => (mode[id] || 'all') === 'all' || (mode[id] === 'invited' && invited.has(id)));
}

/* ---------- actions ---------- */
const isAdmin = u => u.role === 'admin';
const ROLES = ['member', 'viewer', 'admin'];
const normRole = r => (ROLES.includes(r) ? r : 'member');
const needAdmin = u => { if (!isAdmin(u)) fail(403, 'Only admins can do that'); };
async function maxOrder(c, table, where = '') { const { rows } = await c.query(`SELECT COALESCE(MAX(sort_order),0) m FROM ${table} ${where}`); return Number(rows[0].m); }
async function maxQueuePos(c) { return (await nextQueue(c)) - 1; }
async function setWheelKeys(t, keys) {
  const cur = (await getRow(t.c, 'settings', 'wheel'))?.value || {};
  await t.set('settings', 'wheel', { value: { wheel_cap: 20, auto_fill: true, ...cur, wheel_keys: keys.slice(0, 500).map(String), mark: await maxQueuePos(t.c) } });
}
// Manual wheel (auto-fill off): a spot that opens stays empty, but brand-new movies/collections
// (queue_pos above the last mark) still join the wheel while there's room.
async function syncWheel(t) {
  const v = (await getRow(t.c, 'settings', 'wheel'))?.value;
  if (!v || v.auto_fill !== false) return;
  const M = await maxQueuePos(t.c), mark = v.mark ?? M;
  // written straight (not logged) so it never blocks undoing the change that triggered it
  if (M <= mark) { if (v.mark == null) await rawWrite(t.c, 'settings', 'wheel', { id: 'wheel', value: { ...v, mark: M } }); return; }
  const { rows } = await t.c.query(`SELECT k, qp FROM (
      SELECT id AS k, queue_pos AS qp FROM mn_items WHERE status='pool' AND collection_id IS NULL
      UNION ALL SELECT 'c:' || c.id, c.queue_pos FROM mn_collections c WHERE c.on_wheel AND EXISTS (SELECT 1 FROM mn_items i WHERE i.collection_id=c.id AND i.status='pool')
    ) x ORDER BY qp NULLS LAST`);
  const live = new Set(rows.map(r => r.k));
  const keys = (v.wheel_keys || []).filter(k => live.has(k));
  const cap = v.wheel_cap ?? 20;
  for (const r of rows) if (Number(r.qp) > mark && !keys.includes(r.k) && (!cap || keys.length < cap)) keys.push(r.k);
  await rawWrite(t.c, 'settings', 'wheel', { id: 'wheel', value: { ...v, wheel_keys: keys, mark: M } });
}
async function nextQueue(c) {
  const { rows } = await c.query('SELECT GREATEST((SELECT COALESCE(MAX(queue_pos),0) FROM mn_items), (SELECT COALESCE(MAX(queue_pos),0) FROM mn_collections)) + 1 AS n');
  return Number(rows[0].n);
}
async function userName(c, id) { if (!id) return 'nobody'; const { rows } = await c.query('SELECT display_name FROM mn_users WHERE id=$1', [id]); return rows[0]?.display_name || 'someone'; }
async function canEditItem(c, u, item) { if (isAdmin(u)) return; if (item.added_by === u.id || item.recommended_by === u.id) return; fail(403, 'Only admins can change movies other people added'); }
function itemFields(p) {
  const o = {};
  if ('title' in p) { o.title = clean(p.title, 200); if (!o.title) fail(400, 'A movie needs a title'); }
  if ('year' in p) o.year = clean(p.year, 10);
  if ('poster_url' in p) o.poster_url = cleanUrl(p.poster_url);
  if ('note' in p) o.note = clean(p.note, 1000);
  if ('recommended_by' in p) o.recommended_by = clean(p.recommended_by, 40);
  for (const k of ['rec_seen', 'notify', 'series']) if (k in p) o[k] = !!p[k];
  if ('collection_id' in p) o.collection_id = clean(p.collection_id, 40);
  if ('position' in p) o.position = p.position == null ? null : Number(p.position) | 0;
  return o;
}
// Admins may set anyone's rating; everyone else can only set (or clear) their own.
function mergeRatings(u, current, incoming) {
  const next = cleanRatings(incoming);
  if (isAdmin(u)) return next;
  const out = { ...(current || {}) };
  if (next[u.id] != null) out[u.id] = next[u.id]; else delete out[u.id];
  return out;
}
function cleanRatings(r) {
  const o = {};
  for (const [k, v] of Object.entries(r || {})) { const n = Number(v); if (n > 0 && n <= 10) o[String(k).slice(0, 40)] = Math.round(n * 2) / 2; }
  return o;
}

const ACTIONS = {
  async 'item.add'(t, u, p) {
    const f = itemFields({ recommended_by: u.id, ...p });
    if (!f.title) fail(400, 'A movie needs a title');
    const id = uid();
    const order = await maxOrder(t.c, 'mn_items');
    if (f.collection_id && f.position == null) {
      const { rows } = await t.c.query('SELECT COALESCE(MAX(position),0)+1 n FROM mn_items WHERE collection_id=$1', [f.collection_id]);
      f.position = rows[0].n;
    }
    await t.set('items', id, { ...f, status: 'pool', sort_order: order + 1, queue_pos: f.collection_id ? null : await nextQueue(t.c), ratings: {}, added_by: u.id, added_at: new Date().toISOString() });
    return { summary: `added “${f.title}”${f.recommended_by !== u.id ? ` (recommended by ${await userName(t.c, f.recommended_by)})` : ''}`, id };
  },
  async 'items.bulkAdd'(t, u, p) {
    const lines = (p.lines || []).slice(0, 500);
    let order = await maxOrder(t.c, 'mn_items');
    let q = await nextQueue(t.c);
    const now = new Date().toISOString();
    for (const l of lines) {
      const f = itemFields({ recommended_by: u.id, rec_seen: p.rec_seen, notify: p.notify ?? true, ...l });
      await t.set('items', uid(), { ...f, status: 'pool', sort_order: ++order, queue_pos: q++, ratings: {}, added_by: u.id, added_at: now });
    }
    return { summary: `added ${lines.length} movie${lines.length === 1 ? '' : 's'} from a list` };
  },
  async 'item.update'(t, u, p) {
    const item = await getRow(t.c, 'items', p.id); if (!item) fail(404, 'That movie is gone');
    await canEditItem(t.c, u, item);
    const f = itemFields(p.fields || {});
    if ('collection_id' in f && f.collection_id && f.collection_id !== item.collection_id && !('position' in f)) {
      const { rows } = await t.c.query('SELECT COALESCE(MAX(position),0)+1 n FROM mn_items WHERE collection_id=$1', [f.collection_id]);
      f.position = rows[0].n;
    }
    await t.set('items', item.id, f);
    return { summary: `edited “${f.title || item.title}”` };
  },
  async 'item.delete'(t, u, p) {
    const item = await getRow(t.c, 'items', p.id); if (!item) return { summary: '' };
    await canEditItem(t.c, u, item);
    await t.set('items', item.id, null);
    return { summary: `removed “${item.title}”` };
  },
  async 'pool.set'(t, u, p) {
    // live entries list: [{id?, title, recommended_by?}] for standalone pool movies, in order
    const { rows } = await t.c.query(`SELECT * FROM mn_items WHERE status='pool' AND collection_id IS NULL ORDER BY sort_order`);
    const current = new Map(rows.map(r => [r.id, normalizeRow(r)]));
    const keep = new Set();
    const now = new Date().toISOString();
    let i = 0, added = 0, removed = 0, edited = 0;
    for (const e of (p.entries || []).slice(0, 500)) {
      i++;
      const title = clean(e.title, 200); if (!title) continue;
      const patch = { title, sort_order: i };
      if ('recommended_by' in e) patch.recommended_by = clean(e.recommended_by, 40);
      if (e.id && current.has(e.id)) {
        keep.add(e.id);
        const cur = current.get(e.id);
        const changed = cur.title !== title || ('recommended_by' in patch && cur.recommended_by !== patch.recommended_by);
        if (changed && !isAdmin(u) && cur.added_by !== u.id && cur.recommended_by !== u.id) { await t.set('items', e.id, { sort_order: i }); continue; }
        if (changed) edited++;
        if (changed || cur.sort_order !== i) await t.set('items', e.id, patch);
      } else {
        added++;
        await t.set('items', uid(), { recommended_by: u.id, ...patch, status: 'pool', queue_pos: await nextQueue(t.c), rec_seen: false, notify: true, series: false, ratings: {}, added_by: u.id, added_at: now });
      }
    }
    for (const [id, cur] of current) {
      if (keep.has(id)) continue;
      if (!isAdmin(u) && cur.added_by !== u.id && cur.recommended_by !== u.id) fail(403, `Only admins can remove “${cur.title}” (someone else added it)`);
      removed++;
      await t.set('items', id, null);
    }
    const parts = [];
    if (added) parts.push(`added ${added}`); if (edited) parts.push(`edited ${edited}`); if (removed) parts.push(`removed ${removed}`);
    return { summary: parts.length ? `edited the list (${parts.join(', ')})` : 'reordered the list' };
  },
  async 'pool.reorder'(t, u, p) {
    let i = 0;
    for (const id of (p.ids || []).slice(0, 1000)) await t.set('items', String(id), { sort_order: ++i });
    return { summary: p.label || 'reordered the list' };
  },
  async 'item.watch'(t, u, p) {
    const item = await getRow(t.c, 'items', p.id); if (!item) fail(404, 'That movie is gone');
    await t.set('items', item.id, { status: 'watched', watched_at: new Date().toISOString(), ratings: p.ratings ? mergeRatings(u, item.ratings, p.ratings) : (item.ratings || {}) });
    let extra = '';
    const next = clean(p.next_title, 200);
    if (next) {
      const order = await maxOrder(t.c, 'mn_items');
      await t.set('items', uid(), { title: next, recommended_by: item.recommended_by, rec_seen: item.rec_seen, notify: item.notify, series: true, status: 'pool', sort_order: order + 1, queue_pos: await nextQueue(t.c), ratings: {}, added_by: u.id, added_at: new Date().toISOString() });
      extra = ` and put “${next}” on the wheel`;
    }
    return { summary: `watched “${item.title}”${extra}` };
  },
  async 'item.rate'(t, u, p) {
    const item = await getRow(t.c, 'items', p.id); if (!item) fail(404, 'That movie is gone');
    if (item.status === 'seen') fail(400, 'That one is only on someone’s seen list');
    const before = item.ratings || {}, after = mergeRatings(u, before, p.ratings);
    if (JSON.stringify(before) === JSON.stringify(after)) return { summary: '' };
    await t.set('items', item.id, { ratings: after });
    const onlyMine = Object.keys({ ...before, ...after }).every(k => k === u.id || before[k] === after[k]);
    return { summary: onlyMine ? (after[u.id] != null ? `rated “${item.title}” ${after[u.id]}/10` : `cleared their rating for “${item.title}”`) : `updated ratings for “${item.title}”` };
  },
  async 'item.invite'(t, u, p) {
    const item = await getRow(t.c, 'items', p.id); if (!item) fail(404, 'That movie is gone');
    const invites = { ...(item.invites || {}) };
    if (p.want) invites[u.id] = true; else delete invites[u.id];
    const patch = { invites };
    if (item.recommended_by === u.id) patch.notify = !!p.want; // keep the recommender's flag in sync
    await t.set('items', item.id, patch);
    return { summary: p.want ? `wants to be invited to “${item.title}”` : `doesn’t need an invite to “${item.title}”` };
  },
  async 'item.seen'(t, u, p) {
    const item = await getRow(t.c, 'items', p.id); if (!item) fail(404, 'That movie is gone');
    const seen_by = { ...(item.seen_by || {}) };
    if (p.seen) seen_by[u.id] = true; else delete seen_by[u.id];
    const patch = { seen_by };
    if (item.recommended_by === u.id) patch.rec_seen = !!p.seen;
    await t.set('items', item.id, patch);
    if (!p.seen) {
      const { rows } = await t.c.query(`SELECT id FROM mn_items WHERE status='seen' AND added_by=$1 AND lower(title)=lower($2)`, [u.id, item.title]);
      for (const r of rows) await t.set('items', r.id, null);
    }
    return { summary: p.seen ? `has already seen “${item.title}”` : `hasn’t seen “${item.title}”` };
  },
  async 'seen.add'(t, u, p) {
    const title = clean(p.title, 200); if (!title) fail(400, 'Type the movie title');
    const { rows } = await t.c.query(`SELECT 1 FROM mn_items WHERE status='seen' AND added_by=$1 AND lower(title)=lower($2)`, [u.id, title]);
    if (rows.length) fail(409, `“${title}” is already in your seen list`);
    await t.set('items', uid(), { title, year: clean(p.year, 10), poster_url: cleanUrl(p.poster_url), status: 'seen', recommended_by: null, seen_by: { [u.id]: true }, ratings: {}, invites: {}, rec_seen: false, notify: false, series: false, sort_order: 0, added_by: u.id, added_at: new Date().toISOString() });
    return { summary: `has seen “${title}” before` };
  },
  async 'seen.remove'(t, u, p) {
    const item = await getRow(t.c, 'items', p.id); if (!item || item.status !== 'seen') return { summary: '' };
    if (item.added_by !== u.id && !isAdmin(u)) fail(403, 'You can only change your own seen list');
    await t.set('items', item.id, null);
    return { summary: `removed “${item.title}” from their seen list` };
  },
  async 'queue.set'(t, u, p) {
    needAdmin(u);
    let i = 0;
    for (const e of (p.order || []).slice(0, 2000)) {
      const tbl = e.t === 'collections' ? 'collections' : 'items';
      const cur = await getRow(t.c, tbl, String(e.id)); if (!cur) continue;
      i++;
      if (cur.queue_pos !== i) await t.set(tbl, cur.id, { queue_pos: i });
    }
    if (Array.isArray(p.wheel_keys)) await setWheelKeys(t, p.wheel_keys);
    return { summary: p.label || 'rearranged the queue' };
  },
  async 'settings.wheel'(t, u, p) {
    needAdmin(u);
    const cur = (await getRow(t.c, 'settings', 'wheel'))?.value || {};
    const v = { wheel_cap: 20, auto_fill: true, ...cur };
    const parts = [];
    if ('wheel_cap' in p) { const cap = Math.max(0, Math.min(500, Number(p.wheel_cap) | 0)); if (cap !== v.wheel_cap) parts.push(cap ? `set the wheel cap to ${cap}` : 'removed the wheel cap'); v.wheel_cap = cap; }
    if ('auto_fill' in p) { const a = p.auto_fill !== false; if (a !== v.auto_fill) parts.push(a ? 'turned on auto-fill for the wheel' : 'turned off auto-fill for the wheel'); v.auto_fill = a; }
    if (Array.isArray(p.order)) await ACTIONS['queue.set'](t, u, { order: p.order });
    if (Array.isArray(p.wheel_keys)) { v.wheel_keys = p.wheel_keys.slice(0, 500).map(String); v.mark = await maxQueuePos(t.c); }
    await t.set('settings', 'wheel', { value: v });
    return { summary: parts.join(' and ') || 'updated the wheel settings' };
  },
  async 'settings.taste'(t, u, p) {
    needAdmin(u);
    const n = (v, d, lo, hi) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, Math.round(x))) : d; };
    const value = { strength: n(p.strength, 3, 0, 50), min_week: n(p.min_week, 1, 1, 20), min_month: n(p.min_month, 2, 1, 50), min_year: n(p.min_year, 4, 1, 200) };
    await t.set('settings', 'taste', { value });
    return { summary: `changed the trophy rules (strength ${value.strength}, minimums ${value.min_week}/${value.min_month}/${value.min_year})` };
  },
  async 'batch'(t, u, p) {
    // several changes in one go — one log entry, one undo
    const allowed = ['item.delete', 'item.update', 'item.invite', 'item.seen', 'collection.toggle', 'collection.delete', 'queue.set'];
    const ops = (p.ops || []).slice(0, 500);
    if (!ops.length) fail(400, 'Nothing selected');
    for (const o of ops) {
      if (!allowed.includes(o.op)) fail(400, 'That action can’t be done in a batch');
      if (u.role === 'viewer' && !['item.invite', 'item.seen'].includes(o.op)) fail(403, 'You have view-only access — ask an admin if you want to make changes');
      await ACTIONS[o.op](t, u, o.payload || {});
    }
    return { summary: clean(p.label, 200) || `changed ${ops.length} things at once` };
  },
  async 'item.unwatch'(t, u, p) {
    const item = await getRow(t.c, 'items', p.id); if (!item) fail(404, 'That movie is gone');
    await t.set('items', item.id, { status: 'pool', watched_at: null });
    return { summary: `put “${item.title}” back on the wheel` };
  },
  async 'collection.save'(t, u, p) {
    const existing = p.id ? await getRow(t.c, 'collections', p.id) : null;
    if (existing && !isAdmin(u) && existing.added_by !== u.id && existing.recommended_by !== u.id) fail(403, 'Only admins can change collections other people made');
    const name = clean(p.name, 120); if (!name) fail(400, 'A collection needs a name');
    const id = existing ? existing.id : uid();
    const f = { name, poster_url: cleanUrl(p.poster_url), note: clean(p.note, 1000), recommended_by: clean(p.recommended_by, 40) || u.id, rec_seen: !!p.rec_seen, notify: p.notify !== false, on_wheel: p.on_wheel !== false };
    if (!existing) Object.assign(f, { sort_order: (await maxOrder(t.c, 'mn_collections')) + 1, queue_pos: await nextQueue(t.c), added_by: u.id, added_at: new Date().toISOString() });
    await t.set('collections', id, f);
    // movies in order: [{id?, title}]
    if (Array.isArray(p.movies)) {
      const { rows } = await t.c.query('SELECT * FROM mn_items WHERE collection_id=$1', [id]);
      const cur = new Map(rows.map(r => [r.id, normalizeRow(r)]));
      const keep = new Set();
      let pos = 0;
      let order = await maxOrder(t.c, 'mn_items');
      for (const m of p.movies.slice(0, 200)) {
        const title = clean(m.title, 200); if (!title) continue;
        pos++;
        if (m.id && cur.has(m.id)) { keep.add(m.id); const c0 = cur.get(m.id); if (c0.title !== title || c0.position !== pos) await t.set('items', m.id, { title, position: pos }); }
        else if (m.id) { // existing movie from the list moved into the collection
          const it = await getRow(t.c, 'items', m.id);
          if (it) {
            if (it.collection_id && it.collection_id !== id) fail(400, `“${it.title}” is already in another collection`);
            if (!isAdmin(u) && it.added_by !== u.id && it.recommended_by !== u.id) fail(403, `Only admins can move “${it.title}” (someone else added it)`);
            keep.add(m.id); await t.set('items', m.id, { title, collection_id: id, position: pos });
          }
        } else {
          await t.set('items', uid(), { title, collection_id: id, position: pos, recommended_by: f.recommended_by, rec_seen: f.rec_seen, notify: f.notify, series: false, status: 'pool', sort_order: ++order, ratings: {}, added_by: u.id, added_at: new Date().toISOString() });
        }
      }
      for (const [mid, m] of cur) {
        if (keep.has(mid)) continue;
        // taken out of the collection: goes back to the normal list (never silently deleted)
        await t.set('items', mid, { collection_id: null, position: null, sort_order: ++order, queue_pos: m.queue_pos ?? await nextQueue(t.c) });
      }
    }
    return { summary: `${existing ? 'edited' : 'created'} the collection “${name}”`, id };
  },
  async 'collection.toggle'(t, u, p) {
    const col = await getRow(t.c, 'collections', p.id); if (!col) fail(404, 'That collection is gone');
    await t.set('collections', col.id, { on_wheel: !!p.on_wheel });
    return { summary: `${p.on_wheel ? 'put' : 'took'} “${col.name}” ${p.on_wheel ? 'on' : 'off'} the wheel` };
  },
  async 'collection.delete'(t, u, p) {
    const col = await getRow(t.c, 'collections', p.id); if (!col) return { summary: '' };
    if (!isAdmin(u) && col.added_by !== u.id && col.recommended_by !== u.id) fail(403, 'Only admins can delete collections other people made');
    const { rows } = await t.c.query('SELECT * FROM mn_items WHERE collection_id=$1', [col.id]);
    for (const m of rows) {
      if (m.status === 'watched' || p.keep_movies) await t.set('items', m.id, { collection_id: null, position: null });
      else await t.set('items', m.id, null);
    }
    await t.set('collections', col.id, null);
    return { summary: `deleted the collection “${col.name}”` };
  },
  async 'user.create'(t, u, p) {
    needAdmin(u);
    const username = validUsername(p.username);
    const { rows } = await t.c.query('SELECT 1 FROM mn_users WHERE username=$1', [username]);
    if (rows.length) fail(409, `The username “${username}” is taken`);
    const role = normRole(p.role);
    const { rows: cnt } = await t.c.query('SELECT COUNT(*)::int n FROM mn_users');
    const f = {
      username, display_name: clean(p.display_name, 40) || username, avatar_url: cleanUrl(p.avatar_url), color: clean(p.color, 20) || COLORS[cnt[0].n % COLORS.length],
      role, password_hash: role === 'admin' || p.password ? hashPassword(validPassword(p.password)) : null,
      sort_order: (await maxOrder(t.c, 'mn_users')) + 1, created_at: new Date().toISOString(),
    };
    const id = uid();
    await t.set('users', id, f);
    return { summary: `added ${f.display_name} to the crew${role === 'admin' ? ' as an admin' : role === 'viewer' ? ' (view-only)' : ''}`, id };
  },
  async 'user.update'(t, u, p) {
    const target = await getRow(t.c, 'users', p.id); if (!target) fail(404, 'That person is gone');
    if (target.id !== u.id) needAdmin(u);
    const f = {};
    const x = p.fields || {};
    if ('display_name' in x) { f.display_name = clean(x.display_name, 40); if (!f.display_name) fail(400, 'Name can’t be empty'); }
    if ('avatar_url' in x) f.avatar_url = cleanUrl(x.avatar_url);
    if ('color' in x) f.color = clean(x.color, 20);
    if ('bio' in x) f.bio = clean(x.bio, 300);
    if ('username' in x && normUser(x.username) !== target.username) {
      needAdmin(u);
      f.username = validUsername(x.username);
      const { rows } = await t.c.query('SELECT 1 FROM mn_users WHERE username=$1 AND id<>$2', [f.username, target.id]);
      if (rows.length) fail(409, `The username “${f.username}” is taken`);
    }
    await t.set('users', target.id, f);
    return { summary: target.id === u.id ? 'updated their profile' : `updated ${target.display_name}'s profile` };
  },
  async 'user.setRole'(t, u, p) {
    needAdmin(u);
    const target = await getRow(t.c, 'users', p.id); if (!target) fail(404, 'That person is gone');
    const role = normRole(p.role);
    if (target.id === u.id && role !== 'admin') {
      const { rows } = await t.c.query(`SELECT COUNT(*)::int n FROM mn_users WHERE role='admin'`);
      if (rows[0].n <= 1) fail(400, 'You’re the only admin — make someone else admin first');
    }
    const f = { role };
    if (role === 'admin' && (p.password || !target.password_hash)) f.password_hash = hashPassword(validPassword(p.password));
    await t.set('users', target.id, f);
    if (target.id !== u.id) await t.c.query('DELETE FROM mn_sessions WHERE user_id=$1', [target.id]); // must log in again
    return { summary: role === 'admin' ? `made ${target.display_name} an admin` : role === 'viewer' ? `made ${target.display_name} view-only` : `made ${target.display_name} a regular member` };
  },
  async 'user.setPassword'(t, u, p) {
    const target = await getRow(t.c, 'users', p.id); if (!target) fail(404, 'That person is gone');
    if (target.id !== u.id) needAdmin(u);
    const had = !!target.password_hash;
    await t.c.query('UPDATE mn_users SET password_hash=$1 WHERE id=$2', [hashPassword(validPassword(p.password)), target.id]);
    // sign out their other devices (keep the session that made the change)
    await t.c.query('DELETE FROM mn_sessions WHERE user_id=$1 AND token_hash<>$2', [target.id, target.id === u.id ? u._tok || '' : '']);
    const what = had ? 'changed' : 'added';
    await t.c.query('INSERT INTO mn_log (user_id, kind, summary, changes) VALUES ($1,$2,$3,$4)', [u.id, 'user', target.id === u.id ? `${what} a password on their profile` : `${what} a password on ${target.display_name}'s profile`, []]);
    return { summary: '' };
  },
  async 'user.clearPassword'(t, u, p) {
    const target = await getRow(t.c, 'users', p.id); if (!target) fail(404, 'That person is gone');
    if (target.id !== u.id) needAdmin(u);
    if (target.role === 'admin') fail(400, 'Admins always need a password');
    if (!target.password_hash) return { summary: '' };
    await t.c.query('UPDATE mn_users SET password_hash=NULL WHERE id=$1', [target.id]);
    await t.c.query('INSERT INTO mn_log (user_id, kind, summary, changes) VALUES ($1,$2,$3,$4)', [u.id, 'user', target.id === u.id ? 'removed the password from their profile' : `removed the password from ${target.display_name}'s profile`, []]);
    return { summary: '' };
  },
  async 'user.setBlocked'(t, u, p) {
    needAdmin(u);
    if (p.id === u.id) fail(400, 'You can’t block yourself');
    const target = await getRow(t.c, 'users', p.id); if (!target) fail(404, 'That person is gone');
    const blocked = !!p.blocked;
    if (blocked && target.role === 'admin') {
      const { rows } = await t.c.query(`SELECT COUNT(*)::int n FROM mn_users WHERE role='admin' AND NOT blocked AND id<>$1`, [target.id]);
      if (rows[0].n < 1) fail(400, 'Someone has to stay an admin who can log in');
    }
    await t.set('users', target.id, { blocked });
    if (blocked) await t.c.query('DELETE FROM mn_sessions WHERE user_id=$1', [target.id]);
    return { summary: blocked ? `blocked ${target.display_name} from logging in` : `let ${target.display_name} log in again` };
  },
  async 'user.delete'(t, u, p) {
    needAdmin(u);
    if (p.id === u.id) fail(400, 'You can’t remove yourself');
    const target = await getRow(t.c, 'users', p.id); if (!target) return { summary: '' };
    await t.set('users', target.id, null);
    return { summary: `removed ${target.display_name} from the crew` };
  },
  async 'users.reorder'(t, u, p) {
    needAdmin(u);
    let i = 0;
    for (const id of (p.ids || []).slice(0, 200)) await t.set('users', String(id), { sort_order: ++i });
    return { summary: 'reordered the crew' };
  },
  async 'spin.log'(t, u, p) {
    const title = clean(p.title, 200); if (!title) fail(400, 'Nothing picked');
    const via = p.mode === 'reel' ? 'the reel' : 'the wheel';
    const itemId = clean(p.item_id, 40) || null;
    const { rows } = await t.c.query('INSERT INTO mn_log (user_id, kind, summary, changes, ref) VALUES ($1,$2,$3,$4,$5) RETURNING id', [u.id, 'spin', `${p.reroll ? 're-rolled' : 'spun'} ${via} and got “${title}”`, [], itemId]);
    const item = itemId ? await getRow(t.c, 'items', itemId) : null;
    const colName = item?.collection_id ? (await getRow(t.c, 'collections', item.collection_id))?.name : null;
    return { summary: '', after: async () => {
      const to = await spinTargets(u.id, itemId);
      const invites = new Set(Object.keys(item?.invites || {}));
      // one payload per person so "you're invited" is personal
      await Promise.all(to.map(id => sendPush([id], {
        title: `${u.display_name} ${p.reroll ? 're-rolled' : 'spun'} the ${p.mode === 'reel' ? 'reel' : 'wheel'}`,
        body: `${title}${item?.year ? ` (${item.year})` : ''}${colName ? ` · ${colName}` : ''}${invites.has(id) ? '\nYou asked for an invite to this one!' : ''}`,
        icon: item?.poster_url || null, tag: 'spin-' + rows[0].id, url: '#wheel',
      })));
    } };
  },
  async 'push.subscribe'(t, u, p) {
    const sub = p.sub;
    if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) fail(400, 'That browser didn’t give a valid push subscription');
    const clean2 = { endpoint: sub.endpoint.slice(0, 1000), keys: { p256dh: String(sub.keys.p256dh).slice(0, 200), auth: String(sub.keys.auth).slice(0, 100) } };
    await t.c.query(`INSERT INTO mn_push (id, user_id, sub, ua) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id, sub=EXCLUDED.sub, ua=EXCLUDED.ua`, [pushHash(clean2.endpoint), u.id, clean2, clean(p.ua, 200)]);
    return { summary: '' };
  },
  async 'push.unsubscribe'(t, u, p) {
    if (p.endpoint) await t.c.query('DELETE FROM mn_push WHERE id=$1 AND user_id=$2', [pushHash(p.endpoint), u.id]);
    return { summary: '' };
  },
  async 'push.test'(t, u, p) {
    return { summary: '', after: async () => { const n = await sendPush([u.id], { title: 'Movie Night', body: 'Notifications work! You’ll get one like this when someone spins.', tag: 'test', url: '#wheel' }); if (!n) fail(400, 'No devices are set up for notifications yet'); } };
  },
  async 'me.notify'(t, u, p) {
    const mode = ['all', 'invited', 'off'].includes(p.mode) ? p.mode : 'all';
    await rawWrite(t.c, 'settings', 'notify:' + u.id, { id: 'notify:' + u.id, value: { mode } });
    return { summary: '' };
  },
  async 'log.revert'(t, u, p) { return revertOrRedo(t, u, p, 'revert'); },
  async 'log.redo'(t, u, p) { return revertOrRedo(t, u, p, 'redo'); },
  async 'import.legacy'(t, u, p) {
    needAdmin(u);
    const people = (p.people || []).slice(0, 100), movies = (p.movies || []).slice(0, 2000);
    const map = {};
    const { rows: existing } = await t.c.query('SELECT id, username, display_name FROM mn_users');
    let order = await maxOrder(t.c, 'mn_users');
    for (const pp of people) {
      const name = clean(pp.name, 40); if (!name) continue;
      const hit = existing.find(e => e.display_name.toLowerCase() === name.toLowerCase() || e.username === normUser(name));
      if (hit) { map[pp.id] = hit.id; continue; }
      let username = normUser(name).replace(/[^a-z0-9_.-]/g, '') || 'friend';
      while (existing.find(e => e.username === username)) username += '1';
      const id = uid();
      await t.set('users', id, { username, display_name: name, color: clean(pp.color, 20), avatar_url: /^https?:/.test(pp.photo || '') ? pp.photo : null, role: 'member', password_hash: null, sort_order: ++order, created_at: new Date().toISOString() });
      existing.push({ id, username, display_name: name });
      map[pp.id] = id;
    }
    let io = await maxOrder(t.c, 'mn_items');
    for (const m of movies) {
      const title = clean(m.title, 200); if (!title) continue;
      const ratings = {};
      for (const [k, v] of Object.entries(m.ratings || {})) if (map[k]) ratings[map[k]] = v;
      await t.set('items', uid(), {
        title, recommended_by: map[m.by] || null, rec_seen: !!m.byWatched, notify: m.notify !== false, series: !!m.series,
        status: m.status === 'watched' ? 'watched' : 'pool', sort_order: ++io, ratings: cleanRatings(ratings), added_by: u.id,
        added_at: new Date(m.addedAt || Date.now()).toISOString(), watched_at: m.watchedAt ? new Date(m.watchedAt).toISOString() : null,
      });
    }
    return { summary: `imported ${movies.length} movies and ${people.length} people from the old site` };
  },
};

async function revertOrRedo(t, u, p, mode) {
  const { rows } = await t.c.query('SELECT * FROM mn_log WHERE id=$1 FOR UPDATE', [p.id]);
  const entry = rows[0]; if (!entry) fail(404, 'That change is gone');
  if (!isAdmin(u) && entry.user_id !== u.id) fail(403, 'You can only undo your own changes');
  if (mode === 'revert' && entry.reverted) fail(400, 'Already undone');
  if (mode === 'redo' && !entry.reverted) fail(400, 'That change is already in place');
  const changes = entry.changes || [];
  if (!changes.length) fail(400, 'That change can’t be undone');
  const list = mode === 'revert' ? [...changes].reverse() : changes;
  // conflict check: rows must still look like we left them
  if (!p.force) {
    for (const ch of list) {
      const expect = mode === 'revert' ? ch.after : ch.before;
      const now = stripSecret(ch.t, await getRow(t.c, ch.t, ch.id));
      if (JSON.stringify(sortKeys(now)) !== JSON.stringify(sortKeys(expect))) {
        return { conflict: true, summary: '' };
      }
    }
  }
  for (const ch of list) {
    const target = mode === 'revert' ? ch.before : ch.after;
    if (target == null) await rawWrite(t.c, ch.t, ch.id, null);
    else {
      const row = { ...target };
      if (ch.t === 'users') {
        const cur = await getRow(t.c, 'users', ch.id);
        if (cur) delete row.password_hash; // keep current password
        else row.password_hash = null;
        if (row.role === 'admin' && !(cur && cur.password_hash)) row.role = 'member'; // can't restore an admin without a password
        if (row.username) { const { rows: dup } = await t.c.query('SELECT 1 FROM mn_users WHERE username=$1 AND id<>$2', [row.username, ch.id]); if (dup.length) row.username += '-' + uid().slice(0, 3).toLowerCase(); }
      }
      await rawWrite(t.c, ch.t, ch.id, row);
    }
  }
  await t.c.query('UPDATE mn_log SET reverted=$1, reverted_by=$2, reverted_at=now() WHERE id=$3', [mode === 'revert', u.id, entry.id]);
  return { summary: '' };
}
const sortKeys = o => o && Object.keys(o).sort().reduce((a, k) => { a[k] = o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) ? sortKeys(o[k]) : o[k]; return a; }, {});

/* ---------- routes ---------- */
async function route(req) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

  if (path === '/' || path === '/status') {
    const { rows } = await pool.query('SELECT COUNT(*)::int n FROM mn_users');
    return json({ ok: true, needs_setup: rows[0].n === 0 });
  }

  if (path === '/setup' && req.method === 'POST') {
    return json(await tx(async c => {
      await c.query('LOCK TABLE mn_users IN EXCLUSIVE MODE');
      const { rows } = await c.query('SELECT COUNT(*)::int n FROM mn_users');
      if (rows[0].n > 0) fail(409, 'Setup is already done');
      const username = validUsername(body.username);
      const user = { id: uid(), username, display_name: clean(body.display_name, 40) || username, role: 'admin', password_hash: hashPassword(validPassword(body.password)), color: COLORS[0], sort_order: 1, created_at: new Date().toISOString() };
      const t = new Tx(c, user);
      await t.set('users', user.id, user);
      await c.query('INSERT INTO mn_log (user_id, kind, summary, changes) VALUES ($1,$2,$3,$4)', [user.id, 'user', 'set up Movie Night', []]);
      const token = await newSession(c, user, req.headers.get('user-agent'));
      return { token, user: publicUser(user) };
    }));
  }

  if (path === '/login' && req.method === 'POST') {
    const username = normUser(body.username);
    if (!username) fail(400, 'Type your username');
    throttle(username);
    const { rows } = await pool.query('SELECT * FROM mn_users WHERE username=$1', [username]);
    const user = rows[0];
    if (!user) { noteFail(username); fail(404, 'No one with that username — ask Alex for yours'); }
    if (user.blocked) fail(403, 'This username is blocked from logging in — ask an admin');
    if (user.role === 'admin' || user.password_hash) {
      if (!body.password) return json({ needs_password: true, admin: user.role === 'admin' });
      if (!checkPassword(String(body.password), user.password_hash)) { noteFail(username); fail(401, 'Wrong password'); }
    }
    failures.delete(username);
    const token = await newSession(pool, user, req.headers.get('user-agent'));
    return json({ token, user: publicUser(normalizeRow(user)) });
  }

  const me = await authUser(req);
  if (!me) fail(401, 'signed_out');

  if (path === '/logout' && req.method === 'POST') {
    const token = (req.headers.get('authorization') || '').slice(7);
    await pool.query('DELETE FROM mn_sessions WHERE token_hash=$1', [sha(token)]);
    return json({ ok: true });
  }

  if (path === '/state') {
    const since = Number(url.searchParams.get('v') || 0);
    const v = await version();
    if (since && since === v) return json({ version: v, unchanged: true, me: publicUser(me) });
    return json({ ...(await fullState(me)), me: publicUser(me) });
  }

  if (path === '/act' && req.method === 'POST') {
    const fn = ACTIONS[body.op];
    if (!fn) fail(400, 'Unknown action');
    if (me.role === 'viewer' && !(body.op === 'user.update' && body.payload?.id === me.id) && !['item.invite', 'item.seen', 'item.rate', 'seen.add', 'seen.remove', 'batch', 'spin.log', 'me.notify', 'push.subscribe', 'push.unsubscribe', 'push.test'].includes(body.op) && !(['user.setPassword', 'user.clearPassword'].includes(body.op) && body.payload?.id === me.id)) fail(403, 'You have view-only access — ask an admin if you want to make changes');
    const result = await tx(async c => {
      const t = new Tx(c, me);
      const r = await fn(t, me, body.payload || {});
      await syncWheel(t);
      if (r?.summary) await t.log(body.op.split('.')[0], r.summary);
      return r;
    });
    if (typeof result?.after === 'function') await result.after(); // after commit (e.g. push notifications)
    return json({ ok: !result?.conflict, conflict: !!result?.conflict, id: result?.id || null, ...(await fullState(await getRow(pool, 'users', me.id) || me)), me: publicUser(await getRow(pool, 'users', me.id) || me) });
  }

  fail(404, 'Not found');
}

export default {
  async fetch(req) {
    try { return await route(req); }
    catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      if (e && e.code === '23505') return json({ error: 'That already exists' }, 409);
      console.error(e);
      return json({ error: 'Something went wrong on the server' }, 500);
    }
  },
};
