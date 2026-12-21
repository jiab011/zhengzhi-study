/**
 * 共享刷题核心 · 状态层（作答记录 / 错题本状态机 / 高亮 / 调配 / 套卷成绩单 + 本地存储 + 云端节流同步 + 体积硬闸）
 * 依赖：window.ZZApi（可选，仅登录后的云端同步）。挂载到 window.ZZQuizState。
 *
 * state 形态（docs/EXPANSION-PLAN.md §4.1）：
 *   { v: 1,
 *     ans:   { qid: { c, ok, t, n } },
 *     wrong: { qid: { n, twice, cleared, f, l } },
 *     hl:    { slotKey: { part: [ { s, e, q, rev } ] } },
 *     mix:   { plan: { catOrSubId: 题数 }, include: { zhengzhi: false, xingce: false }, onlyUnfinished: true },
 *     sessions: [ 套卷成绩单 … 最多 20 份 ],
 *     ui:    { … } }
 *
 * 错题本状态机（自动入本 + 答对移出 + 再错标二次错误）：
 *   答错（任意场景）      → 无记录则入本 { n:1, twice:false, cleared:false }；
 *                           已有记录（无论是否已移出）→ n+1、cleared=false、twice=true；
 *   答对且该题仍在错题本内 → cleared=true（移出，但保留 n，之后再错才能准确标「二次错误」）；
 *   getWrongBadge(w)       → n≥3「多次错误 ×N」 / twice||n≥2「二次错误」 / 否则「错题」。
 *
 * 体积硬闸：PUT 前测 UTF-8 字节数，> 1.6 MB 时按 t 淘汰最旧 ans（永不裁剪 wrong 与 hl），
 * 仍 > 2 MB 则提示并停止云端写入。
 */
