'use strict';
/* OmarDM v2 renderer — stable rows (no flicker), bulk selection,
   priority/schedule/checksum controls, sort, details panel,
   settings (general/downloads/scheduler/about+updates), logs. */
const $ = s => document.querySelector(s);
let state = { downloads: [], settings: {}, stats: {} };
let filter = 'All', sortMode = 'newest', speedHist = [];
const selected = new Set();
const expanded = new Set();
const STATUS_FILTERS = ['All', 'Downloading', 'Queued', 'Scheduled', 'Paused', 'Completed', 'Failed'];
const CATS = ['Video', 'Audio', 'Documents', 'Compressed', 'Programs', 'Images', 'Other'];
const ACTIVE = ['downloading', 'probing', 'verifying', 'reencoding'];

function bytes(b) { if (b == null || !isFinite(b)) return '—'; if (b < 1024) return Math.round(b) + ' B'; const u = ['KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB']; let v = b / 1024, i = 0; while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; } return v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2) + ' ' + u[i]; }
function speed(bps) { if (bps == null || !isFinite(bps) || bps < 0) return '—'; const u = ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps', 'Pbps', 'Ebps', 'Zbps', 'Ybps']; let v = bps * 8, i = 0; while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; } return (i === 0 ? String(Math.round(v)) : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)) + ' ' + u[i]; }
function eta(s) { if (s == null || !isFinite(s)) return '—'; s = Math.round(s); if (s < 60) return s + 's'; if (s < 3600) return Math.floor(s / 60) + 'm ' + (s % 60) + 's'; return Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm'; }
function fmtTime(ts) { return ts ? new Date(ts).toLocaleString() : '—'; }
function extBadge(i) {
  if (i.source === 'youtube') return 'YT';
  if (i.source === 'media') return '▶';
  const m = /\.([a-z0-9]{2,5})$/i.exec(i.filename || '');
  return m ? m[1].toUpperCase().slice(0, 4) : 'FILE';
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2800); }
function setText(el, txt) { if (el && el._txt !== txt) { el._txt = txt; el.textContent = txt; } }
function countFor(c) {
  const d = state.downloads;
  if (c === 'All') return d.length;
  if (c === 'Downloading') return d.filter(i => ACTIVE.includes(i.status)).length;
  if (c === 'Queued') return d.filter(i => i.status === 'queued').length;
  if (c === 'Scheduled') return d.filter(i => i.status === 'scheduled').length;
  if (c === 'Paused') return d.filter(i => i.status === 'paused').length;
  if (c === 'Completed') return d.filter(i => i.status === 'completed').length;
  if (c === 'Failed') return d.filter(i => i.status === 'error').length;
  return d.filter(i => i.category === c).length;
}

/* ---- sidebar ---- */
const catEls = new Map();
function buildCats() {
  const box = $('#cats');
  const addHead = t => { const h = document.createElement('div'); h.className = 'cat-head'; h.textContent = t; box.appendChild(h); };
  const addCat = c => {
    const el = document.createElement('div');
    el.className = 'cat'; el.dataset.cat = c;
    const left = document.createElement('span'); left.textContent = c;
    const n = document.createElement('span'); n.className = 'n';
    el.append(left, n);
    el.onclick = () => { filter = c; render(); };
    box.appendChild(el);
    catEls.set(c, { el, n });
  };
  addHead('Downloads');
  STATUS_FILTERS.forEach(addCat);
  addHead('Categories');
  CATS.forEach(addCat);
}
function renderCats() {
  for (const [c, { el, n }] of catEls) {
    setText(n, String(countFor(c)));
    el.classList.toggle('active', filter === c);
  }
}
function visible() {
  const q = $('#search').value.trim().toLowerCase();
  const list = state.downloads.filter(i => {
    if (filter === 'Downloading' && !ACTIVE.includes(i.status)) return false;
    if (filter === 'Queued' && i.status !== 'queued') return false;
    if (filter === 'Scheduled' && i.status !== 'scheduled') return false;
    if (filter === 'Paused' && i.status !== 'paused') return false;
    if (filter === 'Completed' && i.status !== 'completed') return false;
    if (filter === 'Failed' && i.status !== 'error') return false;
    if (!STATUS_FILTERS.includes(filter) && i.category !== filter) return false;
    return !q || ((i.filename || '') + ' ' + i.url).toLowerCase().includes(q);
  });
  const rank = p => ({ high: 0, normal: 1, low: 2 }[p] ?? 1);
  const by = {
    newest: (a, b) => (b.addedAt || 0) - (a.addedAt || 0),
    oldest: (a, b) => (a.addedAt || 0) - (b.addedAt || 0),
    name: (a, b) => (a.filename || '').localeCompare(b.filename || ''),
    size: (a, b) => (b.total || 0) - (a.total || 0),
    priority: (a, b) => rank(a.priority) - rank(b.priority) || (b.addedAt || 0) - (a.addedAt || 0),
    status: (a, b) => a.status.localeCompare(b.status) || (b.addedAt || 0) - (a.addedAt || 0),
  };
  return list.sort(by[sortMode] || by.newest);
}

/* ---- stable rows ---- */
const rows = new Map();
function createRow(i) {
  const el = document.createElement('div');
  el.className = 'item new'; el.dataset.id = i.id;
  el.innerHTML =
    '<div class="top"><input type="checkbox" class="sel" aria-label="Select download">' +
    '<div class="ficon"></div>' +
    '<div style="flex:1;min-width:0"><div class="name"></div><div class="meta"></div></div>' +
    '<span class="badge"></span></div>' +
    '<div class="bar"><div class="fill"></div></div><div class="segs"></div>' +
    '<div class="info"><span><b class="pct"></b></span><span class="size"></span>' +
    '<span class="spd"></span><span class="eta"></span><span class="conn"></span>' +
    '<span class="sched"></span><span class="cksum"></span><span class="err"></span></div>' +
    '<div class="actions"></div><div class="details" style="display:none"></div>';
  const q = s => el.querySelector(s);
  const row = {
    el, status: '', segCount: -1, detailKey: '',
    sel: q('.sel'), ficon: q('.ficon'), name: q('.name'), meta: q('.meta'), badge: q('.badge'),
    fill: q('.fill'), segs: q('.segs'), pct: q('.pct'), size: q('.size'),
    spd: q('.spd'), eta: q('.eta'), conn: q('.conn'), sched: q('.sched'),
    cksum: q('.cksum'), err: q('.err'), actions: q('.actions'), details: q('.details'),
    segFills: [],
  };
  row.sel.dataset.id = i.id;
  setTimeout(() => el.classList.remove('new'), 450);
  rows.set(i.id, row);
  return row;
}
function buildButtons(row, i) {
  const btns = [];
  const mk = (act, label, primary, danger) => {
    const b = document.createElement('button');
    b.className = 'btn' + (primary ? ' primary' : '') + (danger ? ' danger' : '');
    b.dataset.act = act; b.dataset.id = i.id; b.textContent = label;
    btns.push(b);
  };
  if (['downloading', 'queued', 'probing', 'scheduled', 'reencoding'].includes(i.status)) mk('pause', 'Pause');
  if (['paused', 'error'].includes(i.status)) mk('resume', 'Resume', true);
  if (i.status === 'completed') { mk('open', 'Open', true); mk('folder', 'Folder'); }
  if (i.status === 'completed' && i.category === 'Video' && (i.source === 'youtube' || i.source === 'media')) mk('crop', 'Crop black bars');
  if (i.status === 'completed' || i.status === 'error') mk('verify', 'Verify checksum');
  mk('copy', 'Copy link');
  mk('details', expanded.has(i.id) ? 'Hide details' : 'Details');
  mk('remove', 'Remove');
  if (i.status === 'completed' || i.status === 'error') mk('delete', 'Delete file', false, true);
  // Priority selector (queue order)
  const sel = document.createElement('select');
  sel.dataset.priorityFor = i.id;
  sel.title = 'Every download is high priority'; sel.disabled = true;
  for (const p of ['high']) {
    const o = document.createElement('option');
    o.value = p; o.textContent = p[0].toUpperCase() + p.slice(1) + ' priority';
    if ((i.priority || 'high') === p) o.selected = true;
    sel.appendChild(o);
  }
  btns.push(sel);
  row.actions.replaceChildren(...btns);
}
function checksumText(i) {
  const c = i.checksum;
  if (!c) return '';
  if (c.status === 'verified') return 'Checksum verified';
  if (c.status === 'mismatch') return 'Checksum MISMATCH';
  if (c.status === 'computed') return (c.algo || 'sha256').toUpperCase() + ' computed';
  if (c.status === 'pending') return 'Checksum pending';
  return '';
}
function renderDetails(row, i) {
  const show = expanded.has(i.id);
  row.details.style.display = show ? '' : 'none';
  if (!show) { row.detailKey = ''; return; }
  const c = i.checksum || {};
  const key = [i.status, i.filepath, c.actual, c.status, i.scheduledAt, i.priority, i.retries].join('|');
  if (row.detailKey === key) return;
  row.detailKey = key;
  const lines = [
    ['URL', i.url],
    ['Saved to', i.filepath || '(not started)'],
    ['Category', i.category + ((i.source === 'youtube' || i.source === 'media') ? ' · ' + (i.qualityLabel || '') : '')],
    ['Priority', i.priority || 'high'],
    ['Added', fmtTime(i.addedAt)],
    ['Completed', fmtTime(i.completedAt)],
  ];
  if (i.scheduledAt) lines.push(['Scheduled for', fmtTime(i.scheduledAt)]);
  if (i.connections) lines.push(['Connections', String(i.connections)]);
  if (i.retries) lines.push(['Segment retries', String(i.retries)]);
  if (c.actual) lines.push([(c.algo || 'sha256').toUpperCase(), c.actual]);
  if (c.expected) lines.push(['Expected', c.expected]);
  if (c.status) lines.push(['Checksum status', c.status]);
  row.details.replaceChildren(...lines.map(([k, v]) => {
    const d = document.createElement('div');
    const b = document.createElement('b'); b.textContent = k + ': ';
    const s = document.createElement('span');
    if (/^[a-f0-9]{32,}$/i.test(v)) s.className = 'mono';
    s.textContent = v;
    d.append(b, s);
    return d;
  }));
}
function updateRow(row, i) {
  const pct = i.status === 'reencoding' && i.reencodeProgress ? i.reencodeProgress.pct : i.total ? Math.min(100, i.downloaded / i.total * 100) : (i.status === 'completed' ? 100 : 0);
  row.el.classList.toggle('selected', selected.has(i.id));
  if (row.sel.checked !== selected.has(i.id)) row.sel.checked = selected.has(i.id);
  setText(row.ficon, extBadge(i));
  setText(row.name, i.filename || 'Fetching file info…');
  setText(row.meta, ((i.source === 'youtube' || i.source === 'media') ? (i.source === 'youtube' ? 'YouTube' : 'Media') + ' · ' + (i.qualityLabel || '') + ' · ' : '') + i.category + ' · ' + i.url);
  const btnKey = i.status + '|' + (i.priority || 'high') + '|' + expanded.has(i.id);
  if (row.status !== btnKey) {
    row.status = btnKey;
    row.badge.className = 'badge ' + i.status;
    setText(row.badge, i.status);
    row.fill.classList.toggle('live', i.status === 'downloading' || i.status === 'reencoding');
    buildButtons(row, i);
  }
  const w = pct.toFixed(1) + '%';
  if (row.fill._w !== w) { row.fill._w = w; row.fill.style.width = w; }
  const segs = i.segments || [];
  const segCount = segs.length > 1 ? segs.length : 0;
  if (row.segCount !== segCount) {
    row.segCount = segCount;
    row.segs.title = segCount ? segCount + ' connections' : '';
    row.segFills = [];
    const frag = document.createDocumentFragment();
    for (let k = 0; k < segCount; k++) {
      const d = document.createElement('div'); d.className = 'seg';
      const f = document.createElement('i'); d.appendChild(f);
      row.segFills.push(f); frag.appendChild(d);
    }
    row.segs.replaceChildren(frag);
    row.segs.style.display = segCount ? '' : 'none';
  }
  for (let k = 0; k < segCount; k++) {
    const s = segs[k], len = s.end - s.start + 1;
    const sw = (len ? Math.min(100, s.downloaded / len * 100) : 0).toFixed(1) + '%';
    const f = row.segFills[k];
    if (f._w !== sw) { f._w = sw; f.style.width = sw; }
  }
  setText(row.pct, pct.toFixed(1) + '%');
  setText(row.size, bytes(i.downloaded) + ' / ' + bytes(i.total));
  const live = i.status === 'downloading';
  const reenc = i.status === 'reencoding';
  setText(row.spd, live ? bytes(i.speed) + '/s · ' + speed(i.speed)
    : reenc ? (i.cropInfo ? 'Cropping black bars → ' + i.cropInfo + ' · fastest path (metadata → GPU → CPU)' : 'Re-encoding 8K H.265 CPU libx265 (GPU max 4K)') + (i.reencodeEstBytes ? ' · est ' + bytes(i.reencodeEstBytes) : '') + (i.reencodeProgress && i.reencodeProgress.speedX ? ' · ' + i.reencodeProgress.speedX.toFixed(2) + 'x' : '') : '');
  setText(row.eta, live || reenc ? 'ETA ' + eta(i.eta) : '');
  setText(row.conn, live && segCount ? segCount + ' connections' : '');
  setText(row.sched, i.status === 'scheduled' && i.scheduledAt ? 'Starts ' + fmtTime(i.scheduledAt) : '');
  const ck = checksumText(i);
  setText(row.cksum, ck);
  row.cksum.className = 'cksum ' + (i.checksum && i.checksum.status === 'mismatch' ? 'bad'
    : i.checksum && ['verified', 'computed'].includes(i.checksum.status) ? 'ok' : '');
  setText(row.err, i.error ? i.error : (i.cropNote ||
    (i.status === 'completed' && i.category === 'Video' && (i.source === 'youtube' || i.source === 'media')
      ? 'Black bar crop: not run yet — press “Crop black bars”.' : '')));
  renderDetails(row, i);
}
let lastOrder = '';
function render() {
  document.body.classList.toggle('light', state.settings && state.settings.theme === 'light');
  setText($('#verLabel'), 'v' + (state.version || '2.0.0'));
  renderCats();
  const list = visible();
  $('#empty').style.display = list.length ? 'none' : 'block';
  const box = $('#list');
  const seen = new Set();
  for (const i of list) {
    seen.add(i.id);
    updateRow(rows.get(i.id) || createRow(i), i);
  }
  for (const [id, row] of rows) {
    if (!seen.has(id)) { row.el.remove(); rows.delete(id); }
  }
  // Prune selection of downloads that no longer exist at all.
  const allIds = new Set(state.downloads.map(i => i.id));
  for (const id of [...selected]) if (!allIds.has(id)) selected.delete(id);
  const order = list.map(i => i.id).join(',');
  if (order !== lastOrder) {
    lastOrder = order;
    for (const i of list) box.appendChild(rows.get(i.id).el);
  }
  const st = state.stats || {};
  const totalSpeed = st.totalSpeed != null ? st.totalSpeed
    : state.downloads.reduce((a, i) => a + (i.speed || 0), 0);
  setText($('#stSpeed'), bytes(totalSpeed) + '/s · ' + speed(totalSpeed));
  setText($('#stActive'), String(st.active != null ? st.active : state.downloads.filter(i => i.status === 'downloading').length));
  setText($('#stQueued'), String(st.queued != null ? st.queued : 0));
  setText($('#stDone'), String(st.completed != null ? st.completed : 0));
  setText($('#stBytes'), bytes(st.downloadedBytes || 0));
  $('#bulkBar').classList.toggle('hidden', selected.size === 0);
  setText($('#bulkCount'), selected.size + ' selected');
  maybeGraph(totalSpeed);
}
let lastGraph = 0;
function maybeGraph(totalSpeed) {
  const now = Date.now();
  if (now - lastGraph < 400) return;
  lastGraph = now;
  speedHist.push(totalSpeed); if (speedHist.length > 60) speedHist.shift();
  const c = $('#graph'), x = c.getContext('2d');
  x.clearRect(0, 0, c.width, c.height);
  const max = Math.max(...speedHist, 1);
  x.beginPath();
  speedHist.forEach((v, i) => {
    const px = i / 59 * c.width, py = c.height - 4 - (v / max) * (c.height - 10);
    i ? x.lineTo(px, py) : x.moveTo(px, py);
  });
  x.strokeStyle = '#c9a227'; x.lineWidth = 2; x.stroke();
  x.lineTo(c.width, c.height); x.lineTo(0, c.height); x.closePath();
  x.fillStyle = 'rgba(201,162,39,.16)'; x.fill();
}

/* ---- row actions (delegated) ---- */
$('#list').addEventListener('click', async e => {
  const chk = e.target.closest('.sel');
  if (chk) {
    chk.checked ? selected.add(chk.dataset.id) : selected.delete(chk.dataset.id);
    render();
    return;
  }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const { act, id } = b.dataset;
  try {
    if (act === 'pause') await omardm.pause(id);
    if (act === 'resume') await omardm.resume(id);
    if (act === 'open') { const r = await omardm.openFile(id); if (r && !r.ok) toast(r.error); }
    if (act === 'folder') { const r = await omardm.openFolder(id); if (r && !r.ok) toast(r.error); }
    if (act === 'copy') { await omardm.copyLink(id); toast('Link copied'); }
    if (act === 'details') {
      expanded.has(id) ? expanded.delete(id) : expanded.add(id);
      const row = rows.get(id); if (row) row.status = ''; // rebuild button label
      render();
    }
    if (act === 'verify') {
      toast('Computing checksum…');
      const item = await omardm.verifyChecksum(id);
      toast(item.checksum && item.checksum.status === 'mismatch'
        ? 'Checksum MISMATCH' : 'Checksum ' + ((item.checksum || {}).status || 'done'));
    }
    if (act === 'crop') {
      toast('Detecting black bars…');
      const item = await omardm.cropBlackBars(id);
      toast(item.cropNote || 'Black bar crop done');
    }
    if (act === 'remove') { await omardm.remove(id, false); toast('Removed from list'); }
    if (act === 'delete') {
      if (!state.settings.confirmDeleteFile || confirm('Delete the downloaded file too?')) {
        await omardm.remove(id, true); toast('File deleted');
      }
    }
  } catch (err) { toast(err.message); }
});
$('#list').addEventListener('change', async e => {
  const sel = e.target.closest('[data-priority-for]');
  if (sel) { await omardm.setPriority(sel.dataset.priorityFor, sel.value); toast('Priority set to ' + sel.value); }
});
document.querySelectorAll('[data-bulk]').forEach(b => {
  b.onclick = async () => {
    await omardm.bulk([...selected], b.dataset.bulk);
    if (b.dataset.bulk === 'remove') selected.clear();
    toast('Bulk ' + b.dataset.bulk + ' done');
    render();
  };
});
$('#bulkClear').onclick = () => { selected.clear(); render(); };

/* ---- modals ---- */
function openModal(id) { $(id).classList.remove('hidden'); }
function closeModals() { document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden')); }
document.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModals);
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) closeModals(); }));
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModals(); });

