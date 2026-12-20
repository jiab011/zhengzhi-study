/**
 * 共享刷题核心 · 调配组卷引擎（按配额随机抽题；资料分析「一材料多问」整组不拆）
 * 依赖：window.ZZQuizCats（可选，用于按字典顺序排配额项）。挂载到 window.ZZQuizMix。
 *
 * 输入：
 *   allPools  主库 + 可选题池。数组 = 主库；对象 = { main: [...], zhengzhi: [...], xingce: [...] }，
 *             每项可为题目数组或 { questions: [...] }。
 *   plan      { 大类ID或细分类ID: 题数 }，如 { falv: 20, 'yanyu.pianduan': 10 }
 *   state     当前模块 state（读 ans 判断未做 / 未答对，读 mix.include 与 mix.onlyUnfinished 作缺省）
 *   options   { include: { zhengzhi, xingce }, onlyUnfinished, rng, canonical }
 *
 * 规则：
 *   1. 可选题池默认不纳入：zhengzhi / xingce（以及 include 里显式列出的池）只有勾选为 true 才并入；
 *   2. onlyUnfinished（默认 true）开启时，按 未做 → 未答对 → 已答对 的优先级抽题，不足再用已答对题补齐；
 *   3. 材料组整组不拆：抽到带 materialId 的题，整组（同材料全部题，按原题序）一并纳入；
 *      剩余配额放不下整组 → 跳过该组换下一组，因此实际题数可能少于请求数，由 actualCounts 如实回显；
 *   4. 配额以「整组题数」计（不超请求总量）；组内不属于任何配额项的连带题计入 extra。
 *
 * 输出：{ questionIds, questions, groups, actualCounts, extra, requestedTotal, actualTotal,
 *        shortfalls, usedPools }
 */
