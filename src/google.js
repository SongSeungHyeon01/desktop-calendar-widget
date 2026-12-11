// Google 캘린더 연동
// - 할 일은 Google 계정 안의 '데스크톱 할 일' 캘린더에 일정으로 저장됩니다 → 휴대폰 Google 캘린더 앱에서 보고 수정 가능
// - 완료한 할 일은 제목 앞에 '✓ ' 가 붙습니다 (휴대폰에서 직접 붙여도 완료로 인식)
// - 기본 캘린더의 일정과 '대한민국의 휴일' 캘린더는 읽기 전용으로 달력에 표시합니다
const http = require('http');
const crypto = require('crypto');
const { shell, safeStorage } = require('electron');
const R = require('./shared/recur');

const SCOPE = 'https://www.googleapis.com/auth/calendar';
const CAL_NAME = '데스크톱 할 일';
const HOLIDAY_CAL = 'ko.south_korea#holiday@group.v.calendar.google.com'; // privacy-allow
const API = 'https://www.googleapis.com/calendar/v3';
const DONE_MARK = /^✓\s?/;
const STAR_MARK = /^★\s?/; // 중요 표시. 휴대폰에서 제목 앞에 ★ 를 붙여도 중요로 인식

// 위젯 색상 ↔ Google 일정 색상(colorId)
const COLOR_TO_GID = { green: '10', blue: '9', orange: '6', red: '11', purple: '3', teal: '7', gray: '8' };
const GID_TO_COLOR = { 1: 'purple', 2: 'green', 3: 'purple', 4: 'red', 5: 'orange', 6: 'orange', 7: 'teal', 8: 'gray', 9: 'blue', 10: 'green', 11: 'red' };

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul';

class Google {
  constructor(store, { onChange }) {
    this.store = store;
    this.onChange = onChange;
    this.access = null;
    this.syncing = null;
    this.cache = new Map();
    this.error = null;
  }

  get g() { return this.store.data.google; }

  enc(s) {
    if (!s) return null;
    return safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : s;
  }

  dec(s) {
    if (!s) return null;
    return s.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')) : s;
  }

  hasCreds() { return !!(this.g.clientId && this.g.clientSecret); }
  connected() { return !!this.g.refreshToken; }

  status() {
    return {
      hasCreds: this.hasCreds(),
      clientId: this.g.clientId || '',
      connected: this.connected(),
      syncing: !!this.syncing,
      lastSync: this.g.lastSync || null,
      error: this.error,
    };
  }

  setError(e) {
    this.error = e ? String(e.message || e) : null;
  }

  setCreds({ clientId, clientSecret }) {
    this.g.clientId = String(clientId || '').trim();
    if (clientSecret) this.g.clientSecret = this.enc(String(clientSecret).trim()); // privacy-allow
    this.store.save();
  }

