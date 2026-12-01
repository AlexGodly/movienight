/* Movie Night — wheel picker, ratings & leaderboard. All data lives in localStorage. */
(() => {
'use strict';

const KEY = 'movienight.v1';
const COLORS = ['#f2c46d','#ff7a8a','#7cc7ff','#a98bff','#5fd49a','#ff9f5a','#f78fe0','#6ee7e0','#d4e157','#ffb3a7','#9fb4ff','#c7a17a'];
const WHEEL_COLORS = ['#f2c46d','#e0675f','#3f7fd9','#8a5cf6','#2fb67c','#e88a3a','#d65db1','#2bb3ad','#b8c23a','#c9506b','#5a6ee0','#b68654'];

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, '');
const initials = n => (n || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();

/* ---------- State ---------- */
let state = load();
let skipped = new Set();       // skipped this round (not saved)
let currentPick = null;
let spinning = false;
let rotation = 0;
let boardSort = 'avg';
let charts = {};

function blank() {
  return { movies: [], people: [], settings: { sound: true, confetti: true, ignoreSelf: false }, lastBy: '' };
}
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && Array.isArray(d.movies)) return { ...blank(), ...d, settings: { ...blank().settings, ...(d.settings || {}) } };
  } catch (e) {}
  return blank();
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { toast('Could not save — storage is full or blocked'); }
}

const pool = () => state.movies.filter(m => m.status === 'pool');
const wheelItems = () => pool().filter(m => !skipped.has(m.id));
const watched = () => state.movies.filter(m => m.status === 'watched').sort((a, b) => (b.watchedAt || 0) - (a.watchedAt || 0));
const person = id => state.people.find(p => p.id === id);
const personName = id => person(id)?.name || 'Nobody';

function personByName(name, create = true) {
  name = (name || '').trim();
  if (!name) return null;
  let p = state.people.find(x => x.name.toLowerCase() === name.toLowerCase());
  if (!p && create) {
    p = { id: uid(), name, color: COLORS[state.people.length % COLORS.length] };
    state.people.push(p);
  }
  return p;
}

function addMovie({ title, byName, seen = false, notify = true, series = false }) {
  title = (title || '').trim();
  if (!title) return null;
  const p = personByName(byName);
  const m = { id: uid(), title, by: p ? p.id : '', byWatched: !!seen, notify: !!notify, series: !!series, status: 'pool', addedAt: Date.now(), watchedAt: null, ratings: {} };
  state.movies.push(m);
  return m;
}

function avgOf(m, excludeId = null) {
  const vals = Object.entries(m.ratings || {}).filter(([k, v]) => v > 0 && k !== excludeId).map(([, v]) => v);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

function nextTitle(t) {
  const romans = ['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'];
  let m = t.match(/^(.*\s)(I{1,3}|IV|V|VI{0,3}|IX|X|XI{0,2})\s*$/);
  if (m) { const i = romans.indexOf(m[2]); if (i >= 0 && i < romans.length - 1) return m[1] + romans[i + 1]; }
  m = t.match(/^(.*?)(\d+)\s*$/);
  if (m && +m[2] < 100) return m[1] + (+m[2] + 1);
  return /\d/.test(t) ? `${t} Part 2` : `${t} 2`;
}

/* ---------- UI helpers ---------- */
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2200);
}
function openModal(id) { $('#m-' + id).classList.add('open'); }
function closeModal(id) { $('#m-' + id).classList.remove('open'); }
function closeAll() { $$('.modal.open').forEach(m => m.classList.remove('open')); }
function confirmBox(title, text, okLabel = 'Yes') {
  return new Promise(res => {
    $('#cTitle').textContent = title;
    $('#cText').textContent = text;
    $('#cOk').textContent = okLabel;
    openModal('confirm');
    const ok = () => { cleanup(); closeModal('confirm'); res(true); };
    const cancel = () => { cleanup(); res(false); };
    const modal = $('#m-confirm');
    const onClose = e => { if (e.target.matches('[data-close]') || e.target === modal) cancel(); };
    function cleanup() { $('#cOk').removeEventListener('click', ok); modal.removeEventListener('click', onClose); }
    $('#cOk').addEventListener('click', ok);
    modal.addEventListener('click', onClose);
  });
}
function avatar(id, cls = '') {
  const p = person(id);
  const color = p ? p.color : '#55535c';
  return `<span class="avatar ${cls}" style="background:${color}" title="${esc(p ? p.name : 'Nobody')}">${esc(p ? initials(p.name) : '?')}</span>`;
}
function badges(m, { compact = false } = {}) {
  const name = esc(personName(m.by));
  const out = [];
  if (m.by) {
    out.push(m.byWatched
      ? `<span class="badge yes" data-toggle="byWatched">✓ ${compact ? 'Seen it' : name + ' has seen it'}</span>`
      : `<span class="badge no" data-toggle="byWatched">👀 ${compact ? 'Not seen' : name + " hasn't seen it"}</span>`);
    out.push(m.notify
      ? `<span class="badge bell" data-toggle="notify">🔔 ${compact ? 'Invite' : 'Tell ' + name + ' about the watch party'}</span>`
      : `<span class="badge" data-toggle="notify">🔕 ${compact ? "Don't invite" : name + " doesn't need an invite"}</span>`);
  }
  if (m.series) out.push(`<span class="badge series" data-toggle="series">🎞 Series</span>`);
  return out.join('');
}

