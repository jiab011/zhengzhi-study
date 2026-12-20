// hub.js supplies the current account state or its local fallback.
(window.ZZModuleProgress ||= {}).xingce = (state = {}, mod = {}) => {
  const total = mod.totals?.questions ?? mod.stats?.find(x => x.key === 'questions')?.total ?? 834;
  const done = Math.min(total, Object.keys(state.ans || {}).length);
  const parts = [
    { key: 'questions', label: '已刷', done, total }
  ];
  return { done, total, parts };
};
