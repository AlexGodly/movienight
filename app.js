/* Movie Night — cloud edition. Data lives in Neon, served by the movienight function. */
(() => {
'use strict';

const API = (window.MN_API || 'https://br-falling-heart-bdhytc5p-movienight.compute.c-8.us-east-2.aws.neon.tech').replace(/\/$/, '');
const TOKEN_KEY = 'mn.token';
const LOCAL_KEY = 'mn.local';
const LEGACY_KEY = 'movienight.v1';
const COLORS = ['#f2c46d','#ff7a8a','#7cc7ff','#a98bff','#5fd49a','#ff9f5a','#f78fe0','#6ee7e0','#d4e157','#ffb3a7','#9fb4ff','#c7a17a'];
const WHEEL_COLORS = ['#f2c46d','#e0675f','#3f7fd9','#8a5cf6','#2fb67c','#e88a3a','#d65db1','#2bb3ad','#b8c23a','#c9506b','#5a6ee0','#b68654'];
const VIEWS = ['wheel', 'list', 'history', 'board', 'trophies', 'crew', 'log', 'profile', 'collection'];

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, '');
const initials = n => (n || '?').trim().split(/\s+/).map(w => [...w][0]).slice(0, 2).join('').toUpperCase();
const ts = d => (d ? Date.parse(d) : 0);

/* ---------- state ---------- */
let S = { version: 0, users: [], items: [], collections: [], log: [], settings: {}, me: null };
let token = lsGet(TOKEN_KEY);
let local = { sound: true, confetti: true, ignoreSelf: false, listView: 'list', spinMode: 'wheel', listTab: 'movies', lf: {}, ...(safeJSON(lsGet(LOCAL_KEY)) || {}) };
let skipped = new Set();
let currentPick = null;
let spinning = false;
let rotation = 0;
let boardSort = 'taste', boardPeriod = 'week', periodOffset = 0;
let charts = {};
let view = 'wheel', profileId = null, collectionId = null, colPageTab = 'all', profileTab = 'wheel', lastProfileId = null;

function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} }
function safeJSON(s) { try { return JSON.parse(s); } catch (e) { return null; } }
function saveLocal() { lsSet(LOCAL_KEY, JSON.stringify(local)); }

/* ---------- API ---------- */
class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
async function api(path, body) {
  let r;
  try {
    r = await fetch(API + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) { setSync('off'); throw new ApiError("Can't reach the server — check your internet", 0); }
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && data.error === 'signed_out') { signedOut(); throw new ApiError('Signed out', 401); }
  if (!r.ok) throw new ApiError(data.error || 'Something went wrong', r.status);
  setSync('ok');
  return data;
}
function applyState(d) {
  if (!d || d.unchanged) { if (d?.me) S.me = d.me; return false; }
  for (const k of ['version', 'users', 'items', 'collections', 'log', 'settings', 'me', 'push_key']) if (k in d) S[k] = d[k];
  checkSpins();
  return true;
}
/* ---------- spin notifications ---------- */
let lastSpinSeen = null;
const notifyMode = () => S.settings?.['notify:' + S.me?.id]?.mode || 'all';
function checkSpins() {
  if (!S.me || !Array.isArray(S.log)) return;
  const spins = S.log.filter(l => l.kind === 'spin');
  const top = spins.length ? spins[0].id : 0;
  if (lastSpinSeen == null) { lastSpinSeen = top; return; } // don't replay old spins on load
  const fresh = spins.filter(l => l.id > lastSpinSeen && l.user_id !== S.me.id).reverse();
  lastSpinSeen = Math.max(lastSpinSeen, top);
  const mode = notifyMode();
  if (mode === 'off') return;
  for (const l of fresh) {
    const m = l.ref ? S.items.find(x => x.id === l.ref) : null;
    if (mode === 'invited' && !(m && inviteIds(m).includes(S.me.id))) continue;
    const invited = m && inviteIds(m).includes(S.me.id);
    const text = `${uname(l.user_id)} ${l.summary}${invited ? ' — you asked for an invite!' : ''}`;
    if (document.visibilityState === 'visible') toast(text, 'spin'); // system notifications come from the push service
  }
}
/* ---------- push notifications (work with the site closed) ---------- */
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
let swReg = null, pushState = 'unknown';
async function getSW() {
  if (!('serviceWorker' in navigator)) return null;
  if (!swReg) swReg = await navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => null);
  return swReg;
}
function b64ToBytes(b64) { const s = (b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'); const raw = atob(s); return Uint8Array.from(raw, c => c.charCodeAt(0)); }
async function currentSub() { const r = await getSW(); return r ? r.pushManager.getSubscription() : null; }
async function refreshPushState() {
  if (!pushSupported()) pushState = 'unsupported';
  else if (Notification.permission === 'denied') pushState = 'denied';
  else pushState = (Notification.permission === 'granted' && await currentSub()) ? 'on' : 'off';
  if (view === 'crew') renderNotifCard();
}
async function enablePush() {
  if (!S.push_key) { toast('Notifications aren’t set up on the server yet', 'err'); return; }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast(perm === 'denied' ? 'Notifications are blocked — allow them for this site in your browser settings' : 'Notifications weren’t allowed', 'err'); await refreshPushState(); return; }
  const reg = await getSW(); await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const key = b64ToBytes(S.push_key);
  if (sub && sub.options?.applicationServerKey && new Uint8Array(sub.options.applicationServerKey).toString() !== key.toString()) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await act('push.subscribe', { sub: sub.toJSON(), ua: navigator.userAgent.slice(0, 200) }, { quiet: true });
  toast('Notifications are on for this device');
  await refreshPushState();
}
async function disablePush({ silent = false } = {}) {
  const sub = await currentSub().catch(() => null);
  if (sub) { try { await act('push.unsubscribe', { endpoint: sub.endpoint }, { quiet: true }); } catch (e) {} await sub.unsubscribe().catch(() => {}); }
  if (!silent) toast('Notifications are off for this device');
  await refreshPushState();
}
// keep the server's copy of this device fresh (subscriptions can rotate)
async function syncPush() {
  if (!pushSupported() || Notification.permission !== 'granted' || !S.push_key) { refreshPushState(); return; }
  try { const sub = await currentSub(); if (sub) await api('/act', { op: 'push.subscribe', payload: { sub: sub.toJSON(), ua: navigator.userAgent.slice(0, 200) } }); } catch (e) {}
  refreshPushState();
}
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => { if (e.data?.type === 'mn-push') poll(); });
let busy = 0;
async function act(op, payload = {}, { quiet = false } = {}) {
  busy++; setSync('busy');
  try {
    const d = await api('/act', { op, payload });
    applyState(d); renderAll();
    return d;
  } catch (e) {
    if (!quiet && e.status !== 401) toast(e.message, 'err');
    throw e;
  } finally { busy--; if (!busy) setSync('ok'); }
}
let pollTimer = null, polling = false;
async function poll() {
  if (!token || polling || busy) return;
  polling = true;
  try { const d = await api('/state?v=' + S.version); if (applyState(d)) renderAll(); }
  catch (e) {}
  finally { polling = false; }
}
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (document.visibilityState === 'visible') poll(); }, 4000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') poll(); });
window.addEventListener('focus', poll);
function setSync(s) {
  const el = $('#sync'); if (!el) return;
  el.className = 'sync ' + s;
  el.title = { ok: 'Synced with the cloud', busy: 'Saving…', off: 'Offline — will retry' }[s] || '';
}

/* ---------- auth ---------- */
async function boot() {
  showAuth('loading');
  if (token) {
    try { const d = await api('/state'); applyState(d); enterApp(); return; }
    catch (e) { if (e.status !== 401) { showAuth('login'); $('#loginErr').textContent = e.message; return; } }
  }
  try {
    const st = await api('/status');
    showAuth(st.needs_setup ? 'setup' : 'login');
  } catch (e) { showAuth('login'); $('#loginErr').textContent = e.message; }
}
function showAuth(mode) {
  $('#auth').classList.remove('hidden');
  $('#app').classList.add('hidden');
  $('#authLoading').classList.toggle('hidden', mode !== 'loading');
  $('#loginForm').classList.toggle('hidden', mode !== 'login');
  $('#setupForm').classList.toggle('hidden', mode !== 'setup');
  if (mode === 'login') setTimeout(() => $('#loginUser').focus(), 50);
}
function signedOut() {
  token = null; lsSet(TOKEN_KEY, null); clearInterval(pollTimer);
  S = { version: 0, users: [], items: [], collections: [], log: [], me: null };
  $('#pwWrap').classList.add('hidden'); $('#loginPass').value = '';
  showAuth('login');
}
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#loginBtn'); btn.disabled = true; $('#loginErr').textContent = '';
  try {
    const body = { username: $('#loginUser').value };
    if (!$('#pwWrap').classList.contains('hidden')) body.password = $('#loginPass').value;
    const d = await api('/login', body);
    if (d.needs_password) { $('#pwHint').textContent = d.admin ? "You're an admin, so you need your password too." : 'This profile is protected with a password.'; $('#pwWrap').classList.remove('hidden'); $('#loginPass').focus(); return; }
    token = d.token; lsSet(TOKEN_KEY, token);
    applyState(await api('/state'));
    enterApp();
    toast(`Welcome, ${S.me.display_name}!`);
  } catch (err) { $('#loginErr').textContent = err.message; }
  finally { btn.disabled = false; }
});
$('#loginUser').addEventListener('input', () => { $('#pwWrap').classList.add('hidden'); $('#loginErr').textContent = ''; });
$('#setupForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#setupErr').textContent = '';
  if ($('#setupPass').value !== $('#setupPass2').value) { $('#setupErr').textContent = "The passwords don't match"; return; }
  try {
    const d = await api('/setup', { username: $('#setupUser').value, display_name: $('#setupName').value, password: $('#setupPass').value });
    token = d.token; lsSet(TOKEN_KEY, token);
    applyState(await api('/state'));
    enterApp();
    toast('All set! Add your crew in the Crew tab');
  } catch (err) { $('#setupErr').textContent = err.message; }
});
$('#signOut').addEventListener('click', async () => {
  await disablePush({ silent: true }).catch(() => {}); // this device shouldn't keep getting someone's alerts
  try { await api('/logout', {}); } catch (e) {}
  signedOut();
});
function enterApp() {
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  startPolling();
  route();
  renderAll();
  syncPush();
}

/* ---------- lookups ---------- */
const isAdmin = () => S.me?.role === 'admin';
const isViewer = () => S.me?.role === 'viewer';
const ROLE_LABEL = { admin: 'Admin', member: 'Member', viewer: 'View only' };
const ROLE_HELP = {
  member: 'Members log in with just their username and can add, recommend, spin, watch and rate.',
  viewer: 'View-only people log in with just their username. They can look at everything and spin, but can’t change anything.',
  admin: 'Admins log in with username + password and can add, edit and remove people, movies and everything else.',
};
const user = id => S.users.find(u => u.id === id);
const uname = id => user(id)?.display_name || (id ? 'Former member' : 'Nobody');
const pool = () => S.items.filter(m => m.status === 'pool' && !m.collection_id);
const watched = () => S.items.filter(m => m.status === 'watched').sort((a, b) => ts(b.watched_at) - ts(a.watched_at));
const colItems = cid => S.items.filter(m => m.collection_id === cid).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
const nextOf = cid => colItems(cid).find(m => m.status === 'pool');
const col = id => S.collections.find(c => c.id === id);
const canEdit = x => !isViewer() && (isAdmin() || x.added_by === S.me?.id || x.recommended_by === S.me?.id);
const userColor = id => user(id)?.color || '#55535c';
let wheelEntriesOverride = null;
// queue: every standalone movie + every collection (on wheel, with a next movie), in queue order.
// The first `wheel_cap` entries are on the wheel, the rest wait in the queue.
const wheelCap = () => { const c = S.settings?.wheel?.wheel_cap; return c == null ? 20 : c; };
function queueEntries() {
  const out = pool().map(m => ({ kind: 'item', t: 'items', id: m.id, rid: m.id, label: m.title, item: m, qp: m.queue_pos, at: ts(m.added_at) }));
  for (const c of S.collections) {
    if (!c.on_wheel) continue;
    const n = nextOf(c.id);
    if (n) out.push({ kind: 'col', t: 'collections', id: 'c:' + c.id, rid: c.id, label: c.name, item: n, col: c, qp: c.queue_pos, at: ts(c.added_at) });
  }
  return out.sort((a, b) => (a.qp ?? Infinity) - (b.qp ?? Infinity) || a.at - b.at);
}
// auto-fill on: the wheel is simply the first `cap` entries, so a free spot is filled from the queue.
// auto-fill off: the wheel is the saved set of keys; a spot that opens stays empty (new movies still join if there's room).
const autoFill = () => S.settings?.wheel?.auto_fill !== false;
const hasQueue = () => !!wheelCap() || !autoFill();
function wheelSplit() {
  const q = queueEntries(), cap = wheelCap();
  if (autoFill()) return cap ? { wheel: q.slice(0, cap), queue: q.slice(cap) } : { wheel: q, queue: [] };
  const keys = new Set(S.settings?.wheel?.wheel_keys || []);
  let wheel = q.filter(e => keys.has(e.id));
  if (cap) wheel = wheel.slice(0, cap);
  const w = new Set(wheel.map(e => e.id));
  return { wheel, queue: q.filter(e => !w.has(e.id)) };
}
function onWheelAll() { return wheelSplit().wheel; }
function queuedAll() { return wheelSplit().queue; }
function displayList() { const { wheel, queue } = wheelSplit(); return [...wheel, ...queue]; }
// 1-based spot in the queue, or 0 if it's on the wheel / not in it
function queueNo(id) { const i = queuedAll().findIndex(e => e.id === id); return i + 1; }
function isOnWheel(id) { return onWheelAll().some(e => e.id === id); }
// Plan moving entries to the wheel or the queue (optionally at a spot in the list without them).
// Returns { order, wheel_keys? } for queue.set, or { blocked } when auto-fill would undo it.
function planMove(ids, dest, at = null) {
  const idSet = new Set(ids), cap = wheelCap(), { wheel, queue } = wheelSplit();
  const all = [...wheel, ...queue], moved = all.filter(e => idSet.has(e.id));
  if (!moved.length) return null;
  const L = all.filter(e => !idSet.has(e.id));
  const toOrder = list => list.map(x => ({ t: x.t, id: x.rid }));
  if (autoFill()) {
    if (at == null) at = dest === 'wheel' ? Math.max(0, Math.min(L.length, (cap || L.length) - moved.length)) : Math.min(L.length, cap || L.length);
    L.splice(Math.max(0, Math.min(L.length, at)), 0, ...moved);
    if (dest === 'queue' && cap && L.findIndex(e => idSet.has(e.id)) < cap) return { blocked: true };
    return { order: toOrder(L) };
  }
  const W = new Set(wheel.filter(e => !idSet.has(e.id)).map(e => e.id)), wn = W.size;
  if (at == null) at = dest === 'wheel' ? wn : L.length;
  at = dest === 'wheel' ? Math.min(at, wn) : Math.max(at, wn);
  L.splice(Math.min(at, L.length), 0, ...moved);
  if (dest === 'wheel') moved.forEach(e => W.add(e.id));
  if (cap && W.size > cap) { // wheel overflows: the last ones that weren't moved slide to the front of the queue
    let extra = W.size - cap;
    for (let i = L.length - 1; i >= 0 && extra > 0; i--) if (W.has(L[i].id) && !idSet.has(L[i].id)) { W.delete(L[i].id); extra--; }
    for (let i = L.length - 1; i >= 0 && extra > 0; i--) if (W.has(L[i].id)) { W.delete(L[i].id); extra--; }
  }
  const out = [...L.filter(e => W.has(e.id)), ...L.filter(e => !W.has(e.id))];
  return { order: toOrder(out), wheel_keys: out.filter(e => W.has(e.id)).map(e => e.id) };
}
const ROOM_MSG = 'There’s room on the wheel, so auto-fill would put it right back — turn off “Auto-fill wheel” to keep spots empty';
function wheelEntries() {
  if (wheelEntriesOverride) return wheelEntriesOverride;
  return onWheelAll().filter(e => !skipped.has(e.id));
}
function avgOf(m, excludeId = null) {
  const vals = Object.entries(m.ratings || {}).filter(([k, v]) => v > 0 && k !== excludeId).map(([, v]) => v);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}