(function (global) {
  'use strict';

  var OPTIONAL_POOLS = { zhengzhi: true, xingce: true };
  var POOL_TITLES = { main: '主库', zhengzhi: '政治理论', xingce: '北宋行测' };

  function isObj(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function str(v) {
    return typeof v === 'string' ? v.trim() : '';
  }

  function toQuestions(v) {
    if (Array.isArray(v)) return v;
    if (isObj(v) && Array.isArray(v.questions)) return v.questions;
    return [];
  }

  /** 清洗配额表：键为分类 ID，值为 1–9999 的整数。 */
  function normalizePlan(plan) {
    var out = Object.create(null);
    if (!isObj(plan)) return out;
    Object.keys(plan).forEach(function (k) {
      var key = str(k);
      var v = plan[k];
      if (!key || typeof v !== 'number' || !isFinite(v)) return;
      var n = Math.floor(v);
      if (n >= 1 && n <= 9999) out[key] = n;
    });
    return out;
  }

  function totalOf(plan) {
    var p = normalizePlan(plan);
    return Object.keys(p).reduce(function (sum, k) { return sum + p[k]; }, 0);
  }

  function resolveInclude(state, options) {
    var inc = Object.create(null);
    if (isObj(state) && isObj(state.mix) && isObj(state.mix.include)) {
      Object.keys(state.mix.include).forEach(function (k) { inc[k] = state.mix.include[k]; });
    }
    if (isObj(options) && isObj(options.include)) {
      Object.keys(options.include).forEach(function (k) { inc[k] = options.include[k]; });
    }
    return inc;
  }

  function isOptionalPool(key, include) {
    return !!OPTIONAL_POOLS[key] || Object.prototype.hasOwnProperty.call(include, key);
  }

  function defaultCanonical(moduleId) {
    var D = global.ZZQuizData;
    if (D && typeof D.canonical === 'function') {
      return function (qid) { return D.canonical(moduleId, qid); };
    }
    return function (qid) { return str(qid); };
  }

  /** 题池清单（供 UI 展示勾选框）：[{ key, title, count, optional, included }] */
  function availablePools(allPools, state, options) {
    var include = resolveInclude(state, options);
    var src = Array.isArray(allPools) ? { main: allPools } : (isObj(allPools) ? allPools : {});
    return Object.keys(src).map(function (key) {
      var optional = isOptionalPool(key, include);
      var count = toQuestions(src[key]).length;
      return {
        key: key,
        title: POOL_TITLES[key] || key,
        count: count,
        optional: optional,
        included: count > 0 && (!optional || include[key] === true)
      };
    });
  }

  /** 无原型字典：键是题目 ID / 材料 ID，不能落到 Object.prototype 上。 */
  function dict() {
    return Object.create(null);
  }

  function shuffle(list, rng) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      if (j > i) j = i;
      if (j < 0) j = 0;
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /**
   * 组卷。
   * @returns {object} 见文件头
   */
  function build(allPools, plan, state, options) {
    var o = isObj(options) ? options : {};
    var cleanPlan = normalizePlan(plan);
    var include = resolveInclude(state, o);
    var rng = typeof o.rng === 'function' ? o.rng : Math.random;
    var canonical = typeof o.canonical === 'function' ? o.canonical : defaultCanonical(o.moduleId || '');
    var onlyUnfinished = typeof o.onlyUnfinished === 'boolean'
      ? o.onlyUnfinished
      : isObj(state) && isObj(state.mix) && typeof state.mix.preferUnseen === 'boolean' ? state.mix.preferUnseen
      : (isObj(state) && isObj(state.mix) && typeof state.mix.onlyUnfinished === 'boolean' ? state.mix.onlyUnfinished : true);
    var ans = isObj(state) && isObj(state.ans) ? state.ans : {};

    // ---- 1. 并入题池（同 ID 去重，先到先得） ----
    var src = Array.isArray(allPools) ? { main: allPools } : (isObj(allPools) ? allPools : {});
    var questions = [];
    var seen = dict();
    var usedPools = dict();
    Object.keys(src).forEach(function (key) {
      if (isOptionalPool(key, include) && include[key] !== true) return;
      var list = toQuestions(src[key]);
      if (!list.length) return;
      var added = 0;
      list.forEach(function (q) {
        if (!isObj(q)) return;
        var id = canonical(q.id);
        if (!id || seen[id]) return;
        seen[id] = true;
        questions.push(q);
        added++;
      });
      usedPools[key] = added;
    });

    // ---- 2. 划分抽题单元：无材料题各自成单元；同 materialId 的题合成一个不可拆的组 ----
    var units = [];
    var unitByMat = dict();
    questions.forEach(function (q) {
      var mid = str(q.materialId) || null;
      if (!mid) {
        units.push({ materialId: null, questions: [q] });
        return;
      }
      if (!unitByMat[mid]) {
        unitByMat[mid] = { materialId: mid, questions: [] };
        units.push(unitByMat[mid]);
      }
      unitByMat[mid].questions.push(q);
    });

    // ---- 3. 按配额逐项抽题 ----
    var keys = Object.keys(cleanPlan);
    var C = global.ZZQuizCats;
    if (C && typeof C.orderOf === 'function') {
      keys = keys.slice().sort(function (a, b) { return C.orderOf(a) - C.orderOf(b); });
    }

    var takenUnit = dict();
    var takenQ = dict();
    var drawn = [];          // 抽中的单元，按抽中顺序
    var actualCounts = Object.create(null);
    keys.forEach(function (k) { actualCounts[k] = 0; });

    function matches(q, key) {
      return str(q.cat) === key || str(q.sub) === key;
    }

    function answerClass(q) {
      if (!onlyUnfinished) return 0;
      var id = canonical(q.id);
      var a = Object.prototype.hasOwnProperty.call(ans, id) ? ans[id] : null;
      if (!a) return 0;          // 未做
      return a.ok ? 2 : 1;       // 1 = 未答对，2 = 已答对
    }

    keys.forEach(function (key) {
      var quota = cleanPlan[key];
      var already = 0;
      var candidates = [];
      units.forEach(function (u, ui) {
        var matchCount = 0;
        var cls = 3;
        u.questions.forEach(function (q) {
          if (!matches(q, key)) return;
          matchCount++;
          var c = answerClass(q);
          if (c < cls) cls = c;
        });
        if (takenUnit[ui]) { already += matchCount; return; }
        if (matchCount > 0) candidates.push({ ui: ui, unit: u, cls: cls });
      });

      var remaining = quota - already;
      if (remaining <= 0) return;

      // 优先级分层，层内随机
      var ordered = [];
      [0, 1, 2].forEach(function (cls) {
        var layer = candidates.filter(function (c) { return c.cls === cls; });
        if (layer.length) ordered = ordered.concat(shuffle(layer, rng));
      });

      ordered.forEach(function (c) {
        if (remaining < c.unit.questions.length) return; // 放不下整组：跳过
        takenUnit[c.ui] = true;
        c.unit.questions.forEach(function (q) { takenQ[canonical(q.id)] = true; });
        drawn.push(c.unit);
        remaining -= c.unit.questions.length;
      });
    });

    // ---- 4. 汇总 ----
    var questionIds = [];
    var groups = [];
    var extra = 0;
    drawn.forEach(function (u) {
      var ids = [];
      u.questions.forEach(function (q) {
        var id = canonical(q.id);
        ids.push(id);
        questionIds.push(id);
        var hit = false;
        for (var i = 0; i < keys.length; i++) {
          if (matches(q, keys[i])) { actualCounts[keys[i]]++; hit = true; }
        }
        if (!hit) extra++;
      });
      groups.push({ materialId: u.materialId, questionIds: ids });
    });

    var requestedTotal = totalOf(cleanPlan);
    var actualTotal = questionIds.length;
    var shortfalls = keys
      .filter(function (k) { return actualCounts[k] < cleanPlan[k]; })
      .map(function (k) { return { key: k, requested: cleanPlan[k], actual: actualCounts[k] }; });

    return {
      questionIds: questionIds,
      questions: drawn.reduce(function (acc, u) { return acc.concat(u.questions); }, []),
      groups: groups,
      actualCounts: actualCounts,
      extra: extra,
      requestedTotal: requestedTotal,
      actualTotal: actualTotal,
      shortfalls: shortfalls,
      usedPools: usedPools
    };
  }

  global.ZZQuizMix = {
    OPTIONAL_POOLS: OPTIONAL_POOLS,
    POOL_TITLES: POOL_TITLES,
    normalizePlan: normalizePlan,
    totalOf: totalOf,
    availablePools: availablePools,
    build: build
  };
})(typeof window !== 'undefined' ? window : globalThis);