function scheduleValue(el) {
  const v = el.value;
  if (!v) return null;
  const ts = new Date(v).getTime();
  return isFinite(ts) && ts > Date.now() ? ts : null;
}
$('#btnAdd').onclick = () => {
  $('#addConn').value = String(state.settings.connections || 64);
  openModal('#addModal');
  setTimeout(() => $('#addUrl').focus(), 60);
};
$('#addGo').onclick = async () => {
  const url = $('#addUrl').value.trim();
  if (!url) return toast('Paste a download link first');
  try {
    const item = await omardm.add(url, {
      filename: $('#addName').value.trim() || undefined,
      category: $('#addCat').value || undefined,
      connections: +$('#addConn').value,
      priority: $('#addPriority').value,
      scheduledAt: scheduleValue($('#addSchedule')),
      referer: $('#addReferer').value.trim() || undefined,
      checksumAlgo: $('#addChecksumAlgo').value,
      checksumExpected: $('#addChecksum').value.trim() || undefined,
    });
    $('#addUrl').value = ''; $('#addName').value = ''; $('#addChecksum').value = '';
    $('#addSchedule').value = ''; $('#addReferer').value = '';
    closeModals();
    toast(item.skipped ? 'Duplicate skipped (already in list)'
      : item.duplicate ? 'Added — note: same link already in list'
      : item.status === 'scheduled' ? 'Scheduled' : 'Download added to queue');
  } catch (e) { toast(e.message); }
};
$('#addUrl').addEventListener('keydown', e => { if (e.key === 'Enter') $('#addGo').click(); });