/* ---------- Tabs ---------- */
function showView(v) {
  $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  $$('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + v));
  if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
  if (v === 'board') renderBoard();
  if (v === 'wheel') drawWheel();
  window.scrollTo({ top: 0 });
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showView(b.dataset.view); });

/* ---------- Wheel ---------- */
const canvas = $('#wheel');
const ctx = canvas.getContext('2d');

function drawWheel() {
  const items = wheelItems();
  const W = canvas.width, R = W / 2, cx = R, cy = R;
  ctx.clearRect(0, 0, W, W);
  $('#wheelEmpty').classList.toggle('hidden', items.length > 0);
  $('#spinBtn').disabled = items.length === 0 || spinning;

  // outer rim
  ctx.beginPath(); ctx.arc(cx, cy, R - 4, 0, Math.PI * 2);
  const rim = ctx.createLinearGradient(0, 0, W, W);
  rim.addColorStop(0, '#3a3020'); rim.addColorStop(.5, '#1b1712'); rim.addColorStop(1, '#3a3020');
  ctx.fillStyle = rim; ctx.fill();

  const r = R - 30;
  if (!items.length) {
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = '#16161d'; ctx.fill();
    return;
  }
  const seg = (Math.PI * 2) / items.length;
  const n = items.length;
  items.forEach((m, i) => {
    const a0 = rotation + i * seg, a1 = a0 + seg;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, r, a0, a1); ctx.closePath();
    // avoid same colour next to each other when wrapping
    let ci = i % WHEEL_COLORS.length;
    if (i === n - 1 && n > 1 && ci === 0) ci = 1 + (i % (WHEEL_COLORS.length - 1));
    const col = WHEEL_COLORS[ci];
    const g = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r);
    g.addColorStop(0, shade(col, -35)); g.addColorStop(1, col);
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 2; ctx.stroke();

    // label
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(a0 + seg / 2);
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    const maxW = r * 0.68;
    let size = Math.max(14, Math.min(34, (seg * r * 0.55)));
    if (n > 40) size = Math.max(11, size);
    ctx.font = `600 ${size}px Outfit, sans-serif`;
    let label = m.title;
    while (ctx.measureText(label).width > maxW && label.length > 3) label = label.slice(0, -2);
    if (label !== m.title) label = label.trim() + '…';
    ctx.fillStyle = luminance(col) > 0.55 ? '#1a1205' : '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.25)'; ctx.shadowBlur = 4;
    ctx.fillText(label, r - 26, 0);
    ctx.restore();
  });

  // rim pegs
  for (let i = 0; i < Math.min(n, 60); i++) {
    const a = rotation + i * (Math.PI * 2 / Math.min(n, 60));
    ctx.beginPath(); ctx.arc(cx + Math.cos(a) * (R - 17), cy + Math.sin(a) * (R - 17), 5, 0, Math.PI * 2);
    ctx.fillStyle = '#f2c46d'; ctx.fill();
  }
  // inner shine
  const shine = ctx.createRadialGradient(cx, cy - r * 0.4, 0, cx, cy, r);
  shine.addColorStop(0, 'rgba(255,255,255,0.10)'); shine.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = shine; ctx.fill();
}
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const c = v => Math.max(0, Math.min(255, v + amt));
  return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
}
function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

let audioCtx;
function tickSound() {
  if (!state.settings.sound) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'triangle'; o.frequency.value = 1500 + Math.random() * 300;
    g.gain.setValueAtTime(0.06, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.05);
    o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.05);
  } catch (e) {}
}

