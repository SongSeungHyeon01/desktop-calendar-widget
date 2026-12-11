const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, Notification, globalShortcut, screen } = require('electron');
const path = require('path');
const crypto = require('crypto');
const Store = require('./store');
const DesktopPin = require('./desktop-pin');
const Google = require('./google');
const R = require('./shared/recur');

// 테스트용: GC_USER_DATA 를 주면 그 폴더에 데이터를 저장하고 자동 실행 등록은 건드리지 않습니다.
const TEST_MODE = !!process.env.GC_USER_DATA;
// 개발 실행(npm start)과 설치형 앱이 같은 데이터 폴더(%APPDATA%\glass-calendar)를 쓰도록 고정합니다.
// productName("Glass Calendar") 기준 폴더로 바뀌면 기존 할 일이 안 보이게 되므로 바꾸지 마세요.
app.setPath('userData', TEST_MODE ? process.env.GC_USER_DATA : path.join(app.getPath('appData'), 'glass-calendar'));

const ICON = path.join(__dirname, '..', 'assets', 'icon.png');
const FRONT_SHORTCUT = 'Control+Alt+K';

// 설치된 앱과 개발 실행(npm start)의 앱 ID를 나눕니다.
// 같으면 개발 실행이 시작 메뉴에 'Electron' 바로가기를 만들고, Windows 검색에 앱 이름이 'Electron'으로 보이게 됩니다.
app.setAppUserModelId(app.isPackaged ? 'GlassCalendar' : 'GlassCalendar.dev');

let win = null;
let tray = null;
let pin = null;
let store = null;
let google = null;
let front = false;      // 잠시 앞으로 가져온 상태
let quitting = false;
let syncTimer = null;
let lastDay = R.today();
const notified = new Set();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => bringFront());
  app.whenReady().then(init);
}

function init() {
  store = new Store(app.getPath('userData'));
  google = new Google(store, { onChange: broadcast });
  applyAutoStart();
  carryOver();
  createWindow();
  createTray();
  // Ctrl+Alt+K: 닫혀 있으면 다시 열고, 열려 있으면 맨 앞 ↔ 맨 뒤 전환 (설정에 저장)
  globalShortcut.register(FRONT_SHORTCUT, () => {
    if (!win.isVisible()) { win.showInactive(); applyPinTop(); return; }
    setSettings({ pinTop: !store.data.settings.pinTop });
  });
  setInterval(tick, 30 * 1000);
  setInterval(() => sync(), 5 * 60 * 1000);
  setTimeout(() => sync(), 3000);
}

app.on('window-all-closed', () => { /* 트레이에서 종료할 때까지 계속 실행 */ });
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (store) store.flush();
  if (pin) pin.dispose();
});

// ───────── 창 ─────────

function defaultBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1000, wa.width - 48), height = Math.min(680, wa.height - 48);
  return { width, height, x: wa.x + wa.width - width - 24, y: wa.y + 24 };
}

function validBounds(b) {
  if (!b) return defaultBounds();
  const visible = screen.getAllDisplays().some(({ workArea: w }) =>
    b.x < w.x + w.width - 40 && b.x + b.width > w.x + 40 && b.y < w.y + w.height - 40 && b.y + b.height > w.y);
  return visible ? b : defaultBounds();
}

