/* global Recur, Holidays, api */
const R = Recur;
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const WEEK_FULL = WEEK.map((w) => w + '요일');
const COLORS = ['green', 'blue', 'orange', 'red', 'purple', 'teal', 'gray'];
const COLOR_NAME = { green: '초록', blue: '파랑', orange: '주황', red: '빨강', purple: '보라', teal: '청록', gray: '회색' };
const REPEAT_LABEL = { daily: '매일', weekly: '매주', monthly: '매월', yearly: '매년' };
const ICON_CHECK = '<svg viewBox="0 0 16 16"><path d="m3.5 8.5 3 3 6-7"/></svg>';
const ICON_REPEAT = '<svg viewBox="0 0 16 16"><path d="M3 7a5 5 0 0 1 9-2.5M13 9a5 5 0 0 1-9 2.5M12 2v2.5H9.5M4 14v-2.5h2.5"/></svg>';
const ICON_BELL = '<svg viewBox="0 0 16 16"><path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3zM6.5 14h3"/></svg>';

let state = { settings: {}, todos: [], google: {}, front: false };
let ext = { events: [], holidays: {} }; // Google에서 받은 일정·공휴일 (읽기 전용)
let extKey = '';
let lastSyncSeen = null;
let selected = R.today();
let anchor = monthOf(selected); // 월·년 보기에서 보고 있는 달
let lastToday = R.today();
let searchQuery = '';

const S = () => state.settings;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const diffDays = (a, b) => Math.round((R.parse(b) - R.parse(a)) / 86400000);
function monthOf(ds) { const d = R.parse(ds); return { y: d.getFullYear(), m: d.getMonth() }; }

// 볼 수 있는 범위: 내년 12월 31일까지
const MAX_YEAR = () => new Date().getFullYear() + 1;
const MAX_DATE = () => `${MAX_YEAR()}-12-31`;
const clampDate = (ds) => (ds > MAX_DATE() ? MAX_DATE() : ds);

function weekStartOf(ds) {
  const off = (R.parse(ds).getDay() - Number(S().weekStart || 0) + 7) % 7;
  return R.addDays(ds, -off);
}

function monthGridStart(y, m) {
  return weekStartOf(R.fmt(new Date(y, m, 1)));
}

// ═════════ 데이터 모으기 ═════════
function holidayOf(ds) {
  if (!S().showHolidays) return null;
  return ext.holidays[ds] || Holidays.get(ds);
}

function todoItemsOn(ds) {
  if (!S().showTodos) return [];
  return state.todos
    .filter((t) => R.occursOn(t, ds))
    .map((t) => ({ kind: 'todo', id: t.id, title: t.title, time: t.time, color: t.color || 'green', done: R.isDone(t, ds), starred: !!t.starred, start: ds, end: ds, memo: t.memo, todo: t }))
    .filter((it) => S().showDone || !it.done);
}

function eventItems(from, to) {
  if (!S().showGoogleEvents) return [];
  return ext.events.filter((e) => !(e.end < from || e.start > to)).map((e) => ({ kind: 'event', ...e, done: false }));
}

// 정렬: 중요(★) → 안 끝난 것 → 시간순
const starKey = (x) => (x.starred ? 0 : 1);
// 할 일은 추가한 순서대로(먼저 추가한 게 위) 쌓입니다. createdAt이 없는 예전 할 일은 updatedAt으로 대신합니다.
const createdOf = (t) => (t ? (t.createdAt ?? t.updatedAt ?? 0) : 0);
// 정렬: ★ 중요 → Google 일정(시간순) → 할 일(추가한 순서)
const itemSort = (a, b) => {
  const s = starKey(a) - starKey(b);
  if (s) return s;
  if (a.kind !== b.kind) return a.kind === 'event' ? -1 : 1;
  if (a.kind === 'event') return (a.time || '').localeCompare(b.time || '') || a.title.localeCompare(b.title);
  return createdOf(a.todo) - createdOf(b.todo);
};

function itemsOn(ds) {
  return [...eventItems(ds, ds), ...todoItemsOn(ds)].sort(itemSort);
}

// 패널용: 필터와 상관없이 그날의 할 일 전체
function panelTodos(ds) {
  return state.todos
    .filter((t) => R.occursOn(t, ds))
    .sort((a, b) => starKey(a) - starKey(b) || createdOf(a) - createdOf(b));
}

function chipHtml(it, ds, style = '', extra = '') {
  const time = (it.starred ? '<i class="star">★</i>' : '') + (it.time ? `<b>${it.time}</b>` : '');
  return `<div class="chip ${it.color} ${it.done ? 'done' : ''} ${it.starred ? 'starred' : ''} ${extra}" style="${style}" data-kind="${it.kind}" data-id="${esc(it.id)}" data-date="${ds}" title="${esc((it.time ? it.time + ' ' : '') + it.title)}">${time}${esc(it.title)}</div>`;
}

function cardHtml(it, ds) {
  const sub = it.time ? `${it.time}${it.endTime ? ' - ' + it.endTime : ''}` : (it.start !== it.end ? `${fmtShort(it.start)} - ${fmtShort(it.end)}` : '종일');
  const extra = it.location || (it.memo ? it.memo.split('\n')[0] : '');
  return `<div class="card ${it.color} ${it.done ? 'done' : ''}" data-kind="${it.kind}" data-id="${esc(it.id)}" data-date="${ds}">
    <div class="ct">${it.starred ? '<i class="star">★</i> ' : ''}${esc(it.title)}</div><div class="cs">${esc(sub)}${extra ? ' · ' + esc(extra) : ''}</div></div>`;
}