  // ───── 인증 (브라우저에서 로그인 → 127.0.0.1 로 돌아옴, PKCE) ─────
  async connect() {
    if (!this.hasCreds()) throw new Error('먼저 설정에서 Client ID와 Client Secret을 입력하세요.');
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));

    const { code, redirectUri } = await new Promise((resolve, reject) => {
      let redirectUri;
      const server = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (u.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
        const code = u.searchParams.get('state') === state ? u.searchParams.get('code') : null;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<html><body style="font-family:'Malgun Gothic',sans-serif;text-align:center;padding-top:80px">
          <h2>${code ? 'Google 캘린더가 연결되었습니다. 이 탭을 닫아도 됩니다.' : '연결에 실패했습니다. 다시 시도해 주세요.'}</h2></body></html>`);
        clearTimeout(timer);
        server.close();
        if (code) resolve({ code, redirectUri });
        else reject(new Error(u.searchParams.get('error') || '인증이 취소되었습니다.'));
      });
      const timer = setTimeout(() => { server.close(); reject(new Error('로그인 시간이 초과되었습니다.')); }, 5 * 60 * 1000);
      server.listen(0, '127.0.0.1', () => {
        redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
        const p = new URLSearchParams({
          client_id: this.g.clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: SCOPE,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
          access_type: 'offline',
          prompt: 'consent',
        });
        shell.openExternal('https://accounts.google.com/o/oauth2/v2/auth?' + p);
      });
    });

    const tok = await this.tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier });
    if (!tok.refresh_token) throw new Error('refresh token 을 받지 못했습니다. 다시 연결해 주세요.');
    this.g.refreshToken = this.enc(tok.refresh_token);
    this.access = { token: tok.access_token, exp: Date.now() + (tok.expires_in - 60) * 1000 }; // privacy-allow
    this.g.syncToken = null;
    this.error = null;
    this.store.save();
  }

  async disconnect() {
    const rt = this.dec(this.g.refreshToken);
    if (rt) {
      try {
        await fetch('https://oauth2.googleapis.com/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: rt }),
        });
      } catch { /* 오프라인이어도 로컬 연결은 끊습니다 */ }
    }
    // 일정 ID(gid)와 캘린더 ID는 남겨 둡니다. 같은 계정으로 다시 연결하면 중복 없이 이어지고,
    // 다른 계정이면 동기화 때 '없음(404)'을 확인하고 새로 만듭니다.
    this.g.refreshToken = null;
    this.g.syncToken = null;
    this.access = null;
    this.cache.clear();
    this.error = null;
    this.store.save();
  }

  async tokenRequest(params) {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.g.clientId, client_secret: this.dec(this.g.clientSecret), ...params }), // privacy-allow
    });
    const j = await res.json();
    if (!res.ok) {
      const e = new Error(j.error_description || j.error || '토큰 요청 실패');
      e.code = j.error;
      throw e;
    }
    return j;
  }

  async accessToken() {
    if (this.access && Date.now() < this.access.exp) return this.access.token;
    try {
      const j = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: this.dec(this.g.refreshToken) }); // privacy-allow
      this.access = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 }; // privacy-allow
      return j.access_token;
    } catch (e) {
      if (e.code === 'invalid_grant') {
        this.g.refreshToken = null;
        this.store.save();
        throw new Error('Google 연결이 만료되었습니다. 설정에서 다시 연결해 주세요.');
      }
      throw e;
    }
  }

  async api(method, p, { body, query } = {}) {
    const url = new URL(API + p);
    for (const [k, v] of Object.entries(query || {})) if (v != null) url.searchParams.set(k, v);
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.accessToken();
      const res = await fetch(url, {
        method,
        headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 401 && attempt === 0) { this.access = null; continue; }
      const text = await res.text();
      const j = text ? JSON.parse(text) : null;
      if (!res.ok) {
        const e = new Error((j && j.error && j.error.message) || `HTTP ${res.status}`);
        e.status = res.status;
        throw e;
      }
      return j;
    }
  }

  async listAll(p, query) {
    const items = [];
    let pageToken;
    let nextSyncToken;
    do {
      const j = await this.api('GET', p, { query: { ...query, pageToken } });
      items.push(...(j.items || []));
      pageToken = j.nextPageToken;
      nextSyncToken = j.nextSyncToken;
    } while (pageToken);
    return { items, nextSyncToken };
  }

  async ensureCalendar() {
    if (this.g.calendarId) {
      try {
        await this.api('GET', `/calendars/${encodeURIComponent(this.g.calendarId)}`);
        return this.g.calendarId;
      } catch (e) {
        if (e.status !== 404) throw e;
      }
    }
    const { items } = await this.listAll('/users/me/calendarList', { minAccessRole: 'owner' });
    const found = items.find((c) => c.summary === CAL_NAME);
    const id = found ? found.id : (await this.api('POST', '/calendars', { body: { summary: CAL_NAME, timeZone: tz() } })).id;
    if (this.g.calendarId && this.g.calendarId !== id) {
      // 다른 캘린더(다른 계정)로 바뀌었으면 모든 할 일을 다시 올립니다.
      for (const t of this.store.data.todos) t.dirty = true;
    }
    this.g.calendarId = id;
    this.g.syncToken = null;
    this.store.save();
    return id;
  }

  // ───── 할 일 ↔ 일정 변환 ─────
  toEvent(t) {
    const ev = {
      summary: (t.done && (!t.repeat || t.repeat === 'none') ? '✓ ' : '') + (t.starred ? '★ ' : '') + t.title,
      description: t.memo || '',
      colorId: COLOR_TO_GID[t.color] || COLOR_TO_GID.green,
      extendedProperties: { private: { gcPriority: t.priority || 'none', gcDoneDates: JSON.stringify(t.doneDates || []) } },
      reminders: { useDefault: false, overrides: t.time && t.reminder != null ? [{ method: 'popup', minutes: t.reminder }] : [] },
    };
    if (t.time) {
      const start = new Date(`${t.date}T${t.time}:00`);
      const end = new Date(start.getTime() + 30 * 60000);
      ev.start = { dateTime: `${t.date}T${t.time}:00`, timeZone: tz() };
      ev.end = { dateTime: `${R.fmt(end)}T${R.fmtTime(end)}:00`, timeZone: tz() };
    } else {
      ev.start = { date: t.date };
      ev.end = { date: R.addDays(t.date, 1) };
    }
    if (t.repeat && t.repeat !== 'none') ev.recurrence = ['RRULE:FREQ=' + t.repeat.toUpperCase()];
    return ev;
  }

  fromEvent(ev) {
    let title = ev.summary || '(제목 없음)';
    const done = DONE_MARK.test(title);
    title = title.replace(DONE_MARK, '');
    const starred = STAR_MARK.test(title);
    title = title.replace(STAR_MARK, '');
    let date;
    let time = null;
    if (ev.start && ev.start.date) {
      date = ev.start.date;
    } else {
      const d = new Date(ev.start.dateTime);
      date = R.fmt(d);
      time = R.fmtTime(d);
    }
    let repeat = 'none';
    const rule = (ev.recurrence || []).find((r) => r.startsWith('RRULE:'));
    if (rule) {
      const m = /FREQ=(\w+)/.exec(rule);
      repeat = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' }[m && m[1]] || 'none';
    }
    const p = (ev.extendedProperties && ev.extendedProperties.private) || {};
    let doneDates = [];
    try { doneDates = JSON.parse(p.gcDoneDates || '[]'); } catch { /* 무시 */ }
    const ov = ev.reminders && ev.reminders.overrides && ev.reminders.overrides[0];
    return {
      title,
      date,
      time,
      done,
      repeat,
      doneDates,
      reminder: ov ? ov.minutes : null,
      priority: p.gcPriority || 'none',
      memo: ev.description || '',
      color: GID_TO_COLOR[ev.colorId] || 'green',
      starred,
    };
  }

  // ───── 동기화 ─────
  sync() {
    if (!this.connected()) return Promise.resolve();
    if (!this.syncing) {
      this.syncing = this._sync()
        .then(() => { this.error = null; this.g.lastSync = Date.now(); })
        .catch((e) => { console.error('[sync]', e); this.error = e.message; })
        .finally(() => { this.syncing = null; this.cache.clear(); this.store.save(); this.onChange(); });
      this.onChange();
    }
    return this.syncing;
  }

  async _sync() {
    const cal = encodeURIComponent(await this.ensureCalendar());
    const todos = this.store.data.todos;

    // 1) 이 컴퓨터에서 바뀐 것 올리기
    for (const t of [...todos]) {
      if (t.deleted) {
        if (t.gid) {
          try { await this.api('DELETE', `/calendars/${cal}/events/${t.gid}`); } catch (e) { if (![404, 410].includes(e.status)) throw e; }
        }
        todos.splice(todos.indexOf(t), 1);
        continue;
      }
      if (!t.dirty && t.gid) continue;
      const body = this.toEvent(t);
      let res;
      if (t.gid) {
        try { res = await this.api('PUT', `/calendars/${cal}/events/${t.gid}`, { body }); } catch (e) {
          if (![404, 410].includes(e.status)) throw e;
          res = await this.api('POST', `/calendars/${cal}/events`, { body });
        }
      } else {
        res = await this.api('POST', `/calendars/${cal}/events`, { body });
      }
      t.gid = res.id;
      t.dirty = false;
    }

    // 2) 휴대폰 등 다른 곳에서 바뀐 것 내려받기
    let result;
    try {
      result = await this.listAll(`/calendars/${cal}/events`, { showDeleted: 'true', maxResults: '250', syncToken: this.g.syncToken || undefined });
    } catch (e) {
      if (e.status !== 410) throw e;
      this.g.syncToken = null;
      result = await this.listAll(`/calendars/${cal}/events`, { showDeleted: 'true', maxResults: '250' });
    }
    for (const ev of result.items) {
      if (ev.recurringEventId) continue; // 반복 일정의 개별 회차 수정은 무시
      const t = todos.find((x) => x.gid === ev.id);
      if (ev.status === 'cancelled') {
        if (t && !t.dirty) todos.splice(todos.indexOf(t), 1);
        continue;
      }
      if (!ev.start) continue;
      const fields = this.fromEvent(ev);
      const updatedAt = Date.parse(ev.updated) || Date.now();
      if (!t) todos.push({ id: crypto.randomUUID(), ...fields, gid: ev.id, createdAt: Date.parse(ev.created) || updatedAt, updatedAt, dirty: false });
      else if (!t.dirty) Object.assign(t, fields, { updatedAt });
    }
    if (result.nextSyncToken) this.g.syncToken = result.nextSyncToken;
  }

  // ───── 달력에 표시할 Google 일정 + 공휴일 (읽기 전용) ─────
  async fetchRange(from, to) {
    if (!this.connected()) return { events: [], holidays: {} };
    const key = `${from}|${to}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60000) return hit.data;

    const query = {
      timeMin: new Date(`${from}T00:00:00`).toISOString(),
      timeMax: new Date(`${R.addDays(to, 1)}T00:00:00`).toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '250',
    };
    const [primary, holi] = await Promise.all([
      this.listAll('/calendars/primary/events', query),
      this.listAll(`/calendars/${encodeURIComponent(HOLIDAY_CAL)}/events`, query).catch(() => ({ items: [] })),
    ]);

    // 일정: start~end(포함) 날짜 범위. 여러 날 일정은 달력에서 길게 이어서 그립니다.
    const events = [];
    for (const ev of primary.items) {
      if (ev.status === 'cancelled' || !ev.start) continue;
      const base = {
        id: ev.id,
        title: ev.summary || '(제목 없음)',
        color: GID_TO_COLOR[ev.colorId] || 'blue',
        location: ev.location || '',
        memo: ev.description || '',
        link: ev.htmlLink || '',
      };
      if (ev.start.date) {
        events.push({ ...base, start: ev.start.date, end: R.addDays(ev.end.date, -1), time: null, endTime: null });
      } else {
        const s = new Date(ev.start.dateTime);
        const e = new Date(ev.end.dateTime);
        events.push({ ...base, start: R.fmt(s), end: R.fmt(s), time: R.fmtTime(s), endTime: R.fmtTime(e) });
      }
    }

    const holidays = {};
    for (const ev of holi.items) {
      if (!ev.start || !ev.start.date) continue;
      const desc = ev.description || '';
      if (!/공휴일|Public holiday/i.test(desc)) continue; // 기념일(Observance)은 제외
      for (let d = ev.start.date; d < ev.end.date; d = R.addDays(d, 1)) {
        holidays[d] = holidays[d] ? `${holidays[d]}·${ev.summary}` : ev.summary;
      }
    }

    const data = { events, holidays };
    this.cache.set(key, { at: Date.now(), data });
    return data;
  }
}

module.exports = Google;