function spin() {
  const items = wheelItems();
  if (spinning || !items.length) return;
  spinning = true;
  $('#spinBtn').disabled = true;
  const n = items.length, seg = Math.PI * 2 / n;
  const idx = Math.floor(Math.random() * n);
  const jitter = (Math.random() - 0.5) * seg * 0.7;
  const target = -Math.PI / 2 - (idx + 0.5) * seg - jitter;
  const TAU = Math.PI * 2;
  let delta = ((target - rotation) % TAU + TAU) % TAU;
  const start = rotation, end = rotation + delta + TAU * (5 + Math.floor(Math.random() * 3));
  const dur = 5200 + Math.random() * 1200;
  const t0 = performance.now();
  let lastSeg = Math.floor(((-Math.PI / 2 - start) % TAU + TAU) % TAU / seg);
  const ease = t => 1 - Math.pow(1 - t, 4);
  const pointer = $('.pointer');

  function frame(now) {
    const t = Math.min(1, (now - t0) / dur);
    rotation = start + (end - start) * ease(t);
    const s = Math.floor(((-Math.PI / 2 - rotation) % TAU + TAU) % TAU / seg);
    if (s !== lastSeg) {
      lastSeg = s; tickSound();
      pointer.classList.remove('tick'); void pointer.offsetWidth; pointer.classList.add('tick');
    }
    drawWheel();
    if (t < 1) requestAnimationFrame(frame);
    else {
      rotation = ((rotation % TAU) + TAU) % TAU;
      spinning = false;
      drawWheel();
      showResult(items[idx]);
    }
  }
  requestAnimationFrame(frame);
}
$('#spinBtn').addEventListener('click', spin);
canvas.addEventListener('click', spin);

function showResult(m) {
  currentPick = m;
  $('#rTitle').textContent = m.title;
  const name = esc(personName(m.by));
  $('#rMeta').innerHTML = m.by
    ? `<div class="by">${avatar(m.by)} <span>Recommended by <b>${name}</b></span></div><div class="badges">${badges(m)}</div>`
    : `<div class="by muted">No one claimed this one</div>${m.series ? `<div class="badges">${badges(m)}</div>` : ''}`;
  $('#rReroll').disabled = wheelItems().length < 2;
  openModal('result');
  if (state.settings.confetti && window.confetti) {
    confetti({ particleCount: 120, spread: 80, origin: { y: 0.35 }, colors: ['#f2c46d', '#ffffff', '#ff7a8a', '#7cc7ff'] });
  }
}
$('#rReroll').addEventListener('click', () => {
  if (!currentPick) return;
  skipped.add(currentPick.id);
  closeModal('result');
  renderAll();
  setTimeout(spin, 250);
});
$('#rWatch').addEventListener('click', () => {
  if (!currentPick) return;
  closeModal('result');
  openWatch(currentPick.id, 'watch');
});
$('#clearSkipped').addEventListener('click', () => { skipped.clear(); renderAll(); });

/* ---------- Watch / Rate ---------- */
let watchCtx = null;
function openWatch(id, mode) {
  const m = state.movies.find(x => x.id === id);
  if (!m) return;
  watchCtx = { id, mode };
  $('#wTitle').textContent = m.title;
  $('#wSub').innerHTML = mode === 'watch'
    ? `Enjoy the movie! Recommended by <b>${esc(personName(m.by))}</b>.`
    : `Recommended by <b>${esc(personName(m.by))}</b>. Slide to 0 to remove someone's rating.`;
  $('#wSeriesBox').classList.toggle('hidden', mode !== 'watch');
  $('#wSeries').checked = !!m.series;
  $('#wNext').value = nextTitle(m.title);
  $('#wNextWrap').classList.toggle('hidden', !m.series);
  $('#wSave').textContent = mode === 'watch' ? 'Mark as watched' : 'Save ratings';

  const box = $('#wRatings');
  if (!state.people.length) {
    box.innerHTML = `<p class="muted small">Add your friends in the Crew tab to rate movies.</p>`;
  } else {
    box.innerHTML = state.people.map(p => {
      const v = m.ratings?.[p.id] || 0;
      return `<div class="rate-row">
        <div class="who">${avatar(p.id)} <span>${esc(p.name)}</span></div>
        <input type="range" min="0" max="10" step="0.5" value="${v}" data-pid="${p.id}" class="${v ? '' : 'unset'}">
        <output class="${v ? '' : 'off'}">${v ? fmt(v) : '—'}</output>
      </div>`;
    }).join('');
  }
  openModal('watch');
}
$('#wRatings').addEventListener('input', e => {
  if (e.target.type !== 'range') return;
  const v = +e.target.value, out = e.target.nextElementSibling;
  out.textContent = v ? fmt(v) : '—';
  out.classList.toggle('off', !v);
  e.target.classList.toggle('unset', !v);
});
$('#wSeries').addEventListener('change', e => $('#wNextWrap').classList.toggle('hidden', !e.target.checked));
$('#wSave').addEventListener('click', () => {
  if (!watchCtx) return;
  const m = state.movies.find(x => x.id === watchCtx.id);
  if (!m) return;
  const ratings = {};
  $$('#wRatings input[type=range]').forEach(r => { if (+r.value > 0) ratings[r.dataset.pid] = +r.value; });
  m.ratings = ratings;
  if (watchCtx.mode === 'watch') {
    m.status = 'watched';
    m.watchedAt = Date.now();
    skipped.delete(m.id);
    if ($('#wSeries').checked) {
      m.series = true;
      const t = $('#wNext').value.trim();
      if (t) {
        const nm = addMovie({ title: t, byName: personName(m.by) === 'Nobody' ? '' : personName(m.by), seen: m.byWatched, notify: m.notify, series: true });
        if (nm) toast(`“${t}” is on the wheel now`);
      }
    } else toast('Marked as watched 🍿');
  } else toast('Ratings saved');
  save(); closeModal('watch'); renderAll();
});