const fmtShort = (ds) => { const d = R.parse(ds); return `${d.getMonth() + 1}/${d.getDate()}`; };
const fmtLong = (ds) => { const d = R.parse(ds); return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEK_FULL[d.getDay()]}`; };

function bindItems(root) {
  $$('[data-kind]', root).forEach((el) => {
    el.onclick = (e) => { e.stopPropagation(); openItem(el.dataset.kind, el.dataset.id, el.dataset.date); };
    el.ondblclick = (e) => e.stopPropagation();
    el.oncontextmenu = (e) => {
      if (el.dataset.kind !== 'todo') return;
      e.preventDefault();
      api.toggleTodo(el.dataset.id, el.dataset.date); // 우클릭: 완료 토글
    };
  });
}

function openItem(kind, id, date) {
  if (kind === 'todo') {
    const t = state.todos.find((x) => x.id === id);
    if (t) openEditor({ todo: t, date });
  } else {
    const ev = ext.events.find((x) => x.id === id);
    if (ev) openEditor({ event: ev, date });
  }
}

// ═════════ 초기화 ═════════
async function init() {
  setState(await api.getState());
  api.onState(setState);
  api.onCommand((cmd) => { if (cmd === 'settings') openSettings(); });

  $('#prev').onclick = () => navigate(-1);
  $('#next').onclick = () => navigate(1);
  $('#addBtn').onclick = () => openEditor({ date: selected });
  $('#todoBtn').onclick = () => api.setSettings({ showTodoPanel: !S().showTodoPanel });
  $('#menuBtn').onclick = () => api.setSettings({ railLabels: !S().railLabels });
  $('#filterBtn').onclick = (e) => { e.stopPropagation(); toggleFilter(); };
  $('#closeBtn').onclick = () => api.closeWindow();
  $('#foldBtn').onclick = () => api.toggleCollapse($('.bar').offsetHeight);

  $$('#rail [data-view]').forEach((b) => { b.onclick = () => setView(b.dataset.view); });
  $('#railToday').onclick = goToday;
  $('#railSync').onclick = () => (state.google.connected ? api.googleSync() : openSettings());
  $('#railLayer').onclick = () => api.setSettings({ pinTop: !S().pinTop });
  $('#railPin').onclick = () => api.setSettings({ lockPosition: !S().lockPosition });
  $('#railSettings').onclick = openSettings;

  $('#addForm').onsubmit = (e) => {
    e.preventDefault();
    const title = $('#addInput').value.trim();
    if (!title) return;
    api.saveTodo({ title, date: selected });
    $('#addInput').value = '';
  };

  $$('#filterPop input').forEach((cb) => { cb.onchange = () => api.setSettings({ [cb.dataset.key]: cb.checked }); });
  document.addEventListener('click', (e) => { if (!e.target.closest('#filterPop')) $('#filterPop').hidden = true; });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    $('#filterPop').hidden = true;
    closeEditor();
  });

  $('#view').addEventListener('wheel', (e) => {
    if (S().view === 'month' && e.target.closest('.m-body')) navigate(e.deltaY > 0 ? 1 : -1);
  }, { passive: true });

  let raf = 0;
  window.addEventListener('resize', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { renderChrome(); renderView(); }); });

  setupGrip();
  setupSplitter();
  setupEditor();
  setupSettingsDialog();

  // 자정이 지나면 '오늘' 표시 갱신
  setInterval(() => {
    if (R.today() !== lastToday) {
      if (selected === lastToday) selected = R.today();
      lastToday = R.today();
      render();
    } else {
      renderHeader();
    }
  }, 60 * 1000);
}

function setState(s) {
  state = s;
  document.documentElement.dataset.theme = s.settings.theme;
  document.documentElement.dataset.locked = String(!!s.settings.lockPosition);
  document.documentElement.style.setProperty('--tint-alpha', (s.settings.tint / 100).toFixed(2));
  if (s.google.lastSync !== lastSyncSeen) { lastSyncSeen = s.google.lastSync; extKey = ''; }
  render();
  loadExternal();
  if ($('#settingsDialog').open) fillGoogle();
}

// ═════════ 이동 ═════════
function setView(v) {
  state.settings.view = v;
  if (v === 'month' || v === 'year' || v === 'list') anchor = monthOf(selected);
  api.setSettings({ view: v });
  render();
  loadExternal();
  if (v === 'search') setTimeout(() => { const i = $('#searchInput'); if (i) i.focus(); }, 0);
}

function selectDate(ds) {
  selected = ds;
  render();
}

function goToday() {
  selected = R.today();
  anchor = monthOf(selected);
  if (S().view === 'search') state.settings.view = 'month';
  render();
  loadExternal();
}

// 다음으로 더 갈 수 있는지 (내년 12월까지만)
function canGoNext() {
  const max = MAX_DATE();
  switch (S().view) {
    case 'month': return anchor.y < MAX_YEAR() || (anchor.y === MAX_YEAR() && anchor.m < 11);
    case 'year': return anchor.y < MAX_YEAR();
    case 'week': return R.addDays(weekStartOf(selected), 7) <= max;
    case 'day': return selected < max;
    case 'list': return selected < max;
    default: return false;
  }
}

function navigate(dir) {
  if (dir > 0 && !canGoNext()) return;
  switch (S().view) {
    case 'month': {
      const d = new Date(anchor.y, anchor.m + dir, 1);
      anchor = { y: d.getFullYear(), m: d.getMonth() };
      break;
    }
    case 'year': anchor = { y: anchor.y + dir, m: anchor.m }; break;
    case 'week': selected = clampDate(R.addDays(selected, 7 * dir)); break;
    case 'day': selected = clampDate(R.addDays(selected, dir)); break;
    case 'list': selected = clampDate(R.addDays(selected, 30 * dir)); anchor = monthOf(selected); break;
    default: return;
  }
  render();
  loadExternal();
}

function viewRange() {
  const v = S().view;
  if (v === 'year') return [`${anchor.y}-01-01`, `${anchor.y}-12-31`];
  if (v === 'week') { const s = weekStartOf(selected); return [s, R.addDays(s, 6)]; }
  if (v === 'day') return [selected, selected];
  if (v === 'list') {
    const s = monthGridStart(anchor.y, anchor.m);
    return [s < selected ? s : selected, R.addDays(selected, 59)];
  }
  const s = monthGridStart(anchor.y, anchor.m);
  return [s, R.addDays(s, 41)];
}

async function loadExternal() {
  if (!state.google.connected && !state.fake) {
    if (ext.events.length || Object.keys(ext.holidays).length) { ext = { events: [], holidays: {} }; render(); }
    return;
  }
  const [from, to] = viewRange();
  const key = `${from}|${to}|${lastSyncSeen}`;
  if (key === extKey) return;
  extKey = key;
  const data = await api.getRange(from, to);
  if (key !== extKey) return;
  ext = data;
  render();
}

// ═════════ 그리기 ═════════
function render() {
  renderChrome();
  renderHeader();
  renderView();
  renderTodoPanel();
}

function renderChrome() {
  const s = S();
  $('#app').classList.toggle('compact', !s.railLabels);
  $('#app').classList.toggle('collapsed', !!state.collapsed);
  $('#foldIcon').setAttribute('d', state.collapsed ? 'm4 6 4 4 4-4' : 'm4 10 4-4 4 4');
  $('#foldBtn').title = state.collapsed ? '펼치기' : '접기 (상단 바만 남기기)';
  $$('#rail [data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === s.view));
  $('#railLayer').classList.toggle('on', !!s.pinTop);
  $('#railLayerLabel').textContent = s.pinTop ? '맨 앞' : '맨 뒤';
  $('#railLayer').title = s.pinTop
    ? '지금: 맨 앞(항상 위). 누르면 맨 뒤(바탕화면)로 보냅니다. (Ctrl+Alt+K)'
    : '지금: 맨 뒤(바탕화면). 누르면 맨 앞(항상 위)으로 가져옵니다. (Ctrl+Alt+K)';
  $('#railPin').classList.toggle('on', !!s.lockPosition);
  $('#railPin').title = s.lockPosition ? '핀 꽂힘: 위치·크기 고정 (누르면 풀림)' : '핀: 위치·크기 고정';
  $('#todoBtn').classList.toggle('on', !!s.showTodoPanel);
  $('#todoPanel').hidden = !s.showTodoPanel;
  $('#splitter').hidden = !s.showTodoPanel;
  if (!splitterDragging) $('#todoPanel').style.width = clampPanelWidth(s.todoPanelWidth || DEFAULT_PANEL_W) + 'px';
  $$('#filterPop input').forEach((cb) => { cb.checked = !!s[cb.dataset.key]; });
}

function renderHeader() {
  const v = S().view;
  const d = R.parse(selected);
  let title = '';
  if (v === 'month') title = `<b>${anchor.m + 1}월</b> ${anchor.y}`;
  else if (v === 'year') title = `<b>${anchor.y}</b>`;
  else if (v === 'week') {
    const s = R.parse(weekStartOf(selected));
    const e = R.parse(R.addDays(weekStartOf(selected), 6));
    title = `<b>${s.getMonth() + 1}월 ${s.getDate()}일</b> – ${e.getMonth() !== s.getMonth() ? e.getMonth() + 1 + '월 ' : ''}${e.getDate()}일`;
  } else if (v === 'day') title = `<b>${d.getMonth() + 1}월 ${d.getDate()}일</b> ${WEEK_FULL[d.getDay()]}`;
  else if (v === 'list') title = `<b>${d.getMonth() + 1}월</b> ${d.getFullYear()}`;
  else title = '<b>찾기</b>';
  $('#title').innerHTML = title;
  $('#prev').hidden = $('#next').hidden = v === 'search';
  $('#next').disabled = !canGoNext();
  $('#next').title = canGoNext() ? '다음' : `${MAX_YEAR()}년 12월까지만 볼 수 있어요`;
  $('#edForm').date.max = MAX_DATE();

  const g = state.google;
  const st = $('#syncState');
  st.classList.toggle('error', !!g.error);
  if (!g.connected) st.textContent = '';
  else if (g.syncing) st.textContent = '동기화 중…';
  else if (g.error) st.textContent = '동기화 오류';
  else st.textContent = g.lastSync ? `동기화 ${ago(g.lastSync)}` : '';
  st.title = g.error || '';
}

function ago(t) {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  return `${Math.floor(m / 60)}시간 전`;
}

function renderView() {
  const el = $('#view');
  const v = S().view;
  if (v === 'week') renderWeek(el);
  else if (v === 'day') renderDay(el);
  else if (v === 'year') renderYear(el);
  else if (v === 'list') renderList(el);
  else if (v === 'search') renderSearch(el);
  else renderMonth(el);
}

// ───────── 월 보기 ─────────
function renderMonth(el) {
  const ws = Number(S().weekStart || 0);
  const start = monthGridStart(anchor.y, anchor.m);
  const wide = el.clientWidth > 620;
  el.innerHTML = `<div class="m-head" style="grid-template-columns:repeat(7, minmax(0, 1fr))">${
    [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const d = (i + ws) % 7;
      return `<span class="${d === 0 ? 'sun' : d === 6 ? 'sat' : ''}">${wide ? WEEK_FULL[d] : WEEK[d]}</span>`;
    }).join('')}</div><div class="m-body"></div>`;
  const body = $('.m-body', el);
  const rowH = body.clientHeight / 6;
  const lanes = Math.max(0, Math.floor((rowH - 28) / 19));
  let html = '';
  for (let w = 0; w < 6; w++) html += weekRowHtml(R.addDays(start, w * 7), lanes);
  body.innerHTML = html;

  $$('.day-bg', body).forEach((c) => {
    c.onclick = () => selectDate(c.dataset.date);
    c.ondblclick = () => openEditor({ date: c.dataset.date });
  });
  $$('.more', body).forEach((m) => {
    m.onclick = (e) => { e.stopPropagation(); selected = m.dataset.date; setView('day'); };
  });
  bindItems(body);
}

function weekRowHtml(wsd, lanes) {
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => R.addDays(wsd, i));
  const max = MAX_DATE();
  const wend = days[6] > max ? max : days[6]; // 내년 12월 31일 이후 칸은 비워 둠
  const items = [];
  if (wsd <= max) {
    for (const e of eventItems(wsd, wend)) {
      const col = Math.max(0, diffDays(wsd, e.start));
      const last = Math.min(diffDays(wsd, wend), diffDays(wsd, e.end));
      items.push({ ...e, col, span: last - col + 1, contL: e.start < wsd, contR: e.end > wend });
    }
  }
  days.forEach((ds, i) => { if (ds <= max) todoItemsOn(ds).forEach((t) => items.push({ ...t, col: i, span: 1 })); });
  // 중요(★) 할 일은 여러 날 일정보다도 먼저 → 그날 칸의 맨 위 줄
  items.sort((a, b) => starKey(a) - starKey(b) || b.span - a.span || itemSort(a, b));

  // 겹치지 않게 줄(lane) 배치
  const occ = [];
  const hidden = Array(7).fill(0);
  let chips = '';
  for (const it of items) {
    let lane = 0;
    for (;;) {
      occ[lane] = occ[lane] || Array(7).fill(false);
      let free = true;
      for (let c = it.col; c < it.col + it.span; c++) if (occ[lane][c]) { free = false; break; }
      if (free) break;
      lane++;
    }
    for (let c = it.col; c < it.col + it.span; c++) occ[lane][c] = true;
    if (lane >= lanes) { for (let c = it.col; c < it.col + it.span; c++) hidden[c]++; continue; }
    const date = it.kind === 'todo' ? it.start : days[it.col];
    chips += chipHtml(it, date, `grid-column:${it.col + 1} / span ${it.span};grid-row:${lane + 2}`, `${it.contL ? 'cont-l' : ''} ${it.contR ? 'cont-r' : ''}`);
  }

  const today = R.today();
  const indicator = S().indicator;
  const bg = days.map((ds, i) => {
    if (ds > max) return `<div class="day-bg beyond" style="grid-column:${i + 1}"></div>`;
    const d = R.parse(ds);
    const hol = holidayOf(ds);
    const cls = ['day-bg',
      d.getMonth() !== anchor.m && 'other',
      d.getDay() === 0 && 'sun',
      d.getDay() === 6 && 'sat',
      hol && 'holiday',
      ds === today && 'today',
      ds === selected && 'selected'].filter(Boolean).join(' ');
    let ind = '';
    if (indicator !== 'off') {
      const list = state.todos.filter((t) => R.occursOn(t, ds));
      const open = list.filter((t) => !R.isDone(t, ds)).length;
      if (list.length && indicator === 'dot') ind = `<span class="ind-dot ${open ? '' : 'done'}" title="할 일 ${open}개 남음"></span>`;
      if (list.length && indicator === 'count') ind = `<span class="ind-count ${open ? '' : 'done'}" title="할 일 ${open}개 남음">${open || list.length}</span>`;
    }
    const more = hidden[i] ? `<span class="more" data-date="${ds}" title="이 날 전체 보기">+${hidden[i]}</span>` : '';
    return `<div class="${cls}" style="grid-column:${i + 1}" data-date="${ds}">
      <div class="d-top"><span class="num">${d.getDate()}</span>${hol ? `<span class="hol" title="${esc(hol)}">${esc(hol)}</span>` : ''}<span class="spacer"></span>${more}${ind}</div></div>`;
  }).join('');

  const tmpl = `28px ${lanes ? `repeat(${lanes}, 19px) ` : ''}1fr`;
  return `<div class="wk-row"><div class="wk-days" style="grid-template-rows:${tmpl}">${bg}${chips}</div></div>`;
}

// ───────── 주 보기 ─────────
function renderWeek(el) {
  const ws = weekStartOf(selected);
  const today = R.today();
  let html = '<div class="w-grid">';
  for (let i = 0; i < 7; i++) {
    const ds = R.addDays(ws, i);
    const d = R.parse(ds);
    const hol = holidayOf(ds);
    const cls = ['w-col', d.getDay() === 0 && 'sun', d.getDay() === 6 && 'sat', hol && 'holiday', ds === selected && 'selected'].filter(Boolean).join(' ');
    html += `<div class="${cls}" data-date="${ds}">
      <div class="w-head"><span class="num ${ds === today ? 'is-today' : ''}">${d.getDate()}</span><span class="wd">${(el.clientWidth / 7 > 120 ? WEEK_FULL : WEEK)[d.getDay()]}</span></div>
      ${hol ? `<span class="hol">${esc(hol)}</span>` : ''}
      <div class="w-items">${itemsOn(ds).map((it) => chipHtml(it, ds)).join('')}</div></div>`;
  }
  el.innerHTML = html + '</div>';
  $$('.w-col', el).forEach((c) => {
    c.onclick = () => selectDate(c.dataset.date);
    c.ondblclick = () => openEditor({ date: c.dataset.date });
  });
  bindItems(el);
}

// ───────── 일 보기 ─────────
function renderDay(el) {
  const ds = selected;
  const hol = holidayOf(ds);
  const items = itemsOn(ds);
  const allDay = items.filter((it) => !it.time);
  const isToday = ds === R.today();
  const nowH = new Date().getHours();
  let hours = '';
  for (let h = 0; h < 24; h++) {
    const hh = String(h).padStart(2, '0');
    const inHour = items.filter((it) => it.time && it.time.slice(0, 2) === hh);
    hours += `<div class="hour ${isToday && h === nowH ? 'now' : ''}" data-h="${hh}"><span class="h">${h}:00</span><div class="slot">${inHour.map((it) => chipHtml(it, ds)).join('')}</div></div>`;
  }
  el.innerHTML = `${hol ? `<div class="d-head"><span class="hol">${esc(hol)}</span></div>` : ''}
    <div class="d-allday">${allDay.map((it) => chipHtml(it, ds)).join('')}</div>
    <div class="d-hours">${hours}</div>`;
  $$('.hour', el).forEach((h) => { h.ondblclick = () => openEditor({ date: ds, time: `${h.dataset.h}:00` }); });
  const scroller = $('.d-hours', el);
  const target = $(`.hour[data-h="${String(isToday ? Math.max(0, nowH - 1) : 8).padStart(2, '0')}"]`, el);
  if (target) scroller.scrollTop = target.offsetTop - scroller.offsetTop;
  bindItems(el);
}

// ───────── 미니 달력 (년·목록 보기) ─────────
function miniHtml(y, m) {
  const ws = Number(S().weekStart || 0);
  const start = monthGridStart(y, m);
  const dim = new Date(y, m + 1, 0).getDate();
  const weeks = Math.ceil((diffDays(start, R.fmt(new Date(y, m, 1))) + dim) / 7);
  const today = R.today();
  let head = '<tr>';
  for (let i = 0; i < 7; i++) { const d = (i + ws) % 7; head += `<th class="${d === 0 ? 'sun' : d === 6 ? 'sat' : ''}">${WEEK[d]}</th>`; }
  head += '</tr>';
  let rows = '';
  for (let w = 0; w < weeks; w++) {
    const wsd = R.addDays(start, w * 7);
    rows += '<tr>';
    for (let i = 0; i < 7; i++) {
      const ds = R.addDays(wsd, i);
      const d = R.parse(ds);
      if (d.getMonth() !== m) { rows += '<td class="out"></td>'; continue; }
      const its = itemsOn(ds);
      const cls = [d.getDay() === 0 && 'sun', holidayOf(ds) && 'holiday', ds === today && 'today', ds === selected && 'selected', its.length && 'has', its.length && its[0].color].filter(Boolean).join(' ');
      const tip = [holidayOf(ds), ...its.map((it) => it.title)].filter(Boolean).join('\n');
      rows += `<td class="${cls}" data-date="${ds}" title="${esc(tip)}">${d.getDate()}</td>`;
    }
    rows += '</tr>';
  }
  return `<div class="mini"><h4 data-y="${y}" data-m="${m}">${m + 1}월</h4><table>${head}${rows}</table></div>`;
}

function bindMini(root, onDate) {
  $$('td[data-date]', root).forEach((td) => { td.onclick = () => onDate(td.dataset.date); });
  $$('h4[data-m]', root).forEach((h) => {
    h.onclick = () => { anchor = { y: +h.dataset.y, m: +h.dataset.m }; state.settings.view = 'month'; api.setSettings({ view: 'month' }); render(); loadExternal(); };
  });
}

// ───────── 년 보기 ─────────
function renderYear(el) {
  let html = '<div class="y-grid">';
  for (let m = 0; m < 12; m++) html += miniHtml(anchor.y, m);
  el.innerHTML = html + '</div>';
  bindMini(el, (ds) => { selected = ds; setView('month'); });
}

// ───────── 목록 보기 ─────────
function renderList(el) {
  const today = R.today();
  let main = '';
  for (let i = 0; i < 60; i++) {
    const ds = R.addDays(selected, i);
    const its = itemsOn(ds);
    if (!its.length && ds !== selected && ds !== today) continue;
    const d = R.parse(ds);
    const hol = holidayOf(ds);
    main += `<div class="l-day ${ds === today ? 'today' : ''}" data-date="${ds}">${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEK_FULL[d.getDay()]}${hol ? ' · ' + esc(hol) : ''}</div>
      <div class="l-items">${its.map((it) => cardHtml(it, ds)).join('')}</div>`;
  }
  const sd = R.parse(selected);
  el.innerHTML = `<div class="l-wrap"><div class="l-side">${miniHtml(sd.getFullYear(), sd.getMonth())}</div>
    <div class="l-main">${main || '<p class="l-empty">앞으로 60일 동안 일정이 없습니다.</p>'}</div></div>`;
  bindMini($('.l-side', el), (ds) => { selected = ds; render(); loadExternal(); });
  $$('.l-day', el).forEach((p) => { p.ondblclick = () => openEditor({ date: p.dataset.date }); });
  bindItems(el);
}

// ───────── 찾기 ─────────
function renderSearch(el) {
  if (!$('#searchInput', el)) {
    el.innerHTML = `<div class="s-box"><input id="searchInput" placeholder="할 일·일정 제목이나 메모로 찾기" /></div><div class="s-res" id="searchRes"></div>`;
    const input = $('#searchInput', el);
    input.value = searchQuery;
    input.oninput = () => { searchQuery = input.value; renderSearchResults(); };
  }
  renderSearchResults();
}

function renderSearchResults() {
  const box = $('#searchRes');
  if (!box) return;
  const q = searchQuery.trim().toLowerCase();
  if (!q) { box.innerHTML = '<p class="l-empty">검색어를 입력하세요.</p>'; return; }
  const hit = (s) => String(s || '').toLowerCase().includes(q);
  const results = [];
  for (const t of state.todos) {
    if (hit(t.title) || hit(t.memo)) results.push({ kind: 'todo', id: t.id, title: t.title, time: t.time, color: t.color || 'green', done: R.isDone(t, t.date), starred: !!t.starred, start: t.date, end: t.date, memo: t.memo, todo: t });
  }
  for (const e of ext.events) if (hit(e.title) || hit(e.memo) || hit(e.location)) results.push({ kind: 'event', ...e });
  results.sort((a, b) => a.start.localeCompare(b.start) || itemSort(a, b));
  if (!results.length) { box.innerHTML = '<p class="l-empty">찾은 항목이 없습니다.</p>'; return; }
  let html = '';
  let last = '';
  for (const it of results) {
    if (it.start !== last) {
      if (last) html += '</div>';
      html += `<div class="s-date">${it.start.slice(0, 4)}년 ${fmtLong(it.start)}</div><div class="l-items">`;
      last = it.start;
    }
    html += cardHtml(it, it.start);
  }
  box.innerHTML = html + '</div>';
  bindItems(box);
}

// ───────── 오른쪽 할 일 패널 ─────────
function renderTodoPanel() {
  if (!S().showTodoPanel) return;
  const d = R.parse(selected);
  $('#tpTitle').textContent = `${selected === R.today() ? '오늘 · ' : ''}${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEK[d.getDay()]})`;
  $('#tpHoliday').textContent = holidayOf(selected) || '';

  const list = panelTodos(selected);
  const ul = $('#todoList');
  if (!list.length) {
    ul.innerHTML = '<li class="empty">할 일이 없습니다.<br/>아래에 입력하거나 날짜를 더블클릭하세요.</li>';
  } else {
    ul.innerHTML = list.map((t) => {
      const done = R.isDone(t, selected);
      const meta = [
        t.time && `<span>${t.time}</span>`,
        t.repeat && t.repeat !== 'none' && `<span>${ICON_REPEAT} ${REPEAT_LABEL[t.repeat]}</span>`,
        t.time && t.reminder != null && `<span>${ICON_BELL}</span>`,
        t.memo && '<span>메모</span>',
      ].filter(Boolean).join('');
      return `<li class="todo ${t.color || 'green'} ${done ? 'done' : ''}" data-id="${t.id}">
        <span class="box" title="완료">${ICON_CHECK}</span>
        <div class="main"><div class="t">${esc(t.title)}</div>${meta ? `<div class="meta">${meta}</div>` : ''}</div>
        <button class="star-btn ${t.starred ? 'on' : ''}" title="${t.starred ? '중요 해제' : '중요 표시 (그날 맨 위에 표시)'}">${t.starred ? '★' : '☆'}</button>
        ${t.priority && t.priority !== 'none' ? `<span class="pri ${t.priority}"></span>` : ''}
      </li>`;
    }).join('');
    $$('.todo', ul).forEach((li) => {
      const t = state.todos.find((x) => x.id === li.dataset.id);
      $('.box', li).onclick = (e) => { e.stopPropagation(); api.toggleTodo(t.id, selected); };
      $('.star-btn', li).onclick = (e) => { e.stopPropagation(); api.starTodo(t.id); };
      li.onclick = () => openEditor({ todo: t, date: selected });
    });
  }

  const evs = S().showGoogleEvents ? ext.events.filter((e) => e.start <= selected && e.end >= selected) : [];
  $('#eventList').innerHTML = evs.length
    ? '<h4>Google 캘린더 일정</h4>' + evs.map((e) => `<div class="e"><time>${e.time || '종일'}</time><span>${esc(e.title)}</span></div>`).join('')
    : '';
}

// ═════════ 편집 패널 ═════════
let edit = null; // { todo?, event?, date, color, wasDone }

function setupEditor() {
  const f = $('#edForm');
  $('#swatches').innerHTML = COLORS.map((c) => `<button type="button" class="${c}" data-color="${c}" title="${COLOR_NAME[c]}"></button>`).join('');
  $$('#swatches button').forEach((b) => {
    b.onclick = () => { if (!edit || edit.event) return; edit.color = b.dataset.color; paintSwatches(); };
  });
  f.allDay.onchange = syncEditorFields;
  f.repeatOn.onchange = syncEditorFields;
  f.time.oninput = syncEditorFields;
  f.reminder.onchange = syncEditorFields;
  f.onsubmit = (e) => { e.preventDefault(); saveEditor(); };
  $('#edSave').onclick = saveEditor;
  $('#edClose').onclick = closeEditor;
  $('#edDelete').onclick = () => {
    if (edit && edit.todo && confirm(`'${edit.todo.title}' 을(를) 삭제할까요?`)) {
      api.deleteTodo(edit.todo.id);
      closeEditor();
    }
  };
}

function paintSwatches() {
  $$('#swatches button').forEach((b) => b.classList.toggle('sel', edit && b.dataset.color === edit.color));
}

function syncEditorFields() {
  const f = $('#edForm');
  const ro = !!(edit && edit.event);
  $('#timeField').hidden = f.allDay.checked;
  $('#endTimeField').hidden = !ro || f.allDay.checked;
  $('#repeatField').hidden = !f.repeatOn.checked;
  $('#reminderHint').style.display = f.reminder.value !== '' && (f.allDay.checked || !f.time.value) ? '' : 'none';
}

function openEditor({ todo, event, date, time }) {
  const f = $('#edForm');
  const ro = !!event;
  const t = todo || {};
  const ds = date || selected;
  edit = { todo, event, date: ds, color: event ? event.color : (t.color || 'green'), wasDone: todo ? R.isDone(todo, ds) : false };

  $('#edHeading').textContent = event ? 'Google 일정' : todo ? '할 일 수정' : '새 할 일';
  $('#edNote').hidden = !ro;
  $('#edNote').innerHTML = ro ? 'Google 캘린더 기본 캘린더의 일정이라 여기서는 볼 수만 있어요. 수정은 Google 캘린더에서 해 주세요.' : '';
  f.title.value = ro ? event.title : (t.title || '');
  f.date.value = ro ? event.start : (todo && (!t.repeat || t.repeat === 'none') ? t.date : (todo ? t.date : ds));
  const tm = ro ? event.time : (todo ? t.time : time);
  f.allDay.checked = !tm;
  f.time.value = tm || '';
  f.endTime.value = ro && event.endTime ? event.endTime : '';
  f.repeatOn.checked = !ro && !!t.repeat && t.repeat !== 'none';
  f.repeat.value = t.repeat && t.repeat !== 'none' ? t.repeat : 'weekly';
  f.reminder.value = t.reminder == null ? '' : String(t.reminder);
  f.priority.value = t.priority || 'none';
  f.memo.value = ro ? [event.location, event.memo].filter(Boolean).join('\n') : (t.memo || '');
  f.starred.checked = !ro && !!t.starred;
  $('#starField').hidden = ro;
  f.done.checked = edit.wasDone;
  $('#doneField').hidden = !todo;
  $('#doneField').lastChild.textContent = todo && t.repeat && t.repeat !== 'none' ? ` 이 날짜(${fmtShort(ds)}) 완료` : ' 완료';

  for (const el of f.elements) if (el.name !== 'endTime') el.disabled = ro;
  $('#edSave').hidden = ro;
  $('#edDelete').hidden = !todo;
  paintSwatches();
  syncEditorFields();

  $('#editor').classList.add('open');
  $('#editor').setAttribute('aria-hidden', 'false');
  if (!ro) setTimeout(() => f.title.focus(), 50);
}

function closeEditor() {
  $('#editor').classList.remove('open');
  $('#editor').setAttribute('aria-hidden', 'true');
  edit = null;
}

async function saveEditor() {
  if (!edit || edit.event) return;
  const f = $('#edForm');
  const title = f.title.value.trim();
  if (!title) { f.title.focus(); return; }
  if (!f.date.value) { f.date.focus(); return; }
  const todo = edit.todo;
  await api.saveTodo({
    id: todo && todo.id,
    title,
    date: f.date.value,
    time: f.allDay.checked ? null : (f.time.value || null),
    repeat: f.repeatOn.checked ? f.repeat.value : 'none',
    reminder: f.reminder.value === '' ? null : Number(f.reminder.value),
    priority: f.priority.value,
    memo: f.memo.value,
    color: edit.color,
    starred: f.starred.checked,
  });
  if (todo && f.done.checked !== edit.wasDone) await api.toggleTodo(todo.id, edit.date);
  selected = f.date.value && !todo ? f.date.value : selected;
  closeEditor();
}

// ═════════ 필터 ═════════
function toggleFilter() {
  const pop = $('#filterPop');
  pop.hidden = !pop.hidden;
}

// ═════════ 달력 ↔ 할 일 패널 경계선 ═════════
const DEFAULT_PANEL_W = 250;
let splitterDragging = false;

// 패널은 최소 180px, 달력 쪽은 최소 320px 남기기
function clampPanelWidth(w) {
  const bodyW = $('.body').clientWidth || window.innerWidth;
  return Math.round(Math.max(180, Math.min(w, bodyW - 320)));
}

function setupSplitter() {
  const sp = $('#splitter');
  const panel = $('#todoPanel');
  let frame = 0;
  sp.addEventListener('pointerdown', (e) => {
    sp.setPointerCapture(e.pointerId);
    splitterDragging = true;
    sp.classList.add('dragging');
    document.body.classList.add('col-resizing');
  });
  sp.addEventListener('pointermove', (e) => {
    if (!splitterDragging) return;
    const right = $('.body').getBoundingClientRect().right;
    panel.style.width = clampPanelWidth(right - e.clientX) + 'px';
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(renderView);
  });
  const end = () => {
    if (!splitterDragging) return;
    splitterDragging = false;
    sp.classList.remove('dragging');
    document.body.classList.remove('col-resizing');
    api.setSettings({ todoPanelWidth: parseInt(panel.style.width, 10) });
  };
  sp.addEventListener('pointerup', end);
  sp.addEventListener('pointercancel', end);
  sp.addEventListener('dblclick', () => api.setSettings({ todoPanelWidth: DEFAULT_PANEL_W }));
}

// ═════════ 크기 조절 손잡이 ═════════
function setupGrip() {
  const grip = $('#grip');
  let start = null;
  let frame = 0;
  grip.addEventListener('pointerdown', (e) => {
    grip.setPointerCapture(e.pointerId);
    start = { x: e.screenX, y: e.screenY, w: window.outerWidth, h: window.outerHeight };
  });
  grip.addEventListener('pointermove', (e) => {
    if (!start) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => api.setSize(start.w + e.screenX - start.x, start.h + e.screenY - start.y));
  });
  const end = () => { start = null; };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

// ═════════ 설정 ═════════
const SETTING_KEYS = ['theme', 'weekStart', 'glass', 'tint', 'opacity', 'indicator', 'showHolidays', 'showGoogleEvents', 'carryOver', 'notify', 'autoStart', 'pinTop', 'lockPosition'];

function setupSettingsDialog() {
  const f = $('#settingsForm');
  for (const k of SETTING_KEYS) {
    const el = f.elements[k];
    el.addEventListener(el.type === 'range' ? 'input' : 'change', () => {
      let v = el.type === 'checkbox' ? el.checked : el.value;
      if (['tint', 'opacity', 'weekStart'].includes(k)) v = Number(v);
      if (k === 'pinTop') v = v === 'true';
      updateOutputs();
      api.setSettings({ [k]: v });
    });
  }
  $('#googleConnect').onclick = async () => {
    const id = f.clientId.value.trim();
    const secret = f.clientSecret.value.trim(); // privacy-allow
    if (id) await api.googleSetCreds({ clientId: id, clientSecret: secret || undefined });
    f.clientSecret.value = '';
    $('#googleStatus').textContent = '브라우저에서 Google 계정으로 로그인하고 권한을 허용해 주세요…';
    await api.googleConnect();
    fillGoogle();
  };
  $('#googleSyncNow').onclick = () => api.googleSync();
  $('#quitApp').onclick = () => { if (confirm('Glass Calendar를 완전히 종료할까요? 다음 부팅 때 다시 자동으로 켜집니다.')) api.quitApp(); };
  $('#googleDisconnect').onclick = async () => {
    if (confirm('Google 캘린더 연결을 해제할까요? 이 컴퓨터의 할 일은 그대로 남습니다.')) {
      await api.googleDisconnect();
      fillGoogle();
    }
  };
}

function updateOutputs() {
  const f = $('#settingsForm');
  $('#tintOut').textContent = f.tint.value + '%';
  $('#opacityOut').textContent = f.opacity.value + '%';
}

function fillGoogle() {
  const g = state.google;
  const f = $('#settingsForm');
  const st = $('#googleStatus');
  st.classList.toggle('error', !!g.error);
  if (g.error) st.textContent = g.error;
  else if (g.connected) st.textContent = `연결됨 · 할 일은 Google 캘린더의 '데스크톱 할 일' 캘린더에 저장되어 휴대폰에서도 보입니다.${g.lastSync ? ' (마지막 동기화 ' + ago(g.lastSync) + ')' : ''}`;
  else st.textContent = 'Google Cloud에서 만든 OAuth 클라이언트(데스크톱 앱) 정보를 넣고 연결하세요. 방법은 README를 참고하세요.';
  if (document.activeElement !== f.clientId) f.clientId.value = g.clientId || '';
  $('#credBox').hidden = g.connected;
  $('#googleConnect').hidden = g.connected;
  $('#googleSyncNow').hidden = !g.connected;
  $('#googleDisconnect').hidden = !g.connected;
}

function openSettings() {
  const f = $('#settingsForm');
  for (const k of SETTING_KEYS) {
    const el = f.elements[k];
    if (el.type === 'checkbox') el.checked = !!S()[k];
    else el.value = String(S()[k]);
  }
  updateOutputs();
  fillGoogle();
  if (!$('#settingsDialog').open) $('#settingsDialog').showModal();
}

init();