const myRating = m => m.ratings?.[S.me?.id] || 0;
const ratingCount = m => Object.values(m.ratings || {}).filter(v => v > 0).length;
// "You 8 · Avg 7.5 (3)" — everyone can rate any movie, before or after it's watched
function ratePills(m, { big = false } = {}) {
  if (m.status === 'seen') return '';
  const mine = myRating(m), a = avgOf(m), n = ratingCount(m);
  return `<span class="rpills${big ? ' big' : ''}"><button class="rpill mine${mine ? ' on' : ''}" data-act="rate" title="${mine ? 'Your rating — click to change it' : 'Rate it — you can rate before or after it’s watched'}">${ic('star')}<span>${mine ? `You <b>${fmt(mine)}</b>` : 'Rate'}</span></button><span class="rpill avg${a == null ? ' none' : ''}" title="${n ? `Average of ${n} rating${n === 1 ? '' : 's'}${m.status === 'pool' ? ' (counts for the leaderboard once it’s watched)' : ''}` : 'Nobody rated it yet'}">Avg <b>${a == null ? '—' : fmt(a)}</b>${n ? `<small>${n}</small>` : ''}</span></span>`;
}
function nextTitle(t) {
  const romans = ['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'];
  let m = t.match(/^(.*\s)(I{1,3}|IV|V|VI{0,3}|IX|X|XI{0,2})\s*$/);
  if (m) { const i = romans.indexOf(m[2]); if (i >= 0 && i < romans.length - 1) return m[1] + romans[i + 1]; }
  m = t.match(/^(.*?)(\d+)\s*$/);
  if (m && +m[2] < 100) return m[1] + (+m[2] + 1);
  return /\d/.test(t) ? `${t} Part 2` : `${t} 2`;
}
function ago(d) {
  const s = Math.max(1, (Date.now() - ts(d)) / 1000);
  if (s < 60) return 'just now';
  const units = [[60, 'min'], [24, 'h'], [7, 'd'], [4.35, 'w'], [12, 'mo'], [Infinity, 'y']];
  let v = s / 60;
  for (const [k, u] of units) { if (v < k) return `${Math.floor(v)}${u === 'min' ? ' min' : u} ago`; v /= k; }
  return '';
}
const dateStr = d => new Date(ts(d)).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/* ---------- UI helpers ---------- */
const ic = (n, cls = '') => `<svg class="ic${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast show ' + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), kind === 'err' ? 4200 : kind === 'spin' ? 6500 : 2400);
}
function openModal(id) { $('#m-' + id).classList.add('open'); }
function closeModal(id) { $('#m-' + id).classList.remove('open'); }
function closeAll() { $$('.modal.open').forEach(m => m.id !== 'm-confirm' && m.classList.remove('open')); }
function confirmBox(title, text, okLabel = 'Yes', danger = true) {
  return new Promise(res => {
    $('#cfTitle').textContent = title; $('#cfText').textContent = text;
    const ok = $('#cfOk'); ok.textContent = okLabel; ok.className = 'btn ' + (danger ? 'danger' : 'gold');
    openModal('confirm');
    const modal = $('#m-confirm');
    const done = v => { ok.removeEventListener('click', onOk); modal.removeEventListener('click', onClose); closeModal('confirm'); res(v); };
    const onOk = () => done(true);
    const onClose = e => { if (e.target.matches('[data-close]') || e.target === modal) done(false); };
    ok.addEventListener('click', onOk); modal.addEventListener('click', onClose);
  });
}
function img(url, cls, alt = '') {
  return `<img class="${cls}" src="${esc(url)}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.classList.add('broken')">`;
}
function avatar(id, cls = '') {
  const u = user(id);
  const color = u?.color || '#55535c';
  const name = u ? u.display_name : uname(id);
  const inner = u?.avatar_url ? img(u.avatar_url, 'av-img', name) : '';
  return `<span class="avatar ${cls}" style="--c:${esc(color)}" title="${esc(name)}"><b>${esc(u ? initials(u.display_name) : '?')}</b>${inner}</span>`;
}
function ulink(id, withAvatar = false) {
  if (!id || !user(id)) return `<span class="ulink none">${withAvatar ? avatar(id) : ''}${esc(uname(id))}</span>`;
  return `<a class="ulink" href="#profile/${esc(id)}">${withAvatar ? avatar(id) : ''}<span>${esc(uname(id))}</span></a>`;
}
function poster(url, title, cls = 'poster') {
  return `<div class="${cls}">${url ? img(url, 'poster-img', title) : ''}<span class="poster-fallback">${esc(initials(title || '?'))}</span></div>`;
}
function badges(m, { compact = false, interactive = false } = {}) {
  const name = esc(uname(m.recommended_by));
  const tog = k => (interactive && canEdit(m) ? `data-toggle="${k}"` : '');
  const out = [];
  if (m.recommended_by) {
    out.push(m.rec_seen
      ? `<span class="badge yes" ${tog('rec_seen')}>${ic('check')} ${compact ? 'Seen it' : name + ' has seen it'}</span>`
      : `<span class="badge no" ${tog('rec_seen')}>${ic('eye-off')} ${compact ? 'Not seen' : name + " hasn't seen it"}</span>`);
    out.push(m.notify
      ? `<span class="badge bell" ${tog('notify')}>${ic('bell')} ${compact ? 'Invite' : 'Tell ' + name + ' about the watch party'}</span>`
      : `<span class="badge" ${tog('notify')}>${ic('bell-off')} ${compact ? "Don't invite" : name + " doesn't need an invite"}</span>`);
  }
  if (m.series) out.push(`<span class="badge series" ${tog('series')}>${ic('film')} Series</span>`);
  return out.join('');
}
// who wants an invite / has seen it (the recommender's own flags count too)
function inviteIds(m) {
  const out = m.notify && m.recommended_by ? [m.recommended_by] : [];
  for (const k of Object.keys(m.invites || {})) if (k !== m.recommended_by && user(k)) out.push(k);
  return out;
}
let _psFor = null, _ps = null;
function personalSeenMap() { // title -> users who logged it in their personal seen list
  if (_psFor === S.items) return _ps;
  _ps = new Map();
  for (const m of S.items) if (m.status === 'seen') { const k = m.title.trim().toLowerCase(); if (!_ps.has(k)) _ps.set(k, new Set()); _ps.get(k).add(m.added_by); }
  _psFor = S.items; return _ps;
}
function seenIds(m) {
  if (m.status === 'seen') return user(m.added_by) ? [m.added_by] : [];
  const out = m.rec_seen && m.recommended_by ? [m.recommended_by] : [];
  for (const k of Object.keys(m.seen_by || {})) if (k !== m.recommended_by && user(k)) out.push(k);
  for (const k of personalSeenMap().get(m.title.trim().toLowerCase()) || []) if (!out.includes(k) && user(k)) out.push(k);
  return out;
}
const meIn = (ids) => ids.includes(S.me?.id);
function stack(ids, max = 4) {
  if (!ids.length) return '';
  const names = ids.map(uname).join(', ');
  return `<span class="stack" title="${esc(names)}">${ids.slice(0, max).map(id => avatar(id)).join('')}${ids.length > max ? `<span class="more">+${ids.length - max}</span>` : ''}</span>`;
}
function mineToggles(m, { big = false, seenOnly = false } = {}) {
  const inv = meIn(inviteIds(m)), seen = meIn(seenIds(m));
  return `<span class="mine${big ? ' big' : ''}">
    ${seenOnly ? '' : `<button class="mtog${inv ? ' on' : ''}" data-mine="invite" title="${inv ? "You'll be invited — click to undo" : 'Invite me to the watch party for this one'}">${ic(inv ? 'bell' : 'bell-off')}<span>${inv ? "I'm in" : 'Invite me'}</span></button>`}
    <button class="mtog${seen ? ' on seen' : ''}" data-mine="seen" title="${seen ? 'You saw it before (personal — the movie stays on the wheel). Click to undo' : 'You saw this before on your own. It stays on the wheel for movie night.'}">${ic(seen ? 'check' : 'eye')}<span>${seen ? 'Seen before' : "I've seen it before"}</span></button>
  </span>`;
}
function peopleLine(m) {
  const inv = inviteIds(m), seen = seenIds(m);
  return `${inv.length ? `<span class="pl" title="Wants an invite">${ic('bell')}${stack(inv)}</span>` : ''}${seen.length ? `<span class="pl seen" title="Already seen it">${ic('eye')}${stack(seen)}</span>` : ''}`;
}
async function toggleMine(id, kind) {
  const m = S.items.find(x => x.id === id); if (!m) return;
  try {
    if (kind === 'invite') { const on = !meIn(inviteIds(m)); await act('item.invite', { id, want: on }); toast(on ? `You'll be invited to “${m.title}”` : `No invite for “${m.title}”`); }
    else { const on = !meIn(seenIds(m)); await act('item.seen', { id, seen: on }); toast(on ? `Noted: you've seen “${m.title}” before (it stays on the wheel)` : `Unmarked “${m.title}”`); }
  } catch (e) {}
}
function fillUserSelect(sel, value, { none = false } = {}) {
  const v = value ?? sel.value;
  sel.innerHTML = (none ? '<option value="">Nobody</option>' : '') + S.users.map(u => `<option value="${esc(u.id)}">${esc(u.display_name)}${u.id === S.me?.id ? ' (me)' : ''}</option>`).join('');
  sel.value = v && S.users.some(u => u.id === v) ? v : (none ? '' : S.me?.id || '');
  if (sel.classList.contains('user-select')) { crewSelect(sel); sel._crew.show(); }
}
// Turns a <select> of people into a searchable picker. The select stays the source of truth
// (other code reads/writes .value as before); the text box just mirrors it.
function crewSelect(sel) {
  if (sel._crew) return;
  const wrap = document.createElement('div'); wrap.className = 'combo crew-combo';
  wrap.innerHTML = `<input autocomplete="off" placeholder="Search the crew…"><div class="combo-menu"></div>`;
  sel.after(wrap); sel.classList.add('hidden-select');
  const input = wrap.firstElementChild;
  const proto = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const show = () => { const o = sel.selectedOptions[0]; input.value = o ? o.textContent : ''; const u = user(sel.value); wrap.style.setProperty('--c', u?.color || '#55535c'); wrap.classList.toggle('has-user', !!u); };
  Object.defineProperty(sel, 'value', { configurable: true, get() { return proto.get.call(this); }, set(v) { proto.set.call(this, v); show(); } });
  combo(input, {
    options: q => [...sel.options].filter(o => !q || o.textContent.toLowerCase().includes(q) || (user(o.value)?.username || '').includes(q))
      .map(o => ({ id: o.value, html: o.value ? `${avatar(o.value)}<span class="grow">${esc(o.textContent)}</span>` : `<span class="muted">${esc(o.textContent)}</span>` })),
    onPick: o => { sel.value = o.id; sel.dispatchEvent(new Event('change', { bubbles: true })); },
    onBlur: show,
  });
  sel._crew = { show };
  show();
}
function fillColSelect(sel, value) {
  sel.innerHTML = '<option value="">Not in a collection</option>' + S.collections.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  sel.value = value || '';
}
function wirePosterPreview(input, target, fallbackEmoji) {
  const upd = () => {
    const v = input.value.trim();
    if (target.tagName === 'IMG') { target.classList.toggle('hidden', !/^https?:\/\//.test(v)); if (/^https?:\/\//.test(v)) target.src = v; }
    else target.innerHTML = /^https?:\/\//.test(v) ? img(v, 'poster-img') + `<span>${fallbackEmoji}</span>` : `<span>${fallbackEmoji}</span>`;
  };
  input.addEventListener('input', upd);
  return upd;
}

/* ---------- searchable pickers ---------- */
function combo(input, { options, onPick, onBlur, keepOpen = false }) {
  const menu = input.nextElementSibling;
  let items = [], hi = 0, q = '';
  const render = () => {
    items = options(q.trim().toLowerCase());
    menu.innerHTML = items.length ? items.map((o, i) => `<div class="combo-opt${i === hi ? ' hi' : ''}" data-i="${i}">${o.html}</div>`).join('') : '<div class="combo-empty">No matches</div>';
    menu.classList.add('open');
  };
  const pick = o => { onPick(o); if (keepOpen) { q = ''; hi = 0; render(); } else menu.classList.remove('open'); };
  input.addEventListener('focus', () => { q = keepOpen ? input.value : ''; hi = 0; render(); if (!keepOpen) input.select(); });
  input.addEventListener('input', () => { q = input.value; hi = 0; render(); });
  input.addEventListener('keydown', e => {
    if (!menu.classList.contains('open')) return;
    if (e.key === 'ArrowDown') { hi = Math.min(items.length - 1, hi + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { hi = Math.max(0, hi - 1); render(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[hi]) pick(items[hi]); }
    else if (e.key === 'Escape') { menu.classList.remove('open'); e.stopPropagation(); }
  });
  menu.addEventListener('mousedown', e => { const o = e.target.closest('[data-i]'); if (!o) return; e.preventDefault(); pick(items[+o.dataset.i]); });
  input.addEventListener('blur', () => setTimeout(() => { menu.classList.remove('open'); onBlur?.(); }, 120));
}
function colOptions(q) {
  const none = { id: '', html: `<span class="muted">Not in a collection</span>` };
  const list = S.collections.filter(c => !q || c.name.toLowerCase().includes(q)).map(c => {
    const n = colItems(c.id).length;
    return { id: c.id, html: `${ic('library-big')}<span class="grow">${esc(c.name)}</span><span class="muted small">${n} movie${n === 1 ? '' : 's'}</span>` };
  });
  return q ? list : [none, ...list];
}
function colPicker(input) {
  const st = { id: '' };
  const show = () => { input.value = st.id && col(st.id) ? col(st.id).name : ''; };
  combo(input, { options: colOptions, onPick: o => { st.id = o.id; show(); }, onBlur: show });
  return { get: () => (st.id && col(st.id) ? st.id : null), set: id => { st.id = id || ''; show(); } };
}

/* ---------- routing ---------- */
function route() {
  const h = location.hash.slice(1);
  const [v, arg] = h.split('/');
  view = VIEWS.includes(v) ? v : 'wheel';
  profileId = view === 'profile' ? (arg || S.me?.id) : null;
  if (view === 'collection' && arg !== collectionId) colPageTab = 'all';
  collectionId = view === 'collection' ? arg : null;
  $$('#tabs a, #bottomNav a').forEach(a => a.classList.toggle('active', a.dataset.view === view || (view === 'profile' && a.dataset.view === 'crew') || (view === 'collection' && a.dataset.view === 'list') || (view === 'log' && a.dataset.view === 'crew')));
  $$('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + view));
  $('#meDrop').classList.remove('open');
  if (view !== 'list') { $('#batchBar').classList.remove('show'); document.body.classList.remove('selecting'); }
  renderView();
  window.scrollTo({ top: 0 });
}
window.addEventListener('hashchange', () => { if (S.me) route(); });

/* ---------- wheel ---------- */
const canvas = $('#wheel');
const ctx = canvas.getContext('2d');
function drawWheel() {
  const items = wheelEntries();
  const W = canvas.width, R = W / 2, cx = R, cy = R;
  ctx.clearRect(0, 0, W, W);
  $('#wheelEmpty').classList.toggle('hidden', items.length > 0 || pool().length + S.collections.length > 0 && skipped.size > 0);
  $('#spinBtn').disabled = items.length === 0 || spinning;
  ctx.beginPath(); ctx.arc(cx, cy, R - 4, 0, Math.PI * 2);
  const rim = ctx.createLinearGradient(0, 0, W, W);
  rim.addColorStop(0, '#3a3020'); rim.addColorStop(.5, '#1b1712'); rim.addColorStop(1, '#3a3020');
  ctx.fillStyle = rim; ctx.fill();
  const r = R - 30;
  if (!items.length) { ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = '#16161d'; ctx.fill(); return; }
  const n = items.length, seg = (Math.PI * 2) / n;
  items.forEach((e, i) => {
    const a0 = rotation + i * seg;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, r, a0, a0 + seg); ctx.closePath();
    let ci = i % WHEEL_COLORS.length;
    if (i === n - 1 && n > 1 && ci === 0) ci = 1 + (i % (WHEEL_COLORS.length - 1));
    const colr = WHEEL_COLORS[ci];
    const g = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r);
    g.addColorStop(0, shade(colr, -35)); g.addColorStop(1, colr);
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(a0 + seg / 2);
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    const size = Math.max(n > 40 ? 11 : 14, Math.min(34, seg * r * 0.55));
    ctx.font = `600 ${size}px Outfit, sans-serif`;
    let label = e.label;
    const maxW = r * 0.68;
    while (ctx.measureText(label).width > maxW && label.length > 3) label = label.slice(0, -2);
    if (label !== e.label) label = label.trim() + '…';
    ctx.fillStyle = luminance(colr) > 0.55 ? '#1a1205' : '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.25)'; ctx.shadowBlur = 4;
    ctx.fillText(label, r - 26, 0);
    ctx.restore();
  });
  const pegs = Math.min(n, 60);
  for (let i = 0; i < pegs; i++) {
    const a = rotation + i * (Math.PI * 2 / pegs);
    ctx.beginPath(); ctx.arc(cx + Math.cos(a) * (R - 17), cy + Math.sin(a) * (R - 17), 5, 0, Math.PI * 2);
    ctx.fillStyle = '#f2c46d'; ctx.fill();
  }
  const shine = ctx.createRadialGradient(cx, cy - r * 0.4, 0, cx, cy, r);
  shine.addColorStop(0, 'rgba(255,255,255,0.10)'); shine.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = shine; ctx.fill();
}
function shade(hex, amt) { const n = parseInt(hex.slice(1), 16); const c = v => Math.max(0, Math.min(255, v + amt)); return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`; }
function luminance(hex) { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; }
let audioCtx;
function tickSound() {
  if (!local.sound) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'triangle'; o.frequency.value = 1500 + Math.random() * 300;
    g.gain.setValueAtTime(0.06, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.05);
    o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.05);
  } catch (e) {}
}
function spin() { if (local.spinMode === 'reel') spinReel(); else spinWheel(); }
function spinWheel() {
  const items = wheelEntries();
  if (spinning || !items.length) return;
  spinning = true; $('#spinBtn').disabled = true;
  const n = items.length, seg = Math.PI * 2 / n, TAU = Math.PI * 2;
  const idx = Math.floor(Math.random() * n);
  const jitter = (Math.random() - 0.5) * seg * 0.7;
  const target = -Math.PI / 2 - (idx + 0.5) * seg - jitter;
  const delta = ((target - rotation) % TAU + TAU) % TAU;
  const start = rotation, end = rotation + delta + TAU * (5 + Math.floor(Math.random() * 3));
  const dur = 5200 + Math.random() * 1200, t0 = performance.now();
  let lastSeg = Math.floor(((-Math.PI / 2 - start) % TAU + TAU) % TAU / seg);
  const ease = t => 1 - Math.pow(1 - t, 4);
  const pointer = $('.pointer');
  const picked = items[idx];
  function frame(now) {
    const t = Math.min(1, (now - t0) / dur);
    rotation = start + (end - start) * ease(t);
    const s = Math.floor(((-Math.PI / 2 - rotation) % TAU + TAU) % TAU / seg);
    if (s !== lastSeg) { lastSeg = s; tickSound(); pointer.classList.remove('tick'); void pointer.offsetWidth; pointer.classList.add('tick'); }
    drawWheelFrozen(items);
    if (t < 1) requestAnimationFrame(frame);
    else { rotation = ((rotation % TAU) + TAU) % TAU; spinning = false; drawWheel(); showResult(picked); }
  }
  requestAnimationFrame(frame);
}
// during a spin, draw the snapshot taken at spin start (sync updates must not change slices mid-spin)
function drawWheelFrozen(items) { try { wheelEntriesOverride = items; drawWheel(); } finally { wheelEntriesOverride = null; } }
$('#spinBtn').addEventListener('click', spin);

/* ---------- reel (case-opening style) ---------- */
const reelStrip = $('#reelStrip'), reelWin = $('#reelWindow');
let reelX = 0, reelCards = [];
function entryPoster(e) { return e.item.poster_url || e.col?.poster_url || ''; }
function reelCard(e, i) {
  const p = entryPoster(e), c = userColor(e.item.recommended_by);
  const label = e.kind === 'col' ? e.col.name : e.item.title;
  return `<div class="reel-card" data-i="${i}" style="--c:${esc(c)}">
    ${p ? img(p, 'poster-img', label) : ''}
    <div class="reel-fallback"><span>${esc(label)}</span></div>
    ${p || e.kind === 'col' ? `<div class="reel-label">${e.kind === 'col' ? ic('library-big') + ' ' + (p ? esc(label) : 'Collection') : esc(label)}</div>` : ''}
  </div>`;
}
function shuffled(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function buildStrip(entries, length, targetIdx, target) {
  const out = [];
  let bag = [];
  for (let i = 0; i < length; i++) {
    if (i === targetIdx && target) { out.push(target); continue; }
    if (!bag.length) bag = shuffled(entries);
    let e = bag.pop();
    if (out.length && out[out.length - 1] === e && entries.length > 1) { bag.unshift(e); e = bag.pop(); }
    out.push(e);
  }
  return out;
}
function reelStep() {
  const cards = reelStrip.children;
  if (cards.length < 2) return { w: 160, step: 172 };
  const a = cards[0].getBoundingClientRect(), b = cards[1].getBoundingClientRect();
  return { w: a.width, step: b.left - a.left };
}
function renderReelIdle() {
  if (spinning) return;
  const entries = wheelEntries();
  if (!entries.length) { reelStrip.innerHTML = `<div class="reel-empty">${pool().length + S.collections.length ? 'Everything was skipped — put them back to roll again' : 'Nothing to roll yet — add some movies'}</div>`; reelStrip.style.transform = 'none'; $('#reelSpin').disabled = true; return; }
  $('#reelSpin').disabled = false;
  reelCards = buildStrip(entries, Math.max(12, entries.length * 2), -1);
  reelStrip.innerHTML = reelCards.map(reelCard).join('');
  const { w, step } = reelStep();
  reelX = -(Math.floor(reelCards.length / 2) * step + w / 2 - reelWin.clientWidth / 2);
  reelStrip.style.transform = `translateX(${reelX}px)`;
}
function spinReel() {
  const entries = wheelEntries();
  if (spinning || !entries.length) return;
  spinning = true; $('#reelSpin').disabled = true;
  const picked = entries[Math.floor(Math.random() * entries.length)];
  // posters travel left → right: start far along the strip and glide back to the target near the start
  const N = 72, T = 7;
  reelCards = buildStrip(entries, N, T, picked);
  reelStrip.innerHTML = reelCards.map(reelCard).join('');
  const { w, step } = reelStep();
  const half = reelWin.clientWidth / 2;
  const startX = -((N - 4) * step + w / 2 - half);
  const jitter = (Math.random() - 0.5) * w * 0.7;
  const endX = -(T * step + w / 2 - half + jitter);
  const dur = 6200 + Math.random() * 1200, t0 = performance.now();
  const ease = t => 1 - Math.pow(1 - t, 4.2);
  let last = -1;
  reelStrip.style.transform = `translateX(${startX}px)`;
  function frame(now) {
    const t = Math.min(1, (now - t0) / dur);
    reelX = startX + (endX - startX) * ease(t);
    reelStrip.style.transform = `translateX(${reelX}px)`;
    const idx = Math.floor((half - reelX) / step);
    if (idx !== last) { last = idx; tickSound(); const pt = $('#reelPointer'); pt.classList.remove('tick'); void pt.offsetWidth; pt.classList.add('tick'); }
    if (t < 1) requestAnimationFrame(frame);
    else {
      const win = reelStrip.children[T]; win?.classList.add('win');
      setTimeout(() => { spinning = false; $('#reelSpin').disabled = false; showResult(picked); }, 650);
    }
  }
  requestAnimationFrame(frame);
}
$('#reelSpin').addEventListener('click', spin);
$('#reelStrip').addEventListener('click', () => { if (!spinning) spin(); });
function applySpinMode() {
  const reel = local.spinMode === 'reel';
  $('#reel').classList.toggle('hidden', !reel);
  $('#wheelStage').classList.toggle('hidden', reel);
  $$('#modeToggle button').forEach(b => b.classList.toggle('active', b.dataset.mode === local.spinMode));
  $('#spinHint').innerHTML = reel ? 'Hit Roll or press <kbd>Space</kbd>' : 'Tap the wheel or press <kbd>Space</kbd> to spin';
  if (reel) renderReelIdle(); else drawWheel();
}
$('#modeToggle').addEventListener('click', e => {
  const b = e.target.closest('[data-mode]'); if (!b || spinning) return;
  local.spinMode = b.dataset.mode; saveLocal(); applySpinMode();
});
window.addEventListener('resize', () => { if (local.spinMode === 'reel' && !spinning && view === 'wheel') renderReelIdle(); });
canvas.addEventListener('click', spin);

function renderResultMeta() {
  const m = S.items.find(x => x.id === currentPick?.item.id); if (!m) return;
  const inv = inviteIds(m), seen = seenIds(m);
  const names = ids => ids.map(id => esc(uname(id))).join(', ');
  $('#rMeta').innerHTML = (m.recommended_by
    ? `<div class="by">${avatar(m.recommended_by)} <span>Recommended by ${ulink(m.recommended_by)}</span></div>`
    : `<div class="by muted">No one claimed this one</div>`)
    + `<div class="r-people">
        <div class="rp">${ic('bell')}<span>${inv.length ? `<b>Invite:</b> ${names(inv)}` : 'Nobody asked for an invite yet'}</span>${stack(inv, 6)}</div>
        <div class="rp seen">${ic('eye')}<span>${seen.length ? `<b>Seen it before:</b> ${names(seen)}` : 'Nobody has seen it before'}</span>${stack(seen, 6)}</div>
      </div>`
    + `<div class="r-mine">${ratePills(m, { big: true })}${mineToggles(m, { big: true })}</div>`
    + (m.note ? `<p class="result-note">“${esc(m.note)}”</p>` : '');
}
function showResult(e) {
  // re-resolve against the latest data
  const m = S.items.find(x => x.id === e.item.id);
  if (!m || m.status !== 'pool') { toast('That one was just changed by someone — spin again'); return; }
  currentPick = { ...e, item: m };
  act('spin.log', { title: m.title, item_id: m.id, mode: local.spinMode === 'reel' ? 'reel' : 'wheel', reroll: rerolling }, { quiet: true }).catch(() => {});
  rerolling = false;
  const c = e.kind === 'col' ? col(e.col.id) : null;
  $('#rLabel').textContent = c ? 'Tonight’s pick · collection' : 'Tonight’s pick';
  $('#rTitle').textContent = m.title;
  if (c) {
    const list = colItems(c.id), pos = list.findIndex(x => x.id === m.id) + 1;
    $('#rSub').innerHTML = `<a class="r-col" href="#collection/${esc(c.id)}" data-close>${ic('library-big')} ${esc(c.name)}</a> · part ${pos} of ${list.length}`;
  } else $('#rSub').innerHTML = m.year ? esc(m.year) : '';
  const posterUrl = m.poster_url || c?.poster_url;
  $('#rPoster').innerHTML = posterUrl ? img(posterUrl, 'poster-img', m.title) : '';
  $('#rPoster').classList.toggle('hidden', !posterUrl);
  $('#m-result .modal-card').classList.toggle('has-poster', !!posterUrl);
  renderResultMeta();
  $('#rReroll').disabled = wheelEntries().length < 2;
  openModal('result');
  if (local.confetti && window.confetti) confetti({ particleCount: 120, spread: 80, origin: { y: 0.35 }, colors: ['#f2c46d', '#ffffff', '#ff7a8a', '#7cc7ff'], zIndex: 200 });
}
let rerolling = false;
$('#rReroll').addEventListener('click', () => {
  if (!currentPick) return;
  rerolling = true;
  skipped.add(currentPick.id); closeModal('result'); renderAll(); setTimeout(spin, 250);
});
$('#rWatch').addEventListener('click', () => { if (!currentPick) return; closeModal('result'); openWatch(currentPick.item.id, 'watch'); });
$('#rCopy').addEventListener('click', async () => {
  const m = S.items.find(x => x.id === currentPick?.item.id); if (!m) return;
  const who = m.recommended_by ? uname(m.recommended_by) : '';
  const c = m.collection_id ? col(m.collection_id) : null;
  let txt = `🎬 Movie night! We're watching ${m.title}${m.year ? ` (${m.year})` : ''}`;
  if (c) txt += ` from the ${c.name} collection`;
  if (who) txt += ` — recommended by ${who}`;
  txt += '.';
  const inv = inviteIds(m).map(uname);
  if (inv.length) txt += ` ${inv.join(', ')} — you're invited! 🍿`;
  try { await navigator.clipboard.writeText(txt); toast('Invite copied — paste it in your group chat'); } catch (e) { toast(txt); }
});
$('#clearSkipped').addEventListener('click', () => { skipped.clear(); renderAll(); });

/* ---------- watch / rate ---------- */
let watchCtx = null;
function openWatch(id, mode) {
  const m = S.items.find(x => x.id === id); if (!m) return;
  watchCtx = { id, mode };
  $('#wTitle').textContent = m.title;
  $('#wSub').innerHTML = mode === 'watch'
    ? `Enjoy the movie! Recommended by <b>${esc(uname(m.recommended_by))}</b>.`
    : `Recommended by <b>${esc(uname(m.recommended_by))}</b>. ${m.status === 'pool' ? 'Not watched yet — you can still rate it and change it later. ' : ''}Slide to 0 to remove ${isAdmin() ? 'a' : 'your'} rating.`;
  const showSeries = mode === 'watch' && !m.collection_id;
  $('#wSeriesBox').classList.toggle('hidden', !showSeries);
  $('#wSeries').checked = !!m.series;
  $('#wNext').value = nextTitle(m.title);
  $('#wNextWrap').classList.toggle('hidden', !m.series);
  $('#wSave').textContent = mode === 'watch' ? 'Mark as watched' : 'Save ratings';
  const rows = [...S.users].sort((a, b) => (b.id === S.me.id) - (a.id === S.me.id));
  $('#wRatings').innerHTML = rows.map(u => {
    const v = m.ratings?.[u.id] || 0, mineRow = u.id === S.me.id, can = isAdmin() || mineRow;
    if (!can && !v) return '';
    return `<div class="rate-row${mineRow ? ' me' : ''}${can ? '' : ' locked'}">
      <div class="who">${avatar(u.id)} <span>${esc(u.display_name)}${mineRow ? ' <em>(you)</em>' : ''}</span></div>
      <input type="range" min="0" max="10" step="0.5" value="${v}" data-uid="${esc(u.id)}" class="${v ? '' : 'unset'}" ${can ? '' : 'disabled title="Only admins can change other people’s ratings"'}>
      <output class="${v ? '' : 'off'}">${v ? fmt(v) : '—'}</output>
    </div>`;
  }).join('') + (isAdmin() ? '' : `<p class="muted small rate-note">${ic('lock')} You can only set your own rating — admins can fix anyone’s.</p>`);
  openModal('watch');
}
$('#wRatings').addEventListener('input', e => {
  if (e.target.type !== 'range') return;
  const v = +e.target.value, out = e.target.nextElementSibling;
  out.textContent = v ? fmt(v) : '—'; out.classList.toggle('off', !v); e.target.classList.toggle('unset', !v);
});
$('#wSeries').addEventListener('change', e => $('#wNextWrap').classList.toggle('hidden', !e.target.checked));
$('#wSave').addEventListener('click', async () => {
  if (!watchCtx) return;
  const ratings = {};
  $$('#wRatings input[type=range]').forEach(r => { if (!r.disabled && +r.value > 0) ratings[r.dataset.uid] = +r.value; });
  const btn = $('#wSave'); btn.disabled = true;
  try {
    if (watchCtx.mode === 'watch') {
      const next = $('#wSeries').checked && !$('#wSeriesBox').classList.contains('hidden') ? $('#wNext').value.trim() : '';
      await act('item.watch', { id: watchCtx.id, ratings, next_title: next || null });
      skipped.delete(currentPick?.id);
      toast(next ? `Watched! “${next}” is on the wheel now` : 'Marked as watched');
    } else { await act('item.rate', { id: watchCtx.id, ratings }); toast(isAdmin() ? 'Ratings saved' : ratings[S.me.id] ? `You rated it ${fmt(ratings[S.me.id])}` : 'Your rating was removed'); }
    closeModal('watch');
  } catch (e) {} finally { btn.disabled = false; }
});

/* ---------- quick add ---------- */
$('#qaMoreBtn').addEventListener('click', () => {
  const more = $('#qaMore'); more.classList.toggle('hidden');
  $('#qaMoreBtn').textContent = more.classList.contains('hidden') ? '＋ Poster & details' : '－ Hide details';
});
const qaPrev = wirePosterPreview($('#qaPoster'), $('#qaPosterPrev'), '');
const qaCol = colPicker($('#qaColIn'));
$('#quickAdd').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('#qaTitle').value.trim(); if (!title) return;
  const btn = $('#quickAdd [type=submit]'); btn.disabled = true;
  try {
    await act('item.add', {
      title, recommended_by: $('#qaBy').value || null, rec_seen: $('#qaSeen').checked, notify: $('#qaNotify').checked, series: $('#qaSeries').checked,
      year: $('#qaYear').value, poster_url: $('#qaPoster').value, note: $('#qaNote').value, collection_id: qaCol.get(),
    });
    ['#qaTitle', '#qaYear', '#qaPoster', '#qaNote'].forEach(s => $(s).value = '');
    $('#qaSeen').checked = false; $('#qaSeries').checked = false; qaCol.set(''); qaPrev();
    $('#qaTitle').focus();
    toast(`Added “${title}”`);
  } catch (e) {} finally { btn.disabled = false; }
});