/* ---------- Add / edit ---------- */
let editId = null;
function openAdd(id = null) {
  editId = id;
  const m = id ? state.movies.find(x => x.id === id) : null;
  $('#aHead').textContent = m ? 'Edit movie' : 'Add a movie';
  $('#aSubmit').textContent = m ? 'Save' : 'Add';
  $('#aTitle').value = m ? m.title : '';
  $('#aBy').value = m ? (m.by ? personName(m.by) : '') : state.lastBy || '';
  $('#aSeen').checked = m ? m.byWatched : false;
  $('#aNotify').checked = m ? m.notify : true;
  $('#aSeries').checked = m ? m.series : false;
  openModal('add');
  setTimeout(() => $('#aTitle').focus(), 50);
}
$('#addForm').addEventListener('submit', e => {
  e.preventDefault();
  const title = $('#aTitle').value.trim();
  if (!title) return;
  const byName = $('#aBy').value.trim();
  if (editId) {
    const m = state.movies.find(x => x.id === editId);
    const p = personByName(byName);
    Object.assign(m, { title, by: p ? p.id : '', byWatched: $('#aSeen').checked, notify: $('#aNotify').checked, series: $('#aSeries').checked });
    toast('Saved');
  } else {
    addMovie({ title, byName, seen: $('#aSeen').checked, notify: $('#aNotify').checked, series: $('#aSeries').checked });
    state.lastBy = byName;
    toast(`Added “${title}”`);
  }
  save(); closeModal('add'); renderAll();
});

$('#quickAdd').addEventListener('submit', e => {
  e.preventDefault();
  const title = $('#qaTitle').value.trim();
  if (!title) return;
  const byName = $('#qaBy').value.trim();
  addMovie({ title, byName });
  state.lastBy = byName;
  save();
  $('#qaTitle').value = '';
  $('#qaTitle').focus();
  toast(`Added “${title}”`);
  renderAll();
});

/* ---------- Import ---------- */
function parseImport() {
  const useDash = $('#iDash').checked;
  const fallback = $('#iBy').value.trim();
  return $('#iText').value.split(/\r?\n/)
    .map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)
    .map(line => {
      let title = line, by = fallback;
      if (useDash) {
        const m = line.match(/^(.+?)\s+[-–—|]\s+([^-–—|]+)$/);
        if (m) { title = m[1].trim(); by = m[2].trim(); }
      }
      return { title, by };
    });
}
function updatePreview() {
  const rows = parseImport();
  const names = [...new Set(rows.map(r => r.by).filter(Boolean))];
  $('#iPreview').textContent = rows.length
    ? `${rows.length} movie${rows.length > 1 ? 's' : ''}${names.length ? ' · from ' + names.slice(0, 4).join(', ') + (names.length > 4 ? '…' : '') : ''}`
    : '';
}
['#iText', '#iBy', '#iDash'].forEach(s => $(s).addEventListener('input', updatePreview));
$('#iDash').addEventListener('change', updatePreview);
$('#iFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  const txt = await f.text();
  $('#iText').value = ($('#iText').value.trim() ? $('#iText').value.trim() + '\n' : '') + txt;
  e.target.value = '';
  updatePreview();
});
$('#iSubmit').addEventListener('click', () => {
  const rows = parseImport();
  if (!rows.length) { toast('Paste at least one movie'); return; }
  const existing = new Set(pool().map(m => m.title.toLowerCase()));
  let added = 0, dup = 0;
  rows.forEach(r => {
    if (existing.has(r.title.toLowerCase())) { dup++; return; }
    existing.add(r.title.toLowerCase());
    addMovie({ title: r.title, byName: r.by, seen: $('#iSeen').checked, notify: $('#iNotify').checked });
    added++;
  });
  if ($('#iBy').value.trim()) state.lastBy = $('#iBy').value.trim();
  save(); closeModal('import'); renderAll();
  $('#iText').value = ''; updatePreview();
  toast(`Added ${added} movie${added === 1 ? '' : 's'}${dup ? ` · skipped ${dup} already on the list` : ''}`);
});