function createWindow() {
  const s = store.data.settings;
  win = new BrowserWindow({
    ...validBounds(store.data.bounds),
    minWidth: 480,
    minHeight: store.data.collapsed ? 40 : 380,
    frame: false,
    show: false,
    skipTaskbar: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    transparent: true,
    backgroundColor: '#00000000',
    title: 'Glass Calendar',
    icon: ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.setOpacity(s.opacity / 100);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (TEST_MODE) {
    win.webContents.on('console-message', (e) => console.log(`[renderer:${e.level}] ${e.message}`));
  }

  win.once('ready-to-show', () => {
    win.showInactive();
    pin = new DesktopPin(win);
    pin.blur(!!s.glass);
    applyPinTop();
    if (store.data.collapsed) setCollapsed(true);
    applyLock();
    if (process.env.GC_START_FRONT) setFront(true);
  });
  // 맨 뒤 모드: 캘린더를 클릭하면 맨 앞으로 꺼내고, 다른 창이나 바탕화면을 클릭하면 다시 맨 뒤로 보냅니다.
  win.on('focus', () => { if (!store.data.settings.pinTop) win.moveTop(); });
  win.on('blur', () => {
    if (front) { setFront(false); return; }
    if (!store.data.settings.pinTop) setTimeout(() => pin && pin.bottom(), 30);
  });
  win.on('show', () => {
    if (!front && !store.data.settings.pinTop && !win.isFocused()) setTimeout(() => pin && pin.bottom(), 30);
  });

  const saveBounds = () => { store.data.bounds = win.getBounds(); store.save(); };
  win.on('moved', saveBounds);
  win.on('resized', saveBounds);
  win.on('close', (e) => { if (!quitting) e.preventDefault(); });
}

// 핀: 다른 창보다 항상 위에 고정 (설정에 저장되어 재부팅 후에도 유지)
function applyPinTop() {
  const on = !!store.data.settings.pinTop || front;
  win.setAlwaysOnTop(on, 'floating');
  if (!on && pin) pin.bottom();
}

// 잠금(핀): 위치·크기를 고정해서 실수로 옮겨지지 않게
function applyLock() {
  const locked = !!store.data.settings.lockPosition;
  win.setMovable(!locked);
  win.setResizable(!locked && !store.data.collapsed);
}

// 접기: 창을 상단 바 높이만 남기고 접었다가 다시 펼칩니다. (상태는 재시작 후에도 유지)
const MIN_W = 480, MIN_H = 380;
function setCollapsed(on, barHeight) {
  const b = win.getBounds();
  if (on) {
    if (!store.data.collapsed) store.data.expandedHeight = b.height;
    store.data.collapsed = true;
    store.data.collapsedHeight = Math.max(40, Math.round(barHeight || store.data.collapsedHeight || 52));
    win.setMinimumSize(MIN_W, store.data.collapsedHeight);
    win.setBounds({ x: b.x, y: b.y, width: b.width, height: store.data.collapsedHeight });
  } else {
    store.data.collapsed = false;
    win.setMinimumSize(MIN_W, MIN_H);
    win.setBounds({ x: b.x, y: b.y, width: b.width, height: Math.max(MIN_H, store.data.expandedHeight || 680) });
  }
  applyLock();
  store.data.bounds = win.getBounds();
  store.save();
  broadcast();
}

// 잠깐 앞으로 가져오기 (Ctrl+Alt+K). 다른 곳을 클릭하면 원래 상태(맨 뒤)로 돌아갑니다.
// Windows는 백그라운드에서 띄운 창에 포커스를 주지 않는 경우가 있어서 'blur' 신호가 안 올 수 있습니다.
// 그래서 앞에 있는 동안 0.5초마다 확인해서, 포커스를 잃었거나 끝내 포커스를 못 받으면(6초) 뒤로 보냅니다.
let frontTimer = null;
function setFront(on) {
  front = on;
  clearInterval(frontTimer);
  frontTimer = null;
  applyPinTop();
  if (on) {
    win.show();
    win.focus();
    const startedAt = Date.now();
    let hadFocus = false;
    frontTimer = setInterval(() => {
      if (win.isFocused()) { hadFocus = true; return; }
      if (hadFocus || Date.now() - startedAt > 6000) setFront(false);
    }, 500);
  }
  broadcast();
}

function toggleFront() { setFront(!front); }
function bringFront() { if (win) setFront(true); }

function setSettings(patch) {
  const s = store.data.settings;
  Object.assign(s, patch);
  if ('glass' in patch && pin) pin.blur(!!s.glass);
  if ('opacity' in patch) win.setOpacity(Math.min(100, Math.max(30, s.opacity)) / 100);
  if ('autoStart' in patch) applyAutoStart();
  if ('carryOver' in patch) carryOver();
  if ('pinTop' in patch) {
    if (front) { front = false; clearInterval(frontTimer); }
    applyPinTop();
    if (s.pinTop) win.showInactive();
  }
  if ('lockPosition' in patch) applyLock();
  store.save();
  updateTray();
  broadcast();
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('Glass Calendar');
  tray.on('click', bringFront);
  updateTray();
}

function updateTray() {
  if (!tray) return;
  const s = store.data.settings;
  const send = (cmd) => { bringFront(); win.webContents.send('command', cmd); };
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '맨 앞에 두기 (항상 위)', type: 'radio', checked: !!s.pinTop, click: () => setSettings({ pinTop: true }) },
    { label: '맨 뒤에 두기 (바탕화면)', type: 'radio', checked: !s.pinTop, click: () => setSettings({ pinTop: false }) },
    { label: '전환 단축키: Ctrl+Alt+K', enabled: false },
    { label: '창 열기 / 잠깐 보기', click: bringFront },
    { label: '핀: 위치·크기 고정', type: 'checkbox', checked: !!s.lockPosition, click: () => setSettings({ lockPosition: !s.lockPosition }) },
    { type: 'separator' },
    { label: '설정', click: () => send('settings') },
    { label: '지금 동기화', click: () => sync() },
    { label: '위치 초기화', click: () => { win.setBounds(defaultBounds()); store.data.bounds = null; store.save(); } },
    { type: 'separator' },
    { label: '종료', click: () => { quitting = true; app.quit(); } },
  ]));
}