/* ---------- add / edit modal ---------- */
let editId = null;
const aCol = colPicker($('#aColIn'));
const aPrev = wirePosterPreview($('#aPoster'), $('#aPosterSlot'), ic('image'));
function openAdd(id = null) {
  editId = id;
  const m = id ? S.items.find(x => x.id === id) : null;
  $('#aHead').textContent = m ? 'Edit movie' : 'Add a movie';
  $('#aSubmit').textContent = m ? 'Save' : 'Add';
  $('#aTitle').value = m?.title || '';
  $('#aYear').value = m?.year || '';
  $('#aPoster').value = m?.poster_url || '';
  $('#aNote').value = m?.note || '';
  fillUserSelect($('#aBy'), m ? m.recommended_by : S.me.id, { none: true });
  aCol.set(m?.collection_id);
  $('#aSeen').checked = !!m?.rec_seen; $('#aNotify').checked = m ? !!m.notify : true; $('#aSeries').checked = !!m?.series;
  $('#aDelete').classList.toggle('hidden', !m);
  const editable = !m || canEdit(m);
  $$('#addForm input, #addForm select, #addForm textarea').forEach(el => el.disabled = !editable);
  $('#aSubmit').classList.toggle('hidden', !editable);
  $('#aDelete').disabled = !editable;
  aPrev();
  openModal('add');
  if (editable) setTimeout(() => $('#aTitle').focus(), 50);
}
$('#addForm').addEventListener('submit', async e => {
  e.preventDefault();
  const fields = {
    title: $('#aTitle').value, year: $('#aYear').value, poster_url: $('#aPoster').value, note: $('#aNote').value,
    recommended_by: $('#aBy').value || null, collection_id: aCol.get(),
    rec_seen: $('#aSeen').checked, notify: $('#aNotify').checked, series: $('#aSeries').checked,
  };
  try {
    if (editId) { await act('item.update', { id: editId, fields }); toast('Saved'); }
    else { await act('item.add', fields); toast(`Added “${fields.title.trim()}”`); }
    closeModal('add');
  } catch (e) {}
});
$('#aDelete').addEventListener('click', async () => {
  const m = S.items.find(x => x.id === editId); if (!m) return;
  if (!await confirmBox('Remove this movie?', `“${m.title}” will be removed${m.status === 'watched' ? ' along with its ratings' : ''}. You can undo this from the Log.`, 'Remove')) return;
  try { await act('item.delete', { id: m.id }); closeModal('add'); toast('Removed'); } catch (e) {}
});

/* ---------- live entries list ---------- */
const entriesEl = $('#entries');
const entryLine = m => (m.recommended_by && user(m.recommended_by) ? `${m.title} - ${uname(m.recommended_by)}` : m.title);
const entriesText = () => pool().map(entryLine).join('\n');
function userByName(n) {
  n = n.trim().toLowerCase();
  return S.users.find(u => u.display_name.toLowerCase() === n || (u.username && u.username === n.replace(/\s+/g, '')));
}
function parseEntry(line) {
  const m = line.match(/^(.+?)\s+[-–—]\s+([^-–—]{1,40})$/);
  if (m) { const u = userByName(m[2]); if (u) return { title: m[1].trim(), recommended_by: u.id }; }
  return { title: line.trim() };
}
let entriesTimer = null, entriesDirty = false;
function syncEntries() {
  clearTimeout(entriesTimer); entriesTimer = null;
  if (!entriesDirty) return;
  entriesDirty = false;
  const lines = entriesEl.value.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(parseEntry);
  const old = pool(), used = new Set(), match = new Array(lines.length).fill(null);
  lines.forEach((l, i) => { const hit = old.find(m => !used.has(m.id) && m.title.toLowerCase() === l.title.toLowerCase()); if (hit) { match[i] = hit; used.add(hit.id); } });
  lines.forEach((l, i) => { if (match[i]) return; const hit = old[i] && !used.has(old[i].id) ? old[i] : null; if (hit) { match[i] = hit; used.add(hit.id); } });
  const entries = lines.map((l, i) => ({ ...(match[i] ? { id: match[i].id } : {}), ...l }));
  act('pool.set', { entries }).catch(() => { if (document.activeElement !== entriesEl) entriesEl.value = entriesText(); });
}
entriesEl.addEventListener('input', () => { entriesDirty = true; clearTimeout(entriesTimer); entriesTimer = setTimeout(syncEntries, 900); });
entriesEl.addEventListener('blur', () => { syncEntries(); setTimeout(() => { if (document.activeElement !== entriesEl && !entriesDirty) entriesEl.value = entriesText(); }, 600); });
$('#shuffleBtn').addEventListener('click', async () => {
  const p = pool();
  for (let i = p.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  try { await act('pool.reorder', { ids: p.map(m => m.id), label: 'shuffled the list' }); toast('Shuffled'); } catch (e) {}
});
$('#sortBtn').addEventListener('click', async () => {
  const p = pool().sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  try { await act('pool.reorder', { ids: p.map(m => m.id), label: 'sorted the list A–Z' }); toast('Sorted A–Z'); } catch (e) {}
});

/* ---------- import ---------- */
function parseImport() {
  return $('#iText').value.split(/\r?\n/).map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean).map(line => {
    const p = parseEntry(line);
    return { title: p.title, recommended_by: p.recommended_by || $('#iBy').value || null };
  });
}
function updatePreview() {
  const rows = parseImport();
  const names = [...new Set(rows.map(r => uname(r.recommended_by)))];
  $('#iPreview').textContent = rows.length ? `${rows.length} movie${rows.length > 1 ? 's' : ''} · from ${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''}` : '';
}
['#iText', '#iBy'].forEach(s => $(s).addEventListener('input', updatePreview));
$('#iFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  const txt = await f.text();
  $('#iText').value = ($('#iText').value.trim() ? $('#iText').value.trim() + '\n' : '') + txt;
  e.target.value = ''; updatePreview();
});
$('#iSubmit').addEventListener('click', async () => {
  const rows = parseImport();
  if (!rows.length) { toast('Paste at least one movie'); return; }
  const existing = new Set(pool().map(m => m.title.toLowerCase()));
  const fresh = rows.filter(r => { const k = r.title.toLowerCase(); if (existing.has(k)) return false; existing.add(k); return true; });
  const dup = rows.length - fresh.length;
  if (!fresh.length) { toast('All of those are already on the list'); return; }
  try {
    await act('items.bulkAdd', { lines: fresh, rec_seen: $('#iSeen').checked, notify: $('#iNotify').checked });
    closeModal('import'); $('#iText').value = ''; updatePreview();
    toast(`Added ${fresh.length} movie${fresh.length === 1 ? '' : 's'}${dup ? ` · skipped ${dup} already on the list` : ''}`);
  } catch (e) {}
});

/* ---------- collections ---------- */
let editColId = null;
const colLines = () => $('#cMovies').value.split(/\r?\n/).map(l => l.trim().toLowerCase()).filter(Boolean);
combo($('#cPick'), {
  keepOpen: true,
  options: q => {
    const have = new Set(colLines());
    return S.items.filter(m => m.status === 'pool' && (!m.collection_id || m.collection_id === editColId) && !have.has(m.title.toLowerCase()))
      .filter(m => !q || m.title.toLowerCase().includes(q) || uname(m.recommended_by).toLowerCase().includes(q))
      .slice(0, 8)
      .map(m => ({ m, html: `${poster(m.poster_url, m.title, 'poster xs')}<span class="grow"><b>${esc(m.title)}</b>${m.year ? ` <span class="muted">${esc(m.year)}</span>` : ''}<br><span class="muted small">by ${esc(uname(m.recommended_by))}</span></span>${ic('plus')}` }));
  },
  onPick: o => {
    const ta = $('#cMovies');
    ta.value = (ta.value.trim() ? ta.value.replace(/\s+$/, '') + '\n' : '') + o.m.title;
    $('#cPick').value = '';
    toast(`Added “${o.m.title}” to the collection`);
  },
});
const cPrev = wirePosterPreview($('#cPoster'), $('#cPosterSlot'), ic('library-big'));
function openCollection(id = null) {
  editColId = id;
  const c = id ? col(id) : null;
  $('#cHead').textContent = c ? 'Edit collection' : 'New collection';
  $('#cSubmit').textContent = c ? 'Save' : 'Create';
  $('#cName').value = c?.name || '';
  $('#cPoster').value = c?.poster_url || '';
  $('#cNote').value = c?.note || '';
  fillUserSelect($('#cBy'), c ? c.recommended_by : S.me.id);
  $('#cMovies').value = c ? colItems(c.id).map(m => m.title).join('\n') : '';
  $('#cPick').value = '';
  $('#cOnWheel').checked = c ? !!c.on_wheel : true; $('#cSeen').checked = !!c?.rec_seen; $('#cNotify').checked = c ? !!c.notify : true;
  $('#cDelete').classList.toggle('hidden', !c);
  const editable = !c || canEdit(c);
  $$('#colForm input, #colForm select, #colForm textarea').forEach(el => el.disabled = !editable);
  $('#cSubmit').classList.toggle('hidden', !editable);
  cPrev();
  openModal('collection');
  if (editable) setTimeout(() => $('#cName').focus(), 50);
}
$('#colForm').addEventListener('submit', async e => {
  e.preventDefault();
  const titles = $('#cMovies').value.split(/\r?\n/).map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean);
  const cur = editColId ? colItems(editColId) : [];
  const used = new Set();
  const movies = titles.map((t, i) => {
    let hit = cur.find(m => !used.has(m.id) && m.title.toLowerCase() === t.toLowerCase());
    if (!hit && cur[i] && !used.has(cur[i].id) && !titles.some(x => x.toLowerCase() === cur[i].title.toLowerCase())) hit = cur[i];
    if (!hit) hit = S.items.find(m => !used.has(m.id) && m.status === 'pool' && !m.collection_id && m.title.toLowerCase() === t.toLowerCase());
    if (hit) used.add(hit.id);
    return hit ? { id: hit.id, title: t } : { title: t };
  });
  try {
    await act('collection.save', {
      id: editColId, name: $('#cName').value, poster_url: $('#cPoster').value, note: $('#cNote').value, recommended_by: $('#cBy').value,
      on_wheel: $('#cOnWheel').checked, rec_seen: $('#cSeen').checked, notify: $('#cNotify').checked, movies,
    });
    if (!editColId) { local.listTab = 'collections'; saveLocal(); }
    closeModal('collection'); toast(editColId ? 'Collection saved' : 'Collection created');
  } catch (e) {}
});
$('#cDelete').addEventListener('click', async () => {
  const c = col(editColId); if (!c) return;
  if (!await confirmBox(`Delete “${c.name}”?`, 'Movies you already watched stay in your history. Unwatched ones are removed. You can undo this from the Log.', 'Delete')) return;
  try { await act('collection.delete', { id: c.id }); closeModal('collection'); toast('Collection deleted'); } catch (e) {}
});