/* ---------- Lists ---------- */
function renderList() {
  const q = $('#listSearch').value.trim().toLowerCase();
  const items = pool().filter(m => !q || m.title.toLowerCase().includes(q) || personName(m.by).toLowerCase().includes(q))
    .sort((a, b) => b.addedAt - a.addedAt);
  const el = $('#movieList');
  if (!pool().length) {
    el.innerHTML = `<div class="empty"><b>No movies yet</b>Add one, or paste a whole list at once.<div class="row-actions" style="justify-content:center;margin-top:16px"><button class="btn gold" data-open="import">📋 Paste a list</button></div></div>`;
    return;
  }
  if (!items.length) { el.innerHTML = `<div class="empty"><b>No matches</b>Try another search.</div>`; return; }
  el.innerHTML = items.map(m => `
    <div class="movie" data-id="${m.id}">
      ${avatar(m.by)}
      <div>
        <div class="movie-title">${esc(m.title)}${skipped.has(m.id) ? ' <span class="badge">skipped this round</span>' : ''}</div>
        <div class="movie-sub"><span>by ${esc(personName(m.by))}</span>${badges(m, { compact: true })}</div>
      </div>
      <div class="movie-actions">
        <button class="btn sm" data-act="watch">🍿 Watch</button>
        <button class="btn sm ghost" data-act="edit">Edit</button>
        <button class="btn sm ghost" data-act="delete">Remove</button>
      </div>
    </div>`).join('');
}
$('#listSearch').addEventListener('input', renderList);

