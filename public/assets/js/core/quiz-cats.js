/**
 * 共享刷题核心 · 分类字典（模块 3/4/5 唯一真源）
 * 依赖：无。挂载到 window.ZZQuizCats。
 *
 * - 默认字典：公基 7 类 + 行测 4 大类（含细分类），与 docs/EXPANSION-PLAN.md §2 完全一致；
 * - 运行时可被 manifest.json 的 categories[] 覆盖（applyManifestCategories）：
 *   以真实题库归纳出的分类为准（尤其 ziliao / shuliang 细分类），缺省回退默认字典；
 * - 三模块共用同一份字典，保证「11 大类 / 细分类」在任何界面完全一致。
 */
(function (global) {
  'use strict';

  var GROUPS = [
    { id: 'gongji', title: '公共基础知识', short: '公基' },
    { id: 'xingce', title: '行政职业能力测验', short: '行测' }
  ];

  var DEFAULT_CATEGORIES = [
    { id: 'falv', title: '法律', group: 'gongji', subs: [] },
    { id: 'makesi', title: '马哲', group: 'gongji', subs: [] },
    { id: 'zhengzhi', title: '政治理论', group: 'gongji', subs: [] },
    { id: 'wenshi', title: '文史', group: 'gongji', subs: [] },
    { id: 'shengqing', title: '省情地理', group: 'gongji', subs: [] },
    { id: 'jingji', title: '经济', group: 'gongji', subs: [] },
    { id: 'gongwen', title: '公文', group: 'gongji', subs: [] },
    {
      id: 'yanyu', title: '言语理解', group: 'xingce',
      subs: [
        { id: 'yanyu.pianduan', title: '片段阅读' },
        { id: 'yanyu.tiankong', title: '逻辑填空' },
        { id: 'yanyu.paixu', title: '语句排序/衔接' },
        { id: 'yanyu.xijie', title: '细节判断' }
      ]
    },
    {
      id: 'luoji', title: '逻辑判断', group: 'xingce',
      subs: [
        { id: 'luoji.dingyi', title: '定义判断' },
        { id: 'luoji.leibi', title: '类比推理' },
        { id: 'luoji.xingshi', title: '形式逻辑' },
        { id: 'luoji.lunzheng', title: '论证逻辑' }
      ]
    },
    {
      id: 'ziliao', title: '资料分析', group: 'xingce',
      subs: [
        { id: 'ziliao.liang', title: '增长量' },
        { id: 'ziliao.lv', title: '增长率' },
        { id: 'ziliao.jiqi', title: '基期与现期' },
        { id: 'ziliao.bili', title: '比重与比值' },
        { id: 'ziliao.pingjun', title: '平均数与倍数' }
      ]
    },
    {
      id: 'shuliang', title: '数量关系', group: 'xingce',
      subs: [
        { id: 'shuliang.gongcheng', title: '工程问题' },
        { id: 'shuliang.xingcheng', title: '行程问题' },
        { id: 'shuliang.jingji', title: '经济利润与浓度' },
        { id: 'shuliang.jihe', title: '几何问题' },
        { id: 'shuliang.pailie', title: '排列组合与概率' },
        { id: 'shuliang.fangcheng', title: '方程与基础计算' },
        { id: 'shuliang.zuiyou', title: '最值与容斥' }
      ]
    }
  ];

  function isObj(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function str(v) {
    return typeof v === 'string' ? v.trim() : '';
  }

  function num(v) {
    return typeof v === 'number' && isFinite(v) ? v : null;
  }

  function cloneCats(list) {
    return list.map(function (c) {
      return {
        id: c.id,
        title: c.title,
        group: c.group,
        count: c.count == null ? null : c.count,
        subs: (c.subs || []).map(function (s) {
          return { id: s.id, title: s.title, count: s.count == null ? null : s.count };
        })
      };
    });
  }

  function defaultCat(id) {
    for (var i = 0; i < DEFAULT_CATEGORIES.length; i++) {
      if (DEFAULT_CATEGORIES[i].id === id) return DEFAULT_CATEGORIES[i];
    }
    return null;
  }

  function defaultSub(id) {
    for (var i = 0; i < DEFAULT_CATEGORIES.length; i++) {
      var subs = DEFAULT_CATEGORIES[i].subs;
      for (var j = 0; j < subs.length; j++) {
        if (subs[j].id === id) return subs[j];
      }
    }
    return null;
  }

  function isDefaultXingce(id) {
    var c = defaultCat(id);
    return !!c && c.group === 'xingce';
  }

  // ---- 当前生效字典（默认或 manifest 覆盖） ----
  var cats = cloneCats(DEFAULT_CATEGORIES);
  var catById = {};
  var subById = {};
  var subToCat = {};

  // 索引用无原型对象：题目数据里的 ID 若叫 constructor / toString 之类，不得命中 Object.prototype
  function reindex() {
    catById = Object.create(null);
    subById = Object.create(null);
    subToCat = Object.create(null);
    cats.forEach(function (c) {
      catById[c.id] = c;
      (c.subs || []).forEach(function (s) {
        subById[s.id] = s;
        subToCat[s.id] = c.id;
      });
    });
  }
  reindex();

  /**
   * 以 manifest.categories 为准重建字典；未提供或全部无效时保持默认字典不变。
   * @param {object|Array} manifest manifest 对象或直接的 categories 数组
   * @returns {{applied: boolean, reason?: string, count?: number, categories?: Array}}
   */
  function applyManifestCategories(manifest) {
    var list = Array.isArray(manifest) ? manifest : (isObj(manifest) ? manifest.categories : null);
    if (!Array.isArray(list) || list.length === 0) return { applied: false, reason: 'no-categories' };

    var moduleId = isObj(manifest) ? str(manifest.moduleId) : '';
    var next = [];
    var seen = Object.create(null);

    for (var i = 0; i < list.length; i++) {
      var raw = list[i];
      if (!isObj(raw)) continue;
      var id = str(raw.id);
      if (!id || seen[id]) continue;
      seen[id] = true;

      var def = defaultCat(id);
      var group;
      if (raw.group === 'gongji' || raw.group === 'xingce') group = raw.group;
      else if (def) group = def.group;
      else if (moduleId === 'xingce' || id.indexOf('.') > 0) group = 'xingce';
      else group = 'gongji';

      var cat = {
        id: id,
        title: str(raw.title) || (def ? def.title : id),
        group: group,
        count: num(raw.count),
        subs: []
      };

      var subs = Array.isArray(raw.subs) ? raw.subs : [];
      var seenSub = Object.create(null);
      for (var j = 0; j < subs.length; j++) {
        var rs = subs[j];
        var sid = typeof rs === 'string' ? str(rs) : (isObj(rs) ? str(rs.id) : '');
        if (!sid || seenSub[sid]) continue;
        seenSub[sid] = true;
        var dsub = defaultSub(sid);
        cat.subs.push({
          id: sid,
          title: (isObj(rs) && str(rs.title)) || (dsub ? dsub.title : sid),
          count: isObj(rs) ? num(rs.count) : null
        });
      }
      next.push(cat);
    }

    if (next.length === 0) return { applied: false, reason: 'empty' };
    cats = next;
    reindex();
    return { applied: true, count: next.length, categories: cloneCats(cats) };
  }

  /** 恢复默认字典。 */
  function reset() {
    cats = cloneCats(DEFAULT_CATEGORIES);
    reindex();
  }

  /** 当前字典的深拷贝（含每个大类与细分类的 count）。 */
  function list() {
    return cloneCats(cats);
  }

  function getCat(id) {
    return catById[str(id)] || null;
  }

  function getSub(id) {
    return subById[str(id)] || null;
  }

  /** 细分类所属大类 ID。 */
  function catOfSub(id) {
    return subToCat[str(id)] || null;
  }

  /** 取中文名；未知 ID 原样返回。 */
  function getLabel(catOrSubId) {
    var id = str(catOrSubId);
    if (!id) return '';
    var c = catById[id];
    if (c) return c.title;
    var s = subById[id];
    if (s) return s.title;
    return id;
  }

  /** 是否行测（接受大类 ID 或细分类 ID）。 */
  function isXingceCat(catId) {
    var id = str(catId);
    if (!id) return false;
    var c = catById[id];
    if (c) return c.group === 'xingce';
    if (subById[id]) return catById[subToCat[id]].group === 'xingce';
    return isDefaultXingce(id);
  }

  /** 'gongji' | 'xingce' | null */
  function getGroup(catId) {
    var id = str(catId);
    var c = catById[id];
    if (c) return c.group;
    if (subById[id]) return catById[subToCat[id]].group;
    var d = defaultCat(id);
    return d ? d.group : null;
  }

  function listSubs(catId) {
    var c = getCat(catId);
    return c ? c.subs.map(function (s) { return { id: s.id, title: s.title, count: s.count }; }) : [];
  }

  function listByGroup(group) {
    return list().filter(function (c) { return c.group === group; });
  }

  /** 「资料分析 · 增长」；无细分类时只返回大类名。 */
  function labelOf(catId, subId) {
    var cat = getLabel(catId);
    var sub = subId ? getLabel(subId) : '';
    if (!cat) return sub;
    if (!sub || sub === cat || sub === str(subId) && !subById[str(subId)]) return cat;
    return cat + ' · ' + sub;
  }

  /** 字典内顺序的序号（用于「按分类」排序）；未知 ID 排最后。 */
  function orderOf(id) {
    var key = str(id);
    if (catById[key]) {
      for (var i = 0; i < cats.length; i++) if (cats[i].id === key) return i;
    }
    if (subById[key]) {
      var ci = -1;
      for (var k = 0; k < cats.length; k++) if (cats[k].id === subToCat[key]) ci = k;
      for (var j = 0; j < cats[ci].subs.length; j++) if (cats[ci].subs[j].id === key) return ci + (j + 1) / 1000;
    }
    return 9999;
  }

  global.ZZQuizCats = {
    GROUPS: GROUPS,
    DEFAULT_CATEGORIES: cloneCats(DEFAULT_CATEGORIES),
    applyManifestCategories: applyManifestCategories,
    reset: reset,
    list: list,
    listByGroup: listByGroup,
    listSubs: listSubs,
    getCat: getCat,
    getSub: getSub,
    catOfSub: catOfSub,
    getLabel: getLabel,
    getGroup: getGroup,
    isXingceCat: isXingceCat,
    labelOf: labelOf,
    orderOf: orderOf
  };
})(typeof window !== 'undefined' ? window : globalThis);