$('#btnBatch').onclick = () => { openModal('#batchModal'); setTimeout(() => $('#batchUrls').focus(), 60); };
$('#batchGo').onclick = async () => {
  const text = $('#batchUrls').value;
  if (!text.trim()) return toast('Paste at least one URL');
  const results = await omardm.addBatch(text, {
    priority: $('#batchPriority').value,
    scheduledAt: scheduleValue($('#batchSchedule')),
    connections: state.settings.connections || 64,
  });
  const ok = results.filter(r => r.ok).length;
  $('#batchUrls').value = ''; $('#batchSchedule').value = '';
  closeModals();
  toast(`Batch: ${ok} added, ${results.length - ok} failed`);
};

$('#btnPauseAll').onclick = () => omardm.pauseAll();
$('#btnResumeAll').onclick = () => omardm.resumeAll();
$('#btnClear').onclick = () => omardm.clearCompleted();
$('#btnTray').onclick = () => omardm.minimizeToTray();
$('#search').oninput = render;
$('#sortSel').onchange = e => { sortMode = e.target.value; render(); };
$('#btnExport').onclick = async () => {
  try { const p = await omardm.exportHistory(); if (p) toast('History exported: ' + p); }
  catch (e) { toast(e.message); }
};
$('#btnExtension').onclick = async () => {
  try { const info = await omardm.extensionInfo(); $('#extDir').value = info.dir; } catch {}
  openModal('#extModal');
};
$('#extOpen').onclick = async () => { const r = await omardm.openExtensionFolder(); if (r && !r.ok) toast(r.error); };
$('#extCopy').onclick = async () => {
  try { await navigator.clipboard.writeText($('#extDir').value); toast('Extension path copied'); }
  catch { toast($('#extDir').value); }
};