function renderHistory() {
  const items = watched();
  const el = $('#historyList');
  if (!items.length) { el.innerHTML = `<div class="empty"><b>Nothing watched yet</b>Spin the wheel and hit “Watch it”.</div>`; return; }
  el.innerHTML = items.map(m => {
    const a = avgOf(m);
    const n = Object.values(m.ratings || {}).filter(v => v > 0).length;
    const chips = Object.entries(m.ratings || {}).filter(([, v]) => v > 0)
      .map(([pid, v]) => `<span class="rchip">${esc(personName(pid))} <b>${fmt(v)}</b></span>`).join('');
    const date = m.watchedAt ? new Date(m.watchedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    return `
    <div class="movie" data-id="${m.id}">
      <div class="score ${a == null ? 'none' : ''}">${a == null ? '—' : fmt(a)}<small>${n ? n + ' rating' + (n > 1 ? 's' : '') : 'not rated'}</small></div>
      <div>
        <div class="movie-title">${esc(m.title)}</div>
        <div class="movie-sub">${avatar(m.by)}<span>by ${esc(personName(m.by))} · ${date}</span></div>
        ${chips ? `<div class="rating-chips" style="margin-top:8px">${chips}</div>` : ''}
      </div>
      <div class="movie-actions">
        <button class="btn sm gold" data-act="rate">${n ? 'Edit ratings' : 'Rate'}</button>
        <button class="btn sm ghost" data-act="unwatch">Back on wheel</button>
        <button class="btn sm ghost" data-act="delete">Delete</button>
      </div>
    </div>`;
  }).join('');
}

document.addEventListener('click', async e => {
  const open = e.target.closest('[data-open]');
  if (open) {
    const what = open.dataset.open;
    closeAll();
    if (what === 'add') openAdd();
    else { if (what === 'import') { $('#iBy').value = state.lastBy || ''; updatePreview(); } openModal(what); if (what === 'import') setTimeout(() => $('#iText').focus(), 50); }
    return;
  }
  if (e.target.matches('[data-close]') || e.target.classList.contains('modal')) {
    const modal = e.target.closest('.modal');
    if (modal && modal.id !== 'm-confirm') modal.classList.remove('open');
    return;
  }
  const tog = e.target.closest('.movie [data-toggle]');
  if (tog) {
    const m = state.movies.find(x => x.id === tog.closest('.movie').dataset.id);
    const k = tog.dataset.toggle;
    m[k] = !m[k]; save(); renderAll(); return;
  }
  const act = e.target.closest('.movie [data-act]');
  if (!act) return;
  const id = act.closest('.movie').dataset.id;
  const m = state.movies.find(x => x.id === id);
  if (!m) return;
  switch (act.dataset.act) {
    case 'watch': openWatch(id, 'watch'); break;
    case 'rate': openWatch(id, 'rate'); break;
    case 'edit': openAdd(id); break;
    case 'unwatch':
      m.status = 'pool'; m.watchedAt = null; save(); renderAll(); toast(`“${m.title}” is back on the wheel`); break;
    case 'delete':
      if (await confirmBox('Remove this movie?', `“${m.title}” will be deleted${m.status === 'watched' ? ' along with its ratings' : ''}.`, 'Remove')) {
        state.movies = state.movies.filter(x => x.id !== id); skipped.delete(id); save(); renderAll(); toast('Removed');
      }
      break;
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') $$('.modal.open').forEach(m => { if (m.id !== 'm-confirm') m.classList.remove('open'); });
  if (e.code === 'Space' && $('#view-wheel').classList.contains('active') && !$('.modal.open') && !/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement.tagName)) {
    e.preventDefault(); spin();
  }
});

/* ---------- Leaderboard ---------- */
function computeBoard() {
  const ignoreSelf = state.settings.ignoreSelf;
  return state.people.map(p => {
    const movies = watched().filter(m => m.by === p.id);
    const vals = [];
    movies.forEach(m => Object.entries(m.ratings || {}).forEach(([k, v]) => { if (v > 0 && !(ignoreSelf && k === p.id)) vals.push(v); }));
    const total = vals.reduce((a, b) => a + b, 0);
    const best = movies.map(m => ({ m, a: avgOf(m, ignoreSelf ? p.id : null) })).filter(x => x.a != null).sort((a, b) => b.a - a.a)[0];
    return { p, count: movies.length, ratings: vals.length, total, avg: vals.length ? total / vals.length : null, best };
  }).filter(r => r.count > 0);
}
function sortBoard(rows) {
  const key = { avg: r => r.avg ?? -1, total: r => r.total, count: r => r.count }[boardSort];
  return rows.sort((a, b) => key(b) - key(a) || (b.avg ?? -1) - (a.avg ?? -1) || b.ratings - a.ratings);
}
function metric(r) {
  if (boardSort === 'avg') return r.avg == null ? '—' : fmt(r.avg);
  if (boardSort === 'total') return fmt(r.total);
  return r.count;
}
const metricLabel = () => ({ avg: 'avg rating', total: 'total points', count: 'movies watched' }[boardSort]);

function renderBoard() {
  const rows = sortBoard(computeBoard());
  const medals = ['🥇', '🥈', '🥉'];
  $('#podium').style.gridTemplateColumns = `repeat(${Math.max(1, Math.min(3, rows.length))}, minmax(0, ${rows.length >= 3 ? '1fr' : '280px'}))`;
  $('#podium').style.justifyContent = 'center';
  $('#podium').innerHTML = rows.length
    ? rows.slice(0, 3).map((r, i) => `
      <div class="pod p${i + 1}">
        <div class="medal">${medals[i]}</div>
        ${avatar(r.p.id, 'lg')}
        <div class="pname">${esc(r.p.name)}</div>
        <div class="pval">${metric(r)}</div>
        <div class="psub">${metricLabel()}</div>
      </div>`).join('')
    : `<div class="empty" style="grid-column:1/-1"><b>No scores yet</b>Watch and rate a few movies to start the leaderboard.</div>`;

  const col = { avg: 2, total: 3, count: 4 }[boardSort];
  $('#boardTable').innerHTML = rows.length ? `
    <thead><tr><th></th><th>Recommender</th><th class="num">Avg</th><th class="num">Points</th><th class="num">Movies</th><th class="num">Ratings</th></tr></thead>
    <tbody>${rows.map((r, i) => `
      <tr class="sorted">
        <td class="rank">${i + 1}</td>
        <td><div class="who">${avatar(r.p.id)} <div>${esc(r.p.name)}${r.best ? `<div class="muted small">Best: ${esc(r.best.m.title)} (${fmt(r.best.a)})</div>` : ''}</div></div></td>
        <td class="num ${col === 2 ? 'sortcol' : ''}">${r.avg == null ? '—' : fmt(r.avg)}</td>
        <td class="num ${col === 3 ? 'sortcol' : ''}">${fmt(r.total)}</td>
        <td class="num ${col === 4 ? 'sortcol' : ''}">${r.count}</td>
        <td class="num">${r.ratings}</td>
      </tr>`).join('')}</tbody>` : '<tbody><tr><td class="muted">Nobody on the board yet.</td></tr></tbody>';

  $('#chartTitle').textContent = { avg: 'Average rating by recommender', total: 'Total points by recommender', count: 'Movies watched by recommender' }[boardSort];
  renderCharts(rows);
}
$('#boardSort').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  boardSort = b.dataset.sort;
  $$('#boardSort button').forEach(x => x.classList.toggle('active', x === b));
  renderBoard();
});

