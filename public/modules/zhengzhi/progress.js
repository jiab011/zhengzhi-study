/**
 * Pure progress summarizer for the `zhengzhi` study module.
 * Zero DOM access, zero side effects.
 *
 * Signature:
 *   window.ZZModuleProgress['zhengzhi'](state, moduleMeta?) =>
 *     { done, total, parts: [{ key, label, done, total }] }
 */
(function (global) {
  'use strict';

  var DEFAULT_TOTALS = {
    blanks: 836,
    pk: 519,
    mcqs: 200,
  };

  function resolveTotal(moduleMeta, key) {
    if (moduleMeta && Array.isArray(moduleMeta.stats)) {
      for (var i = 0; i < moduleMeta.stats.length; i++) {
        if (moduleMeta.stats[i] && moduleMeta.stats[i].key === key && typeof moduleMeta.stats[i].total === 'number') {
          return moduleMeta.stats[i].total;
        }
      }
    }
    return DEFAULT_TOTALS[key];
  }

  function summarizeZhengzhi(state, moduleMeta) {
    var st = state && typeof state === 'object' ? state : {};
    var blanksObj = st.blanks && typeof st.blanks === 'object' ? st.blanks : {};
    var pkObj = st.pk && typeof st.pk === 'object' ? st.pk : {};
    var mcqsObj = st.mcqs && typeof st.mcqs === 'object' ? st.mcqs : {};

    var blanksDone = 0;
    var blankKeys = Object.keys(blanksObj);
    for (var i = 0; i < blankKeys.length; i++) {
      var b = blanksObj[blankKeys[i]];
      if (b && b.graded && b.ok) blanksDone++;
    }

    var pkDone = 0;
    var pkKeys = Object.keys(pkObj);
    for (var j = 0; j < pkKeys.length; j++) {
      var p = pkObj[pkKeys[j]];
      if (p && p.mode === 'graded' && p.status === 'ok') pkDone++;
    }

    var mcqsDone = 0;
    var mcqKeys = Object.keys(mcqsObj);
    for (var k = 0; k < mcqKeys.length; k++) {
      var m = mcqsObj[mcqKeys[k]];
      if (m && m.ok) mcqsDone++;
    }

    var blanksTotal = resolveTotal(moduleMeta, 'blanks');
    var pkTotal = resolveTotal(moduleMeta, 'pk');
    var mcqsTotal = resolveTotal(moduleMeta, 'mcqs');

    blanksDone = Math.min(blanksDone, blanksTotal);
    pkDone = Math.min(pkDone, pkTotal);
    mcqsDone = Math.min(mcqsDone, mcqsTotal);

    return {
      done: blanksDone + pkDone + mcqsDone,
      total: blanksTotal + pkTotal + mcqsTotal,
      parts: [
        { key: 'blanks', label: '挖空', done: blanksDone, total: blanksTotal },
        { key: 'pk', label: '排坑', done: pkDone, total: pkTotal },
        { key: 'mcqs', label: '选择', done: mcqsDone, total: mcqsTotal },
      ],
    };
  }

  global.ZZModuleProgress = global.ZZModuleProgress || {};
  global.ZZModuleProgress.zhengzhi = summarizeZhengzhi;
})(typeof window !== 'undefined' ? window : globalThis);