/* ---------- list views ---------- */
function queueBadge(m) {
  if (m.status !== 'pool' || m.collection_id || !hasQueue()) return '';
  const qn = queueNo(m.id);
  return qn ? `<span class="badge queued" title="Waiting in the queue${autoFill() ? ' — it goes on the wheel when a spot opens' : ''}">${ic('hourglass')} Queue #${qn}</span>` : '';
}
function gridCard(m, { mode = 'pool' } = {}) {
  if (mode === 'seen' || m.status === 'seen') return seenCard(m);
  const editable = canEdit(m), c = m.collection_id ? col(m.collection_id) : null;
  const a = avgOf(m);
  const purl = m.poster_url || c?.poster_url;
  return `<div class="movie gcard" data-id="${esc(m.id)}">
    <div class="gposter" style="--c:${esc(userColor(m.recommended_by))}">
      ${purl ? img(purl, 'poster-img', m.title) : ''}<span class="poster-fallback">${esc(m.title)}</span>
      ${a != null || mode === 'history' ? `<span class="gscore ${a == null ? 'none' : ''}" title="Average rating">${a == null ? '—' : fmt(a)}</span>` : ''}
      ${mode === 'pool' && queueBadge(m) ? `<span class="gq">${ic('hourglass')}${queueNo(m.id)}</span>` : ''}
      ${c ? `<span class="gcol">${ic('library-big')} ${colItems(c.id).indexOf(m) + 1}/${colItems(c.id).length}</span>` : ''}
      <div class="gover">
        ${mode === 'history'
          ? `<button class="btn sm gold" data-act="rate">${ic('star')} ${myRating(m) ? 'My rating' : 'Rate'}</button>` + mineToggles(m, { seenOnly: true })
          : (isViewer() ? '' : '<button class="btn sm gold" data-act="watch">' + ic('popcorn') + ' Watch</button>') + `<button class="btn sm ghost" data-act="rate">${ic('star')} ${myRating(m) ? 'My rating' : 'Rate'}</button>` + mineToggles(m)}
        <button class="btn sm ghost" data-act="edit">${editable ? 'Edit' : 'Details'}</button>
      </div>
    </div>
    <div class="gtitle" title="${esc(m.title)}${m.year ? ` (${esc(m.year)})` : ''}"><span class="t">${esc(m.title)}</span>${m.year ? `<span class="yr">${esc(m.year)}</span>` : ''}</div>
    <div class="grate">${ratePills(m)}</div>
    <div class="gsub">${ulink(m.recommended_by, true)}${mode === 'history' ? `<span class="muted small">${dateStr(m.watched_at)}</span>` : (inviteIds(m).length ? `<span class="gdot" title="${esc(inviteIds(m).map(uname).join(', '))} want an invite">${ic('bell')}${inviteIds(m).length}</span>` : '') + (seenIds(m).length ? `<span class="gdot yes" title="Seen by ${esc(seenIds(m).map(uname).join(', '))}">${ic('eye')}${seenIds(m).length}</span>` : '')}</div>
  </div>`;
}
function renderMovies(el, list, mode) {
  const grid = local.listView === 'grid';
  el.classList.toggle('grid', grid);
  el.innerHTML = list.map(m => (grid ? gridCard(m, { mode }) : movieRow(m, { mode }))).join('');
}
$$('[data-lvtoggle]').forEach(t => t.addEventListener('click', e => {
  const b = e.target.closest('[data-lv]'); if (!b) return;
  local.listView = b.dataset.lv; saveLocal(); syncViewToggles(); renderView();
}));
function syncViewToggles() { $$('[data-lvtoggle] [data-lv]').forEach(b => b.classList.toggle('active', b.dataset.lv === local.listView)); }
function seenRow(m) {
  const mine = m.added_by === S.me.id || isAdmin();
  const inList = S.items.some(x => x.status !== 'seen' && x.title.trim().toLowerCase() === m.title.trim().toLowerCase());
  return `<div class="movie" data-id="${esc(m.id)}">
    ${poster(m.poster_url, m.title, 'poster sm')}
    <div class="movie-main">
      <div class="movie-title"><span class="t">${esc(m.title)}</span>${m.year ? `<span class="yr">${esc(m.year)}</span>` : ''}</div>
      <div class="movie-sub"><span class="badge">${ic('eye')} Seen before · not on the list</span><span class="muted small">${ago(m.added_at)}</span></div>
    </div>
    <div class="movie-actions">
      ${!isViewer() && !inList ? `<button class="btn sm ghost" data-act="recommend" title="Add it to the movie night list">${ic('plus')} Recommend</button>` : ''}
      ${mine ? `<button class="btn sm ghost" data-act="unseen" title="Remove from the seen list">${ic('trash-2')}</button>` : ''}
    </div>
  </div>`;
}
function seenCard(m) {
  const mine = m.added_by === S.me.id || isAdmin();
  return `<div class="movie gcard" data-id="${esc(m.id)}">
    <div class="gposter" style="--c:${esc(userColor(m.added_by))}">${m.poster_url ? img(m.poster_url, 'poster-img', m.title) : ''}<span class="poster-fallback">${esc(m.title)}</span>
      <span class="gcol">${ic('eye')} seen</span>
      <div class="gover">${!isViewer() ? `<button class="btn sm ghost" data-act="recommend">${ic('plus')} Recommend</button>` : ''}${mine ? `<button class="btn sm ghost" data-act="unseen">${ic('trash-2')}</button>` : ''}</div>
    </div>
    <div class="gtitle" title="${esc(m.title)}"><span class="t">${esc(m.title)}</span>${m.year ? `<span class="yr">${esc(m.year)}</span>` : ''}</div>
  </div>`;
}
function movieRow(m, { mode = 'pool' } = {}) {
  if (mode === 'seen' || m.status === 'seen') return seenRow(m);
  const editable = canEdit(m);
  const a = avgOf(m), n = Object.values(m.ratings || {}).filter(v => v > 0).length;
  const c = m.collection_id ? col(m.collection_id) : null;
  if (mode === 'history') {
    const chips = Object.entries(m.ratings || {}).filter(([, v]) => v > 0).map(([uid, v]) => `<span class="rchip">${esc(uname(uid))} <b>${fmt(v)}</b></span>`).join('');
    return `<div class="movie" data-id="${esc(m.id)}">
      ${poster(m.poster_url || c?.poster_url, m.title, 'poster sm')}
      <div class="movie-main">
        <div class="movie-title" title="${esc(m.title)}${m.year ? ` (${esc(m.year)})` : ''}"><span class="t">${esc(m.title)}</span>${m.year ? `<span class="yr">${esc(m.year)}</span>` : ''}</div>
        <div class="movie-sub">${ulink(m.recommended_by, true)}<span class="dot">·</span><span>${dateStr(m.watched_at)}</span>${c ? `<span class="badge series">${ic('library-big')} ${esc(c.name)}</span>` : ''}</div>
        ${chips ? `<div class="rating-chips">${chips}</div>` : ''}
        <div class="mine-row">${ratePills(m)}${mineToggles(m, { seenOnly: true })}</div>
      </div>
      <div class="score ${a == null ? 'none' : ''}">${a == null ? '—' : fmt(a)}<small>${n ? n + ' rating' + (n > 1 ? 's' : '') : 'not rated'}</small></div>
      <div class="movie-actions">
        ${isAdmin() ? `<button class="btn sm gold" data-act="rate">${n ? 'Edit ratings' : 'Rate'}</button>` : ''}
        ${editable ? '<button class="btn sm ghost" data-act="unwatch">Back on wheel</button>' : ''}
        <button class="btn sm ghost" data-act="edit">${editable ? 'Edit' : 'Details'}</button>
      </div>
    </div>`;
  }
  return `<div class="movie" data-id="${esc(m.id)}">
    ${poster(m.poster_url, m.title, 'poster sm')}
    <div class="movie-main">
      <div class="movie-title" title="${esc(m.title)}${m.year ? ` (${esc(m.year)})` : ''}"><span class="t">${esc(m.title)}</span>${m.year ? `<span class="yr">${esc(m.year)}</span>` : ''}${queueBadge(m)}${skipped.has(m.id) ? ' <span class="badge">skipped this round</span>' : ''}</div>
      <div class="movie-sub">${ulink(m.recommended_by, true)}${c ? `<a class="badge series" href="#collection/${esc(c.id)}">${ic('library-big')} ${esc(c.name)} · part ${colItems(c.id).indexOf(m) + 1}</a>` : ''}${m.series ? `<span class="badge series">${ic('film')} Series</span>` : ''}${peopleLine(m)}</div>
      ${m.note ? `<div class="movie-note">“${esc(m.note)}”</div>` : ''}
      <div class="mine-row">${ratePills(m)}${mineToggles(m)}</div>
    </div>
    <div class="movie-actions">
      ${isViewer() ? '' : '<button class="btn sm" data-act="watch">' + ic('popcorn') + ' Watch</button>'}
      <button class="btn sm ghost" data-act="edit">${editable ? 'Edit' : 'Details'}</button>
    </div>
  </div>`;
}
function colStatus(c) {
  if (!colItems(c.id).length) return { cls: 'off', html: 'Empty' };
  if (!nextOf(c.id)) return { cls: 'done', html: `${ic('check')} All watched` };
  if (!c.on_wheel) return { cls: 'off', html: 'Off the wheel' };
  const qn = queueNo('c:' + c.id);
  return !qn ? { cls: 'on', html: `${ic('ferris-wheel')} On the wheel` } : { cls: 'queued', html: `${ic('hourglass')} Queue #${qn}` };
}
function colCardHtml(c) {
  const list = colItems(c.id), done = list.filter(m => m.status === 'watched').length, next = nextOf(c.id);
  const st = colStatus(c), pct = list.length ? (done / list.length) * 100 : 0;
  const purl = c.poster_url || list.find(m => m.poster_url)?.poster_url;
  if (local.listView === 'grid') return `<a class="col-tile" data-col="${esc(c.id)}" href="#collection/${esc(c.id)}" style="--c:${esc(userColor(c.recommended_by))}">
    <div class="gposter">${purl ? img(purl, 'poster-img', c.name) : ''}<span class="poster-fallback">${esc(c.name)}</span>
      <span class="gcol">${ic('library-big')} ${done}/${list.length}</span>
      <span class="ct-status ${st.cls}">${st.html}</span>
      <div class="ct-bar"><i style="width:${pct}%"></i></div>
    </div>
    <div class="gtitle"><span class="t">${esc(c.name)}</span></div>
    <div class="gsub"><span class="ulink">${avatar(c.recommended_by)}<span>${esc(uname(c.recommended_by))}</span></span></div>
    ${next ? `<div class="ct-next muted small">${ic('play')} ${esc(next.title)}</div>` : ''}
  </a>`;
  return `<div class="col-row" data-col="${esc(c.id)}">
    <a class="col-row-link" href="#collection/${esc(c.id)}">
      ${poster(purl, c.name, 'poster sm')}
      <div class="col-info">
        <div class="col-name">${ic('library-big')} ${esc(c.name)} <span class="ct-status inline ${st.cls}">${st.html}</span></div>
        <div class="muted small">${esc(uname(c.recommended_by))} · ${done} of ${list.length} watched${next ? ` · next: <b>${esc(next.title)}</b>` : ''}</div>
        <div class="progress"><i style="width:${pct}%"></i></div>
      </div>
    </a>
    ${canEdit(c) ? `<label class="toggle sm" title="Put this collection on the wheel"><input type="checkbox" data-colwheel ${c.on_wheel ? 'checked' : ''}><span></span> On wheel</label>` : ''}
  </div>`;
}
const LF_DEFAULT = { sort: 'default', by: '', seen: '', inv: '', rated: '', place: '' };
const lf = () => ({ ...LF_DEFAULT, ...(local.lf || {}) });
const lfActive = () => { const f = lf(); return ['by', 'seen', 'inv', 'rated', 'place'].filter(k => f[k]).length; };
function movieFilter(m) {
  const f = lf(), me = S.me.id;
  if (f.by && (f.by === 'none' ? m.recommended_by && user(m.recommended_by) : m.recommended_by !== f.by)) return false;
  const seen = seenIds(m);
  if (f.seen === 'me' && !seen.includes(me)) return false;
  if (f.seen === 'notme' && seen.includes(me)) return false;
  if (f.seen === 'nobody' && seen.length) return false;
  if (f.seen === 'someone' && !seen.length) return false;
  const inv = inviteIds(m);
  if (f.inv === 'me' && !inv.includes(me)) return false;
  if (f.inv === 'notme' && inv.includes(me)) return false;
  if (f.inv === 'any' && !inv.length) return false;
  if (f.rated === 'me' && !myRating(m)) return false;
  if (f.rated === 'notme' && myRating(m)) return false;
  if (f.rated === 'any' && !ratingCount(m)) return false;
  if (f.rated === 'none' && ratingCount(m)) return false;
  if (f.place) {
    const key = m.collection_id ? 'c:' + m.collection_id : m.id;
    if (f.place === 'col' && !m.collection_id) return false;
    if (f.place === 'single' && m.collection_id) return false;
    if (f.place === 'wheel' && !(isOnWheel(key) && (!m.collection_id || nextOf(m.collection_id)?.id === m.id))) return false;
    if (f.place === 'queue' && !(queueNo(key) && (!m.collection_id || nextOf(m.collection_id)?.id === m.id))) return false;
  }
  return true;
}
const byTitle = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
function sortMovies(list) {
  const f = lf(), num = v => (v == null || v === 0 ? -Infinity : v);
  const out = list.slice();
  switch (f.sort) {
    case 'az': out.sort((a, b) => byTitle(a.title, b.title)); break;
    case 'za': out.sort((a, b) => byTitle(b.title, a.title)); break;
    case 'avg': out.sort((a, b) => num(avgOf(b)) - num(avgOf(a)) || ratingCount(b) - ratingCount(a) || byTitle(a.title, b.title)); break;
    case 'mine': out.sort((a, b) => num(myRating(b)) - num(myRating(a)) || byTitle(a.title, b.title)); break;
    case 'new': out.sort((a, b) => ts(b.added_at) - ts(a.added_at)); break;
    case 'old': out.sort((a, b) => ts(a.added_at) - ts(b.added_at)); break;
    case 'year': out.sort((a, b) => (parseInt(b.year) || -1) - (parseInt(a.year) || -1) || byTitle(a.title, b.title)); break;
    case 'seen': out.sort((a, b) => seenIds(b).length - seenIds(a).length || byTitle(a.title, b.title)); break;
    case 'invites': out.sort((a, b) => inviteIds(b).length - inviteIds(a).length || byTitle(a.title, b.title)); break;
  }
  return out;
}
function sortCols(list) {
  const f = lf();
  if (f.sort === 'az') return list.slice().sort((a, b) => byTitle(a.name, b.name));
  if (f.sort === 'za') return list.slice().sort((a, b) => byTitle(b.name, a.name));
  if (f.sort === 'new') return list.slice().sort((a, b) => ts(b.added_at) - ts(a.added_at));
  if (f.sort === 'old') return list.slice().sort((a, b) => ts(a.added_at) - ts(b.added_at));
  return list;
}
function renderListTools(tab) {
  const el = $('#listTools');
  if (tab === 'queue') { el.innerHTML = ''; el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const f = lf(), movies = tab === 'movies';
  const opt = (v, label, cur) => `<option value="${v}"${cur === v ? ' selected' : ''}>${label}</option>`;
  const sorts = movies
    ? [['default', 'List order'], ['az', 'Title A → Z'], ['za', 'Title Z → A'], ['avg', 'Best average rating'], ['mine', 'My rating'], ['new', 'Newest added'], ['old', 'Oldest added'], ['year', 'Release year'], ['seen', 'Most seen before'], ['invites', 'Most invites']]
    : [['default', 'List order'], ['az', 'Name A → Z'], ['za', 'Name Z → A'], ['new', 'Newest added'], ['old', 'Oldest added']];
  const n = movies ? lfActive() : (f.by ? 1 : 0);
  el.classList.toggle('open', !!lfOpen);
  el.innerHTML = `
    <button class="btn sm ghost lt-toggle" data-lftoggle>${ic('sliders-horizontal')} Filters${n ? ` <span class="pill">${n}</span>` : ''}</button>
    <label class="lt-field">${ic('arrow-up-down')}<select data-lf="sort">${sorts.map(([v, l]) => opt(v, l, sorts.some(x => x[0] === f.sort) ? f.sort : 'default')).join('')}</select></label>
    <span class="lt-sep"></span>
    <span class="lt-label">${ic('sliders-horizontal')} Filter</span>
    <label class="lt-field${f.by ? ' on' : ''}"><select data-lf="by"><option value="">Anyone recommended</option>${S.users.map(u => opt(u.id, 'By ' + esc(u.display_name) + (u.id === S.me.id ? ' (me)' : ''), f.by)).join('')}${opt('none', 'No recommender', f.by)}</select></label>
    ${movies ? `
    <label class="lt-field${f.seen ? ' on' : ''}"><select data-lf="seen">${opt('', 'Seen before: any', f.seen)}${opt('notme', 'I haven’t seen it', f.seen)}${opt('me', 'I’ve seen it', f.seen)}${opt('nobody', 'Nobody has seen it', f.seen)}${opt('someone', 'Someone has seen it', f.seen)}</select></label>
    <label class="lt-field${f.inv ? ' on' : ''}"><select data-lf="inv">${opt('', 'Invites: any', f.inv)}${opt('me', 'I asked for an invite', f.inv)}${opt('notme', 'I didn’t ask', f.inv)}${opt('any', 'Someone asked', f.inv)}</select></label>
    <label class="lt-field${f.rated ? ' on' : ''}"><select data-lf="rated">${opt('', 'Ratings: any', f.rated)}${opt('notme', 'I haven’t rated', f.rated)}${opt('me', 'I rated it', f.rated)}${opt('any', 'Has ratings', f.rated)}${opt('none', 'No ratings yet', f.rated)}</select></label>
    <label class="lt-field${f.place ? ' on' : ''}"><select data-lf="place">${opt('', 'Anywhere', f.place)}${opt('wheel', 'On the wheel', f.place)}${opt('queue', 'In the queue', f.place)}${opt('col', 'In a collection', f.place)}${opt('single', 'Not in a collection', f.place)}</select></label>` : ''}
    ${n ? `<button class="link" data-lfclear>Clear ${n} filter${n === 1 ? '' : 's'}</button>` : ''}`;
}
$('#listTools').addEventListener('change', e => {
  const k = e.target.dataset.lf; if (!k) return;
  local.lf = { ...lf(), [k]: e.target.value }; saveLocal(); renderList();
});
let lfOpen = false;
$('#listTools').addEventListener('click', e => {
  if (e.target.closest('[data-lftoggle]')) { lfOpen = !lfOpen; $('#listTools').classList.toggle('open', lfOpen); return; }
  if (!e.target.closest('[data-lfclear]')) return;
  local.lf = { sort: lf().sort }; saveLocal(); renderList();
});
function renderList() {
  const q = $('#listSearch').value.trim().toLowerCase();
  const match = m => (!q || m.title.toLowerCase().includes(q) || uname(m.recommended_by).toLowerCase().includes(q)) && movieFilter(m);
  // collections
  const fb = lf().by;
  const cols = sortCols(S.collections.filter(c => (!q || c.name.toLowerCase().includes(q) || colItems(c.id).some(m => m.title.toLowerCase().includes(q))) && (!fb || (fb === 'none' ? !user(c.recommended_by) : c.recommended_by === fb))));
  const tab = ['collections', 'queue'].includes(local.listTab) ? local.listTab : 'movies';
  renderListTools(tab);
  $('#queueSection').classList.toggle('hidden', tab !== 'queue');
  $('#tabQueue').textContent = queuedAll().length;
  if (tab === 'queue') renderQueue();
  $$('#listTabs [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $('#tabCols').textContent = S.collections.length;
  $('#colSection').classList.toggle('hidden', tab !== 'collections');
  $('#movieList').classList.toggle('hidden', tab !== 'movies');
  $('#colSection').innerHTML = !S.collections.length
    ? `<div class="empty"><b>No collections yet</b>Group a series in order — the wheel always plays the next one.${isViewer() ? '' : `<div class="row-actions center"><button class="btn gold" data-open="collection">${ic('library-big')} New collection</button></div>`}</div>`
    : !cols.length ? `<div class="empty"><b>No matches</b>Try another search or clear the filter.</div>`
    : `<div class="${local.listView === 'grid' ? 'col-tiles' : 'col-rows'}">${cols.map(c => colCardHtml(c)).join('')}</div>`;
  const colOrder = id => S.collections.findIndex(c => c.id === id);
  const all = [...pool(), ...S.items.filter(m => m.status === 'pool' && m.collection_id && col(m.collection_id))
    .sort((a, b) => colOrder(a.collection_id) - colOrder(b.collection_id) || (a.position ?? 0) - (b.position ?? 0))];
  const items = sortMovies(all.filter(match));
  $('#tabMovies').textContent = all.length;
  const el = $('#movieList');
  syncViewToggles();
  el.classList.remove('grid');
  if (!all.length) el.innerHTML = `<div class="empty"><b>No movies yet</b>Recommend one, or paste a whole list at once.<div class="row-actions center"><button class="btn gold" data-open="import">${ic('clipboard-list')} Paste a list</button></div></div>`;
  else if (!items.length) el.innerHTML = `<div class="empty"><b>No matches</b>Try another search${lfActive() ? ` or <button class="link" data-lfclear2>clear the filters</button>` : ''}.</div>`;
  else renderMovies(el, items, 'pool');
  addSelectBoxes();
}
$('#listSearch').addEventListener('input', renderList);
$('#movieList').addEventListener('click', e => { if (e.target.closest('[data-lfclear2]')) { local.lf = { sort: lf().sort }; saveLocal(); renderList(); } });

/* ---------- batch actions (Movies & Collections tabs) ---------- */
const selMovies = new Set(), selCols = new Set();
const listTab = () => (['collections', 'queue'].includes(local.listTab) ? local.listTab : 'movies');
const selBox = on => `<label class="sel-check${on ? ' on' : ''}" title="Select"><span>${ic('check')}</span></label>`;
function addSelectBoxes() {
  const tab = listTab();
  if (tab === 'movies') $$('#movieList .movie').forEach(r => { if (!r.querySelector('.sel-check')) { r.insertAdjacentHTML('afterbegin', selBox(selMovies.has(r.dataset.id))); r.classList.toggle('selected', selMovies.has(r.dataset.id)); } });
  if (tab === 'collections') $$('#colSection [data-col]').forEach(r => { if (!r.querySelector('.sel-check')) { (r.querySelector('.gposter') || r).insertAdjacentHTML('afterbegin', selBox(selCols.has(r.dataset.col))); r.classList.toggle('selected', selCols.has(r.dataset.col)); } });
  document.body.classList.toggle('selecting', (tab === 'movies' && selMovies.size > 0) || (tab === 'collections' && selCols.size > 0));
  renderBatchBar();
}
document.addEventListener('click', e => {
  const box = e.target.closest('#view-list .sel-check'); if (!box) return;
  e.preventDefault(); e.stopPropagation();
  const movie = box.closest('.movie'), colEl = box.closest('[data-col]');
  if (listTab() === 'movies' && movie) { const id = movie.dataset.id; selMovies.has(id) ? selMovies.delete(id) : selMovies.add(id); movie.classList.toggle('selected', selMovies.has(id)); box.classList.toggle('on', selMovies.has(id)); }
  else if (listTab() === 'collections' && colEl) { const id = colEl.dataset.col; selCols.has(id) ? selCols.delete(id) : selCols.add(id); colEl.classList.toggle('selected', selCols.has(id)); box.classList.toggle('on', selCols.has(id)); }
  document.body.classList.toggle('selecting', selMovies.size + selCols.size > 0);
  renderBatchBar();
}, true);
function renderBatchBar() {
  const bar = $('#batchBar'), tab = listTab();
  const set = tab === 'movies' ? selMovies : tab === 'collections' ? selCols : null;
  // forget selections that no longer exist
  if (set === selMovies) selMovies.forEach(id => { const m = S.items.find(x => x.id === id); if (!m || m.status !== 'pool') selMovies.delete(id); });
  if (set === selCols) selCols.forEach(id => { if (!col(id)) selCols.delete(id); });
  if (view !== 'list' || !set || !set.size) { bar.classList.remove('show'); return; }
  const n = set.size, admin = isAdmin(), viewer = isViewer(), cap = wheelCap();
  const visible = tab === 'movies' ? $$('#movieList .movie').length : $$('#colSection [data-col]').length;
  let html = `<div class="bb-count"><b>${n}</b> selected <button class="link" data-bb="all">Select all ${visible}</button><button class="link muted-link" data-bb="clear">Clear</button></div><div class="bb-actions">`;
  if (tab === 'movies') {
    html += `<button class="btn sm ghost" data-bb="invite">${ic('bell')} Invite me</button><button class="btn sm ghost" data-bb="seen">${ic('eye')} I've seen them</button>`;
    if (!viewer) html += `<div class="combo bb-combo"><input id="bbCol" placeholder="Add to collection…" autocomplete="off"><div class="combo-menu up"></div></div>
      <select id="bbBy" class="bb-select"><option value="">Recommended by…</option>${S.users.map(u => `<option value="${esc(u.id)}">${esc(u.display_name)}</option>`).join('')}</select>`;
    if (admin && hasQueue()) html += `<button class="btn sm ghost" data-bb="towheel">${ic('ferris-wheel')} To wheel</button><button class="btn sm ghost" data-bb="toqueue">${ic('hourglass')} To queue</button>`;
    if (!viewer) html += `<button class="btn sm danger" data-bb="remove">${ic('trash-2')} Remove</button>`;
  } else {
    if (!viewer) html += `<button class="btn sm ghost" data-bb="on">${ic('ferris-wheel')} On wheel</button><button class="btn sm ghost" data-bb="off">Off wheel</button>`;
    if (admin && hasQueue()) html += `<button class="btn sm ghost" data-bb="towheel">${ic('ferris-wheel')} To wheel</button><button class="btn sm ghost" data-bb="toqueue">${ic('hourglass')} To queue</button>`;
    if (!viewer) html += `<button class="btn sm danger" data-bb="remove">${ic('trash-2')} Delete</button>`;
    if (viewer) html += `<span class="muted small">View-only — nothing to change here</span>`;
  }
  bar.innerHTML = html + '</div>';
  bar.classList.add('show');
  const bc = $('#bbCol');
  if (bc) combo(bc, { options: q => S.collections.filter(c => !q || c.name.toLowerCase().includes(q)).map(c => ({ id: c.id, html: `${ic('library-big')}<span class="grow">${esc(c.name)}</span><span class="muted small">${colItems(c.id).length}</span>` })), onPick: o => runBatch('tocol', o.id) });
  $('#bbBy')?.addEventListener('change', e => { if (e.target.value) runBatch('by', e.target.value); });
}
async function runBatch(kind, arg) {
  const tab = listTab();
  const movies = [...selMovies].map(id => S.items.find(x => x.id === id)).filter(Boolean);
  const cols = [...selCols].map(col).filter(Boolean);
  const list = tab === 'movies' ? movies : cols;
  const mine = list.filter(canEdit);
  const skipped = list.length - mine.length;
  let ops = [], label = '', after = '';
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (tab === 'movies') {
    if (kind === 'invite') { ops = movies.filter(m => !meIn(inviteIds(m))).map(m => ({ op: 'item.invite', payload: { id: m.id, want: true } })); label = `wants to be invited to ${plural(movies.length, 'movie')}`; }
    else if (kind === 'seen') { ops = movies.filter(m => !meIn(seenIds(m))).map(m => ({ op: 'item.seen', payload: { id: m.id, seen: true } })); label = `has seen ${plural(movies.length, 'movie')} before`; }
    else if (kind === 'tocol') { const c = col(arg); ops = mine.filter(m => m.collection_id !== arg).map(m => ({ op: 'item.update', payload: { id: m.id, fields: { collection_id: arg } } })); label = `added ${plural(ops.length, 'movie')} to “${c?.name}”`; }
    else if (kind === 'by') { ops = mine.map(m => ({ op: 'item.update', payload: { id: m.id, fields: { recommended_by: arg } } })); label = `set ${uname(arg)} as the recommender of ${plural(ops.length, 'movie')}`; }
    else if (kind === 'remove') {
      if (!mine.length) { toast("You can only remove movies you added or recommended", 'err'); return; }
      if (!await confirmBox(`Remove ${plural(mine.length, 'movie')}?`, `${skipped ? `${skipped} you can't change will be skipped. ` : ''}You can undo this from the Log in one click.`, 'Remove')) return;
      ops = mine.map(m => ({ op: 'item.delete', payload: { id: m.id } })); label = `removed ${plural(mine.length, 'movie')}`;
    }
  } else {
    if (kind === 'on' || kind === 'off') { ops = mine.filter(c => !!c.on_wheel !== (kind === 'on')).map(c => ({ op: 'collection.toggle', payload: { id: c.id, on_wheel: kind === 'on' } })); label = `${kind === 'on' ? 'put' : 'took'} ${plural(mine.length, 'collection')} ${kind === 'on' ? 'on' : 'off'} the wheel`; }
    else if (kind === 'remove') {
      if (!mine.length) { toast('You can only delete collections you made', 'err'); return; }
      if (!await confirmBox(`Delete ${plural(mine.length, 'collection')}?`, `Watched movies stay in history; unwatched ones are removed.${skipped ? ` ${skipped} you can't change will be skipped.` : ''} You can undo this from the Log in one click.`, 'Delete')) return;
      ops = mine.map(c => ({ op: 'collection.delete', payload: { id: c.id } })); label = `deleted ${plural(mine.length, 'collection')}`;
    }
  }
  if (kind === 'towheel' || kind === 'toqueue') {
    const keys = tab === 'movies' ? movies.map(m => m.id) : cols.map(c => 'c:' + c.id);
    const plan = planMove(keys, kind === 'towheel' ? 'wheel' : 'queue');
    if (!plan) { toast('Those aren’t in the wheel/queue (collection movies follow their collection)'); return; }
    if (plan.blocked) { toast(ROOM_MSG); return; }
    const k = queueEntries().filter(x => keys.includes(x.id)).length;
    ops = [{ op: 'queue.set', payload: plan }];
    label = kind === 'towheel' ? `put ${k} on the wheel` : `sent ${k} to the queue`;
  }
  if (!ops.length) { toast(skipped && kind !== 'invite' && kind !== 'seen' ? 'You can only change ones you added or recommended' : 'Nothing to change — already done'); return; }
  try {
    await act('batch', { ops, label });
    toast(`Done: ${label}${skipped && !['invite', 'seen', 'towheel', 'toqueue'].includes(kind) ? ` · skipped ${skipped} you can't change` : ''}`);
    if (kind === 'remove') (tab === 'movies' ? selMovies : selCols).clear();
    renderList();
  } catch (e) {}
}
$('#batchBar').addEventListener('click', e => {
  const b = e.target.closest('[data-bb]'); if (!b) return;
  const k = b.dataset.bb, tab = listTab();
  if (k === 'clear') { (tab === 'movies' ? selMovies : selCols).clear(); renderList(); return; }
  if (k === 'all') {
    if (tab === 'movies') $$('#movieList .movie').forEach(r => selMovies.add(r.dataset.id));
    else $$('#colSection [data-col]').forEach(r => selCols.add(r.dataset.col));
    renderList(); return;
  }
  runBatch(k);
});

// sticky queue tools + column headers sit right under the top bar
function setStickyOffsets() {
  const tb = $('.topbar')?.offsetHeight || 76, qt = $('.q-top');
  document.documentElement.style.setProperty('--tb', tb + 'px');
  document.documentElement.style.setProperty('--qtop', (qt && getComputedStyle(qt).position === 'sticky' ? qt.offsetHeight : 0) + 'px');
}
window.addEventListener('resize', setStickyOffsets);
/* ---------- collection page ---------- */
async function saveColMovies(c, movies, label) {
  await act('collection.save', { id: c.id, name: c.name, poster_url: c.poster_url, note: c.note, recommended_by: c.recommended_by, on_wheel: c.on_wheel, rec_seen: c.rec_seen, notify: c.notify, movies });
  if (label) toast(label);
}
function renderCollectionPage() {
  const c = col(collectionId), el = $('#colPage');
  if (!c) { el.innerHTML = `<div class="empty"><b>Collection not found</b>It may have been deleted.<div class="row-actions center"><a class="btn gold" href="#list">Back to the list</a></div></div>`; return; }
  const list = colItems(c.id), done = list.filter(m => m.status === 'watched'), next = nextOf(c.id), st = colStatus(c);
  const editable = canEdit(c), admin = isAdmin();
  const purl = c.poster_url || list.find(m => m.poster_url)?.poster_url;
  const scored = done.map(m => ({ m, a: avgOf(m) })).filter(x => x.a != null);
  const avg = scored.length ? scored.reduce((s, x) => s + x.a, 0) / scored.length : null;
  const best = scored.slice().sort((a, b) => b.a - a.a)[0];
  const tab = ['all', 'watched', 'todo'].includes(colPageTab) ? colPageTab : 'all';
  const shown = list.filter(m => tab === 'all' || (tab === 'watched' ? m.status === 'watched' : m.status !== 'watched'));
  const grid = local.listView === 'grid';
  const onWh = isOnWheel('c:' + c.id);
  el.innerHTML = `
    <a class="back-link" href="#list">${ic('chevron-up')} Back to the list</a>
    <div class="col-hero" style="--c:${esc(userColor(c.recommended_by))}">
      <div class="col-hero-poster">${purl ? img(purl, 'poster-img', c.name) : ''}<span class="poster-fallback">${ic('library-big')}</span></div>
      <div class="col-hero-info">
        <div class="kicker">${ic('library-big')} Collection · ${list.length} movie${list.length === 1 ? '' : 's'}</div>
        <h1>${esc(c.name)}</h1>
        <div class="ph-meta">Recommended by ${ulink(c.recommended_by, true)} <span class="ct-status inline ${st.cls}">${st.html}</span></div>
        ${c.note ? `<p class="ph-bio">“${esc(c.note)}”</p>` : ''}
        <div class="col-progress"><div class="progress big"><i style="width:${list.length ? (done.length / list.length) * 100 : 0}%"></i></div><span><b>${done.length}</b> of ${list.length} watched</span></div>
        <div class="col-hero-actions">
          ${editable ? `<button class="btn ghost" data-cp="edit">${ic('pencil')} Edit</button>
            <label class="toggle"><input type="checkbox" data-cp="wheel" ${c.on_wheel ? 'checked' : ''}><span></span> On the wheel</label>` : ''}
          ${admin && c.on_wheel && next && hasQueue() ? (onWh ? `<button class="btn ghost" data-cp="toqueue">${ic('hourglass')} Send to queue</button>` : `<button class="btn gold" data-cp="towheel">${ic('ferris-wheel')} Put on wheel</button>`) : ''}
        </div>
      </div>
    </div>
    <div class="stat-row four">
      <div class="stat"><b>${avg == null ? '—' : fmt(avg)}</b><span>average score</span></div>
      <div class="stat"><b class="stat-title">${best ? esc(best.m.title) : '—'}</b><span>best part${best ? ' · ' + fmt(best.a) : ''}</span></div>
      <div class="stat"><b>${list.length - done.length}</b><span>left to watch</span></div>
      <div class="stat"><b class="stat-title">${next ? esc(next.title) : list.length ? 'All done' : '—'}</b><span>next up</span></div>
    </div>
    ${scored.length > 1 ? `<div class="card chart-card"><h3>Score by part</h3><div class="chart-wrap"><canvas id="colChart"></canvas></div></div>` : ''}
    <div class="cp-bar">
      <div class="segmented list-tabs" id="cpTabs">
        <button data-cpt="all" class="${tab === 'all' ? 'active' : ''}">All <span class="pill">${list.length}</span></button>
        <button data-cpt="todo" class="${tab === 'todo' ? 'active' : ''}">${ic('play')} To watch <span class="pill">${list.length - done.length}</span></button>
        <button data-cpt="watched" class="${tab === 'watched' ? 'active' : ''}">${ic('check')} Watched <span class="pill">${done.length}</span></button>
      </div>
      <div class="segmented view-toggle" data-lvtoggle><button data-lv="list" class="${grid ? '' : 'active'}">${ic('list')} List</button><button data-lv="grid" class="${grid ? 'active' : ''}">${ic('layout-grid')} Grid</button></div>
    </div>
    ${editable ? `<div class="cp-add"><div class="combo"><input id="cpAdd" placeholder="Add a movie: search the list or type a new title…" autocomplete="off"><div class="combo-menu"></div></div></div>` : ''}
    <div class="movie-list parts${grid ? ' grid' : ''}">${shown.length ? shown.map(m => {
      const i = list.indexOf(m);
      const mode = m.status === 'watched' ? 'history' : 'pool';
      if (grid) return gridCard(m, { mode });
      return `<div class="part"><div class="part-n${m === next ? ' next' : ''}">${i + 1}</div>${movieRow(m, { mode })}${editable ? `<div class="part-ctrl"><button class="icon-sq" data-part="up" data-pid="${esc(m.id)}" ${i === 0 ? 'disabled' : ''} title="Move earlier">${ic('chevron-up')}</button><button class="icon-sq" data-part="down" data-pid="${esc(m.id)}" ${i === list.length - 1 ? 'disabled' : ''} title="Move later">${ic('chevron-down')}</button></div>` : ''}</div>`;
    }).join('') : `<p class="muted small">Nothing here.</p>`}</div>`;
  $$('[data-lvtoggle]', el).forEach(t => t.addEventListener('click', e => { const b = e.target.closest('[data-lv]'); if (!b) return; local.listView = b.dataset.lv; saveLocal(); syncViewToggles(); renderView(); }));
  const ch = $('#colChart');
  if (ch) barChart('col', ch, scored.map(x => `${list.indexOf(x.m) + 1}. ${x.m.title.length > 14 ? x.m.title.slice(0, 13) + '…' : x.m.title}`), scored.map(x => +x.a.toFixed(2)), scored.map(() => userColor(c.recommended_by)), { max: 10, title: i => scored[i].m.title, label: v => `${fmt(v)} / 10` });
  const add = $('#cpAdd');
  if (add) combo(add, {
    keepOpen: true,
    options: q => {
      const opts = S.items.filter(m => m.status === 'pool' && !m.collection_id)
        .filter(m => !q || m.title.toLowerCase().includes(q) || uname(m.recommended_by).toLowerCase().includes(q)).slice(0, 7)
        .map(m => ({ m, html: `${poster(m.poster_url, m.title, 'poster xs')}<span class="grow"><b>${esc(m.title)}</b>${m.year ? ` <span class="muted">${esc(m.year)}</span>` : ''}<br><span class="muted small">from the list · by ${esc(uname(m.recommended_by))}</span></span>${ic('plus')}` }));
      if (q && !list.some(m => m.title.toLowerCase() === q)) opts.push({ title: add.value.trim(), html: `${ic('plus')}<span class="grow">Add “<b>${esc(add.value.trim())}</b>” as a new movie</span>` });
      return opts;
    },
    onPick: o => {
      const movies = list.map(m => ({ id: m.id, title: m.title }));
      movies.push(o.m ? { id: o.m.id, title: o.m.title } : { title: o.title });
      add.value = '';
      saveColMovies(c, movies, `Added “${o.m ? o.m.title : o.title}” as part ${movies.length}`).catch(() => {});
    },
  });
}
$('#colPage').addEventListener('click', async e => {
  const c = col(collectionId); if (!c) return;
  const t = e.target.closest('[data-cpt]');
  if (t) { colPageTab = t.dataset.cpt; renderCollectionPage(); return; }
  const cp = e.target.closest('button[data-cp]');
  if (cp) {
    if (cp.dataset.cp === 'edit') openCollection(c.id);
    else if (cp.dataset.cp === 'towheel' || cp.dataset.cp === 'toqueue') {
      const plan = planMove(['c:' + c.id], cp.dataset.cp === 'towheel' ? 'wheel' : 'queue'); if (!plan) return;
      if (plan.blocked) { toast(ROOM_MSG); return; }
      act('queue.set', { ...plan, label: cp.dataset.cp === 'towheel' ? `put “${c.name}” on the wheel` : `took “${c.name}” off the wheel` }).catch(() => {});
    }
    return;
  }
  const p = e.target.closest('[data-part]');
  if (p) {
    const list = colItems(c.id), i = list.findIndex(m => m.id === p.dataset.pid), j = i + (p.dataset.part === 'up' ? -1 : 1);
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    saveColMovies(c, list.map(m => ({ id: m.id, title: m.title }))).catch(() => {});
  }
});
$('#colPage').addEventListener('change', e => {
  if (e.target.matches('[data-cp="wheel"]')) act('collection.toggle', { id: collectionId, on_wheel: e.target.checked }).catch(() => renderCollectionPage());
});

/* ---------- wheel cap & queue ---------- */
let qSel = new Set(), qSearch = '', qDrag = null;
function qItem(e, i, onWheel) {
  const m = e.item, admin = isAdmin();
  const p = m.poster_url || e.col?.poster_url;
  const who = e.kind === 'col' ? e.col.recommended_by : m.recommended_by;
  const name = e.kind === 'col' ? e.col.name : m.title;
  const href = e.kind === 'col' ? `#collection/${esc(e.col.id)}` : '';
  const sel = qSel.has(e.id);
  if (local.listView === 'grid') return `<div class="q-tile${sel ? ' sel' : ''}${onWheel ? ' on' : ''}" data-qid="${esc(e.id)}">
    <div class="gposter" style="--c:${esc(userColor(who))}">${p ? img(p, 'poster-img', name) : ''}<span class="poster-fallback">${esc(name)}</span>
      <span class="q-num">${i + 1}</span>
      ${e.kind === 'col' ? `<span class="gcol">${ic('library-big')}</span>` : ''}
      ${admin ? `<label class="q-check"><input type="checkbox" data-qsel ${sel ? 'checked' : ''}><span>${ic('check')}</span></label><span class="q-grip" data-grip title="Drag to move">${ic('list')}</span>` : ''}
    </div>
    <div class="gtitle" title="${esc(name)}"><span class="t">${href ? `<a href="${href}">${esc(name)}</a>` : esc(name)}</span></div>
    <div class="gsub muted small">${e.kind === 'col' ? 'next: ' + esc(m.title) : esc(uname(who))}</div>
  </div>`;
  return `<div class="q-row${sel ? ' sel' : ''}${onWheel ? ' on' : ''}" data-qid="${esc(e.id)}">
    ${admin ? `<span class="q-grip" data-grip title="Drag to move">${ic('list')}</span><label class="q-check"><input type="checkbox" data-qsel ${sel ? 'checked' : ''}><span>${ic('check')}</span></label>` : ''}
    <span class="q-n">${i + 1}</span>
    ${poster(p, name, 'poster xs')}
    <div class="q-main"><div class="q-title">${e.kind === 'col' ? `<a href="${href}">${ic('library-big')} ${esc(name)}</a> <span class="muted small">· next: ${esc(m.title)}</span>` : esc(name) + (m.year ? ` <span class="muted small">${esc(m.year)}</span>` : '')}</div>
    <div class="muted small">${esc(uname(who))}</div></div>
    ${admin ? `<button class="icon-sq q-quick" data-q="${onWheel ? 'toqueue' : 'towheel'}" title="${onWheel ? 'Send to the queue' : 'Put on the wheel'}">${ic(onWheel ? 'hourglass' : 'ferris-wheel')}</button>` : ''}
  </div>`;
}
function renderQueue(force = false) {
  if (qDrag?.started) return;
  const ae = document.activeElement;
  if (!force && ae && $('#queueSection').contains(ae) && /INPUT/.test(ae.tagName) && ae.type !== 'checkbox') return;
  const cap = wheelCap(), admin = isAdmin(), auto = autoFill(), split = wheelSplit(), all = [...split.wheel, ...split.queue], showQ = hasQueue();
  qSel.forEach(id => { if (!all.some(e => e.id === id)) qSel.delete(id); });
  const q = qSearch.trim().toLowerCase();
  const match = e => !q || e.label.toLowerCase().includes(q) || e.item.title.toLowerCase().includes(q) || uname(e.kind === 'col' ? e.col.recommended_by : e.item.recommended_by).toLowerCase().includes(q);
  const onW = split.wheel, inQ = split.queue;
  const col = (title, icon, items, offset, onWheel, count) => `
    <div class="q-col ${onWheel ? 'wheel' : 'queue'}" data-qcol="${onWheel ? 'wheel' : 'queue'}">
      <div class="q-col-head">${ic(icon)} ${title} <span class="pill">${count}</span></div>
      <div class="q-col-body ${local.listView === 'grid' ? 'tiles' : ''}">${items.map((e, i) => match(e) ? qItem(e, i + offset, onWheel) : '').join('') || `<p class="muted small q-empty">${q ? 'No matches' : onWheel ? 'Nothing on the wheel' : auto ? 'The queue is empty — everything fits on the wheel' : 'The queue is empty'}</p>`}</div>
    </div>`;
  const n = qSel.size;
  $('#queueSection').innerHTML = `
    <div class="q-top">
      <div class="q-cap">
        ${ic('ferris-wheel')}
        ${admin ? `<form class="cap-form" id="capForm">
          <label class="toggle sm"><input type="checkbox" id="capOn" ${cap ? 'checked' : ''}><span></span> Wheel cap</label>
          <input type="number" id="capVal" min="1" max="500" value="${cap || 20}" ${cap ? '' : 'disabled'}>
          <button class="btn sm gold">Save</button>
        </form>` : `<span>Wheel cap: <b>${cap || 'none'}</b></span>`}
        ${admin ? `<label class="toggle sm" title="When a movie gets watched or removed, the next one in the queue takes its spot"><input type="checkbox" id="autoFill" ${auto ? 'checked' : ''}><span></span> Auto-fill wheel</label>` : `<span>Auto-fill: <b>${auto ? 'on' : 'off'}</b></span>`}
        <span class="muted small q-cap-help">A collection counts as 1. ${auto ? 'The queue moves up when a movie gets watched.' : 'Auto-fill is off — when a movie gets watched its spot stays empty until you put one on.'}${!auto && cap && onW.length < cap ? ` <b>${cap - onW.length} free spot${cap - onW.length === 1 ? '' : 's'}</b>` : ''}</span>
      </div>
      <div class="q-tools">
        <input class="search" id="qSearch" placeholder="Find a movie…" value="${esc(qSearch)}" autocomplete="off">
        <div class="segmented view-toggle" data-lvtoggle><button data-lv="list" class="${local.listView === 'grid' ? '' : 'active'}">${ic('list')} List</button><button data-lv="grid" class="${local.listView === 'grid' ? 'active' : ''}">${ic('layout-grid')} Grid</button></div>
        ${admin && inQ.length > 1 ? `<button class="btn sm ghost" data-qa="shuffle">${ic('shuffle')} Shuffle queue</button><button class="btn sm ghost" data-qa="oldest">${ic('arrow-down-a-z')} Oldest first</button>` : ''}
      </div>
      ${admin ? `<div class="q-selbar${n ? ' show' : ''}">
        <b>${n} selected</b>
        ${showQ ? `<button class="btn sm gold" data-qa="towheel">${ic('ferris-wheel')} To wheel</button><button class="btn sm ghost" data-qa="toqueue">${ic('hourglass')} To queue</button>` : ''}
        ${n === 2 ? `<button class="btn sm ghost" data-qa="swap">${ic('shuffle')} Swap</button>` : ''}
        <span class="q-moveto">Move to #<input type="number" id="qMoveTo" min="1" max="${all.length}" placeholder="1"><button class="btn sm ghost" data-qa="moveto">Go</button></span>
        <button class="link" data-qa="clear">Clear</button>
      </div>` : ''}
    </div>
    <div class="q-board${showQ ? '' : ' single'}">
      ${col('On the wheel', 'ferris-wheel', onW, 0, true, `${onW.length}${cap ? ' / ' + cap : ''}`)}
      ${showQ ? col('Waiting in the queue', 'hourglass', inQ, onW.length, false, inQ.length) : ''}
    </div>
    ${admin ? `<p class="muted small q-note">Drag ${ic('list')} to move · tick several to move them together · drop on a full wheel and the last one there slides to the front of the queue.</p>` : '<p class="muted small q-note">Only admins can change the order or the cap.</p>'}`;
  $$('[data-lvtoggle]', $('#queueSection')).forEach(t => t.addEventListener('click', e => { const b = e.target.closest('[data-lv]'); if (!b) return; local.listView = b.dataset.lv; saveLocal(); syncViewToggles(); renderQueue(true); }));
  setStickyOffsets();
}
async function commitPlan(plan, label, clearSel = false) {
  if (!plan) return;
  if (plan.blocked) { toast(ROOM_MSG); return; }
  if (clearSel) qSel.clear();
  try { await act('queue.set', { ...plan, label }); } catch (err) {}
}
$('#queueSection').addEventListener('change', e => {
  if (e.target.id === 'capOn') $('#capVal').disabled = !e.target.checked;
  if (e.target.id === 'autoFill') {
    const on = e.target.checked;
    (on ? act('settings.wheel', { auto_fill: true, order: displayList().map(x => ({ t: x.t, id: x.rid })) })
        : act('settings.wheel', { auto_fill: false, wheel_keys: onWheelAll().map(x => x.id) }))
      .then(() => toast(on ? 'Auto-fill on — the next in the queue takes any free spot' : 'Auto-fill off — free spots stay empty until you fill them'))
      .catch(() => { e.target.checked = !on; });
  }
  if (e.target.matches('[data-qsel]')) { const id = e.target.closest('[data-qid]').dataset.qid; e.target.checked ? qSel.add(id) : qSel.delete(id); renderQueue(true); }
});
$('#queueSection').addEventListener('input', e => {
  if (e.target.id !== 'qSearch') return;
  qSearch = e.target.value; const pos = e.target.selectionStart; renderQueue(true);
  const s2 = $('#qSearch'); s2.focus(); s2.setSelectionRange(pos, pos);
});
$('#queueSection').addEventListener('submit', async e => {
  if (e.target.id !== 'capForm') return;
  e.preventDefault();
  const cap = $('#capOn').checked ? Math.max(1, Math.min(500, +$('#capVal').value || 20)) : 0;
  const extra = autoFill() ? {} : { wheel_keys: onWheelAll().map(x => x.id).slice(0, cap || undefined) };
  try { await act('settings.wheel', { wheel_cap: cap, ...extra }); toast(cap ? `The wheel now holds ${cap}` : 'No cap — everything is on the wheel'); } catch (err) {}
});
$('#queueSection').addEventListener('click', async e => {
  const quick = e.target.closest('[data-q]');
  if (quick) {
    const id = quick.closest('[data-qid]').dataset.qid, ent = queueEntries().find(x => x.id === id); if (!ent) return;
    const toW = quick.dataset.q === 'towheel';
    return commitPlan(planMove([id], toW ? 'wheel' : 'queue'), toW ? `put “${ent.label}” on the wheel` : `took “${ent.label}” off the wheel`);
  }
  const a = e.target.closest('[data-qa]'); if (!a) return;
  const { wheel, queue } = wheelSplit(), list = [...wheel, ...queue], wn = wheel.length;
  const sel = list.filter(x => qSel.has(x.id)), ids = sel.map(x => x.id);
  const done = (plan, label) => commitPlan(plan, label, true);
  const order = l => ({ order: l.map(x => ({ t: x.t, id: x.rid })) });
  switch (a.dataset.qa) {
    case 'clear': qSel.clear(); renderQueue(true); return;
    case 'towheel': return done(planMove(ids, 'wheel'), `put ${sel.length} on the wheel`);
    case 'toqueue': return done(planMove(ids, 'queue'), `sent ${sel.length} to the queue`);
    case 'swap': {
      if (sel.length !== 2) return;
      const i = list.indexOf(sel[0]), j = list.indexOf(sel[1]); [list[i], list[j]] = [list[j], list[i]];
      return done(autoFill() ? order(list) : { ...order(list), wheel_keys: list.slice(0, wn).map(x => x.id) }, `swapped “${sel[0].label}” and “${sel[1].label}”`);
    }
    case 'moveto': {
      if (!$('#qMoveTo').value) { toast('Type a position number'); return; }
      const n = Math.max(1, Math.min(list.length, +$('#qMoveTo').value || 0));
      const wnLeft = wheel.filter(x => !qSel.has(x.id)).length, boundary = autoFill() ? (wheelCap() || list.length) : wnLeft;
      return done(planMove(ids, n - 1 < boundary ? 'wheel' : 'queue', n - 1), `moved ${sel.length} to #${n}`);
    }
    case 'shuffle': return commitPlan(order([...wheel, ...shuffled(queue)]), 'shuffled the queue');
    case 'oldest': return commitPlan(order([...wheel, ...queue.slice().sort((x, y) => x.at - y.at)]), 'sorted the queue oldest first');
  }
});
// drag & drop (mouse + touch) using pointer events on the grip
$('#queueSection').addEventListener('pointerdown', e => {
  const grip = e.target.closest('[data-grip]'); if (!grip || !isAdmin()) return;
  const item = grip.closest('[data-qid]');
  e.preventDefault();
  qDrag = { id: item.dataset.qid, el: item, x0: e.clientX, y0: e.clientY, started: false, ghost: null, target: null, pos: null, scrollT: null };
  grip.setPointerCapture?.(e.pointerId);
});
window.addEventListener('pointermove', e => {
  const d = qDrag; if (!d) return;
  if (!d.started) {
    if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 5) return;
    d.started = true;
    const r = d.el.getBoundingClientRect();
    d.dx = e.clientX - r.left; d.dy = e.clientY - r.top;
    d.ghost = d.el.cloneNode(true); d.ghost.classList.add('q-ghost'); d.ghost.style.width = r.width + 'px';
    document.body.appendChild(d.ghost); d.el.classList.add('q-dragging'); document.body.classList.add('q-is-dragging');
  }
  d.ghost.style.transform = `translate(${e.clientX - d.dx}px, ${e.clientY - d.dy}px)`;
  $$('.q-drop-before, .q-drop-after, .q-drop-col').forEach(x => x.classList.remove('q-drop-before', 'q-drop-after', 'q-drop-col'));
  const under = document.elementFromPoint(e.clientX, e.clientY);
  const row = under?.closest('#queueSection [data-qid]'), colEl = under?.closest('#queueSection [data-qcol]');
  d.target = null; d.pos = null;
  if (row && row !== d.el) {
    const r = row.getBoundingClientRect(), tile = row.classList.contains('q-tile');
    d.pos = (tile ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2) ? 'before' : 'after';
    d.target = { id: row.dataset.qid, colOf: row.closest('[data-qcol]')?.dataset.qcol || 'wheel' }; row.classList.add('q-drop-' + d.pos);
  } else if (colEl) { d.target = { col: colEl.dataset.qcol }; colEl.classList.add('q-drop-col'); }
  // auto-scroll the column under the pointer
  clearInterval(d.scrollT);
  const edge = 80, h = window.innerHeight;
  const v = e.clientY < edge + (parseInt(getComputedStyle(document.documentElement).getPropertyValue('--tb')) || 76) ? -14 : e.clientY > h - edge ? 14 : 0;
  if (v) d.scrollT = setInterval(() => { window.scrollBy(0, v); }, 16);
});
window.addEventListener('pointerup', () => {
  const d = qDrag; if (!d) return;
  qDrag = null; clearInterval(d.scrollT);
  d.ghost?.remove(); document.body.classList.remove('q-is-dragging');
  $$('.q-dragging, .q-drop-before, .q-drop-after, .q-drop-col').forEach(x => x.classList.remove('q-dragging', 'q-drop-before', 'q-drop-after', 'q-drop-col'));
  if (!d.started || !d.target) return;
  const list = displayList(), i = list.findIndex(x => x.id === d.id); if (i < 0) return;
  const [ent] = list.splice(i, 1);
  let at = null, dest = d.target.col;
  if (d.target.id) { const t = list.findIndex(x => x.id === d.target.id); if (t < 0) return; at = d.pos === 'before' ? t : t + 1; dest = d.target.colOf; }
  else if (dest === 'queue') at = list.length;
  const wasOn = isOnWheel(ent.id);
  if (at === i && (dest === 'wheel') === wasOn) return;
  const label = dest === 'wheel' && !wasOn ? `put “${ent.label}” on the wheel` : dest === 'queue' && wasOn ? `took “${ent.label}” off the wheel` : `moved “${ent.label}” to #${(at ?? i) + 1}`;
  commitPlan(planMove([ent.id], dest, at), label);
});
$('#queueLine').addEventListener('click', () => { local.listTab = 'queue'; saveLocal(); });
$('#listTabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (!b) return; local.listTab = b.dataset.tab; saveLocal(); renderList(); });
function renderHistory() {
  const q = $('#histSearch').value.trim().toLowerCase();
  const items = watched().filter(m => !q || m.title.toLowerCase().includes(q) || uname(m.recommended_by).toLowerCase().includes(q));
  syncViewToggles();
  const hl = $('#historyList'); hl.classList.remove('grid');
  if (items.length) { renderMovies(hl, items, 'history'); return; }
  hl.innerHTML = `<div class="empty"><b>${watched().length ? 'No matches' : 'Nothing watched yet'}</b>${watched().length ? 'Try another search.' : 'Spin the wheel and hit “Watch it”.'}</div>`;
}
$('#histSearch').addEventListener('input', renderHistory);

/* ---------- global clicks ---------- */
document.addEventListener('click', async e => {
  const open = e.target.closest('[data-open]');
  if (open) {
    e.preventDefault();
    const what = open.dataset.open;
    closeAll();
    if (what === 'app') {
      // On a phone the button is the download itself; elsewhere show both.
      if (/Android/i.test(navigator.userAgent)) { location.href = APP_LATEST.android; toast('Downloading the latest Movie Night app…'); }
      else if (isIOS()) { location.href = APP_LATEST.ios; toast('Downloading the latest Movie Night app — install it with Sideloadly or AltStore'); }
      else openApp();
    }
    else if (what === 'add') openAdd();
    else if (what === 'collection') openCollection();
    else if (what === 'newUser') openNewUser();
    else if (what === 'import') { fillUserSelect($('#iBy'), S.me.id, { none: true }); updatePreview(); openModal('import'); setTimeout(() => $('#iText').focus(), 50); }
    return;
  }
  if (e.target.matches('[data-close]') || e.target.classList.contains('modal')) {
    const modal = e.target.closest('.modal');
    if (modal && modal.id !== 'm-confirm') modal.classList.remove('open');
    return;
  }
  if (!e.target.closest('.me-menu')) $('#meDrop').classList.remove('open');
  const mine = e.target.closest('[data-mine]');
  if (mine) {
    const row = mine.closest('.movie');
    const id = row ? row.dataset.id : currentPick?.item.id;
    if (id) toggleMine(id, mine.dataset.mine).then(() => { if (!row && $('#m-result').classList.contains('open')) renderResultMeta(); });
    return;
  }
  const tog = e.target.closest('.movie [data-toggle]');
  if (tog) {
    const m = S.items.find(x => x.id === tog.closest('.movie').dataset.id);
    if (m) act('item.update', { id: m.id, fields: { [tog.dataset.toggle]: !m[tog.dataset.toggle] } }).catch(() => {});
    return;
  }
  const rr = e.target.closest('#rMeta [data-act="rate"]');
  if (rr && currentPick) { openWatch(currentPick.item.id, 'rate'); return; }
  const a = e.target.closest('.movie [data-act]');
  if (a) {
    const id = a.closest('.movie').dataset.id, m = S.items.find(x => x.id === id); if (!m) return;
    if (a.dataset.act === 'watch') openWatch(id, 'watch');
    else if (a.dataset.act === 'rate') openWatch(id, 'rate');
    else if (a.dataset.act === 'edit') openAdd(id);
    else if (a.dataset.act === 'unseen') { act('seen.remove', { id }).then(() => toast(`Removed “${m.title}” from the seen list`)).catch(() => {}); }
    else if (a.dataset.act === 'recommend') { openAdd(); $('#aTitle').value = m.title; $('#aYear').value = m.year || ''; $('#aPoster').value = m.poster_url || ''; $('#aSeen').checked = true; aPrev(); }
    else if (a.dataset.act === 'unwatch') { act('item.unwatch', { id }).then(() => toast(`“${m.title}” is back on the wheel`)).catch(() => {}); }
    return;
  }
  const colCard = e.target.closest('[data-col]');
  if (colCard) {
    const cid = colCard.dataset.col;
    if (e.target.closest('[data-coledit]')) { openCollection(cid); return; }
    return;
  }
});
document.addEventListener('change', e => {
  if (e.target.matches('[data-colwheel]')) {
    const cid = e.target.closest('[data-col]').dataset.col;
    act('collection.toggle', { id: cid, on_wheel: e.target.checked }).catch(() => renderList());
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeAll(); $('#meDrop').classList.remove('open'); }
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  if (!S.me || typing || $('.modal.open')) return;
  if (e.code === 'Space' && view === 'wheel' && document.activeElement?.tagName !== 'BUTTON') { e.preventDefault(); spin(); }
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
});
$('#meBtn').addEventListener('click', e => { e.stopPropagation(); $('#meDrop').classList.toggle('open'); });

/* ---------- periods / leaderboard ---------- */
function startOfWeek(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
function periodRange(type, offset = 0, ref = new Date()) {
  if (type === 'all') return { type, start: 0, end: Infinity, label: 'All time' };
  let start, end;
  if (type === 'week') { start = startOfWeek(ref); start.setDate(start.getDate() + offset * 7); end = new Date(start); end.setDate(end.getDate() + 7); }
  else if (type === 'month') { start = new Date(ref.getFullYear(), ref.getMonth() + offset, 1); end = new Date(start.getFullYear(), start.getMonth() + 1, 1); }
  else { start = new Date(ref.getFullYear() + offset, 0, 1); end = new Date(start.getFullYear() + 1, 0, 1); }
  return { type, start: +start, end: +end, label: periodLabel(type, start, end) };
}
function periodLabel(type, start, end) {
  const s = new Date(start), e = new Date(+end - 1);
  if (type === 'week') {
    const same = s.getMonth() === e.getMonth();
    return `${s.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${e.toLocaleDateString(undefined, same ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}, ${e.getFullYear()}`;
  }
  if (type === 'month') return s.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  return String(s.getFullYear());
}
const inRange = (m, r) => ts(m.watched_at) >= r.start && ts(m.watched_at) < r.end;
// Taste score: a "Bayesian" average. Everyone starts with `strength` imaginary movies at the crew's
// average, then their real movies pull it up or down. One lucky pick can't beat a solid track record.
const tasteRules = () => ({ strength: 3, min_week: 1, min_month: 2, min_year: 4, ...(S.settings?.taste || {}) });
let _cmFor = null, _cm = 7;
function crewMean() {
  const key = S.items.length + ':' + S.version + ':' + local.ignoreSelf;
  if (_cmFor === key) return _cm;
  const avgs = watched().map(m => avgOf(m, local.ignoreSelf ? m.recommended_by : null)).filter(a => a != null);
  _cm = avgs.length ? avgs.reduce((a, b) => a + b, 0) / avgs.length : 7; _cmFor = key;
  return _cm;
}
function statsFor(uid, range = { start: 0, end: Infinity }) {
  const movies = watched().filter(m => m.recommended_by === uid && inRange(m, range));
  const movieAvgs = movies.map(m => avgOf(m, local.ignoreSelf ? uid : null)).filter(a => a != null);
  const k = tasteRules().strength;
  const taste = movieAvgs.length ? (k * crewMean() + movieAvgs.reduce((a, b) => a + b, 0)) / (k + movieAvgs.length) : null;
  const vals = [];
  movies.forEach(m => Object.entries(m.ratings || {}).forEach(([k, v]) => { if (v > 0 && !(local.ignoreSelf && k === uid)) vals.push(v); }));
  const total = vals.reduce((a, b) => a + b, 0);
  const best = movies.map(m => ({ m, a: avgOf(m, local.ignoreSelf ? uid : null) })).filter(x => x.a != null).sort((a, b) => b.a - a.a)[0];
  return { u: user(uid), id: uid, count: movies.length, rated: movieAvgs.length, ratings: vals.length, total, avg: vals.length ? total / vals.length : null, taste, best, movies };
}
const computeBoard = range => S.users.map(u => statsFor(u.id, range)).filter(r => r.count > 0);
function sortBoard(rows) {
  const key = { taste: r => r.taste ?? -1, avg: r => r.avg ?? -1, total: r => r.total, count: r => r.count }[boardSort];
  return rows.sort((a, b) => key(b) - key(a) || (b.taste ?? -1) - (a.taste ?? -1) || b.count - a.count);
}
const fmt2 = n => (Math.round(n * 100) / 100).toFixed(2);
const metric = r => (boardSort === 'taste' ? (r.taste == null ? '—' : fmt2(r.taste)) : boardSort === 'avg' ? (r.avg == null ? '—' : fmt(r.avg)) : boardSort === 'total' ? fmt(r.total) : r.count);
const metricLabel = () => ({ taste: 'taste score', avg: 'avg rating', total: 'total points', count: 'movies watched' }[boardSort]);
function renderBoard() {
  const range = periodRange(boardPeriod, periodOffset);
  $('#periodNav').classList.toggle('hidden', boardPeriod === 'all');
  const thisOne = { week: 'This week', month: 'This month', year: 'This year' }[boardPeriod];
  const lastOne = { week: 'Last week', month: 'Last month', year: 'Last year' }[boardPeriod];
  $('#periodLabel').innerHTML = `${esc(range.label)}<small>${periodOffset === 0 ? thisOne : periodOffset === -1 ? lastOne : '&nbsp;'}</small>`;
  $('#periodNext').disabled = periodOffset >= 0;
  const rows = sortBoard(computeBoard(range));
  const medals = [ic('medal', 'gold'), ic('medal', 'silver'), ic('medal', 'bronze')];
  const pod = $('#podium');
  pod.style.gridTemplateColumns = `repeat(${Math.max(1, Math.min(3, rows.length))}, minmax(0, ${rows.length >= 3 ? '1fr' : '280px'}))`;
  pod.innerHTML = rows.length ? rows.slice(0, 3).map((r, i) => `
    <a class="pod p${i + 1}" href="#profile/${esc(r.id)}">
      <div class="medal">${medals[i]}</div>${avatar(r.id, 'lg')}
      <div class="pname">${esc(uname(r.id))}</div><div class="pval">${metric(r)}</div><div class="psub">${metricLabel()}</div>
    </a>`).join('')
    : `<div class="empty" style="grid-column:1/-1"><b>No scores ${boardPeriod === 'all' ? 'yet' : 'for this ' + boardPeriod}</b>${boardPeriod === 'all' ? 'Watch and rate a few movies to start the leaderboard.' : 'Nobody watched and rated a movie in this period.'}</div>`;
  const colIdx = { taste: 1, avg: 2, total: 3, count: 4 }[boardSort];
  $('#boardTable').innerHTML = rows.length ? `
    <thead><tr><th></th><th>Recommender</th><th class="num" title="Taste score — rewards a track record, not one lucky pick">Taste</th><th class="num">Avg</th><th class="num">Points</th><th class="num">Movies</th><th class="num">Ratings</th></tr></thead>
    <tbody>${rows.map((r, i) => `<tr>
      <td class="rank">${i + 1}</td>
      <td><div class="who">${ulink(r.id, true)}</div>${r.best ? `<div class="muted small best">Best: ${esc(r.best.m.title)} (${fmt(r.best.a)})</div>` : ''}</td>
      <td class="num ${colIdx === 1 ? 'sortcol' : ''}">${r.taste == null ? '—' : fmt2(r.taste)}</td>
      <td class="num ${colIdx === 2 ? 'sortcol' : ''}">${r.avg == null ? '—' : fmt(r.avg)}</td>
      <td class="num ${colIdx === 3 ? 'sortcol' : ''}">${fmt(r.total)}</td>
      <td class="num ${colIdx === 4 ? 'sortcol' : ''}">${r.count}</td>
      <td class="num">${r.ratings}</td></tr>`).join('')}</tbody>` : '<tbody><tr><td class="muted">Nobody on the board yet.</td></tr></tbody>';
  $('#chartTitle').textContent = { taste: 'Taste score by recommender', avg: 'Average rating by recommender', total: 'Total points by recommender', count: 'Movies watched by recommender' }[boardSort];
  const vals = rows.map(r => boardSort === 'taste' ? +(r.taste ?? 0).toFixed(2) : boardSort === 'avg' ? +(r.avg ?? 0).toFixed(2) : boardSort === 'total' ? +r.total.toFixed(1) : r.count);
  barChart('bar', $('#boardChart'), rows.map(r => uname(r.id)), vals, rows.map(r => userColor(r.id)), { max: boardSort === 'avg' || boardSort === 'taste' ? 10 : undefined, label: v => `${fmt(v)} ${metricLabel()}` });
  const hist = watched().slice().reverse().filter(m => avgOf(m) != null && inRange(m, range));
  barChart('line', $('#timelineChart'), hist.map(m => m.title.length > 18 ? m.title.slice(0, 17) + '…' : m.title), hist.map(m => +avgOf(m).toFixed(2)), hist.map(m => userColor(m.recommended_by)),
    { max: 10, title: i => hist[i].title, label: (v, i) => `${fmt(v)} / 10 · by ${uname(hist[i].recommended_by)}` });
}
function barChart(key, el, labels, data, colors, { max, label, title } = {}) {
  if (!window.Chart || !el) return;
  Chart.defaults.color = '#9a96a3'; Chart.defaults.font.family = 'Outfit, sans-serif'; Chart.defaults.borderColor = 'rgba(255,255,255,0.06)';
  charts[key]?.destroy();
  charts[key] = new Chart(el, {
    type: 'bar',
    data: { labels, datasets: [{ data, backgroundColor: colors, borderRadius: 8, maxBarThickness: 46 }] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: { duration: 400 },
      plugins: { legend: { display: false }, tooltip: { backgroundColor: '#1d1d25', borderColor: 'rgba(255,255,255,0.12)', borderWidth: 1, padding: 10, displayColors: false,
        callbacks: { ...(title ? { title: c => title(c[0].dataIndex) } : {}), label: c => (label ? label(c.raw, c.dataIndex) : fmt(c.raw)) } } },
      scales: { y: { beginAtZero: true, max, grid: { color: 'rgba(255,255,255,0.05)' } }, x: { grid: { display: false }, ticks: { maxRotation: 50, autoSkip: true } } },
    },
  });
}
$('#boardSort').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; boardSort = b.dataset.sort; $$('#boardSort button').forEach(x => x.classList.toggle('active', x === b)); renderBoard(); });
$('#boardPeriod').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; boardPeriod = b.dataset.period; periodOffset = 0; $$('#boardPeriod button').forEach(x => x.classList.toggle('active', x === b)); renderBoard(); });
$('#periodPrev').addEventListener('click', () => { periodOffset--; renderBoard(); });
$('#periodNext').addEventListener('click', () => { if (periodOffset < 0) { periodOffset++; renderBoard(); } });

/* ---------- trophies ---------- */
function winnerOf(range, type) {
  const min = type ? tasteRules()['min_' + type] || 1 : 1;
  const rows = computeBoard(range).filter(r => r.taste != null && r.rated >= min);
  rows.sort((a, b) => b.taste - a.taste || b.rated - a.rated || (b.avg ?? 0) - (a.avg ?? 0));
  return rows[0] || null;
}
function allTrophies() {
  const rated = watched().filter(m => avgOf(m) != null && m.watched_at);
  if (!rated.length) return [];
  const first = Math.min(...rated.map(m => ts(m.watched_at))), now = Date.now(), out = [];
  ['week', 'month', 'year'].forEach(type => {
    for (let off = 0; off > -600; off--) {
      const r = periodRange(type, off);
      if (r.end <= first) break;
      if (r.end > now) continue;
      const w = winnerOf(r, type);
      if (w) out.push({ type, range: r, w });
    }
  });
  return out.sort((a, b) => b.range.end - a.range.end || ['year', 'month', 'week'].indexOf(a.type) - ['year', 'month', 'week'].indexOf(b.type));
}
const CUPS = { week: ic('medal'), month: ic('trophy'), year: ic('crown') };
const KIND = { week: 'Best taste of the week', month: 'Best taste of the month', year: 'Best taste of the year' };
function trophyCounts(all = allTrophies()) {
  const counts = {};
  all.forEach(t => { const c = counts[t.w.id] ||= { week: 0, month: 0, year: 0 }; c[t.type]++; });
  return counts;
}
function renderTrophyRules() {
  const r = tasteRules(), admin = isAdmin();
  $('#trophyRules').innerHTML = `
    <div class="rules-text">
      <h3>${ic('trophy')} How winners are picked</h3>
      <p class="muted small">Winners have the best <b>taste score</b>: everyone starts with <b>${r.strength}</b> imaginary movie${r.strength === 1 ? '' : 's'} at the crew average (${fmt(crewMean())}), then each of their rated picks pulls the score up or down. More good picks = a stronger score, so one lucky movie can't beat a solid track record.
      To win you need at least <b>${r.min_week}</b> rated pick${r.min_week === 1 ? '' : 's'} in the week, <b>${r.min_month}</b> in the month and <b>${r.min_year}</b> in the year.</p>
    </div>
    ${admin ? `<form class="rules-form" id="rulesForm">
      <label>Strength<input type="number" id="ruStrength" min="0" max="50" value="${r.strength}"></label>
      <label>Min / week<input type="number" id="ruWeek" min="1" max="20" value="${r.min_week}"></label>
      <label>Min / month<input type="number" id="ruMonth" min="1" max="50" value="${r.min_month}"></label>
      <label>Min / year<input type="number" id="ruYear" min="1" max="200" value="${r.min_year}"></label>
      <button class="btn sm gold">Save rules</button>
    </form>` : ''}`;
}
$('#trophyRules').addEventListener('submit', async e => {
  if (e.target.id !== 'rulesForm') return;
  e.preventDefault();
  try { await act('settings.taste', { strength: $('#ruStrength').value, min_week: $('#ruWeek').value, min_month: $('#ruMonth').value, min_year: $('#ruYear').value }); toast('Trophy rules saved — trophies recalculated'); } catch (err) {}
});
function renderTrophies() {
  renderTrophyRules();
  const all = allTrophies();
  $('#champs').innerHTML = ['week', 'month', 'year'].map(type => {
    const last = all.find(t => t.type === type);
    const live = winnerOf(periodRange(type, 0), type);
    const when = { week: 'this week', month: 'this month', year: 'this year' }[type];
    const leading = live ? `<div class="leading">${avatar(live.id)} <span><b>${esc(uname(live.id))}</b> is leading ${when} · ${fmt2(live.taste)}</span></div>` : `<div class="leading">Nobody qualifies ${when} yet${tasteRules()['min_' + type] > 1 ? ` (needs ${tasteRules()['min_' + type]}+ rated picks)` : ''}</div>`;
    if (!last) return `<div class="champ empty-champ"><div class="kind">${KIND[type]}</div><div class="cup">${CUPS[type]}</div><div class="cname muted">Not awarded yet</div><div class="cperiod">Handed out when the ${type} ends</div>${leading}</div>`;
    return `<a class="champ" href="#profile/${esc(last.w.id)}"><div class="kind">${KIND[type]}</div><div class="cup">${CUPS[type]}</div>${avatar(last.w.id, 'lg')}
      <div class="cname">${esc(uname(last.w.id))}</div><div class="cperiod">${esc(last.range.label)}</div>
      <div class="cval">${fmt2(last.w.taste)} taste · ${fmt(last.w.avg)} avg · ${last.w.count} movie${last.w.count === 1 ? '' : 's'}${last.w.best ? ' · best: ' + esc(last.w.best.m.title) : ''}</div>${leading}</a>`;
  }).join('');
  const counts = trophyCounts(all);
  const ppl = S.users.filter(u => counts[u.id]).sort((a, b) => { const A = counts[a.id], B = counts[b.id]; return B.year - A.year || B.month - A.month || B.week - A.week; });
  $('#cabinet').innerHTML = ppl.length ? ppl.map(u => { const c = counts[u.id]; return `<div class="cab-row">${ulink(u.id, true)}<div class="cab-count">${c.year ? `<span class="y">${CUPS.year} ${c.year}</span>` : ''}${c.month ? `<span>${CUPS.month} ${c.month}</span>` : ''}${c.week ? `<span>${CUPS.week} ${c.week}</span>` : ''}</div></div>`; }).join('')
    : `<p class="muted small">Empty for now. The first trophy is handed out when the first week with rated movies ends.</p>`;
  $('#hallOfFame').innerHTML = all.length ? all.map(t => `<div class="hof-row"><div class="hic">${CUPS[t.type]}</div><div>${ulink(t.w.id)}<div class="s">${KIND[t.type].replace('Best taste of the ', 'Best of the ')} · ${esc(t.range.label)}</div></div><div class="v">${fmt2(t.w.taste)}</div></div>`).join('') : `<p class="muted small">No trophies yet.</p>`;
}

/* ---------- the mobile app (GitHub releases of AlexGodly/movienight-app) ---------- */
// Website version: each published update of the site is one number. The app's last number
// (MAJOR.FEATURE.FIX.WEBSITE, like MediaFlow and VALOWISH) is the website version it matches.
const SITE_VERSION = 23;
const APP_REPO = 'AlexGodly/movienight-app';
// Always the newest build: every release also carries these fixed file names.
const APP_LATEST = {
  android: `https://github.com/${APP_REPO}/releases/latest/download/MovieNight-Android.apk`,
  ios: `https://github.com/${APP_REPO}/releases/latest/download/MovieNight-iOS.ipa`,
};
let appRelease = null;
async function latestApp() {
  if (appRelease) return appRelease;
  const r = await fetch(`https://api.github.com/repos/${APP_REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error('No release yet');
  const j = await r.json();
  const pick = re => (j.assets || []).find(a => re.test(a.name));
  appRelease = { name: j.name || j.tag_name, url: j.html_url, date: j.published_at, apk: pick(/-Android\.apk$/), arm64: pick(/-Android-arm64-v8a\.apk$/), ipa: pick(/-iOS-unsigned\.ipa$/) };
  return appRelease;
}
const mb = a => a ? ` · ${(a.size / 1048576).toFixed(0)} MB` : '';
async function openApp() {
  openModal('app');
  const el = $('#appDl');
  el.innerHTML = `<div class="app-btns"><a class="btn gold big" href="${APP_LATEST.android}">${ic('download')} Android</a><a class="btn ghost big" href="${APP_LATEST.ios}">${ic('download')} iPhone (.ipa)</a></div>`;
  try {
    const r = await latestApp();
    const ua = navigator.userAgent, android = /Android/i.test(ua), ios = isIOS();
    const androidBtn = `<a class="btn ${ios ? 'ghost' : 'gold'} big" href="${APP_LATEST.android}">${ic('download')} Android${mb(r.apk)}</a>`;
    const iosBtn = `<a class="btn ${ios ? 'gold' : 'ghost'} big" href="${APP_LATEST.ios}">${ic('download')} iPhone (.ipa)${mb(r.ipa)}</a>`;
    el.innerHTML = `
      <div class="app-ver">${ic('circle-check')} <b>${esc(r.name)}</b><span class="muted small"> · ${dateStr(r.date)} · this website is v${SITE_VERSION}</span></div>
      <div class="app-btns">${ios ? iosBtn + androidBtn : androidBtn + iosBtn}</div>
      <div class="app-how">
        ${!ios ? `<div><b>${ic('smartphone')} Android</b><ol><li>Download the APK and open it.</li><li>If asked, allow installing from your browser.</li><li>Log in with your username. New versions install from inside the app.</li></ol>${r.arm64 ? `<p class="muted small">Smaller download for most phones: <a href="${esc(r.arm64.browser_download_url)}">arm64 APK${mb(r.arm64)}</a></p>` : ''}</div>` : ''}
        ${!android ? `<div><b>${ic('smartphone')} iPhone</b><ol><li>Download the .ipa on your computer or phone.</li><li>Install it with <a href="https://sideloadly.io" target="_blank" rel="noopener">Sideloadly</a> or <a href="https://altstore.io" target="_blank" rel="noopener">AltStore</a> (free Apple ID).</li><li>For notifications with the app closed, also add this website to your Home Screen and turn them on in Crew → Settings.</li></ol></div>` : ''}
      </div>
      <a class="link small" href="${esc(r.url)}" target="_blank" rel="noopener">${ic('external-link')} All downloads and what's new</a>`;
  } catch (e) { /* the direct links above still work */ }
}

/* ---------- crew ---------- */
function renderCrew() {
  const counts = trophyCounts();
  const cq = ($('#crewSearch').value || '').trim().toLowerCase();
  const shown = S.users.filter(u => !cq || u.display_name.toLowerCase().includes(cq) || (u.username || '').toLowerCase().includes(cq) || (u.bio || '').toLowerCase().includes(cq));
  renderNotifCard();
  $('#crewGrid').innerHTML = !shown.length ? `<div class="empty"><b>Nobody matches “${esc(cq)}”</b>Try another name.</div>` : shown.map(u => { const i = S.users.indexOf(u);
    const st = statsFor(u.id), recs = S.items.filter(m => m.recommended_by === u.id).length, c = counts[u.id];
    return `<div class="crew-card${u.id === S.me.id ? ' me' : ''}${u.blocked ? ' blocked' : ''}">
      <a class="crew-link" href="#profile/${esc(u.id)}">
        ${avatar(u.id, 'xl')}
        <div class="crew-name">${esc(u.display_name)}${u.role === 'admin' ? ' <span class="role-badge">Admin</span>' : u.role === 'viewer' ? ' <span class="role-badge member">View only</span>' : ''}${u.blocked ? ' <span class="role-badge blocked">Blocked</span>' : ''}${u.has_password ? ` <span class="lock-badge" title="Protected with a password">${ic('lock')}</span>` : ''}</div>
        ${u.username ? `<div class="muted small">@${esc(u.username)}</div>` : ''}
        <div class="crew-stats"><span><b>${recs}</b> picks</span><span><b>${st.avg == null ? '—' : fmt(st.avg)}</b> avg</span>${c ? `<span>${c.year ? CUPS.year + c.year + ' ' : ''}${c.month ? CUPS.month + c.month + ' ' : ''}${c.week ? CUPS.week + c.week : ''}</span>` : ''}</div>
      </a>
      ${isAdmin() && !cq ? `<div class="move-btns h"><button data-move="-1" data-uid="${esc(u.id)}" ${i === 0 ? 'disabled' : ''} title="Move left">◀</button><button data-move="1" data-uid="${esc(u.id)}" ${i === S.users.length - 1 ? 'disabled' : ''} title="Move right">▶</button></div>` : ''}
    </div>`;
  }).join('');
  $('#setSound').checked = local.sound; $('#setConfetti').checked = local.confetti; $('#setSelf').checked = local.ignoreSelf;
  const legacy = safeJSON(lsGet(LEGACY_KEY));
  const hasLegacy = isAdmin() && legacy && Array.isArray(legacy.movies) && legacy.movies.length && !lsGet('mn.legacyDone');
  $('#legacyCard').classList.toggle('hidden', !hasLegacy);
  if (hasLegacy) $('#legacyText').textContent = `This browser still has ${legacy.movies.length} movies and ${legacy.people?.length || 0} people from the old version of the site (before accounts).`;
}
function renderNotifCard() {
  const mode = notifyMode();
  $$('#notifMode [data-nm]').forEach(b => b.classList.toggle('active', b.dataset.nm === mode));
  $('#notifHelp').textContent = { all: 'You’ll hear about every spin anyone makes.', invited: 'Only when the wheel lands on a movie you asked to be invited to.', off: 'No spin alerts.' }[mode];
  const box = $('#pushBox');
  if (mode === 'off') { box.innerHTML = ''; return; }
  if (pushState === 'unsupported') box.innerHTML = isIOS() && !isStandalone()
    ? `<p class="push-note">${ic('bell-off')} On iPhone/iPad: tap Share → <b>Add to Home Screen</b>, open Movie Night from there, then turn notifications on.</p>`
    : `<p class="push-note">${ic('bell-off')} This browser can’t show system notifications. Chrome, Edge or Firefox can.</p>`;
  else if (pushState === 'denied') box.innerHTML = `<p class="push-note">${ic('bell-off')} Notifications are blocked for this site. Click the icon left of the address bar → Notifications → Allow, then reload.</p>`;
  else if (pushState === 'on') box.innerHTML = `<p class="push-note on">${ic('check')} This device gets a notification for every spin — even with the site closed.</p>
      <div class="row-actions"><button class="btn sm ghost" id="pushTest">${ic('bell-ring')} Send me a test</button><button class="link muted-link" id="pushOff">Turn off on this device</button></div>`;
  else box.innerHTML = `<button class="btn gold sm" id="pushOn">${ic('bell-ring')} Turn on notifications on this device</button><p class="muted small">Works with the tab or browser closed. Do it on every device you want them on (PC, phone…).</p>`;
}
$('#notifMode').addEventListener('click', async e => {
  const b = e.target.closest('[data-nm]'); if (!b) return;
  try { await act('me.notify', { mode: b.dataset.nm }); toast({ all: 'You’ll get a heads-up on every spin', invited: 'Only spins of movies you’re invited to', off: 'Spin alerts are off' }[b.dataset.nm]); } catch (err) {}
});
$('#pushBox').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  b.disabled = true;
  try {
    if (b.id === 'pushOn') await enablePush();
    else if (b.id === 'pushOff') await disablePush();
    else if (b.id === 'pushTest') { await act('push.test', {}); toast('Test sent — it should pop up in a second'); }
  } catch (err) { if (!(err instanceof ApiError)) toast('Couldn’t turn on notifications: ' + (err.message || err), 'err'); }
  finally { b.disabled = false; }
});
$('#crewSearch').addEventListener('input', () => renderCrew());
$('#crewGrid').addEventListener('click', e => {
  const b = e.target.closest('[data-move]'); if (!b) return;
  e.preventDefault();
  const ids = S.users.map(u => u.id), i = ids.indexOf(b.dataset.uid), j = i + +b.dataset.move;
  if (j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  act('users.reorder', { ids }).catch(() => {});
});
const settingMap = { setSound: 'sound', setConfetti: 'confetti', setSelf: 'ignoreSelf' };
Object.entries(settingMap).forEach(([id, key]) => $('#' + id).addEventListener('change', e => { local[key] = e.target.checked; saveLocal(); renderAll(); }));
$('#legacyBtn').addEventListener('click', async () => {
  const legacy = safeJSON(lsGet(LEGACY_KEY)); if (!legacy) return;
  if (!await confirmBox('Import old data?', `${legacy.movies.length} movies and ${legacy.people?.length || 0} people will be added to the cloud. People get member accounts with their name as username (you can change it). You can undo this from the Log.`, 'Import', false)) return;
  try { await act('import.legacy', { movies: legacy.movies, people: legacy.people || [] }); lsSet('mn.legacyDone', '1'); toast('Imported!'); } catch (e) {}
});

/* new user (admin) */
let nuRole = 'member';
function openNewUser() {
  if (!isAdmin()) return;
  ['#nuUser', '#nuName', '#nuAvatar', '#nuPass'].forEach(s => $(s).value = '');
  setRolePick('#nuRole', 'member'); nuRole = 'member'; updateNuRole();
  openModal('newUser'); setTimeout(() => $('#nuUser').focus(), 50);
}
function setRolePick(sel, role) { $$(sel + ' button').forEach(b => b.classList.toggle('active', b.dataset.role === role)); }
function updateNuRole() {
  $('#nuPassHint').textContent = nuRole === 'admin' ? '(required for admins — 6+ characters)' : '(optional — leave empty to log in with just the username)';
  $('#nuPass').placeholder = nuRole === 'admin' ? '6+ characters' : 'No password';
  $('#nuRoleHelp').textContent = ROLE_HELP[nuRole];
}
$('#nuRole').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; nuRole = b.dataset.role; setRolePick('#nuRole', nuRole); updateNuRole(); });
$('#nuUser').addEventListener('input', () => { if (!$('#nuName').dataset.touched) $('#nuName').value = $('#nuUser').value.trim().replace(/^./, c => c.toUpperCase()); });
$('#nuName').addEventListener('input', () => { $('#nuName').dataset.touched = '1'; });
$('#nuForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const username = $('#nuUser').value.trim();
    await act('user.create', { username, display_name: $('#nuName').value, avatar_url: $('#nuAvatar').value, role: nuRole, password: $('#nuPass').value || undefined });
    delete $('#nuName').dataset.touched; $('#nuPass').value = '';
    closeModal('newUser');
    toast(`Added! They log in with “${username.toLowerCase()}”${$('#nuPass').value ? ' + the password you set' : ''}${nuRole === 'viewer' ? ' (view only)' : ''}`);
  } catch (err) {}
});

