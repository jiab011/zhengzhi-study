// hub.js supplies the current account state or its local fallback.
(window.ZZModuleProgress ||= {}).xingce = (state = {}, mod = {}) => {
  const total = mod.totals?.questions ?? mod.stats?.find(x => x.key === 'questions')?.total ?? 834;
  const done = Math.min(total, Object.keys(state.ans || {}).length);
  const active = Object.values(state.wrong || {}).filter(w => w && !w.cleared);
  const twice = active.filter(w => w.twice || w.n >= 2).length;
  const parts = [
    { key: 'questions', label: '已刷', done, total },
    { key: 'wrong', label: '错题本' + (twice ? ' · 二次错误 ' + twice : ''),
      done: active.length, total: null, href: '/xingce?view=wrongbook' }
  ];
  return { done, total, parts };
};
