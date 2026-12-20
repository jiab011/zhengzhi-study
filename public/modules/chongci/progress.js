// hub.js supplies the current account state or its local fallback.
(window.ZZModuleProgress ||= {}).chongci = (state = {}, mod = {}) => {
  const total = mod.totals?.questions ?? mod.stats?.find(x => x.key === 'questions')?.total ?? 300;
  const done = Math.min(total, Object.keys(state.ans || {}).length);
  const parts = [
    { key: 'papers', label: '完成套卷', done: new Set([
      ...(state.sessions || []).map(s => s.paperId).filter(Boolean),
      ...Object.keys(state.ui || {}).filter(k => k.startsWith('best:')).map(k => k.slice(5))
    ]).size,
      total: mod.totals?.papers ?? mod.stats?.find(x => x.key === 'papers')?.total ?? 6 },
    { key: 'questions', label: '已刷', done, total }
  ];
  return { done, total, parts };
};