/* ---------- profile ---------- */
function renderProfile() {
  const u = user(profileId);
  if (profileId !== lastProfileId) { profileTab = 'wheel'; lastProfileId = profileId; }
  const el = $('#profile');
  if (!u) { el.innerHTML = `<div class="empty"><b>Not found</b>This person isn't in the crew anymore.</div>`; return; }
  const st = statsFor(u.id);
  const given = watched().map(m => m.ratings?.[u.id]).filter(v => v > 0);
  const givenAvg = given.length ? given.reduce((a, b) => a + b, 0) / given.length : null;
  const counts = trophyCounts()[u.id] || { week: 0, month: 0, year: 0 };
  const trophies = allTrophies().filter(t => t.w.id === u.id);
  const onWheel = pool().filter(m => m.recommended_by === u.id);
  const cols = S.collections.filter(c => c.recommended_by === u.id);
  const watchedPicks = watched().filter(m => m.recommended_by === u.id);
  const listTitles = new Set(S.items.filter(x => x.status !== 'seen').map(x => x.title.trim().toLowerCase()));
  const seenBefore = S.items.filter(m => seenIds(m).includes(u.id) && !(m.status === 'seen' && listTitles.has(m.title.trim().toLowerCase()))).sort((a, b) => (a.status === b.status ? a.title.localeCompare(b.title) : a.status === 'pool' ? -1 : 1));
  const gridMode = local.listView === 'grid';
  const ptab = ['wheel', 'seen', 'watched', 'trophies'].includes(profileTab) ? profileTab : 'wheel';
  const latest = trophies[0];
  const cards = (list, modeOf) => `<div class="movie-list${gridMode ? ' grid' : ''}">${list.map(m => (gridMode ? gridCard(m, { mode: modeOf(m) }) : movieRow(m, { mode: modeOf(m) }))).join('')}</div>`;
  const canEditProfile = isAdmin() || u.id === S.me.id;
  const critic = givenAvg == null ? '' : givenAvg >= 8 ? 'Generous critic' : givenAvg >= 6.5 ? 'Fair critic' : 'Tough critic';
  el.innerHTML = `
    <div class="profile-hero" style="--c:${esc(u.color || '#f2c46d')}">
      ${avatar(u.id, 'xxl')}
      <div class="ph-info">
        <h1>${esc(u.display_name)}</h1>
        <div class="ph-meta"><span class="role-badge${u.role === 'admin' ? '' : ' member'}">${u.role === 'viewer' ? ic('eye') + ' View only' : ROLE_LABEL[u.role] || 'Member'}</span>${u.blocked ? '<span class="role-badge blocked">' + ic('ban') + ' Blocked from logging in</span>' : ''}${u.username ? `<span class="muted">@${esc(u.username)}</span>` : ''}${u.has_password ? `<span class="lock-badge" title="Protected with a password">${ic('lock')} Password</span>` : ''}<span class="muted">Joined ${dateStr(u.created_at)}</span></div>
        ${u.bio ? `<p class="ph-bio">${esc(u.bio)}</p>` : ''}
        ${latest ? `<button class="ph-latest" data-ptab="trophies" title="See all their trophies">${CUPS[latest.type]}<span><small>Latest trophy</small><b>${KIND[latest.type]}</b> · ${esc(latest.range.label)}</span></button>` : ''}
        <div class="ph-trophies">${counts.year ? `<span class="tro y">${CUPS.year} ${counts.year}</span>` : ''}${counts.month ? `<span class="tro">${CUPS.month} ${counts.month}</span>` : ''}${counts.week ? `<span class="tro">${CUPS.week} ${counts.week}</span>` : ''}</div>
      </div>
      <div class="ph-actions">
        ${canEditProfile ? `<button class="btn ghost" id="editProfileBtn">${ic('pencil')} Edit${u.id === S.me.id ? ' my profile' : ''}</button>` : ''}
        ${isAdmin() && u.id !== S.me.id ? `<button class="btn ${u.blocked ? 'gold' : 'danger'}" id="blockBtn">${u.blocked ? ic('circle-check') + ' Allow login' : ic('ban') + ' Block login'}</button>` : ''}
      </div>
    </div>
    <div class="stat-row">
      <div class="stat"><b>${st.avg == null ? '—' : fmt(st.avg)}</b><span>avg rating of their picks</span></div>
      <div class="stat" title="Rewards a track record, not one lucky pick"><b>${st.taste == null ? '—' : fmt2(st.taste)}</b><span>taste score</span></div>
      <div class="stat"><b>${watchedPicks.length}</b><span>picks watched</span></div>
      <div class="stat"><b>${onWheel.length + cols.length}</b><span>still to watch</span></div>
      <div class="stat"><b>${givenAvg == null ? '—' : fmt(givenAvg)}</b><span>avg score they give${critic ? ` · ${critic}` : ''}</span></div>
    </div>
    <div class="profile-grid single">
      <div class="card chart-card">
        <h3>Their picks, rated</h3>
        ${watchedPicks.some(m => avgOf(m) != null) ? '<div class="chart-wrap"><canvas id="profileChart"></canvas></div>' : '<p class="muted small">No rated picks yet.</p>'}
      </div>
    </div>
    <div class="segmented list-tabs profile-tabs" id="profileTabs">
      <button data-ptab="wheel" class="${ptab === 'wheel' ? 'active' : ''}">${ic('ferris-wheel')} On the wheel <span class="pill">${onWheel.length + cols.length}</span></button>
      <button data-ptab="seen" class="${ptab === 'seen' ? 'active' : ''}">${ic('eye')} Seen before <span class="pill">${seenBefore.length}</span></button>
      <button data-ptab="watched" class="${ptab === 'watched' ? 'active' : ''}">${ic('popcorn')} Watched picks <span class="pill">${watchedPicks.length}</span></button>
      <button data-ptab="trophies" class="${ptab === 'trophies' ? 'active' : ''}">${ic('trophy')} Trophies <span class="pill">${trophies.length}</span></button>
    </div>
    <div class="segmented view-toggle ptab-view${ptab === 'trophies' ? ' hidden' : ''}" data-lvtoggle><button data-lv="list" class="${gridMode ? '' : 'active'}">${ic('list')} List</button><button data-lv="grid" class="${gridMode ? 'active' : ''}">${ic('layout-grid')} Grid</button></div>
    <div class="ptab-body">${ptab === 'trophies' ? (trophies.length ? `<div class="tro-grid">${trophies.map((t, i) => `<div class="tro-card ${t.type}${i === 0 ? ' latest' : ''}">
        <div class="tc-cup">${CUPS[t.type]}</div>
        <div class="tc-main"><div class="tc-kind">${KIND[t.type]}${i === 0 ? ' <span class="pill gold-pill">Latest</span>' : ''}</div><div class="muted small">${esc(t.range.label)}</div>
        <div class="tc-stats"><span><b>${fmt2(t.w.taste)}</b> taste</span><span><b>${fmt(t.w.avg)}</b> avg</span><span><b>${t.w.count}</b> pick${t.w.count === 1 ? '' : 's'}</span></div>
        ${t.w.best ? `<div class="muted small">Best pick: <b>${esc(t.w.best.m.title)}</b> · ${fmt(t.w.best.a)}</div>` : ''}</div>
      </div>`).join('')}</div>` : `<p class="muted small">No trophies yet — ${u.id === S.me.id ? 'recommend something great!' : 'they’re still waiting for their first.'}</p>`) : ptab === 'wheel' ? `
    ${gridMode
      ? `<div class="movie-list grid">${onWheel.map(m => gridCard(m, { mode: 'pool' })).join('')}${cols.map(c => colCardHtml(c)).join('')}</div>`
      : `${cards(onWheel, () => 'pool')}${cols.length ? `<div class="col-rows" style="margin-top:8px">${cols.map(c => colCardHtml(c)).join('')}</div>` : ''}`}${!onWheel.length && !cols.length ? '<p class="muted small">Nothing right now.</p>' : ''}` : ptab === 'seen' ? `
    ${u.id === S.me.id ? `<form class="seen-add" id="seenAdd">
      <input id="saTitle" placeholder="Seen a movie that isn't on the list? Add it here…" autocomplete="off" required>
      <input id="saYear" placeholder="Year" inputmode="numeric" maxlength="6">
      <input id="saPoster" placeholder="Poster link (optional)" autocomplete="off">
      <button class="btn gold">${ic('plus')} Add</button>
    </form>` : ''}
    ${seenBefore.length ? cards(seenBefore, m => (m.status === 'watched' ? 'history' : m.status === 'seen' ? 'seen' : 'pool')) : `<p class="muted small">${u.id === S.me.id ? 'Mark “I’ve seen it before” on any movie, or add movies that aren’t on the list above.' : 'Nothing marked yet.'}</p>`}` : `
    ${watchedPicks.length ? cards(watchedPicks, () => 'history') : '<p class="muted small">None yet.</p>'}`}</div>`;
  const ch = $('#profileChart');
  if (ch) {
    const list = watchedPicks.slice().reverse().filter(m => avgOf(m) != null);
    barChart('profile', ch, list.map(m => m.title.length > 16 ? m.title.slice(0, 15) + '…' : m.title), list.map(m => +avgOf(m).toFixed(2)), list.map(() => u.color || '#f2c46d'),
      { max: 10, title: i => list[i].title, label: (v, i) => `${fmt(v)} / 10 · ${dateStr(list[i].watched_at)}` });
  }
  $('#editProfileBtn')?.addEventListener('click', () => openProfileEdit(u.id));
  $$('[data-lvtoggle]', el).forEach(t => t.addEventListener('click', e => { const b = e.target.closest('[data-lv]'); if (!b) return; local.listView = b.dataset.lv; saveLocal(); syncViewToggles(); renderProfile(); }));
  $$('#profileTabs, .ph-latest', el).forEach(x => x.addEventListener('click', e => { const b = e.target.closest('[data-ptab]'); if (!b) return; profileTab = b.dataset.ptab; renderProfile(); if (b.classList.contains('ph-latest')) $('#profileTabs').scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  $('#seenAdd')?.addEventListener('submit', async e => {
    e.preventDefault();
    const title = $('#saTitle').value.trim(); if (!title) return;
    try { await act('seen.add', { title, year: $('#saYear').value, poster_url: $('#saPoster').value }); toast(`Added “${title}” to your seen list`); } catch (err) {}
  });
  $('#blockBtn')?.addEventListener('click', async () => {
    if (!u.blocked && !await confirmBox(`Block ${u.display_name}?`, `They get signed out and can't log in until you allow it again. Their picks, ratings and trophies stay.`, 'Block login')) return;
    try { await act('user.setBlocked', { id: u.id, blocked: !u.blocked }); toast(u.blocked ? `${u.display_name} can log in again` : `${u.display_name} is blocked from logging in`); } catch (e) {}
  });
}

let peId = null, peRole = 'member', peColor = null;
function openProfileEdit(id) {
  const u = user(id); if (!u) return;
  peId = id; peRole = u.role; peColor = u.color || COLORS[0];
  const self = id === S.me.id;
  $('#peHead').textContent = self ? 'Edit my profile' : `Edit ${u.display_name}`;
  $('#pePwOn').checked = !!u.has_password || u.role === 'admin';
  $('#peName').value = u.display_name; $('#peAvatar').value = u.avatar_url || ''; $('#peBio').value = u.bio || '';
  $('#peColors').innerHTML = COLORS.map(c => `<button type="button" class="sw${c === peColor ? ' on' : ''}" data-c="${c}" style="background:${c}"></button>`).join('');
  $('#peAdmin').classList.toggle('hidden', !isAdmin());
  $('#peUser').value = u.username || '';
  setRolePick('#peRole', peRole); $('#pePass').value = ''; updatePeRole(u);
  $('#pePw1').value = ''; $('#pePw2').value = '';
  updatePwBox(u);
  $('#peDelete').classList.toggle('hidden', !isAdmin() || self);
  $('#peBlockWrap').classList.toggle('hidden', self);
  $('#peAllowed').checked = !u.blocked;
  updatePeAvatar();
  openModal('profileEdit');
}
function updatePwBox(u = user(peId)) {
  const self = u.id === S.me.id, willBeAdmin = (isAdmin() ? peRole : u.role) === 'admin';
  const has = !!u.has_password;
  $('#pePwBox').classList.toggle('hidden', !self && !isAdmin());
  $('#pePwTitle').textContent = self ? 'My password' : `${u.display_name}'s password`;
  $('#pePwToggle').classList.toggle('hidden', willBeAdmin);
  if (willBeAdmin) $('#pePwOn').checked = true;
  const on = $('#pePwOn').checked;
  $('#pePwToggleText').textContent = self ? 'Protect my profile with a password' : 'Protect this profile with a password';
  $('#pePwFields').classList.toggle('hidden', !on);
  $('#pePw1').placeholder = has ? 'New password — leave empty to keep the current one' : 'Password (6+ characters)';
  $('#pePwHelp').textContent = willBeAdmin
    ? (has ? 'Admins always need a password. Type a new one to change it, or leave it empty to keep it.' : 'Admins always need a password — set one to make them admin.')
    : on ? (has ? 'Logging in needs the username and this password. Turn it off to go back to username only.' : 'Once saved, logging in needs the username and this password. Other devices get signed out.')
    : (has ? 'Turning this off removes the password — the username alone will log in again.' : 'Right now just the username logs in. Turn this on to require a password too.');
}
$('#pePwOn').addEventListener('change', () => updatePwBox());
function updatePeRole(u = user(peId)) {
  const becomingAdmin = peRole === 'admin' && u.role !== 'admin';
  const resetAdmin = peRole === 'admin' && u.role === 'admin' && u.id !== S.me.id;
  $('#pePassWrap').classList.add('hidden'); void becomingAdmin; void resetAdmin;
  if ($('#pePwBox')) updatePwBox(u);
  $('#peRoleHelp').textContent = ROLE_HELP[peRole] || '';
  $('#pePassLabel').textContent = becomingAdmin ? 'Password for them (needed to become admin)' : 'Reset their password (leave empty to keep)';
}
function updatePeAvatar() {
  const v = $('#peAvatar').value.trim(), name = $('#peName').value || '?';
  $('#peAvatarSlot').innerHTML = `<span class="avatar xl" style="--c:${esc(peColor)}"><b>${esc(initials(name))}</b>${/^https?:\/\//.test(v) ? img(v, 'av-img') : ''}</span>`;
}
['#peAvatar', '#peName'].forEach(s => $(s).addEventListener('input', updatePeAvatar));
$('#peColors').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (!b) return; peColor = b.dataset.c; $$('#peColors .sw').forEach(x => x.classList.toggle('on', x === b)); updatePeAvatar(); });
$('#peRole').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; peRole = b.dataset.role; setRolePick('#peRole', peRole); updatePeRole(); });
$('#peForm').addEventListener('submit', async e => {
  e.preventDefault();
  const u = user(peId); if (!u) return;
  try {
    const pw1 = $('#pePw1').value, pw2 = $('#pePw2').value, pwOn = $('#pePwOn').checked;
    const willBeAdmin = (isAdmin() ? peRole : u.role) === 'admin';
    if ((pw1 || pw2) && pw1 !== pw2) { toast("The two passwords don't match", 'err'); return; }
    if (pwOn && !u.has_password && !pw1) { toast(willBeAdmin ? 'Admins need a password — type one in' : 'Type a password, or turn the switch off', 'err'); return; }
    if (pw1 && pw1.length < 6) { toast('Passwords need at least 6 characters', 'err'); return; }
    const fields = { display_name: $('#peName').value, avatar_url: $('#peAvatar').value, bio: $('#peBio').value, color: peColor };
    if (isAdmin() && $('#peUser').value.trim() && $('#peUser').value.trim().toLowerCase() !== (u.username || '')) fields.username = $('#peUser').value;
    await act('user.update', { id: u.id, fields });
    if (isAdmin() && peRole !== u.role) {
      if (u.id === S.me.id && peRole !== 'admin' && !await confirmBox('Stop being an admin?', "You'll lose admin powers and log in with just your username from now on.", 'Yes, give up admin')) { closeModal('profileEdit'); return; }
      await act('user.setRole', { id: u.id, role: peRole, password: pw1 || undefined });
    } else if (pwOn && pw1) {
      await act('user.setPassword', { id: u.id, password: pw1 });
    }
    if (!pwOn && u.has_password && !willBeAdmin) await act('user.clearPassword', { id: u.id });
    if (isAdmin() && u.id !== S.me.id && $('#peAllowed').checked === !!u.blocked) await act('user.setBlocked', { id: u.id, blocked: !$('#peAllowed').checked });
    closeModal('profileEdit'); toast('Profile saved');
  } catch (err) {}
});
$('#peDelete').addEventListener('click', async () => {
  const u = user(peId); if (!u) return;
  if (!await confirmBox(`Remove ${u.display_name}?`, 'They can’t log in anymore. Their picks and ratings stay. You can undo this from the Log.', 'Remove')) return;
  try { await act('user.delete', { id: u.id }); closeModal('profileEdit'); location.hash = '#crew'; toast('Removed'); } catch (e) {}
});

