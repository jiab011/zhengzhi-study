(window.ZZModuleProgress ||= {}).cuoti = ({ total = 0, twice = 0, bySrc = {} } = {}) => ({
  done: total, total: null, bySrc,
  parts: [{ key: 'wrong', label: '错题', done: total, total: null, twice }],
  actions: [{ kind: 'link', href: '/cuoti', label: '打开错题本' }]
});