/* ---- logs ---- */
async function refreshLogs() {
  try {
    const lines = await omardm.getLogs();
    const box = $('#logBox');
    box.textContent = lines.length ? lines.join('\n') : 'No log entries yet.';
    box.scrollTop = box.scrollHeight;
  } catch (e) { $('#logBox').textContent = e.message; }
}
$('#btnLogs').onclick = () => { openModal('#logModal'); refreshLogs(); };
$('#logRefresh').onclick = refreshLogs;
$('#logOpenFolder').onclick = async () => { const r = await omardm.openLogsFolder(); if (r && !r.ok) toast(r.error); };

/* ---- settings ---- */
function rulesToText(rules) {
  return Object.entries(rules || {}).map(([e, c]) => e + '=' + c).join('\n');
}
function textToRules(text) {
  const rules = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\.?([a-z0-9]+)\s*=\s*(\w+)$/i.exec(line.trim());
    if (m) rules[m[1].toLowerCase()] = m[2][0].toUpperCase() + m[2].slice(1).toLowerCase();
  }
  return rules;
}
async function refreshAbout() {
  try {
    const a = await omardm.about();
    $('#aboutBox').innerHTML = '';
    const rowsData = [
      ['OmarDM', 'v' + a.version], ['Electron', a.electron], ['Node', a.node],
      ['yt-dlp', a.ytdlp || 'not found'], ['ffmpeg bundled', a.ffmpeg ? 'yes' : 'no'],
      ['Download folder', a.downloadDir],
    ];
    for (const [k, v] of rowsData) {
      const d = document.createElement('div');
      const b = document.createElement('b'); b.textContent = k + ': ';
      d.append(b, document.createTextNode(String(v)));
      $('#aboutBox').appendChild(d);
    }
  } catch (e) { $('#aboutBox').textContent = e.message; }
}
$('#btnSettings').onclick = () => {
  const s = state.settings;
  $('#setDir').value = s.defaultDir || '';
  $('#setTheme').value = s.theme || 'dark';
  $('#setDup').value = s.duplicatePolicy || 'ask';
  $('#setClip').checked = !!s.clipboardWatch;
  $('#setCatFolders').checked = !!s.categoryFolders;
  $('#setTray').checked = !!s.closeToTray;
  $('#setNotify').checked = s.notifications !== false;
  $('#setStartWin').checked = !!s.startWithWindows;
  $('#setConfirmDelete').checked = s.confirmDeleteFile !== false;
  $('#setConn').value = String(s.connections || 64);
  $('#setConc').value = String(s.maxConcurrent || 3);
  $('#setRetries').value = s.maxRetries == null ? 5 : s.maxRetries;
  $('#setChecksumAlgo').value = s.checksumAlgo || 'sha256';
  $('#setAutoChecksum').checked = s.autoChecksum !== false;
  $('#setAllowPrivate').checked = !!s.allowPrivateNetwork;
  $('#setBlackBarCrop').checked = !!s.blackBarCrop;
  $('#setUA').value = s.userAgent || '';
  $('#setCookies').value = s.cookiesBrowser || '';
  $('#setCatRules').value = rulesToText(s.categoryRules);
  $('#setSchedEnabled').checked = !!s.schedulerEnabled;
  $('#setSchedStart').value = s.schedulerStart || '02:00';
  $('#setSchedStop').value = s.schedulerStop || '08:00';
  $('#setSchedPause').checked = !!s.schedulerPauseOutside;
  $('#setQueueFinish').value = s.onQueueFinish || 'nothing';
  $('#updateMsg').textContent = '';
  openModal('#setModal');
  refreshAbout();
};
$('#pickDir').onclick = async () => { const d = await omardm.pickFolder(); if (d) $('#setDir').value = d; };
$('#setSave').onclick = async () => {
  await omardm.saveSettings({
    defaultDir: $('#setDir').value.trim(),
    theme: $('#setTheme').value,
    duplicatePolicy: $('#setDup').value,
    clipboardWatch: $('#setClip').checked,
    categoryFolders: $('#setCatFolders').checked,
    closeToTray: $('#setTray').checked,
    notifications: $('#setNotify').checked,
    startWithWindows: $('#setStartWin').checked,
    confirmDeleteFile: $('#setConfirmDelete').checked,
    connections: +$('#setConn').value,
    maxConcurrent: +$('#setConc').value,
    speedLimitKBs: 0, globalSpeedLimitKBs: 0, // unlimited, always
    maxRetries: +$('#setRetries').value,
    checksumAlgo: $('#setChecksumAlgo').value,
    autoChecksum: $('#setAutoChecksum').checked,
    allowPrivateNetwork: $('#setAllowPrivate').checked,
    blackBarCrop: $('#setBlackBarCrop').checked,
    userAgent: $('#setUA').value.trim(),
    cookiesBrowser: $('#setCookies').value,
    categoryRules: textToRules($('#setCatRules').value),
    schedulerEnabled: $('#setSchedEnabled').checked,
    schedulerStart: $('#setSchedStart').value,
    schedulerStop: $('#setSchedStop').value,
    schedulerPauseOutside: $('#setSchedPause').checked,
    onQueueFinish: $('#setQueueFinish').value,
  });
  closeModals(); toast('Settings saved');
};
$('#btnCheckUpdates').onclick = async () => {
  $('#updateMsg').textContent = 'Checking…';
  try {
    const u = await omardm.checkUpdates();
    const ytMsg = u.ytdlp.error ? 'yt-dlp check failed: ' + u.ytdlp.error
      : u.ytdlp.updateAvailable
        ? `yt-dlp update available: ${u.ytdlp.current} → ${u.ytdlp.latest}. Use “Update yt-dlp”.`
        : `yt-dlp is up to date (${u.ytdlp.current || 'unknown'}).`;
    $('#updateMsg').textContent = u.app.message + ' ' + ytMsg;
    $('#btnUpdateApp').classList.toggle('hidden', !u.app.available);
    if (u.app.available) $('#btnUpdateApp').textContent = 'Update OmarDM to v' + u.app.latest;
  } catch (e) { $('#updateMsg').textContent = e.message; }
};
$('#btnUpdateApp').onclick = async () => {
  $('#updateMsg').textContent = 'Downloading OmarDM update from GitHub Releases, verifying, then installer will open…';
  try { const r = await omardm.updateApp(); $('#updateMsg').textContent = r.ok ? 'Installer launched for v'+r.version : r.message; }
  catch (e) { $('#updateMsg').textContent = 'Update failed: ' + e.message; }
};
if (omardm.onAppUpdate) omardm.onAppUpdate(u => toast('OmarDM v'+u.latest+' available — Settings → Check for updates'));
$('#btnUpdateYtdlp').onclick = async () => {
  $('#updateMsg').textContent = 'Downloading yt-dlp from official GitHub releases and verifying SHA-256…';
  try {
    const r = await omardm.updateYtdlp();
    $('#updateMsg').textContent = 'yt-dlp updated to ' + r.version + ' (SHA-256 verified).';
    refreshAbout();
  } catch (e) { $('#updateMsg').textContent = 'yt-dlp update failed: ' + e.message; }
};

