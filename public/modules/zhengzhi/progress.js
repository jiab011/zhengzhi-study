/**
 * Pure progress summarizer for the `zhengzhi` study module.
 * Zero DOM access, zero side effects.
 *
 * Signature:
 *   window.ZZModuleProgress['zhengzhi'](state, moduleMeta?, blankOverrides?) =>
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

  function summarizeZhengzhi(state, moduleMeta, blankOverrides) {
    var st = state && typeof state === 'object' ? state : {};
    var blanksObj = st.blanks && typeof st.blanks === 'object' ? st.blanks : {};
    var pkObj = st.pk && typeof st.pk === 'object' ? st.pk : {};
    var mcqsObj = st.mcqs && typeof st.mcqs === 'object' ? st.mcqs : {};

    var disabledMap = blankOverrides && blankOverrides.disabled && typeof blankOverrides.disabled === 'object'
      ? blankOverrides.disabled
      : {};
    var addedMap = blankOverrides && blankOverrides.added && typeof blankOverrides.added === 'object'
      ? blankOverrides.added
      : {};

    var disabledCount = 0;
    var disabledKeys = Object.keys(disabledMap);
    for (var d = 0; d < disabledKeys.length; d++) {
      if (disabledMap[disabledKeys[d]] === true) disabledCount++;
    }

    var addedSet = {};
    var addedCount = 0;
    var addedBlocks = Object.keys(addedMap);
    for (var a = 0; a < addedBlocks.length; a++) {
      var arr = addedMap[addedBlocks[a]];
      if (!Array.isArray(arr)) continue;
      for (var ai = 0; ai < arr.length; ai++) {
        var item = arr[ai];
        if (item && typeof item.id === 'string' && !addedSet[item.id]) {
          addedSet[item.id] = true;
          addedCount++;
        }
      }
    }

    var blanksDone = 0;
    var blankKeys = Object.keys(blanksObj);
    for (var i = 0; i < blankKeys.length; i++) {
      var bk = blankKeys[i];
      if (disabledMap[bk] === true) continue;
      if (bk.indexOf('cb-') === 0 && !addedSet[bk]) continue;
      var b = blanksObj[bk];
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
      if (m && (m.ok || m.fixed === true)) mcqsDone++;
    }

    var baseBlanksTotal = resolveTotal(moduleMeta, 'blanks');
    var blanksTotal = Math.max(0, baseBlanksTotal - disabledCount + addedCount);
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