function renderCharts(rows) {
  if (!window.Chart) return;
  Chart.defaults.color = '#9a96a3';
  Chart.defaults.font.family = 'Outfit, sans-serif';
  Chart.defaults.borderColor = 'rgba(255,255,255,0.06)';
  const tooltip = { backgroundColor: '#1d1d25', borderColor: 'rgba(255,255,255,0.12)', borderWidth: 1, padding: 10, titleColor: '#f4f1ea', bodyColor: '#f4f1ea', displayColors: false };

  const vals = rows.map(r => boardSort === 'avg' ? +(r.avg ?? 0).toFixed(2) : boardSort === 'total' ? +r.total.toFixed(1) : r.count);
  charts.bar?.destroy();
  charts.bar = new Chart($('#boardChart'), {
    type: 'bar',
    data: { labels: rows.map(r => r.p.name), datasets: [{ data: vals, backgroundColor: rows.map(r => r.p.color), borderRadius: 8, maxBarThickness: 46 }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { ...tooltip, callbacks: { label: c => `${fmt(c.raw)} ${metricLabel()}` } } },
      scales: { y: { beginAtZero: true, max: boardSort === 'avg' ? 10 : undefined, grid: { color: 'rgba(255,255,255,0.05)' } }, x: { grid: { display: false } } }
    }
  });

  const hist = watched().slice().reverse().filter(m => avgOf(m) != null);
  charts.line?.destroy();
  charts.line = new Chart($('#timelineChart'), {
    type: 'bar',
    data: {
      labels: hist.map(m => m.title.length > 18 ? m.title.slice(0, 17) + '…' : m.title),
      datasets: [{ data: hist.map(m => +avgOf(m).toFixed(2)), backgroundColor: hist.map(m => person(m.by)?.color || '#55535c'), borderRadius: 6, maxBarThickness: 34 }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { ...tooltip, callbacks: { title: c => hist[c[0].dataIndex].title, label: c => `${fmt(c.raw)} / 10 · by ${personName(hist[c.dataIndex].by)}` } } },
      scales: { y: { beginAtZero: true, max: 10, grid: { color: 'rgba(255,255,255,0.05)' } }, x: { grid: { display: false }, ticks: { maxRotation: 50, minRotation: 0, autoSkip: true } } }
    }
  });
}

/* ---------- Crew ---------- */
function renderCrew() {
  const el = $('#crewList');
  if (!state.people.length) { el.innerHTML = `<p class="muted small">No one yet. Add your friends — anyone who recommends or rates movies.</p>`; return; }
  el.innerHTML = state.people.map(p => {
    const recs = state.movies.filter(m => m.by === p.id).length;
    return `<div class="crew-row" data-pid="${p.id}">
      ${avatar(p.id)}
      <div class="name"><input value="${esc(p.name)}" data-rename></div>
      <span class="muted small">${recs} pick${recs === 1 ? '' : 's'}</span>
      <button class="btn sm ghost" data-del-person>Remove</button>
    </div>`;
  }).join('');
}
$('#addPerson').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('#personName').value.trim();
  if (!name) return;
  if (personByName(name, false)) { toast(`${name} is already in the crew`); return; }
  personByName(name);
  save(); $('#personName').value = ''; renderAll(); toast(`${name} joined the crew`);
});
$('#crewList').addEventListener('change', e => {
  if (!e.target.matches('[data-rename]')) return;
  const p = person(e.target.closest('[data-pid]').dataset.pid);
  const v = e.target.value.trim();
  if (v) { p.name = v; save(); renderAll(); } else e.target.value = p.name;
});
$('#crewList').addEventListener('click', async e => {
  if (!e.target.matches('[data-del-person]')) return;
  const p = person(e.target.closest('[data-pid]').dataset.pid);
  if (!await confirmBox(`Remove ${p.name}?`, `Their picks stay on the list (as “Nobody”) and their ratings are removed.`, 'Remove')) return;
  state.people = state.people.filter(x => x.id !== p.id);
  state.movies.forEach(m => { if (m.by === p.id) m.by = ''; if (m.ratings) delete m.ratings[p.id]; });
  save(); renderAll();
});

