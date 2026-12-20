/**
 * Pure progress summarizer for the `gongji` study module.
 * Zero DOM access, zero side effects, tolerates null / {} state.
 *
 * Signature:
 *   window.ZZModuleProgress['gongji'](state, moduleMeta?) =>
 *     { done, total, parts: [{ key, label, done, total }] }
 */
(function (global) {
  'use strict';

  var DEFAULT_TOTALS = {
    blanks: 1060,
    pk: 372,
    mcqs: 370,
  };

  var DEFAULT_LABELS = {
    blanks: '挖空',
    pk: '排坑',
    mcqs: '选择题',
  };

  function resolveStatMeta(moduleMeta, key) {
    if (moduleMeta && Array.isArray(moduleMeta.stats)) {
      for (var i = 0; i < moduleMeta.stats.length; i++) {
        var s = moduleMeta.stats[i];
        if (s && s.key === key) {
          var total = typeof s.total === 'number' && isFinite(s.total) && s.total >= 0
            ? Math.floor(s.total)
            : DEFAULT_TOTALS[key];
          var label = typeof s.label === 'string' && s.label.trim()
            ? s.label
            : DEFAULT_LABELS[key];
          return { total: total, label: label };
        }
      }
    }
    return { total: DEFAULT_TOTALS[key], label: DEFAULT_LABELS[key] };
  }

  function summarizeGongji(state, moduleMeta) {
    var st = state && typeof state === 'object' ? state : {};
    var blanksObj = st.blanks && typeof st.blanks === 'object' ? st.blanks : {};
    var pkObj = st.pk && typeof st.pk === 'object' ? st.pk : {};
    var mcqsObj = st.mcqs && typeof st.mcqs === 'object' ? st.mcqs : {};

    var blanksDone = 0;
    var blankKeys = Object.keys(blanksObj);
    for (var i = 0; i < blankKeys.length; i++) {
      var bk = blankKeys[i];
      if (!/^gj-(?:[a-z]{2}-u\d+-b\d+-k\d+|cb-gj-[a-z]{2}-u\d+-b\d+(?:-r\d+:c\d+)?-\d+-\d+)$/.test(bk)) continue;
      var b = blanksObj[bk];
      if (b && typeof b === 'object' && b.graded === true && b.ok === true) {
        blanksDone++;
      }
    }

    var pkDone = 0;
    var pkKeys = Object.keys(pkObj);
    for (var j = 0; j < pkKeys.length; j++) {
      if (!/^gj-[a-z]{2}-pk\d+$/.test(pkKeys[j])) continue;
      var p = pkObj[pkKeys[j]];
      if (p && typeof p === 'object' && p.mode === 'graded' && p.status === 'ok') {
        pkDone++;
      }
    }

    var mcqsDone = 0;
    var mcqKeys = Object.keys(mcqsObj);
    for (var k = 0; k < mcqKeys.length; k++) {
      if (!/^gj-q-bs-\d{3}$/.test(mcqKeys[k])) continue;
      var m = mcqsObj[mcqKeys[k]];
      if (m && typeof m === 'object' && (m.ok === true || m.fixed === true)) {
        mcqsDone++;
      }
    }

    var blanksMeta = resolveStatMeta(moduleMeta, 'blanks');
    var pkMeta = resolveStatMeta(moduleMeta, 'pk');
    var mcqsMeta = resolveStatMeta(moduleMeta, 'mcqs');

    blanksDone = Math.min(blanksDone, blanksMeta.total);
    pkDone = Math.min(pkDone, pkMeta.total);
    mcqsDone = Math.min(mcqsDone, mcqsMeta.total);

    return {
      done: blanksDone + pkDone + mcqsDone,
      total: blanksMeta.total + pkMeta.total + mcqsMeta.total,
      parts: [
        { key: 'blanks', label: blanksMeta.label, done: blanksDone, total: blanksMeta.total },
        { key: 'pk', label: pkMeta.label, done: pkDone, total: pkMeta.total },
        { key: 'mcqs', label: mcqsMeta.label, done: mcqsDone, total: mcqsMeta.total },
      ],
    };
  }

  global.ZZModuleProgress = global.ZZModuleProgress || {};
  global.ZZModuleProgress.gongji = summarizeGongji;
})(typeof window !== 'undefined' ? window : globalThis);
