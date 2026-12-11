// 설정과 할 일을 JSON 파일 하나에 저장합니다. (%APPDATA%\glass-calendar\data.json)
const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = {
  theme: 'dark',          // dark | light
  glass: true,            // 흐릿한 유리(아크릴) 효과
  tint: 45,               // 배경 진하기 0~100 (낮을수록 바탕화면이 더 비침)
  opacity: 100,           // 창 전체 투명도 30~100
  indicator: 'dot',       // dot | count | off  (할 일 있는 날짜 표시)
  showHolidays: true,
  showGoogleEvents: true, // Google 기본 캘린더 일정도 달력에 표시
  carryOver: true,        // 못 끝낸 할 일을 오늘로 넘기기
  notify: true,           // 알림
  autoStart: true,        // 부팅 시 자동 실행
  weekStart: 0,           // 0 = 일요일, 1 = 월요일
  pinTop: false,          // 창 위치: true = 맨 앞(항상 위), false = 맨 뒤(바탕화면 위)
  lockPosition: false,    // 핀: 위치·크기 고정 (마우스로 못 움직이게)
  view: 'month',          // day | week | month | year | list | search
  showTodoPanel: true,    // 오른쪽 할 일 패널
  todoPanelWidth: 250,    // 할 일 패널 너비 (경계선을 끌어서 조절)
  showTodos: true,        // 달력에 할 일 표시
  showDone: true,         // 완료한 할 일도 표시
  weekNumbers: true,      // 주 번호 표시
  railLabels: true,       // 오른쪽 메뉴 글자 표시
};

class Store {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'data.json');
    this.data = { settings: { ...DEFAULT_SETTINGS }, todos: [], bounds: null, google: {} };
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = {
        ...this.data,
        ...d,
        settings: { ...DEFAULT_SETTINGS, ...(d.settings || {}) },
        todos: Array.isArray(d.todos) ? d.todos : [],
        google: d.google || {},
      };
    } catch {
      // 첫 실행이거나 파일이 없으면 기본값 사용
    }
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    clearTimeout(this.timer);
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = Store;
