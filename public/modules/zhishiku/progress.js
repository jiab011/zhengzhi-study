((global) => {
  'use strict';
  global.ZZModuleProgress ||= {};
  global.ZZModuleProgress.zhishiku = () => ({ done: 0, total: 0, parts: [] });
})(typeof window !== 'undefined' ? window : globalThis);