function applyAutoStart() {
  if (TEST_MODE) return;
  const opts = { openAtLogin: !!store.data.settings.autoStart };
  if (!app.isPackaged) {
    // 개발 모드: electron.exe 에 이 프로젝트 폴더를 넘겨서 실행
    opts.path = process.execPath;
    opts.args = [app.getAppPath()];
  }
  app.setLoginItemSettings(opts);
}

// ───────── 상태 ─────────

function publicState() {
  return {
    settings: store.data.settings,
    todos: store.data.todos.filter((t) => !t.deleted),
    google: google.status(),
    front,
    fake: TEST_MODE && !!process.env.GC_FAKE_EVENTS,
    collapsed: !!store.data.collapsed,
  };
}

function broadcast() {
  if (win && !win.isDestroyed()) win.webContents.send('state:changed', publicState());
}

function changed() {
  store.save();
  broadcast();
  scheduleSync();
}

function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync(), 2000);
}

async function sync() {
  if (!google.connected()) return;
  await google.sync();
  broadcast();
}

// 날짜가 지났는데 못 끝낸 (반복 아닌) 할 일을 오늘로 옮깁니다.
function carryOver() {
  if (!store.data.settings.carryOver) return;
  const today = R.today();
  let moved = 0;
  for (const t of store.data.todos) {
    if (!t.deleted && (!t.repeat || t.repeat === 'none') && !t.done && t.date < today) {
      t.date = today;
      t.dirty = true;
      t.updatedAt = Date.now();
      moved++;
    }
  }
  if (moved) changed();
}

function tick() {
  const today = R.today();
  if (today !== lastDay) {
    lastDay = today;
    notified.clear();
    carryOver();
    broadcast();
  }
  if (!store.data.settings.notify || !Notification.isSupported()) return;
  const now = Date.now();
  for (const t of store.data.todos) {
    if (!t.time || t.reminder == null || !R.occursOn(t, today) || R.isDone(t, today)) continue;
    const at = new Date(`${today}T${t.time}:00`).getTime() - t.reminder * 60000;
    const key = `${t.id}|${today}`;
    if (now >= at && now - at < 5 * 60000 && !notified.has(key)) {
      notified.add(key);
      const n = new Notification({
        title: t.reminder ? `${t.reminder}분 뒤: ${t.title}` : `지금: ${t.title}`,
        body: `${t.time}${t.memo ? ' · ' + t.memo : ''}`,
        icon: ICON,
      });
      n.on('click', bringFront);
      n.show();
    }
  }
}

// ───────── IPC ─────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'yearly'];
const PRIORITIES = ['none', 'low', 'mid', 'high'];
const COLORS = ['green', 'blue', 'orange', 'red', 'purple', 'teal', 'gray'];

ipcMain.handle('state:get', () => publicState());

ipcMain.handle('todo:save', (_e, t) => {
  const title = String(t.title || '').trim().slice(0, 500);
  if (!title || !DATE_RE.test(t.date)) return;
  const clean = {
    title,
    date: t.date,
    time: TIME_RE.test(t.time || '') ? t.time : null,
    repeat: REPEATS.includes(t.repeat) ? t.repeat : 'none',
    reminder: t.reminder === null || t.reminder === '' || t.reminder === undefined ? null : Math.max(0, Number(t.reminder) || 0),
    priority: PRIORITIES.includes(t.priority) ? t.priority : 'none',
    memo: String(t.memo || '').slice(0, 5000),
    color: COLORS.includes(t.color) ? t.color : 'green',
    starred: !!t.starred,
  };
  const existing = t.id && store.data.todos.find((x) => x.id === t.id);
  if (existing) Object.assign(existing, clean, { updatedAt: Date.now(), dirty: true });
  else store.data.todos.push({ id: crypto.randomUUID(), ...clean, done: false, doneDates: [], gid: null, createdAt: Date.now(), updatedAt: Date.now(), dirty: true });
  changed();
});