/* ---------- log + undo/redo ---------- */
function canUndo(l) { return !isViewer() && l.undoable && (isAdmin() || l.user_id === S.me.id); }
const myUndo = () => S.log.find(l => l.user_id === S.me.id && l.undoable && !l.reverted);
const myRedo = () => S.log.filter(l => l.reverted && l.reverted_by === S.me.id && canUndo(l)).sort((a, b) => ts(b.reverted_at) - ts(a.reverted_at))[0];
async function revert(l, mode) {
  try {
    let d = await act(mode === 'redo' ? 'log.redo' : 'log.revert', { id: l.id }, { quiet: false });
    if (d.conflict) {
      if (!await confirmBox('Things changed since then', `Someone changed the same thing after “${l.summary}”. ${mode === 'redo' ? 'Redo' : 'Undo'} anyway? Their newer change will be overwritten.`, mode === 'redo' ? 'Redo anyway' : 'Undo anyway')) return;
      d = await act(mode === 'redo' ? 'log.redo' : 'log.revert', { id: l.id, force: true });
    }
    toast(`${mode === 'redo' ? 'Redone' : 'Undone'}: ${l.summary}`);
  } catch (e) {}
}
function undo() { const l = myUndo(); if (!l) { toast('Nothing of yours to undo'); return; } revert(l, 'undo'); }
function redo() { const l = myRedo(); if (!l) { toast('Nothing to redo'); return; } revert(l, 'redo'); }
$('#undoBtn').addEventListener('click', undo);
$('#redoBtn').addEventListener('click', redo);
function renderLog() {
  const sel = $('#logFilter'), cur = sel.value || 'all';
  sel.innerHTML = `<option value="all">Everyone</option><option value="me">Only me</option>` + S.users.map(u => `<option value="${esc(u.id)}">${esc(u.display_name)}</option>`).join('');
  sel.value = [...sel.options].some(o => o.value === cur) ? cur : 'all';
  const f = sel.value;
  const list = S.log.filter(l => f === 'all' || (f === 'me' ? l.user_id === S.me.id : l.user_id === f));
  let lastDay = '';
  $('#logList').innerHTML = list.length ? list.map(l => {
    const day = new Date(ts(l.at)).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    const head = day !== lastDay ? `<div class="log-day">${esc(day)}</div>` : ''; lastDay = day;
    const btn = canUndo(l) ? (l.reverted ? `<button class="btn sm ghost" data-redo="${l.id}">${ic('redo-2')} Redo</button>` : `<button class="btn sm ghost" data-undo="${l.id}">${ic('undo-2')} Undo</button>`) : '';
    return `${head}<div class="log-row${l.reverted ? ' reverted' : ''}">
      ${avatar(l.user_id)}
      <div class="log-main"><div><b>${esc(uname(l.user_id))}</b> ${esc(l.summary)}</div>
      <div class="muted small">${new Date(ts(l.at)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} · ${ago(l.at)}${l.reverted ? ` · <span class="undone">undone by ${esc(uname(l.reverted_by))}</span>` : ''}</div></div>
      ${btn}</div>`;
  }).join('') : `<div class="empty"><b>No activity yet</b>Changes show up here as people use the site.</div>`;
}
$('#logFilter').addEventListener('change', renderLog);
$('#logList').addEventListener('click', e => {
  const u = e.target.closest('[data-undo]'), r = e.target.closest('[data-redo]');
  const l = S.log.find(x => x.id === +(u?.dataset.undo || r?.dataset.redo));
  if (l) revert(l, u ? 'undo' : 'redo');
});

