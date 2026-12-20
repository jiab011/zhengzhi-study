// hub.js supplies the current account state or its local fallback.
(window.ZZModuleProgress ||= {}).chongci = (state = {}, mod = {}) => {
  const total = mod.totals?.questions ?? mod.stats?.find(x => x.key === 'questions')?.total ?? 300;
  const done = Math.min(total, Object.keys(state.ans || {}).length);
  const active = Object.values(state.wrong || {}).filter(w => w && !w.cleared);
  const twice = active.filter(w => w.twice || w.n >= 2).length;
  const parts = [
    { key: 'papers', label: '完成套卷', done: new Set([
      ...(state.sessions || []).map(s => s.paperId).filter(Boolean),
      ...Object.keys(state.ui || {}).filter(k => k.startsWith('best:')).map(k => k.slice(5))
    ]).size,
      total: mod.totals?.papers ?? mod.stats?.find(x => x.key === 'papers')?.total ?? 6 },
    { key: 'questions', label: '已刷', done, total },
    { key: 'wrong', label: '错题本' + (twice ? ' · 二次错误 ' + twice : ''),
      done: active.length, total: null, href: '/chongci?view=wrongbook' }
  ];
  return { done, total, parts };
};
