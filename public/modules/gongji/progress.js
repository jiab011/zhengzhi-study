/**
 * Pure progress summarizer for the `gongji` study module.
 * Zero DOM access, zero side effects, tolerates null / {} state.
 *
 * Signature:
 *   window.ZZModuleProgress.gongji(state, moduleMeta, privateBlanks) =>
 *     { done, total, parts: [{ key, label, done, total }] }
 */
(function (global) {
  'use strict';

  var DEFAULT_TOTALS = {
    blanks: 0,
    pk: 829,
    mcqs: 370,
  };
  var PK_LIMITS = {"fl":175,"mk":78,"zz":116,"ws":247,"sq":114,"jj":61,"gw":38};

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

  // Only IDs resolved against this account's current v2 text count. The hub
  // receives this projection without answers. A missing list never revives kXX.
  function summarizeGongji(state, moduleMeta, privateBlanks) {
    var st = state && typeof state === 'object' ? state : {};
    var blanksObj = st.blanks && typeof st.blanks === 'object' ? st.blanks : {};
    var pkObj = st.pk && typeof st.pk === 'object' ? st.pk : {};
    var mcqsObj = st.mcqs && typeof st.mcqs === 'object' ? st.mcqs : {};

    var blanksDone = 0;
    var active = privateBlanks && privateBlanks.contentVersion === 2 &&
      Array.isArray(privateBlanks.activeIds) ? privateBlanks.activeIds : [];
    var blankKeys = Array.from(new Set(active.filter(function (key) {
      if (typeof key !== 'string') return false;
      if (/^gj-cb-[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(key)) return true;
      return /^gj-cb-gj-(?:fl|mk|zz|ws|sq|jj|gw)-u\d{2}(?:-[bh]\d{2,3}(?:-r\d{2,3}:c\d+|:h:\d+|:heading|:kind|:text)?)?(?::title|:partTitle)?-\d+-\d+$/.test(key);
    })));
    for (var i = 0; i < blankKeys.length; i++) {
      var bk = blankKeys[i];
      var b = blanksObj[bk];
      if (st.contentVersion === 2 && b && b.graded === true && b.ok === true) {
        blanksDone++;
      }
    }

    var pkDone = 0;
    var pkKeys = Object.keys(pkObj);
    for (var j = 0; j < pkKeys.length; j++) {
      var match = /^gj-([a-z]{2})-pk(0[1-9]|[1-9]\d{1,2})$/.exec(pkKeys[j]);
      if (!match || !PK_LIMITS[match[1]] || Number(match[2]) > PK_LIMITS[match[1]]) continue;
      var p = pkObj[pkKeys[j]];
      if (p && typeof p === 'object' && p.mode === 'graded' && p.status === 'ok') {
        pkDone++;
      }
    }

    var mcqsDone = 0;
    var mcqKeys = Object.keys(mcqsObj);
    for (var k = 0; k < mcqKeys.length; k++) {
      if (!/^gj-q-bs-\d{3}$/.test(mcqKeys[k]) || +mcqKeys[k].slice(-3) < 1 || +mcqKeys[k].slice(-3) > 370) continue;
      var m = mcqsObj[mcqKeys[k]];
      if (m && typeof m === 'object' && (m.ok === true || m.fixed === true)) {
        mcqsDone++;
      }
    }

    var blanksMeta = resolveStatMeta(moduleMeta, 'blanks');
    var pkMeta = resolveStatMeta(moduleMeta, 'pk');
    var mcqsMeta = resolveStatMeta(moduleMeta, 'mcqs');

    blanksMeta.total = blankKeys.length;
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