/* ---------- render ---------- */
function renderHeader() {
  const me = S.me; if (!me) return;
  $('#meBtn').innerHTML = avatar(me.id);
  $('#ddHead').innerHTML = `${avatar(me.id)}<div><b>${esc(me.display_name)}</b><div class="muted small">${ROLE_LABEL[me.role] || 'Member'}${me.username ? ' · @' + esc(me.username) : ''}</div></div>`;
  $('#ddProfile').href = '#profile/' + me.id;
  $('#poolCount').textContent = wheelEntries().length + skipped.size;
  $('#bnCount').textContent = wheelEntries().length + skipped.size || '';
  document.body.classList.toggle('is-admin', isAdmin());
  document.body.classList.toggle('is-viewer', isViewer());
  entriesEl.readOnly = isViewer();
  $('#undoBtn').disabled = !myUndo(); $('#redoBtn').disabled = !myRedo();
  const u = myUndo(), r = myRedo();
  $('#undoBtn').title = u ? `Undo: ${u.summary} (Ctrl+Z)` : 'Nothing to undo';
  $('#redoBtn').title = r ? `Redo: ${r.summary} (Ctrl+Shift+Z)` : 'Nothing to redo';
}
function renderWheelSide() {
  // drop skipped entries that are gone
  const valid = new Set([...pool().map(m => m.id), ...S.collections.map(c => 'c:' + c.id)]);
  skipped.forEach(id => { if (!valid.has(id)) skipped.delete(id); });
  fillUserSelect($('#qaBy'), $('#qaBy').options.length ? $('#qaBy').value : S.me.id, { none: true });
  $('#entryCount').textContent = pool().length;
  const onW = onWheelAll().length, inQ = queuedAll().length, cap = wheelCap();
  $('#queueLine').innerHTML = `${ic('ferris-wheel')} <b>${onW}</b>${cap ? ` of ${cap}` : ''} on the wheel${inQ ? ` · <b>${inQ}</b> waiting in the queue` : ''} <span class="ql-go">${ic('list-ordered')} Queue</span>`;
  if (document.activeElement !== entriesEl && !entriesDirty) entriesEl.value = entriesText();
  const wheelIds = new Set(onWheelAll().map(e => e.id));
  const colsOn = S.collections.filter(c => c.on_wheel && nextOf(c.id) && wheelIds.has('c:' + c.id));
  $('#colChips').innerHTML = colsOn.length ? `<div class="muted small">Also on the wheel:</div>` + colsOn.map(c => `<a href="#collection/${esc(c.id)}" class="chip col-chip${skipped.has('c:' + c.id) ? ' off' : ''}">${ic('library-big')} ${esc(c.name)} · next: ${esc(nextOf(c.id).title)}</a>`).join('') : '';
  const sk = [...pool().filter(m => skipped.has(m.id)).map(m => esc(m.title)), ...S.collections.filter(c => skipped.has('c:' + c.id)).map(c => ic('library-big') + ' ' + esc(c.name))];
  $('#skippedBox').classList.toggle('hidden', !sk.length);
  $('#skippedChips').innerHTML = sk.map(t => `<span class="chip">${t}</span>`).join('');
  const last = watched()[0];
  $('#lastWatched').innerHTML = last
    ? `<div class="last-row">${poster(last.poster_url || (last.collection_id && col(last.collection_id)?.poster_url), last.title, 'poster xs')}<div class="grow"><b>${esc(last.title)}</b><div class="muted small">by ${esc(uname(last.recommended_by))} · ${ago(last.watched_at)}</div></div>
       ${avgOf(last) != null ? `<div class="score sm">${fmt(avgOf(last))}</div>` : `<button class="btn sm gold" data-rate-last="${esc(last.id)}">Rate it</button>`}</div>`
    : 'Nothing yet — spin it!';
  if (!spinning) applySpinMode();
}
$('#lastWatched').addEventListener('click', e => { const b = e.target.closest('[data-rate-last]'); if (b) openWatch(b.dataset.rateLast, 'rate'); });
function renderView() {
  if (!S.me) return;
  if (view === 'wheel') renderWheelSide();
  else if (view === 'list') renderList();
  else if (view === 'history') renderHistory();
  else if (view === 'board') renderBoard();
  else if (view === 'trophies') renderTrophies();
  else if (view === 'crew') renderCrew();
  else if (view === 'profile') renderProfile();
  else if (view === 'log') renderLog();
  else if (view === 'collection') renderCollectionPage();
}
function renderAll() {
  if (!S.me) return;
  if ($('#m-result').classList.contains('open') && currentPick) renderResultMeta();
  renderHeader();
  renderView();
}
document.fonts?.ready.then(() => { if (S.me && view === 'wheel') drawWheel(); });

boot();
})();