(function (global) {
  'use strict';

  const tri = global.ZZTriMarks;
  var SOFT_LIMIT = Math.round(1.6 * 1024 * 1024);
  var HARD_LIMIT = 2 * 1024 * 1024;
  var MAX_SESSIONS = 20;
  var SYNC_DELAY = 450;      // 停手后多久同步
  var SYNC_MAX_WAIT = 4000;  // 连续作答时最长多久必须同步一次
  var PENDING_SUFFIX = '_pending';
  // Also used by the wrong book before the full simulation catalogue is loaded.
  const aliases = Object.freeze({ 'moni.OC02.4': 'moni.JS06.26', 'moni.OC02.17': 'moni.JS04.25', 'moni.QM01.27': 'moni.JS04.25' });
  var MERGED_SUFFIX = '_guest_merged';

  function isObj(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function str(v) {
    return typeof v === 'string' ? v.trim() : '';
  }

  function int(v, min, max, dflt) {
    if (typeof v !== 'number' || !isFinite(v)) return dflt;
    var n = Math.floor(v);
    if (min != null && n < min) return dflt;
    if (max != null && n > max) return dflt;
    return n;
  }

  function bool(v, dflt) {
    return typeof v === 'boolean' ? v : dflt;
  }

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  /** 自有属性判断（键来自题目 ID 等外部数据）。 */
  function hasOwn(o, k) {
    return !!o && Object.prototype.hasOwnProperty.call(o, k);
  }

  /** UTF-8 字节数（零依赖）。 */
  function byteLength(s) {
    var text = typeof s === 'string' ? s : String(s);
    if (typeof TextEncoder !== 'undefined') {
      try { return new TextEncoder().encode(text).length; } catch (e) { /* fallthrough */ }
    }
    var n = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < text.length) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }

  /** 内容签名（FNV-1a 32 位 + 字节数），用于判断两份 state 是否同一快照。 */
  function signature(json) {
    var s = typeof json === 'string' ? json : '';
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return ('0000000' + (h >>> 0).toString(16)).slice(-8) + '-' + byteLength(s);
  }

  // ---------- 归一化 ----------

  function normalizePick(v) {
    var s = str(v).toUpperCase();
    return /^[A-Z]$/.test(s) ? s : '';
  }

  function normalizeAnswer(raw, id) {
    if (!isObj(raw)) return null;
    var answer = {
      c: id.startsWith('gongji:') ? normAnswer(raw.c) : normalizePick(raw.c),
      ok: raw.ok ? 1 : 0,
      t: int(raw.t, 0, null, 0),
      n: int(raw.n, 1, null, 1)
    };
    if (raw.extra === true) answer.extra = true;
    return answer;
  }

  function normalizeWrong(raw) {
    if (!isObj(raw)) return null;
    var n = int(raw.n, 1, null, 1);
    return {
      n: n,
      twice: raw.twice === true || n >= 2,
      cleared: raw.cleared === true,
      f: int(raw.f, 0, null, 0),
      l: int(raw.l, 0, null, 0)
    };
  }

  function cloneWrong(w) {
    return { n: w.n, twice: w.twice, cleared: w.cleared, f: w.f, l: w.l };
  }

  /** 单条高亮：{ s, e, q(≤24 字原文片段), rev(文本指纹前 8 位) }；兼容旧版 [s, e]。 */
  function normalizeRange(raw) {
    var s, e, q, rev;
    if (Array.isArray(raw)) {
      s = raw[0]; e = raw[1]; q = ''; rev = '';
    } else if (isObj(raw)) {
      s = raw.s; e = raw.e; q = raw.q; rev = raw.rev;
    } else {
      return null;
    }
    if (!isNum(s) || !isNum(e)) return null;
    s = Math.floor(s); e = Math.floor(e);
    if (s < 0 || e <= s) return null;
    return {
      s: s,
      e: e,
      q: typeof q === 'string' ? q.slice(0, 24) : '',
      rev: typeof rev === 'string' ? rev.slice(0, 16) : ''
    };
  }

  /** 排序并合并相交区间（相邻但不重叠的保持独立）。 */
  function mergeRanges(ranges) {
    var list = [];
    (Array.isArray(ranges) ? ranges : []).forEach(function (r) {
      var n = normalizeRange(r);
      if (n) list.push(n);
    });
    if (list.length < 2) return list;
    list.sort(function (a, b) { return a.s - b.s || b.e - a.e; });
    var out = [list[0]];
    for (var i = 1; i < list.length; i++) {
      var cur = out[out.length - 1];
      var nx = list[i];
      if (nx.s < cur.e) {
        if (nx.e > cur.e) cur.e = nx.e;
      } else {
        out.push(nx);
      }
    }
    return out;
  }

  // Offsets from two explanation editions cannot be unioned before projection.
  // Keep their original quotations and revisions intact across normalize / guest merge.
  function mergePart(part, ranges) {
    if (part !== 'exp' && part !== 'explain') return mergeRanges(ranges);
    const unique = new Map();
    if (Array.isArray(ranges)) for (const raw of ranges) {
      const item = normalizeRange(raw);
      if (item) unique.set(JSON.stringify(item), item);
    }
    return [...unique.values()];
  }

  var PART_RE = /^[a-z][a-z0-9.]*$/i;

  function normalizeHl(raw) {
    var out = Object.create(null);
    if (!isObj(raw)) return out;
    Object.keys(raw).forEach(function (slotKey) {
      if (!slotKey || slotKey.length > 160 || /[\u0000-\u001f]/.test(slotKey)) return;
      var parts = raw[slotKey];
      if (!isObj(parts)) return;
      var clean = Object.create(null);
      Object.keys(parts).forEach(function (part) {
        if (!PART_RE.test(part)) return;
        var merged = mergePart(part, parts[part]);
        if (merged.length) clean[part] = merged;
      });
      if (Object.keys(clean).length) out[slotKey] = clean;
    });
    return out;
  }

  var PLAN_KEY_RE = /^[a-z][a-z0-9._-]{0,39}$/i;

  function normalizeMix(raw) {
    var out = { plan: Object.create(null), include: { zhengzhi: false, xingce: false }, onlyUnfinished: true };
    if (!isObj(raw)) return out;
    if (isObj(raw.plan)) {
      Object.keys(raw.plan).forEach(function (k) {
        if (!PLAN_KEY_RE.test(k)) return;
        var n = int(raw.plan[k], 1, 9999, 0);
        if (n > 0) out.plan[k] = n;
      });
    }
    if (isObj(raw.include)) {
      ['zhengzhi', 'xingce'].forEach(function (k) {
        if (typeof raw.include[k] === 'boolean') out.include[k] = raw.include[k];
      });
    }
    out.onlyUnfinished = bool(raw.preferUnseen, bool(raw.onlyUnfinished, true));
    out.preferUnseen = out.onlyUnfinished;
    return out;
  }

  function numField(raw, key) {
    var v = raw[key];
    return isNum(v) && v >= 0 ? v : null;
  }

  function normalizeSession(raw) {
    if (!isObj(raw)) return null;
    var id = str(raw.id);
    if (!id || id.length > 80) return null;
    var s = {
      id: id,
      answers: str(raw.answers).replace(/[^A-D-]/g, '-').slice(0, 500),
      paperId: str(raw.paperId).slice(0, 80),
      title: str(raw.title).slice(0, 120),
      t: int(raw.t, 0, null, 0),
      dur: numField(raw, 'dur'),
      total: numField(raw, 'total'),
      correct: numField(raw, 'correct'),
      score: numField(raw, 'score'),
      maxScore: numField(raw, 'maxScore')
    };
    var groups = Object.create(null);
    if (isObj(raw.groups)) {
      Object.keys(raw.groups).forEach(function (g) {
        var v = raw.groups[g];
        if (!isObj(v)) return;
        groups[g] = { total: numField(v, 'total') || 0, correct: numField(v, 'correct') || 0 };
      });
    }
    s.groups = groups;
    var byCat = Object.create(null);
    if (isObj(raw.byCat)) {
      Object.keys(raw.byCat).forEach(function (c) {
        if (!PLAN_KEY_RE.test(c)) return;
        var v = raw.byCat[c];
        if (!isObj(v)) return;
        byCat[c] = { total: numField(v, 'total') || 0, correct: numField(v, 'correct') || 0 };
      });
    }
    s.byCat = byCat;
    return s;
  }

  function normalizeSessions(raw) {
    var list = [];
    (Array.isArray(raw) ? raw : []).forEach(function (r) {
      var s = normalizeSession(r);
      if (s) list.push(s);
    });
    list.sort(function (a, b) { return b.t - a.t; });
    return list.slice(0, MAX_SESSIONS);
  }

  function normalizeUi(raw) {
    var out = Object.create(null);
    if (!isObj(raw)) return out;
    var n = 0;
    Object.keys(raw).forEach(function (k) {
      if (n >= 60 || !k || k.length > 40) return;
      var v = raw[k];
      if (v === null || typeof v === 'boolean' || (typeof v === 'number' && isFinite(v))) { out[k] = v; n++; }
      else if (typeof v === 'string') { out[k] = v.slice(0, 200); n++; }
    });
    return out;
  }

  // 用户修订与静态题目分离。重判只修改结果，不增加作答次数。
  function optionKeys(q) {
    var options = q.options || q.opts || {};
    return (Array.isArray(options) ? options.map(function (o, i) {
      return o && o.key || String.fromCharCode(65 + i);
    }) : Object.keys(options)).filter(function (k) { return /^[A-Z]$/.test(k); });
  }

  function multiple(q) { return q.qType === '多选' || q.type === 'multi'; }

  function normAnswer(raw, q) {
    if (typeof raw !== 'string') return '';
    var s = raw.trim().toUpperCase().replace(/[\s,，、]/g, '');
    if (!/^[A-Z]+$/.test(s) || (q && !multiple(q) && s.length !== 1)) return '';
    s = Array.from(new Set(s)).sort().join('');
    if (q && [...s].some(k => !optionKeys(q).includes(k))) return '';
    return s;
  }

  function cleanExplanation(text) {
    return typeof text === 'string' ? text.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '').slice(0, 4000) : '';
  }

  function cleanEdit(entry, q) {
    if (!isObj(entry)) return null;
    var out = {};
    var a = normAnswer(entry.answer, q);
    var e = cleanExplanation(entry.explanation);
    if (a && (!q || a !== normAnswer(q.answer))) out.answer = a;
    if (e.trim() && (!q || e !== cleanExplanation(q.explanation || q.explain))) out.explanation = e;
    if (!out.answer && !out.explanation) return null;
    if (Number.isSafeInteger(entry.updatedAt) && entry.updatedAt > 0) out.updatedAt = entry.updatedAt;
    return out;
  }

  function cleanEdits(raw) {
    var out = Object.create(null);
    if (isObj(raw)) Object.keys(raw).forEach(function (id) {
      if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(id) || id in Object.prototype) return;
      var entry = cleanEdit(raw[id]);
      if (entry) out[id] = entry;
    });
    return out;
  }

  function effective(q, edit) {
    var entry = cleanEdit(edit, q);
    if (!entry) return q;
    var copy = Object.assign({}, q);
    if (entry.answer) copy.answer = entry.answer;
    if (entry.explanation) copy.explanation = copy.explain = entry.explanation;
    return copy;
  }

  function regrade(st, id, answer) {
    var m = st.mcqs && st.mcqs[id];
    if (m && (m.pick || m.picked)) {
      m.ok = normAnswer(m.pick || m.picked) === answer;
      delete m.fixed;
      delete m.fixedAt;
    }
    var a = st.ans && st.ans[id];
    if (!a || !a.c) return;
    a.ok = normAnswer(a.c) === answer ? 1 : 0;
    var w = st.wrong[id];
    if (w) w.cleared = !!a.ok;
    else if (!a.ok) st.wrong[id] = { n: 1, twice: false, cleared: false, f: a.t, l: a.t };
  }

  function commitEdit(st, q, draft) {
    var id = q.id;
    var edits = st.mcqEdits || (st.mcqEdits = Object.create(null));
    var before = edits[id];
    var next = cleanEdit(draft, q);
    if (next) {
      next.updatedAt = Date.now();
      edits[id] = next;
      var bytes = byteLength(JSON.stringify(st));
      if (bytes > (st.ans ? SOFT_LIMIT : HARD_LIMIT) && byteLength(JSON.stringify(next)) > byteLength(JSON.stringify(before || {}))) {
        if (before) edits[id] = before;
        else delete edits[id];
        throw new Error('学习记录接近容量上限，请精简解析后再保存');
      }
    } else delete edits[id];
    var answer = normAnswer(effective(q, next).answer);
    if (answer !== normAnswer(effective(q, before).answer)) regrade(st, id, answer);
    return effective(q, next);
  }

  function mergeEdits(st, incoming) {
    var changed = false;
    Object.keys(incoming || {}).forEach(function (id) {
      var old = st.mcqEdits[id], next = incoming[id];
      if (old && (old.updatedAt || 0) >= (next.updatedAt || 0)) return;
      st.mcqEdits[id] = next;
      if (next.answer && next.answer !== (old && old.answer)) regrade(st, id, next.answer);
      changed = true;
    });
    return changed;
  }

  // 自由笔记与带引文的 expMarks 互不转换。与服务端 v1 规则对齐，删除与内容同版时删除优先。
  const MAX_MARGIN_NOTES = 2000;
  function cleanMargins(raw) {
    if (!Array.isArray(raw) && !isObj(raw)) return [];
    const safe = s => typeof s === 'string' && /^[\w.:-]{1,160}$/.test(s) &&
      s !== 'prototype' && !(s in Object.prototype);
    const byId = new Map();
    for (const [key, item] of Object.entries(raw)) {
      if (!isObj(item) || item.v !== 1 || !safe(item.id) || (!Array.isArray(raw) && key !== item.id)) continue;
      const { id, target: t, body, color, createdAt, updatedAt, deleted } = item;
      if (!Number.isSafeInteger(createdAt) || createdAt < 0 || !Number.isSafeInteger(updatedAt) || updatedAt < createdAt ||
          (deleted !== undefined && typeof deleted !== 'boolean') ||
          (color !== undefined && color !== 'amber' && color !== 'clay')) continue;
      if (!isObj(t) || t.kind !== 'margin' || !safe(t.blockId) || !safe(t.part) ||
          (t.rowId !== undefined && !safe(t.rowId)) || !Number.isFinite(t.fraction) || t.fraction < 0 || t.fraction > 1) continue;
      if (typeof body !== 'string' || body.length > 4000 || (!deleted && !body.trim()) ||
          /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(body)) continue;
      const prior = byId.get(id);
      if (!prior && byId.size >= MAX_MARGIN_NOTES) continue;
      if (prior && (prior.updatedAt > updatedAt || (prior.updatedAt === updatedAt && prior.deleted))) continue;
      const target = { kind: 'margin', blockId: t.blockId, part: t.part, fraction: t.fraction };
      if (t.rowId != null) target.rowId = t.rowId;
      const record = { v: 1, id, target, body, createdAt, updatedAt };
      if (color != null) record.color = color;
      if (deleted != null) record.deleted = deleted;
      byId.set(id, record);
    }
    return [...byId.values()];
  }

  function mergeMargins(state, incoming) {
    if (!incoming?.length) return false;
    const prior = state.marginNotes || [];
    const next = cleanMargins(prior.concat(incoming));
    if (JSON.stringify(prior) === JSON.stringify(next)) return false;
    state.marginNotes = next;
    return true;
  }

  // 合并达到上限时，尚未导入的游客记录留在原位置。
  function unmergedMargins(state, guest) {
    const ids = new Set((state.marginNotes || []).map(n => n.id));
    return (guest.marginNotes || []).filter(n => !ids.has(n.id));
  }

  function projectExplanation(id) {
    // 错题本的模拟题复练直接写回原模块，必须原样携带未展示的批注。
    const bank = global.document?.body?.dataset?.bank;
    return (bank === 'moni' || bank === 'cuoti') && !/^(?:xc-|xingce)/i.test(id);
  }
  function cleanExpMarks(raw) {
    const out = Object.create(null);
    if (!isObj(raw)) return out;
    for (const [qid, marks] of Object.entries(raw)) {
      if (!qid || qid.length > 180 || !Array.isArray(marks)) continue;
      const byId = new Map();
      for (const m of marks) {
        if (!isObj(m) || !['hl', 'note'].includes(m.kind)) continue;
        const { start, end, kind } = m;
        if (m.kind === 'note' && projectExplanation(qid)) {
          // 引文或坐标缺失时仍允许从待定位入口找回正文。投影时单独验证位置。
          if (typeof m.note === 'string' && m.note.trim()) byId.set(m, m);
          continue;
        }
        if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end <= start) continue;
        if (typeof m.q !== 'string' || end - start !== m.q.length || !m.q.trim()) continue;
        const id = typeof m.id === 'string' && m.id ? m.id.slice(0, 100) : kind + '-' + start + '-' + end;
        const mark = { start, end, kind, id, q: m.q, t: Number.isFinite(m.t) ? m.t : 0 };
        if (typeof m.expRev === 'string' && /^[a-f0-9]{8}$/.test(m.expRev)) mark.expRev = m.expRev;
        if (kind === 'note') {
          if (typeof m.note !== 'string' || !m.note.trim()) continue;
          mark.note = m.note.trim().slice(0, 2000);
          mark.noteColor = ['clay','ink','moss','wis'].includes(m.noteColor) ? m.noteColor : 'amber';
        } else mark.c = [1,2].includes(m.c) ? m.c : 0;
        if (!byId.has(id) || byId.get(id).t < mark.t) byId.set(id, mark);
      }
      if (byId.size) out[qid] = [...byId.values()];
    }
    return out;
  }

  function emptyState() {
    return {
      v: 1,
      optMarks: {},
      mcqEdits: Object.create(null),
      expMarks: Object.create(null),
      ans: Object.create(null),
      wrong: Object.create(null),
      hl: Object.create(null),
      mix: { plan: Object.create(null), include: { zhengzhi: false, xingce: false }, onlyUnfinished: true },
      sessions: [],
      ui: {}
    };
  }

  /** 任意来源（本地 / 云端 / 旧版本）的 state → 干净的标准形态；不抛错。 */
  function normalizeState(raw) {
    var st = emptyState();
    if (!isObj(raw)) return st;
    if (tri) {
      const marks = tri.snapshot(raw, 'cuoti');
      st.optMarks = marks.optMarks;
      tri.canonicalize(st.optMarks, aliases);
      if (Object.keys(marks.stmtFlags).length) st.stmtFlags = marks.stmtFlags;
    }
    st.mcqEdits = cleanEdits(raw.mcqEdits);
    st.expMarks = cleanExpMarks(raw.expMarks);
    if (raw.marginNotes) st.marginNotes = cleanMargins(raw.marginNotes);
    if (isObj(raw.ans)) {
      Object.keys(raw.ans).forEach(function (k) {
        var a = normalizeAnswer(raw.ans[k], k);
        if (a && k) st.ans[k] = a;
      });
    }
    if (isObj(raw.wrong)) {
      Object.keys(raw.wrong).forEach(function (k) {
        var w = normalizeWrong(raw.wrong[k]);
        if (w && k) st.wrong[k] = w;
      });
    }
    st.hl = normalizeHl(raw.hl);
    st.mix = normalizeMix(raw.mix);
    st.sessions = normalizeSessions(raw.sessions);
    st.ui = normalizeUi(raw.ui);
    return st;
  }

  // ---------- 错题本状态机 ----------

  /**
   * 记录一次作答并驱动错题本状态机。
   * @param {object} state
   * @param {string} qid      主 ID（canonicalId）
   * @param {string} picked   'A'|'B'|'C'|'D'
   * @param {boolean} isCorrect
   * @param {object} [ctx]    { inWrongBook: 是否在错题本内重做, now: 时间戳覆盖（测试用） }
   * @returns {object|null} { qid, picked, ok, entered, reentered, twiceNow, clearedNow,
   *                          clearedInWrongBook, wrong, prevAns, prevWrong }
   *   entered              本次答错且此前无任何错题记录（首次入本）
   *   reentered / twiceNow 此前已有错题记录（哪怕已移出）→ 本次答错触发「二次错误」
   *   clearedNow           本次答对并把活跃错题移出
   *   clearedInWrongBook   在错题本内重做答对（用于「已掌握」提示与撤回）
   *   prevWrong            本次作答前的错题条目快照（null = 原本没有），配合 restoreWrong 撤回
   */
  function recordAnswer(state, qid, picked, isCorrect, ctx) {
    var id = str(qid);
    if (!isObj(state) || !id || id === '__proto__') return null;
    var c = isObj(ctx) ? ctx : {};
    var now = isNum(c.now) ? c.now : Date.now();
    var ok = !!isCorrect;
    var pick = id.startsWith('gongji:') ? normAnswer(picked) : normalizePick(picked);

    var prevAns = isObj(state.ans[id]) ? Object.assign({}, state.ans[id]) : null;
    var prevWrong = isObj(state.wrong[id]) ? cloneWrong(state.wrong[id]) : null;

    state.ans[id] = { c: pick, ok: ok ? 1 : 0, t: now, n: (prevAns ? prevAns.n : 0) + 1 };

    if (c.extra === true) state.ans[id].extra = true;
    var entered = false;
    var reentered = false;
    var twiceNow = false;
    var clearedNow = false;
    var w = state.wrong[id];

    if (!ok) {
      if (!isObj(w)) {
        state.wrong[id] = { n: 1, twice: false, cleared: false, f: now, l: now };
        entered = true;
      } else {
        w.n = (isNum(w.n) ? w.n : 0) + 1;
        w.cleared = false;
        w.twice = true;
        w.l = now;
        reentered = true;
        twiceNow = true;
      }
    } else if (isObj(w) && !w.cleared) {
      w.cleared = true;
      w.l = now;
      clearedNow = true;
    }

    return {
      qid: id,
      picked: pick,
      ok: ok,
      now: now,
      entered: entered,
      reentered: reentered,
      twiceNow: twiceNow,
      clearedNow: clearedNow,
      clearedInWrongBook: clearedNow && c.inWrongBook === true,
      wrong: isObj(state.wrong[id]) ? cloneWrong(state.wrong[id]) : null,
      prevAns: prevAns,
      prevWrong: prevWrong
    };
  }

  /** 把错题条目恢复到某个快照（null = 删除），用于「撤回」移出操作。 */
  function restoreWrong(state, qid, snapshot) {
    var id = str(qid);
    if (!isObj(state) || !id) return false;
    if (!isObj(snapshot)) {
      if (!Object.prototype.hasOwnProperty.call(state.wrong, id)) return false;
      delete state.wrong[id];
      return true;
    }
    state.wrong[id] = cloneWrong(normalizeWrong(snapshot) || { n: 1, twice: false, cleared: false, f: Date.now(), l: Date.now() });
    return true;
  }

  function getWrong(state, qid) {
    return isObj(state) && isObj(state.wrong) && isObj(state.wrong[str(qid)]) ? state.wrong[str(qid)] : null;
  }

  /** 当前错题本（未移出）的 qid 列表。 */
  function getActiveWrongIds(state) {
    if (!isObj(state) || !isObj(state.wrong)) return [];
    return Object.keys(state.wrong).filter(function (k) { return !state.wrong[k].cleared; });
  }

  /** 当前错题本条目 [{ qid, w }]，便于排序与统计。 */
  function getActiveWrongEntries(state) {
    if (!isObj(state) || !isObj(state.wrong)) return [];
    return Object.keys(state.wrong)
      .filter(function (k) { return !state.wrong[k].cleared; })
      .map(function (k) { return { qid: k, w: state.wrong[k] }; });
  }

  function getWrongBadge(w) {
    if (!isObj(w)) return '';
    var n = isNum(w.n) ? w.n : 1;
    if (n >= 3) return '多次错误 ×' + n;
    if (w.twice || n >= 2) return '二次错误';
    return '错题';
  }

  // ---------- 合并（游客→登录 / 未同步本地记录恢复） ----------

  function sameWrong(a, b) {
    return a.n === b.n && a.twice === b.twice && a.cleared === b.cleared && a.f === b.f && a.l === b.l;
  }

  function mergeAns(A, B) {
    var out = Object.create(null);
    var changed = false;
    Object.keys(A).forEach(function (k) { out[k] = A[k]; });
    Object.keys(B).forEach(function (k) {
      var x = hasOwn(out, k) ? out[k] : null;
      var y = B[k];
      if (!x) { out[k] = y; changed = true; return; }
      var pick = x;
      if (y.t > x.t || (y.t === x.t && y.n > x.n)) pick = y;
      if (pick !== x) { out[k] = pick; changed = true; }
    });
    return { value: out, changed: changed };
  }

  function mergeWrong(A, B, mode) {
    var out = Object.create(null);
    var changed = false;
    Object.keys(A).forEach(function (k) { out[k] = A[k]; });
    Object.keys(B).forEach(function (k) {
      var x = hasOwn(out, k) ? out[k] : null;
      var y = B[k];
      if (!x) { out[k] = y; changed = true; return; }
      var n = mode === 'guest' ? x.n + y.n : Math.max(x.n, y.n);
      var m = {
        n: n,
        twice: x.twice || y.twice || n >= 2,
        cleared: mode === 'guest'
          // 两段互不相干的历史：任一侧仍在错题本内，就保留在错题本内（更严）
          ? (x.cleared && y.cleared)
          // 同一账号的新旧快照：以较新的那次为准
          : (x.l === y.l ? (x.cleared && y.cleared) : (x.l > y.l ? x.cleared : y.cleared)),
        f: Math.min(x.f, y.f),
        l: Math.max(x.l, y.l)
      };
      if (!sameWrong(m, x)) { out[k] = m; changed = true; }
    });
    return { value: out, changed: changed };
  }

  function mergeHl(A, B) {
    var out = Object.create(null);
    var changed = false;
    Object.keys(A).forEach(function (k) { out[k] = A[k]; });
    Object.keys(B).forEach(function (slot) {
      var base = hasOwn(out, slot) ? out[slot] : null;
      var add = B[slot];
      if (!base) { out[slot] = add; changed = true; return; }
      Object.keys(add).forEach(function (part) {
        var before = base[part] || [];
        var merged = mergePart(part, before.concat(add[part]));
        if (JSON.stringify(merged) !== JSON.stringify(before)) {
          if (!out[slot] || out[slot] === base) out[slot] = Object.assign(Object.create(null), base);
          out[slot][part] = merged;
          changed = true;
        }
      });
    });
    return { value: out, changed: changed };
  }

  /**
   * 把 B 叠加到 A 上（冲突时 A 优先）。
   * @param {object} a
   * @param {object} b
   * @param {'guest'|'recover'} [mode]
   *   guest  ：游客记录并入账号 —— ans 按时间戳取新，wrong 次数累加并保留更严状态，hl 去重并集；
   *   recover：同一账号「未同步的本地记录」并入云端快照 —— ans 按时间戳取新，wrong 取较严（次数取大），hl 并集。
   */
  function mergeStates(a, b, mode) {
    var A = normalizeState(a);
    var B = normalizeState(b);
    var m = mode === 'recover' ? 'recover' : 'guest';
    var ans = mergeAns(A.ans, B.ans);
    var wrong = mergeWrong(A.wrong, B.wrong, m);
    var hl = mergeHl(A.hl, B.hl);

    var mix = Object.keys(A.mix.plan).length || !Object.keys(B.mix.plan).length ? A.mix : B.mix;
    var mixChanged = JSON.stringify(mix) !== JSON.stringify(A.mix);

    var sessMap = Object.create(null);
    A.sessions.forEach(function (s) { sessMap[s.id] = s; });
    var sessChanged = false;
    B.sessions.forEach(function (s) {
      var x = sessMap[s.id];
      if (!x) { sessMap[s.id] = s; sessChanged = true; return; }
      if (s.t > x.t) { sessMap[s.id] = s; sessChanged = true; }
    });
    var sessions = normalizeSessions(Object.keys(sessMap).map(function (k) { return sessMap[k]; }));

    var ui = Object.assign(Object.create(null), B.ui, A.ui);
    var uiChanged = JSON.stringify(ui) !== JSON.stringify(A.ui);

    const expMarks = Object.assign(Object.create(null), A.expMarks);
    for (const [id, list] of Object.entries(B.expMarks)) {
      const old = expMarks[id] || [];
      if (!projectExplanation(id)) {
        expMarks[id] = [...old, ...list];
        continue;
      }
      const combined = old.slice();
      for (const mark of list) {
        if (mark.kind !== 'note') { combined.push(mark); continue; }
        const at = old.findIndex(m => m.kind === 'note' && (mark.id ? m.id === mark.id :
          JSON.stringify(m) === JSON.stringify(mark)));
        if (at < 0) combined.push(mark);
        else if ((mark.t || 0) > (combined[at].t || 0)) combined[at] = mark;
      }
      expMarks[id] = combined;
    }
    var merged = normalizeState({
      optMarks: A.optMarks, stmtFlags: A.stmtFlags,
      expMarks,
      marginNotes: A.marginNotes,
      v: 1,
      mcqEdits: A.mcqEdits,
      ans: ans.value,
      wrong: wrong.value,
      hl: hl.value,
      mix: mix,
      sessions: sessions,
      ui: ui
    });
    // Never union a stale local snapshot during recovery. Replay pending leaves at hydrate.
    const guestMarks = m === 'guest' && tri?.mergeGuest(merged, B, 'cuoti');
    const marginsChanged = mergeMargins(merged, B.marginNotes);
    var edited = mergeEdits(merged, B.mcqEdits);
    // A newer guest attempt can win even when the account's custom key wins.
    Object.keys(B.ans).forEach(function (id) {
      var answer = merged.mcqEdits[id]?.answer;
      if (answer && ans.value[id] === B.ans[id] && answer !== B.mcqEdits[id]?.answer) regrade(merged, id, answer);
    });
    return {
      merged: merged,
      changed: !!guestMarks || marginsChanged || JSON.stringify(merged.expMarks) !== JSON.stringify(A.expMarks) || edited || ans.changed || wrong.changed || hl.changed || mixChanged || sessChanged || uiChanged
    };
  }

  // ---------- 体积硬闸 ----------

  /**
   * 序列化并保证体积。超 1.6 MB 时直接修改 state：按 t 淘汰最旧 ans，直到 ≤ 1.6 MB；
   * wrong 与 hl 永不裁剪。返回 { json, bytes, evicted, overHard, trimmed }。
   */
  function enforceBudget(state, limits) {
    var soft = limits && isNum(limits.soft) ? limits.soft : SOFT_LIMIT;
    var hard = limits && isNum(limits.hard) ? limits.hard : HARD_LIMIT;
    var json = JSON.stringify(state);
    var bytes = byteLength(json);
    var evicted = 0;

    if (bytes > soft && isObj(state.ans)) {
      var keys = Object.keys(state.ans);
      // 逐条精确成本 = `"key":value` + 一个逗号；其余部分一次测得，淘汰过程无需反复序列化。
      var base = byteLength(JSON.stringify(Object.assign({}, state, { ans: Object.create(null) })));
      var cost = Object.create(null);
      var total = base;
      keys.forEach(function (k) {
        var c = byteLength(JSON.stringify(k)) + 1 + byteLength(JSON.stringify(state.ans[k])) + 1;
        cost[k] = c;
        total += c;
      });
      keys.sort(function (x, y) {
        return (state.ans[x].t - state.ans[y].t) || (x < y ? -1 : (x > y ? 1 : 0));
      });
      for (var i = 0; i < keys.length && total > soft; i++) {
        total -= cost[keys[i]];
        delete state.ans[keys[i]];
        evicted++;
      }
      json = JSON.stringify(state);
      bytes = byteLength(json);
    }

    return { json: json, bytes: bytes, evicted: evicted, overHard: bytes > hard, trimmed: evicted > 0 };
  }

  function serialize(state) {
    return enforceBudget(state).json;
  }

  // ---------- 本地存储 ----------

  function guestKey(moduleId) {
    return str(moduleId) + '_study_guest';
  }

  function userKey(moduleId, userId) {
    return str(moduleId) + '_study_user_' + String(userId);
  }

  function memoryStorage() {
    var map = {};
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null; },
      setItem: function (k, v) { map[k] = String(v); },
      removeItem: function (k) { delete map[k]; }
    };
  }

  function safeStorage() {
    try {
      var ls = global.localStorage;
      if (ls) {
        var probe = '__qz_probe__';
        ls.setItem(probe, '1');
        ls.removeItem(probe);
        return ls;
      }
    } catch (e) { /* 隐私模式等 */ }
    return memoryStorage();
  }

  function isOnline() {
    return !!global.location && (global.location.protocol === 'http:' || global.location.protocol === 'https:');
  }

  /**
   * 创建某模块的状态仓库：本地读写 + 登录后节流云端同步。
   * @param {string} moduleId
   * @param {object} [opts]
   *   api      覆盖 window.ZZApi（测试用）
   *   storage  覆盖 localStorage（测试用）
   *   now      () => 时间戳（测试用）
   *   onSync   (status) => void   status: 'local' | 'syncing' | 'ok' | 'err'
   *   onNotice (message, ms) => void  裁剪 / 同步失败等提示
   */
  function createStore(moduleId, opts) {
    var o = isObj(opts) ? opts : {};
    var id = str(moduleId);
    var api = o.api !== undefined ? o.api : (global.ZZApi || null);
    var storage = o.storage || safeStorage();
    var now = typeof o.now === 'function' ? o.now : Date.now;
    var onSync = typeof o.onSync === 'function' ? o.onSync : function () {};
    var onNotice = typeof o.onNotice === 'function' ? o.onNotice : function () {};

    var state = emptyState();
    var user = null;
    var cloudReady = false;
    var dirty = false;
    var syncTimer = null;
    var firstDirtyAt = 0;
    var seq = 0;
    var destroyed = false;
    let journal, inFlight, granted = false, fullPending = false;
    const allowed = qid => granted || !tri?.controlled(qid);
    function visible(st, allow) {
      if (!st || !tri || allow) return st;
      for (const bucket of ['optMarks', 'stmtFlags', 'ans', 'wrong', 'hl', 'drawings', 'mcqEdits', 'expMarks']) {
        for (const key of Object.keys(st[bucket] || {})) if (tri.controlled(key)) delete st[bucket][key];
      }
      for (const field of ['_triPatch', '_triFlight', '_triAfter']) {
        for (const rows of Object.values(st[field] || {})) for (const key of Object.keys(rows || {})) {
          if (tri.controlled(key)) delete rows[key];
        }
      }
      return st;
    }
    function purge(account = user) {
      if (!tri || !account) return;
      granted = false;
      visible(state, false);
      // Only touch this identity. A controlled store cannot fall back to a cached paper.
      for (const bank of ['moni', 'cuoti', 'chongci', 'xingce']) {
        const key = userKey(bank, account.id);
        try {
          if (bank === 'xingce') {
            storage.removeItem(key);
            storage.removeItem(key + PENDING_SUFFIX);
          } else {
            const raw = storage.getItem(key);
            if (!raw) continue;
            const filtered = JSON.stringify(visible(JSON.parse(raw), false));
            if (filtered !== raw) storage.setItem(key, filtered);
          }
        } catch { /* session is already invalid */ }
      }
    }
    function guestCopy() {
      // A guest has no entitlement to a controlled cache, even after a previous session.
      const key = guestKey(id);
      try {
        if (id === 'xingce') { storage.removeItem(key); return null; }
        const raw = storage.getItem(key);
        if (!raw) return null;
        const clean = visible(JSON.parse(raw), false);
        const filtered = JSON.stringify(clean);
        if (filtered !== raw) storage.setItem(key, filtered);
        return normalizeState(clean);
      } catch { return null; }
    }
    function budget() {
      // A new mark must never evict an older answer on save, retry or hydration.
      const overhead = byteLength(JSON.stringify({ optMarks: state.optMarks, stmtFlags: state.stmtFlags }));
      return enforceBudget(state, { soft: Math.min(HARD_LIMIT, SOFT_LIMIT + overhead) });
    }
    function cache() {
      const disk = journal ? journal.cache(state) : state;
      if (!fullPending && disk._triPatch) disk._triOnly = true;
      const json = JSON.stringify(disk);
      storage.setItem(activeKey(), json);
      return json;
    }
    const marks = {
      bank: id, getState: () => state, notice, limit: SOFT_LIMIT,
      enabled: () => !destroyed && (id !== 'xingce' || granted),
      save() {
        const result = save(false, true);
        return !result.localError && !result.overHard;
      }
    };

    function emit(status) {
      try { onSync(status); } catch (e) { /* UI 回调不应影响状态 */ }
    }

    function notice(msg, ms) {
      try { onNotice(msg, ms || 3600); } catch (e) { /* 同上 */ }
    }

    function activeKey() {
      return user ? userKey(id, user.id) : guestKey(id);
    }

    function loadLocal(key) {
      try {
        var raw = storage.getItem(key);
        if (raw) return normalizeState(JSON.parse(raw));
      } catch (e) { /* 损坏的 JSON 视为无记录 */ }
      return null;
    }

    function clearTimer() {
      if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
    }

    function schedule() {
      if (destroyed) return;
      var ts = Date.now();
      if (!syncTimer) {
        firstDirtyAt = ts;
        syncTimer = setTimeout(function () { syncTimer = null; flush(false); }, SYNC_DELAY);
      } else if (ts - firstDirtyAt >= SYNC_MAX_WAIT) {
        clearTimer();
        flush(false);
      }
    }

    function save(skipCloud, markOnly) {
      visible(state, granted);
      const res = markOnly ? { evicted: 0, overHard: byteLength(JSON.stringify(state)) > HARD_LIMIT } : budget();
      if (markOnly && res.overHard) return res;
      if (res.evicted > 0) {
        notice('学习记录体积接近上限，已自动清理较早的 ' + res.evicted + ' 条作答记录（错题与高亮完整保留）', 4200);
      }
      if (!skipCloud && !markOnly) fullPending = true;
      try {
        if (user && !skipCloud) storage.setItem(activeKey() + PENDING_SUFFIX, '1');
        res.json = cache();
      } catch (e) {
        res.localError = true;
        if (markOnly) return res;
        notice('本机存储写入失败（可能是浏览器隐私模式或空间已满），本次进度可能未保存', 4200);
      }
      if (res.overHard) {
        notice('学习记录体积已超过 2 MB 上限（错题与高亮不可裁剪），云端同步已暂停，请精简后重试', 4600);
        emit(user ? 'err' : 'local');
        return res;
      }
      if (!skipCloud && user && cloudReady && api && isOnline()) {
        dirty = true;
        emit('syncing');
        schedule();
      }
      return res;
    }

    function flush(keepalive) {
      if (destroyed) return Promise.resolve(false);
      clearTimer();
      if (inFlight) return inFlight;
      if (!dirty || !user || !cloudReady || !api || !isOnline()) return Promise.resolve(false);
      var my = seq;
      var res = fullPending ? budget() : { overHard: false };
      if (res.overHard) {
        dirty = true;
        emit('err');
        notice('学习记录体积已超过 2 MB 上限（错题与高亮不可裁剪），云端同步已暂停，请精简后重试', 4600);
        return Promise.resolve(false);
      }
      dirty = false;
      emit('syncing');
      const full = fullPending;
      const packet = journal?.send(state, !full);
      if (packet && tri.size({ ...packet.extra, state: packet.body }) > HARD_LIMIT) {
        dirty = true;
        emit('err');
        notice('待同步记录超出容量限制，请精简后重试');
        return Promise.resolve(false);
      }
      try { cache(); } catch { /* previous pending snapshot remains */ }
      fullPending = false;
      inFlight = api.putModuleState(id, packet?.body || state, !!keepalive, packet?.extra).then(function (r) {
        if (my !== seq || destroyed) return false;
        if (r && r.ok) {
          journal?.ack();
          try { cache(); } catch { notice('本机缓存更新失败，请刷新核对云端进度'); }
          if (!dirty) {
            try { storage.removeItem(activeKey() + PENDING_SUFFIX); } catch (e) { /* ignore */ }
          }
          emit('ok');
          return true;
        }
        notice('进度仅保存于本机，云端同步失败，请刷新核对');
        dirty = true;
        emit('err');
        return false;
      }, function () {
        if (my !== seq || destroyed) return false;
        notice('进度仅保存于本机，云端同步失败，请联网后重试');
        dirty = true;
        emit('err');
        return false;
      }).then(ok => {
        if (my !== seq || destroyed) return false;
        if (!ok && full) fullPending = true;
        inFlight = null;
        return ok && dirty ? flush(keepalive) : ok;
      });
      return inFlight;
    }

    /**
     * 按当前登录身份装载 state（登录 / 登出 / 刷新时调用）。
     * 登录：云端快照 + 本机未同步记录 + 游客记录 依次合并；游客记录并入成功后清除。
     * 登出：只读游客记录。
     */
    function hydrate(nextUser) {
      if (user && user.id !== nextUser?.id) purge();
      fullPending = false;
      journal = inFlight = null;
      var my = ++seq;
      user = nextUser && nextUser.id != null ? nextUser : null;
      granted = !!user && o.hasAccess?.() === true;
      if (!granted) purge();
      cloudReady = false;
      dirty = false;
      clearTimer();

      if (!user) {
        state = guestCopy() || emptyState();
        emit('local');
        return Promise.resolve(state);
      }

      var key = userKey(id, user.id);
      if (id === 'xingce' && tri && !granted) return Promise.resolve(state = emptyState());
      var guest = guestCopy();
      var guestSig = guest ? signature(JSON.stringify(guest)) : '';
      try {
        // 云端读取失败时，游客记录已并入本机账号副本但游客副本仍保留；记下并入的是哪一份，
        // 下次登录不再把同一份重复合并（否则错题次数会被重复累加）
        if (guest && storage.getItem(key + MERGED_SUFFIX) === guestSig) guest = null;
      } catch (e) { /* ignore */ }
      let localDraft;
      try { localDraft = JSON.parse(storage.getItem(key)); } catch {}
      var localUser = visible(loadLocal(key), granted);
      var req = api && isOnline()
        ? Promise.resolve(api.getModuleState(id)).catch(function () { return null; })
        : Promise.resolve(null);

      return req.then(function (res) {
        if (my !== seq || destroyed) return state;
        var server = res && res.ok && res.data && isObj(res.data.state) ? res.data.state : null;
        if (!server && granted) {
          purge();
          if (id === 'xingce') throw Error('无法核实访问权限，请重新登录');
        }
        visible(server, granted);
        visible(localUser, granted);
        visible(localDraft, granted);
        var base = server || localUser;
        var changed = false;

        if (server && localUser) {
          var pending = null;
          try { pending = storage.getItem(key + PENDING_SUFFIX); } catch (e) { /* ignore */ }
          if (pending && !localDraft?._triOnly) {
            var rec = mergeStates(server, localUser, 'recover');
            base = rec.merged;
            changed = rec.changed;
          }
        }

        base = normalizeState(base);
        journal = tri?.journal(id, user.id, base, localDraft, !!server, allowed);
        if (journal?.conflict) notice('另一页已更改同一标记，已保留云端版本');
        var m = mergeStates(base, guest, 'guest');
        const onlyMarks = !!journal?.changed && !changed && !m.changed;
        changed = changed || m.changed || onlyMarks;
        cloudReady = !!server;
        state = m.merged;
        if (localUser && Object.keys(localUser.ui).length) state.ui = localUser.ui;

        var saved = save(!changed, onlyMarks); // 有合并改动 → 立即同步上云；无改动 → 只落本地，不发多余的 PUT
        try {
          if (cloudReady && saved && saved.json) {
            // 游客记录已完整并入账号并落盘 → 清掉游客副本，避免下次登录重复合并
            if (storage.getItem(key) === saved.json && !saved.overHard) {
              const rest = guest && unmergedMargins(state, guest);
              const remaining = guest && tri?.remainder(state, guest, id);
              const marksLeft = remaining && Object.values(remaining).some(map => Object.keys(map).length);
              if (rest?.length || marksLeft) {
                storage.setItem(guestKey(id), JSON.stringify({ ...remaining, marginNotes: rest }));
                notice('未合并的笔记或标记已保留在游客记录中');
              } else storage.removeItem(guestKey(id));
            }
          } else if (!cloudReady && guest) {
            storage.setItem(key + MERGED_SUFFIX, guestSig);
          }
        } catch (e) { /* ignore */ }
        emit(cloudReady ? (changed ? 'syncing' : 'ok') : 'err');
        if (!cloudReady) notice('云端进度读取失败，本次仅保存在本机，请联网后刷新', 4200);
        return state;
      });
    }

    function record(qid, picked, isCorrect, ctx) {
      var r = recordAnswer(state, qid, picked, isCorrect, ctx);
      if (r) save(false);
      return r;
    }

    function restore(qid, snapshot) {
      var ok = restoreWrong(state, qid, snapshot);
      if (ok) save(false);
      return ok;
    }

    /** 清空本身份下的全部记录（重置进度）。登录状态下会把空 state 同步到云端。 */
    function resetAll() {
      state = Object.assign(emptyState(), { mcqEdits: state.mcqEdits, expMarks: state.expMarks, marginNotes: state.marginNotes });
      save(false);
      return state;
    }

    function retry() { if (user && cloudReady && dirty) flush(false); }
    function onPageHide() {
      flush(true);
    }

    function onVisibility() {
      if (global.document && global.document.visibilityState === 'hidden') flush(true);
    }

    if (global.addEventListener) {
      global.addEventListener('online', retry);
      global.addEventListener('pagehide', onPageHide);
      if (global.document && global.document.addEventListener) global.document.addEventListener('visibilitychange', onVisibility);
    }

    function destroy() {
      destroyed = true;
      seq++;
      clearTimer();
      journal = null;
      state = emptyState();
      if (global.removeEventListener) {
        global.removeEventListener('online', retry);
        global.removeEventListener('pagehide', onPageHide);
        if (global.document && global.document.removeEventListener) global.document.removeEventListener('visibilitychange', onVisibility);
      }
    }

    return {
      marks, purge,
      moduleId: id,
      get: function () { return state; },
      getUser: function () { return user; },
      isCloudReady: function () { return cloudReady; },
      hydrate: hydrate,
      setUser: hydrate,
      record: record,
      restore: restore,
      save: save,
      flush: flush,
      resetAll: resetAll,
      destroy: destroy
    };
  }

  global.ZZQuizState = {
    aliases,
    optionKeys, multiple, normAnswer, cleanEdit, cleanEdits, effective, commitEdit, mergeEdits, regrade,
    cleanMargins, mergeMargins, unmergedMargins, MAX_MARGIN_NOTES,
    SOFT_LIMIT: SOFT_LIMIT,
    HARD_LIMIT: HARD_LIMIT,
    MAX_SESSIONS: MAX_SESSIONS,
    emptyState: emptyState,
    normalizeState: normalizeState,
    recordAnswer: recordAnswer,
    restoreWrong: restoreWrong,
    getWrong: getWrong,
    getActiveWrongIds: getActiveWrongIds,
    getActiveWrongEntries: getActiveWrongEntries,
    getWrongBadge: getWrongBadge,
    mergeRanges: mergeRanges,
    mergeStates: mergeStates,
    enforceBudget: enforceBudget,
    serialize: serialize,
    byteLength: byteLength,
    guestKey: guestKey,
    userKey: userKey,
    createStore: createStore
  };
})(typeof window !== 'undefined' ? window : globalThis);