// settings
const settingMap = { setSound: 'sound', setConfetti: 'confetti', setSelf: 'ignoreSelf' };
Object.entries(settingMap).forEach(([id, key]) => {
  $('#' + id).addEventListener('change', e => { state.settings[key] = e.target.checked; save(); renderAll(); });
});

// backup
$('#exportBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({ app: 'movie-night', version: 1, exportedAt: new Date().toISOString(), ...state }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `movie-night-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('Backup downloaded');
});
$('#importFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!Array.isArray(d.movies) || !Array.isArray(d.people)) throw new Error();
    if (!await confirmBox('Load this backup?', `It has ${d.movies.length} movies and ${d.people.length} people. It will replace what's in this browser.`, 'Load backup')) return;
    state = { ...blank(), movies: d.movies, people: d.people, settings: { ...blank().settings, ...(d.settings || {}) }, lastBy: d.lastBy || '' };
    skipped.clear(); save(); renderAll(); toast('Backup loaded');
  } catch (err) { toast("That file isn't a Movie Night backup"); }
});
$('#resetAll').addEventListener('click', async () => {
  if (!await confirmBox('Delete everything?', 'All movies, ratings and people in this browser will be erased. Download a backup first if you want to keep them.', 'Delete everything')) return;
  state = blank(); skipped.clear(); save(); renderAll(); toast('Everything deleted');
});

/* ---------- Render ---------- */
function renderAll() {
  // drop skipped ids that are no longer in the pool
  skipped.forEach(id => { if (!pool().some(m => m.id === id)) skipped.delete(id); });

  $('#peopleList').innerHTML = state.people.map(p => `<option value="${esc(p.name)}">`).join('');
  $('#poolCount').textContent = pool().length;
  $('#sPool').textContent = pool().length;
  $('#sWatched').textContent = watched().length;
  $('#sPeople').textContent = state.people.length;
  if (!$('#qaBy').value) $('#qaBy').value = state.lastBy || '';

  const sk = pool().filter(m => skipped.has(m.id));
  $('#skippedBox').classList.toggle('hidden', !sk.length);
  $('#skippedChips').innerHTML = sk.map(m => `<span class="chip">${esc(m.title)}</span>`).join('');

  const last = watched()[0];
  $('#lastWatched').innerHTML = last
    ? `<div class="last-row"><div><b>${esc(last.title)}</b><div class="muted small">by ${esc(personName(last.by))}</div></div>
       ${avgOf(last) != null ? `<div class="score" style="font-size:26px;min-width:0">${fmt(avgOf(last))}</div>` : `<button class="btn sm gold" data-rate-last="${last.id}">Rate it</button>`}</div>`
    : 'Nothing yet — spin it!';

  Object.entries(settingMap).forEach(([id, key]) => { $('#' + id).checked = !!state.settings[key]; });

  drawWheel(); renderList(); renderHistory(); renderCrew();
  if ($('#view-board').classList.contains('active')) renderBoard();
}
$('#lastWatched').addEventListener('click', e => { const b = e.target.closest('[data-rate-last]'); if (b) openWatch(b.dataset.rateLast, 'rate'); });

window.addEventListener('storage', e => { if (e.key === KEY) { state = load(); renderAll(); } });
document.fonts?.ready.then(drawWheel);

renderAll();
window.addEventListener('hashchange', () => { const v = location.hash.slice(1); if (['wheel', 'list', 'history', 'board', 'crew'].includes(v)) showView(v); });
const startView = location.hash.slice(1);
if (['wheel', 'list', 'history', 'board', 'crew'].includes(startView)) showView(startView);
})();