ipcMain.handle('todo:delete', (_e, id) => {
  const i = store.data.todos.findIndex((x) => x.id === id);
  if (i < 0) return;
  const t = store.data.todos[i];
  if (t.gid) Object.assign(t, { deleted: true, dirty: true });
  else store.data.todos.splice(i, 1);
  changed();
});

ipcMain.handle('todo:toggle', (_e, id, date) => {
  const t = store.data.todos.find((x) => x.id === id);
  if (!t) return;
  if (!t.repeat || t.repeat === 'none') {
    t.done = !t.done;
  } else {
    const set = new Set(t.doneDates || []);
    set.has(date) ? set.delete(date) : set.add(date);
    t.doneDates = [...set].sort();
  }
  t.updatedAt = Date.now();
  t.dirty = true;
  changed();
});

// 중요(★) 표시 켜기/끄기
ipcMain.handle('todo:star', (_e, id) => {
  const t = store.data.todos.find((x) => x.id === id);
  if (!t) return;
  t.starred = !t.starred;
  t.updatedAt = Date.now();
  t.dirty = true;
  changed();
});

ipcMain.handle('settings:set', (_e, patch) => setSettings(patch));

ipcMain.handle('google:setCreds', (_e, c) => { google.setCreds(c); broadcast(); });
ipcMain.handle('google:connect', async () => {
  try {
    await google.connect();
    await google.sync();
  } catch (e) {
    google.setError(e);
  }
  broadcast();
});
ipcMain.handle('google:disconnect', async () => { await google.disconnect(); broadcast(); });
ipcMain.handle('google:sync', () => sync());
ipcMain.handle('range:get', async (_e, from, to) => {
  if (TEST_MODE && process.env.GC_FAKE_EVENTS) return fakeEvents();
  try {
    return await google.fetchRange(from, to);
  } catch (e) {
    console.error('[range]', e.message);
    return { events: [], holidays: {} };
  }
});
// 테스트용 가짜 Google 일정 (GC_FAKE_EVENTS=1 일 때만)
function fakeEvents() {
  const t = R.today();
  const ev = (id, title, s, e, time, color) => ({ id, title, start: R.addDays(t, s), end: R.addDays(t, e), time, endTime: null, color, location: '', memo: '', link: '' });
  return {
    events: [
      ev('f1', '제주 여행', 3, 7, null, 'blue'),
      ev('f2', '워크숍', -2, -1, null, 'green'),
      ev('f3', '치과 예약', 1, 1, '15:30', 'orange'),
      ev('f4', '스터디', 6, 6, '19:00', 'purple'),
    ],
    holidays: {},
  };
}

ipcMain.handle('win:front', () => toggleFront());
// X 버튼: 창만 숨기고 트레이에서 계속 실행 (트레이 아이콘·Ctrl+Alt+K로 다시 열기)
ipcMain.handle('win:close', () => {
  if (front) { front = false; clearInterval(frontTimer); }
  win.hide();
  if (tray && !store.data.closeHintShown && Notification.isSupported()) {
    store.data.closeHintShown = true;
    store.save();
    new Notification({ title: 'Glass Calendar는 트레이에서 계속 실행 중이에요', body: '트레이 아이콘이나 Ctrl+Alt+K로 다시 열 수 있어요. 완전히 끄려면 트레이 메뉴의 종료를 누르세요.', icon: ICON }).show();
  }
});
ipcMain.handle('win:collapse', (_e, barHeight) => setCollapsed(!store.data.collapsed, barHeight));
ipcMain.handle('app:quit', () => { quitting = true; app.quit(); });
// 투명 창은 Windows에서 가장자리 크기 조절이 잘 안 돼서, 오른쪽 아래 손잡이로 조절합니다.
ipcMain.handle('win:setSize', (_e, w, h) => {
  if (store.data.settings.lockPosition) return;
  win.setSize(Math.max(480, Math.round(w)), Math.max(380, Math.round(h)));
});