document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => {
  e.preventDefault();
  const t = e.dataTransfer.getData('text').trim();
  if (/^https?:\/\//i.test(t)) { $('#addUrl').value = t; openModal('#addModal'); }
});
buildCats();
omardm.onUpdate(s => { state = s; render(); });
omardm.onAddUrl(u => { if (u) $('#addUrl').value = u; openModal('#addModal'); toast('Download link detected'); });
omardm.getState().then(s => { state = s; render(); });

/* ---- OmarWeb ---- */
let browser={tabs:[],bookmarks:[],history:[],activeTabId:null,visible:false};
function sendBrowserBounds(){const el=$('#browserView');if(!el||$('#browserPanel').classList.contains('hidden'))return;const r=el.getBoundingClientRect();omardm.browserBounds({x:r.x,y:r.y,width:r.width,height:r.height});}
function renderBrowser(){
 const active=browser.tabs.find(t=>t.id===browser.activeTabId);
 const box=$('#browserTabs');box.replaceChildren();
 for(const t of browser.tabs){
  const el=document.createElement('div');el.className='btab'+(t.id===browser.activeTabId?' active':'')+(t.loading?' loading':'');el.title=t.url;
  if(t.favicon){const img=document.createElement('img');img.src=t.favicon;el.appendChild(img);}
  const span=document.createElement('span');span.textContent=t.title;el.appendChild(span);
  const x=document.createElement('button');x.textContent='×';x.title='Close tab';x.onclick=e=>{e.stopPropagation();omardm.browserCloseTab(t.id).then(s=>{browser=s;renderBrowser();});};el.appendChild(x);
  el.onclick=()=>omardm.browserActivate(t.id).then(s=>{browser=s;renderBrowser();});box.appendChild(el);
 }
 const plus=document.createElement('button');plus.className='btn small';plus.textContent='+ New tab';plus.onclick=()=>omardm.browserNewTab().then(s=>{browser=s;renderBrowser();});box.appendChild(plus);
 if(active&&document.activeElement!==$('#bwAddress'))$('#bwAddress').value=active.url;
 $('#bwBack').disabled=!active||!active.canBack;$('#bwForward').disabled=!active||!active.canForward;
 $('#bwReload').textContent=active&&active.loading?'×':'↻';
 $('#bwBookmark').textContent=active&&browser.bookmarks.some(b=>b.url===active.url)?'★':'☆';
 $('#bwZoom').textContent=Math.round(((active&&active.zoom)||1)*100)+'%';
 $('#owTabCount').textContent=browser.tabs.length+(browser.tabs.length===1?' tab':' tabs');
 $('#owBookmarkCount').textContent=browser.bookmarks.length+(browser.bookmarks.length===1?' bookmark':' bookmarks');
 $('#bwProgress').classList.toggle('loading',!!(active&&active.loading));
 $('#bwSecure').classList.toggle('insecure',!!(active&&active.url&&!active.url.startsWith('https://')));
 const fill=(id,items)=>{const el=$(id);el.replaceChildren(...items.map(i=>{const b=document.createElement('button');b.textContent=i.title;const sm=document.createElement('small');sm.textContent=i.url;b.appendChild(sm);b.onclick=()=>{closeModals();showBrowser(true);omardm.browserNavigate(i.url);};return b;}));if(!items.length)el.textContent='Nothing here yet.';};
 fill('#bookmarkList',browser.bookmarks);fill('#historyList',browser.history);
 requestAnimationFrame(sendBrowserBounds);
}
async function showBrowser(show){
 $('#browserPanel').classList.toggle('hidden',!show);
 $('#downloadsMain').classList.toggle('hidden',show);
 $('#bulkBar').classList.toggle('hidden',show||!selected.size);
 document.body.classList.toggle('omarweb-mode',show);
 $('#btnOmarWeb').classList.toggle('active',show);$('#btnDownloads').classList.toggle('active',!show);
 $('#btnOmarWeb').setAttribute('aria-pressed',String(show));$('#btnDownloads').setAttribute('aria-pressed',String(!show));
 browser=await omardm.browserShow(show);renderBrowser();
 if(show)setTimeout(sendBrowserBounds,50);
}
$('#btnOmarWeb').onclick=()=>showBrowser(true);
$('#btnDownloads').onclick=()=>showBrowser(false);
document.querySelectorAll('.ow-chip').forEach(c=>c.onclick=()=>omardm.browserNavigate(c.dataset.url));
$('#bwGo').onclick=()=>omardm.browserNavigate($('#bwAddress').value);
$('#bwAddress').addEventListener('keydown',e=>{if(e.key==='Enter')$('#bwGo').click();});
$('#bwBack').onclick=()=>omardm.browserBack();$('#bwForward').onclick=()=>omardm.browserForward();
$('#bwReload').onclick=()=>omardm.browserReload();$('#bwHome').onclick=()=>omardm.browserHome();
$('#bwBookmark').onclick=async()=>{browser=await omardm.browserBookmark();renderBrowser();};
$('#bwDownload').onclick=async()=>{toast('Adding media download…');const r=await omardm.browserDownloadMedia();toast(r.ok?'Media download added to OmarDM':r.error);};
$('#bwLibrary').onclick=()=>{renderBrowser();openModal('#libraryModal');};
$('#clearHistory').onclick=async()=>{browser=await omardm.browserClearHistory();renderBrowser();};
$('#bwFind').addEventListener('input',e=>omardm.browserFind(e.target.value));
$('#bwZoomIn').onclick=async()=>{browser=await omardm.browserZoom(.1);renderBrowser();};
$('#bwZoomOut').onclick=async()=>{browser=await omardm.browserZoom(-.1);renderBrowser();};
$('#bwCopy').onclick=()=>{omardm.browserCopyUrl();toast('URL copied');};
new ResizeObserver(sendBrowserBounds).observe($('#browserView'));
window.addEventListener('resize',sendBrowserBounds);
document.addEventListener('keydown',e=>{
 if($('#browserPanel').classList.contains('hidden'))return;
 if(e.ctrlKey&&e.key.toLowerCase()==='t'){e.preventDefault();omardm.browserNewTab();}
 if(e.ctrlKey&&e.key.toLowerCase()==='l'){e.preventDefault();$('#bwAddress').focus();$('#bwAddress').select();}
});
omardm.onBrowser(s=>{browser=s;renderBrowser();});
omardm.onBrowserUi(()=>showBrowser(true));
omardm.onBrowserFocus(()=>{$('#bwAddress').focus();$('#bwAddress').select();});
omardm.browserState().then(s=>{browser=s;renderBrowser();});
