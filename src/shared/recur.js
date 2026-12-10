// 날짜 계산과 반복 일정 판정. 메인 프로세스(require)와 화면(<script>) 양쪽에서 함께 씁니다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Recur = factory();
})(this, function () {
  const pad = (n) => String(n).padStart(2, '0');
  const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fmtTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const parse = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  };
  const today = () => fmt(new Date());
  const addDays = (s, n) => {
    const d = parse(s);
    d.setDate(d.getDate() + n);
    return fmt(d);
  };

  // 반복: none | daily | weekly | monthly | yearly
  function occursOn(t, ds) {
    if (!t || t.deleted) return false;
    if (!t.repeat || t.repeat === 'none') return t.date === ds;
    if (ds < t.date) return false;
    const a = parse(t.date);
    const b = parse(ds);
    switch (t.repeat) {
      case 'daily': return true;
      case 'weekly': return a.getDay() === b.getDay();
      case 'monthly': return a.getDate() === b.getDate();
      case 'yearly': return a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
      default: return false;
    }
  }

  // 반복 일정은 날짜별로 완료 여부를 따로 기록합니다.
  function isDone(t, ds) {
    if (!t.repeat || t.repeat === 'none') return !!t.done;
    return (t.doneDates || []).includes(ds);
  }

  return { pad, fmt, fmtTime, parse, today, addDays, occursOn, isDone };
});
