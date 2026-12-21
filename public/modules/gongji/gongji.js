/**
 * 公共基础知识（/gongji）模块前端主逻辑
 * - 7 大板块共享完整讲义索引，按需挂载正文与练习
 * - 双视图（按单元学 / 本板块刷题）进度完全互通
 * - 消化清单（para / table 挖空 + 调挖空自定义增删 + tip 卡片 + 划词三色重点高亮 + 暖纸手账拓展笔记）
 * - 排坑手册（真/假混合判断 + ✓ 正确 + 划词替换即时判分 + 算我对 + spans 定位闪亮跳转）
 * - 选择题（单选 / 多选集合判分 / statements 分行 / 重复题折叠 / 划词批注划线高亮）
 * - 学习进度和个人自建空分别校验账号与版本，旧讲义按原始快照投影
 */
(function () {
  'use strict';

  var MODULE_ID = 'gongji';
  var GUEST_KEY = 'gongji_study_guest';
  var DEFAULT_NOTE_COLOR = 'amber';
  var VALID_NOTE_COLORS = { amber: true, clay: true, ink: true, moss: true, wis: true };
  const V2 = window.ZZGongjiV2;
  const MANIFEST_URL = '/data/gongji/manifest.json';
  const MAX_STATE_BYTES = 2 * 1024 * 1024;
  const MAX_OVERRIDES_BYTES = 524288;
  let bookIndex, versionSession, backup, ledger, versionDialog;
  const openPractice = new Set();
  const practiceUndo = new Map();
  const blankUndo = [];
  let refreshFrame = 0;

  var IS_ONLINE = location.protocol === 'http:' || location.protocol === 'https:';

  if (!IS_ONLINE) {
    var rootOffline = document.getElementById('gjContentRoot');
    if (rootOffline) {
      rootOffline.innerHTML =
        '<div class="gj-state-card is-warn" role="alert">' +
          '<div class="gj-state-title">请通过 HTTP 服务访问本模块</div>' +
          '<div class="gj-state-desc">公共基础知识按板块懒加载 JSON，请通过本地或线上 HTTP 服务打开 <code>/gongji</code>。</div>' +
        '</div>';
    }
    return;
  }

  // ===== DOM References =====
  var tabsEl = document.getElementById('gjSectionTabs');
  var globalEditBtn = document.getElementById('gjGlobalEditBtn');
  const reading = window.ZZReturnAnchor.reader;
  var draw = reading ? { isOn:() => false,registerHost(){},refresh(){},sanitizeStrokes:() => [] } : window.ZZShell.draw;
  var viewSwitchEl = document.getElementById('gjViewSwitch');
  var sectionBarEl = document.getElementById('gjSectionBar');
  var contentRoot = document.getElementById('gjContentRoot');
  var searchInput = document.getElementById('gjSearchInput');
  var searchClear = document.getElementById('gjSearchClear');
  var searchDropdown = document.createElement('div');
  searchDropdown.id = 'gjSearchDropdown';
  document.body.appendChild(searchDropdown);
  var knowledge;
  var btnReset = document.getElementById('gjBtnReset');
  var authArea = document.getElementById('authArea');
  var authModal = document.getElementById('authModal');
  const ta = window.ZZTextAnnotator;
  var pkPopover = document.getElementById('gjPkPopover');
  var pkPopTarget = document.getElementById('gjPkPopTarget');
  var pkPopInput = document.getElementById('gjPkPopInput');
  var pkPopSubmit = document.getElementById('gjPkPopSubmit');
  var pkPopClose = document.getElementById('gjPkPopClose');
  var fabTop = document.getElementById('gjFabTop');
  var toastEl = document.getElementById('gjToast');

  var statBlanksOk = document.getElementById('gjStatBlanksOk');
  var statBlanksTotal = document.getElementById('gjStatBlanksTotal');
  var statPkOk = document.getElementById('gjStatPkOk');
  var statPkTotal = document.getElementById('gjStatPkTotal');
  var statMcqsOk = document.getElementById('gjStatMcqsOk');
  var statMcqsTotal = document.getElementById('gjStatMcqsTotal');

  // ===== Runtime State =====
  var manifest = null;
  var sectionCache = new Map();       // sectionId -> parsed JSON
  var activeSectionId = 'falv';
  var activeView = 'unit';            // 'unit' | 'quiz'
  var activeSectionData = null;
  var loadSeq = 0;

  // Per-section indexes rebuilt when section changes
  var unitMap = new Map();            // unitId -> unit
  var blockMap = new Map();           // blockId -> { block, unitId, parsed }
  var slotMap = new Map();            // slotKey -> { slotKey, blockId, unitId, blockOffset, plainText }
  var unitSlotKeysMap = new Map();    // unitId -> [slotKey, ...]
  var blankMap = new Map();           // active blankId -> { id, answer, alts, slotKey, blockId, unitId, start, end, isCustom }
  var pkMap = new Map();              // pkId -> { item, unitId, groupId, num }
  var mcqMap = new Map();             // mcqId -> mcq

  // Transient UI state (not persisted)
  var openUnits = new Set();          // expanded unitIds in current section
  var globalEditMode = false;         // global 调挖空 & 文字编辑 toggle
  var editingTextSlots = new Set();   // slotKeys currently in inline text edit mode
  var editingTipBlocks = new Set();   // blockIds currently in private tip edit mode
  var multiDrafts = new Map();        // mcqId -> Set<string>
  var mcqPeekExp = new Set();         // mcqId -> user clicked "看解析" before answering
  const tri = window.ZZTriMarks;
  var quizFilter = 'all';             // 'all' | 'todo' | 'wrong' | 'multi'
  var showDuplicates = false;
  const pendingSections = new Map();
  var allSectionsPromise = null;
  var sectionSearchDocs = new Map();  // sectionId -> Array<SearchDoc>
  var globalUnitMeta = new Map();     // unitId -> { sectionId, sectionTitle, sectionOrder, unitId, unitTitle }
  var globalBlockMeta = new Map();    // blockId -> { sectionId, sectionTitle, sectionOrder, unitId, unitTitle }
  var jumpSeq = 0;
  var lastJumpFlashEl = null;
  var jumpFlashTimer = null;
  var flashTarget = null;             // { blockId, quote }
  var flashTimer = null;
  var activeNote = null;              // { mode, targetKey, slotKey, blockId, anchorScope, anchorStart, anchorEnd, quote, hlQuote, hlStart, hlEnd, editId, color, rect, isEditing }
  var activePkSel = null;             // { pkId, start, end, orig }
  var justFinishedDragSelect = false;
  var dragSelectTimer = null;

  let blankOverrides = { contentVersion: 2, added: {} };
  let overridesSyncStatus = 'local';
  let stateRevision = 0, blankRevision = 0, needsProjection = false, stateBase, blankBase, saving;
  let overridesDirty = false;

  // Auth & Sync state
  var currentUser = null;
  var authUI = null;
  var syncDirty = false;
  var cloudReady = false;
  var authSeq = 0;
  var syncTimer = null;
  var syncStatus = 'ok';              // 'ok' | 'syncing' | 'err'
  var isComposing = false;
  var toastTimer = null;

  // ===== Utilities =====
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cssEsc(s) {
    if (typeof window !== 'undefined' && window.CSS && typeof window.CSS.escape === 'function') {
      return window.CSS.escape(String(s));
    }
    return String(s).replace(/["\\]/g, '\\$&');
  }

  function showToast(msg, durationMs) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('show');
    }, durationMs || 2400);
  }

  function utf8ByteLength(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str).length;
    }
    return unescape(encodeURIComponent(str)).length;
  }

  function toHalfWidth(str) {
    var out = '';
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code === 0x3000) {
        out += ' ';
      } else if (code >= 0xFF01 && code <= 0xFF5E) {
        out += String.fromCharCode(code - 0xFEE0);
      } else {
        out += str[i];
      }
    }
    return out;
  }

  var NUM_EQUIV = {
    '零': '0', '〇': '0', '0': '0',
    '一': '1', '1': '1',
    '二': '2', '两': '2', '2': '2',
    '三': '3', '3': '3',
    '四': '4', '4': '4',
    '五': '5', '5': '5',
    '六': '6', '6': '6',
    '七': '7', '7': '7',
    '八': '8', '8': '8',
    '九': '9', '9': '9',
    '十': '10', '10': '10',
    '半': '0.5', '0.5': '0.5',
  };

  function normAnswer(raw) {
    return toHalfWidth(String(raw == null ? '' : raw))
      .trim()
      .replace(/\s+/g, '')
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/[—–－]/g, '-')
      .replace(/[、，,]/g, ',')
      .toLowerCase();
  }

  function isSingleAnswerMatch(userVal, targetVal) {
    var u = normAnswer(userVal);
    var t = normAnswer(targetVal);
    if (!u || !t) return false;
    if (u === t) return true;
    if (NUM_EQUIV[u] && NUM_EQUIV[t] && NUM_EQUIV[u] === NUM_EQUIV[t]) return true;
    if (normChineseNumsInPhrase(u) === normChineseNumsInPhrase(t)) return true;
    return false;
  }

  function normChineseNumsInPhrase(str) {
    var map = {
      '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
      '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
    };
    function parseCnNum(cn) {
      if (cn === '半') return '0.5';
      if (cn === '十') return '10';
      if (cn.length === 1 && map[cn] != null) return String(map[cn]);
      var idx = cn.indexOf('十');
      if (idx !== -1) {
        var tens = idx === 0 ? 1 : (map[cn.slice(0, idx)] || 0);
        var ones = idx === cn.length - 1 ? 0 : (map[cn.slice(idx + 1)] || 0);
        return String(tens * 10 + ones);
      }
      return cn;
    }
    return String(str || '').replace(/([一二两三四五六七八九]?十[一二三四五六七八九]?|[零〇一二两三四五六七八九半])(?=(周岁|岁|周年|年|个月|月|日|天|小时|时|分钟|分|秒|次|倍|项|条|款|级|档|届|大|人|名|元|万元|亿元|%|％))/g, function (_, num) {
      return parseCnNum(num);
    });
  }

  function pkSemNorm(raw) {
    var x = normChineseNumsInPhrase(normAnswer(raw))
      .replace(/[，。、；：！？“”‘’"'（）()【】《》—·…\-.,;:!?]/g, '');
    x = x
      .replace(/没有发生变化|没有发生改变|并未发生变化|并未发生改变|没有改变|没有变化|并未改变|并未变化|未发生变化|未发生改变|未改变|未变化|没改变|没变化|无变化|无改变|没有变|没变|未变|不变/g, '没有变')
      .replace(/第一部|第1部|首个|首部/g, '首部')
      .replace(/世界贸易组织|世贸组织/g, '世贸组织')
      .replace(/不划分|无需划分|不分/g, '不分')
      .replace(/不包括|不包含|不含/g, '不包括')
      .replace(/原则上不得|原则上不能|严禁|禁止|不得|不可以|不可|不能/g, '不得')
      .replace(/一致|一样|相同/g, '相同')
      .replace(/人民政府/g, '政府')
      .replace(/人民法院/g, '法院')
      .replace(/人民检察院/g, '检察院')
      .replace(/(夏|商|周|秦|汉|晋|隋|唐|宋|元|明|清)朝/g, '$1代');
    return x;
  }

  function normStandaloneCnNum(str) {
    if (!/^[零〇一二两三四五六七八九十半]+$/.test(str)) return str;
    if (NUM_EQUIV[str]) return NUM_EQUIV[str];
    var map = {
      '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
      '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
    };
    var idx = str.indexOf('十');
    if (idx !== -1) {
      var tens = idx === 0 ? 1 : map[str.slice(0, idx)];
      var ones = idx === str.length - 1 ? 0 : map[str.slice(idx + 1)];
      if (tens != null && ones != null) return String(tens * 10 + ones);
    }
    return str;
  }

  function stripPkLeadWords(str) {
    return String(str || '')
      .trim()
      .replace(/^(?:应改为|改为|改成|应为|应该是|应当是|须为|应是|必须|应当|应该|须|为|是)/, '')
      .replace(/[的了呢吧啊]+$/, '')
      .trim();
  }

  function stripPkBoundaryParticles(str) {
    return String(str || '')
      .trim()
      .replace(/^(?:应改为|改为|改成|应为|应是|须为|属于)/, '')
      .replace(/^[于为是的在自了着过指称属即]+/, '')
      .replace(/[于为是的在自了着过指称属即呢吧啊]+$/, '')
      .trim();
  }

  function pkLooseNorm(raw) {
    var base = normStandaloneCnNum(pkSemNorm(raw));
    if (!base) return '';
    var stripped = pkSemNorm(stripPkBoundaryParticles(raw))
      .replace(/^[于为是的在自了着过指称属即]+/, '')
      .replace(/[于为是的在自了着过指称属即]+$/, '');
    stripped = normStandaloneCnNum(stripped);
    return stripped || base;
  }

  var PK_SINGLE_CORE_RE = /^[0-9零〇一二两三四五六七八九十半夏商周秦汉晋隋唐宋元明清民国东西南北中上下左右前后内外高低大小多寡增减升降正负公私单双无非未不否禁免减轻重甲乙丙丁子丑寅卯辰巳午未申酉戌亥]$/;
  var PK_COMPOUND_SUFFIX_RE = /^[代朝国省市区县山河江海权罪法论观制型性度率期方人者点面线层级季岸都年日月天岁]/;

  function computeCharLcsDiff(a, b) {
    var s1 = String(a || '');
    var s2 = String(b || '');
    var n = s1.length;
    var m = s2.length;
    if (!n || !m || n * m > 20000) {
      return {
        aDiffs: s1 ? [{ start: 0, end: n, text: s1 }] : [],
        bDiffs: s2 ? [{ start: 0, end: m, text: s2 }] : [],
      };
    }
    var dp = new Array(n + 1);
    for (var i = 0; i <= n; i++) dp[i] = new Uint16Array(m + 1);
    for (var i2 = n - 1; i2 >= 0; i2--) {
      for (var j2 = m - 1; j2 >= 0; j2--) {
        if (s1[i2] === s2[j2]) {
          dp[i2][j2] = dp[i2 + 1][j2 + 1] + 1;
        } else {
          dp[i2][j2] = dp[i2 + 1][j2] >= dp[i2][j2 + 1] ? dp[i2 + 1][j2] : dp[i2][j2 + 1];
        }
      }
    }
    var inA = new Uint8Array(n);
    var inB = new Uint8Array(m);
    var ia = 0, ib = 0;
    while (ia < n && ib < m) {
      if (s1[ia] === s2[ib]) {
        inA[ia] = 1;
        inB[ib] = 1;
        ia++;
        ib++;
      } else if (dp[ia + 1][ib] >= dp[ia][ib + 1]) {
        ia++;
      } else {
        ib++;
      }
    }
    function collect(str, matched) {
      var spans = [];
      var idx = 0;
      while (idx < str.length) {
        if (matched[idx]) { idx++; continue; }
        var st = idx;
        while (idx < str.length && !matched[idx]) idx++;
        spans.push({ start: st, end: idx, text: str.slice(st, idx) });
      }
      return spans;
    }
    return { aDiffs: collect(s1, inA), bDiffs: collect(s2, inB) };
  }

  function expandDiffSpanKeywords(str, span) {
    var out = [];
    var raw = str.slice(span.start, span.end);
    if (raw) out.push(raw);
    if (/\d/.test(raw)) {
      var ns = span.start;
      var ne = span.end;
      while (ns > 0 && /[0-9.]/.test(str[ns - 1])) ns--;
      while (ne < str.length && /[0-9.]/.test(str[ne])) ne++;
      var numStr = str.slice(ns, ne);
      if (numStr) out.push(numStr);
      var tail = str.slice(ne).match(/^(?:周岁|岁|周年|年|个月|月|日|天|小时|时|分钟|分|秒|次|倍|项|条|款|级|档|届|大|人|名|元|万元|亿元|%|％|米|千米|公里|万|亿)/);
      if (tail) out.push(numStr + tail[0]);
    }
    if (raw.length === 1) {
      if (span.end < str.length && PK_COMPOUND_SUFFIX_RE.test(str[span.end])) {
        out.push(str.slice(span.start, span.end + 1));
      }
      if (span.start > 0 && /[一-龥]/.test(str[span.start - 1]) && !/[于为是的在自了着过指称属即，。、；：]/.test(str[span.start - 1])) {
        out.push(str.slice(span.start - 1, span.end));
      }
    }
    return out;
  }

  function isValidPkKeyword(kw, allowExplicitSingle) {
    if (!kw) return false;
    if (kw.length >= 2) return true;
    return !!allowExplicitSingle || PK_SINGLE_CORE_RE.test(kw);
  }

  function isPkValueMatch(userVal, targetVal) {
    if (isSingleAnswerMatch(userVal, targetVal)) return true;
    var uSem = pkSemNorm(userVal);
    var tSem = pkSemNorm(targetVal);
    if (!uSem || !tSem) return false;
    if (uSem === tSem) return true;
    var uLoose = pkLooseNorm(userVal);
    var tLoose = pkLooseNorm(targetVal);
    if (uLoose && tLoose && uLoose === tLoose) return true;
    var uCore = pkSemNorm(stripPkLeadWords(userVal));
    var tCore = pkSemNorm(stripPkLeadWords(targetVal));
    if (uCore && tCore && uCore === tCore) return true;
    return false;
  }

  function getMinimalCoreCorrection(origSpan, corr) {
    var a = String(origSpan || '');
    var b = String(corr || '');
    var pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    var suf = 0;
    while (suf < a.length - pre && suf < b.length - pre &&
      a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    return {
      pre: pre,
      suf: suf,
      minOrig: a.slice(pre, a.length - suf),
      minCorr: b.slice(pre, b.length - suf),
    };
  }

  function gradeBlankValue(blankInfo, userVal) {
    var candidates = [blankInfo.answer].concat(Array.isArray(blankInfo.alts) ? blankInfo.alts : []);
    for (var i = 0; i < candidates.length; i++) {
      if (isSingleAnswerMatch(userVal, candidates[i])) {
        return { ok: true, matched: candidates[i] };
      }
    }
    return { ok: false, matched: blankInfo.answer };
  }

  function normMcqAnswer(ans) {
    var letters = String(ans == null ? '' : ans)
      .toUpperCase()
      .replace(/[^A-Z]/g, '')
      .split('');
    var uniq = [];
    for (var i = 0; i < letters.length; i++) {
      if (uniq.indexOf(letters[i]) === -1) uniq.push(letters[i]);
    }
    uniq.sort();
    return uniq.join('');
  }

  function getMcqOptionsList(q) {
    if (Array.isArray(q.options)) {
      return q.options.map(function (o) {
        return { key: String(o.key || '').toUpperCase(), text: String(o.text == null ? '' : o.text) };
      });
    }
    if (q.options && typeof q.options === 'object') {
      return ['A', 'B', 'C', 'D', 'E', 'F'].filter(function (k) {
        return q.options[k] != null;
      }).map(function (k) {
        return { key: k, text: String(q.options[k]) };
      });
    }
    return [];
  }

  // Character-level LCS diff for wrong blank feedback
  function buildInlineDiffHtml(userRaw, targetRaw) {
    var uStr = String(userRaw || '').trim();
    var tStr = String(targetRaw || '').trim();
    var u = Array.from(uStr);
    var t = Array.from(tStr);
    if (u.length === 0) return '<span class="gj-d-miss">' + esc(tStr) + '</span>';

    var m = u.length;
    var n = t.length;
    var dp = [];
    for (var r = 0; r <= m; r++) dp.push(new Int16Array(n + 1));
    for (var i = m - 1; i >= 0; i--) {
      for (var j = n - 1; j >= 0; j--) {
        if (normAnswer(u[i]) === normAnswer(t[j])) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }

    var ops = [];
    var pi = 0, pj = 0;
    while (pi < m && pj < n) {
      if (normAnswer(u[pi]) === normAnswer(t[pj])) {
        ops.push({ type: 'eq', ch: t[pj] });
        pi++; pj++;
      } else if (dp[pi + 1][pj] >= dp[pi][pj + 1]) {
        ops.push({ type: 'del', ch: u[pi++] });
      } else {
        ops.push({ type: 'ins', ch: t[pj++] });
      }
    }
    while (pi < m) ops.push({ type: 'del', ch: u[pi++] });
    while (pj < n) ops.push({ type: 'ins', ch: t[pj++] });

    var html = '';
    var idx = 0;
    while (idx < ops.length) {
      if (ops[idx].type === 'eq') {
        var eqBuf = '';
        while (idx < ops.length && ops[idx].type === 'eq') eqBuf += ops[idx++].ch;
        html += '<span class="gj-d-ok">' + esc(eqBuf) + '</span>';
      } else {
        var delBuf = '', insBuf = '';
        while (idx < ops.length && ops[idx].type !== 'eq') {
          if (ops[idx].type === 'del') delBuf += ops[idx].ch;
          else insBuf += ops[idx].ch;
          idx++;
        }
        if (delBuf) html += '<span class="gj-d-wrong">' + esc(delBuf) + '</span>';
        if (insBuf) html += '<span class="gj-d-miss">' + esc(insBuf) + '</span>';
      }
    }
    return html;
  }

  function blankWidthEm(answer, userVal) {
    var base = Math.max(Array.from(String(answer || '')).length + 1.4, 4.0);
    var typed = userVal ? Array.from(String(userVal)).length + 1.5 : 0;
    return Math.min(22, Math.max(base, typed)).toFixed(1) + 'em';
  }

  // ===== State Normalization, Merge & Persistence =====
  function normNoteColor(c) {
    return (typeof c === 'string' && VALID_NOTE_COLORS[c]) ? c : DEFAULT_NOTE_COLOR;
  }

  function emptyState() {
    return {
      v: 1, contentVersion: 2, lectureView: 'official', personalEdits: {},
      blanks: {},
      pk: {},
      optMarks: {}, pkMarks: {}, stmtFlags: {},
      mcqs: {},
      mcqEdits: {},
      hl: {},
      notes: {},
      mcqMarks: {},
      marginNotes: [],
      tipEdits: {},
      textEdits: {},
      drawings: {},
      ui: { section: 'falv', view: 'unit', unitId: '' },
    };
  }

  // Snapshot before normalising. Never evict highlights, private edits, or unknown fields to make a PUT fit.
  function normalizeState(value) {
    const raw = structuredClone(value || {});
    const { optMarks, pkMarks } = tri.snapshot(raw, 'gongji');
    const ui = raw.ui || {};
    const normalized = { ...emptyState(), ...raw };
    for (const field of ['pk', 'blanks', 'mcqs', 'mcqEdits', 'textEdits', 'personalEdits', 'tipEdits', 'notes', 'mcqMarks', 'hl', 'drawings']) {
      const data = raw[field];
      normalized[field] = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    }
    return {
      ...normalized,
      optMarks, pkMarks,
      stmtFlags: raw.stmtFlags && typeof raw.stmtFlags === 'object' ? raw.stmtFlags : {},
      marginNotes: ZZQuizState.cleanMargins(raw.marginNotes),
      ui: {
        ...ui,
        section: typeof ui.section === 'string' && ui.section ? ui.section : 'falv',
        view: ui.view === 'quiz' ? 'quiz' : 'unit',
        unitId: typeof ui.unitId === 'string' ? ui.unitId : '',
        sidebar: { unit: ui.sidebar?.unit !== false, quiz: ui.sidebar?.quiz === true },
      },
    };
  }

  function getActiveStorageKey() {
    return currentUser ? ('gongji_study_user_' + currentUser.id) : GUEST_KEY;
  }

  function local(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  }

  function hasProgressEntries(st) {
    if (!st || typeof st !== 'object') return false;
    return (
      ['optMarks', 'pkMarks', 'stmtFlags'].some(f => Object.keys(st[f] || {}).length) ||
      Object.keys(st.blanks || {}).length > 0 ||
      Object.keys(st.pk || {}).length > 0 ||
      Object.keys(st.mcqEdits || {}).length > 0 ||
      Object.keys(st.mcqs || {}).length > 0 ||
      Object.keys(st.hl || {}).length > 0 ||
      Object.keys(st.notes || {}).length > 0 ||
      !!st.marginNotes?.length ||
      Object.keys(st.mcqMarks || {}).length > 0 ||
      Object.keys(st.tipEdits || {}).length > 0 ||
      Object.keys(st.textEdits || {}).length > 0 ||
      Object.keys(st.drawings || {}).length > 0
    );
  }

  // Merge guest state into server user state (user state wins on key conflicts; notes merge by id keeping newer updatedAt)
  function mergeGuestIntoUser(userStateRaw, guestStateRaw) {
    var userSt = normalizeState(userStateRaw);
    var guestSt = normalizeState(guestStateRaw);
    var merged = normalizeState(userSt);
    var changed = ZZQuizState.mergeMargins(merged, guestSt.marginNotes);
    if (tri.mergeGuest(merged, guestSt, 'gongji')) changed = true;

    ['pk', 'mcqs'].forEach(function (bucket) {
      var gMap = guestSt[bucket];
      var uMap = merged[bucket];
      Object.keys(gMap).forEach(function (k) {
        if (!Object.prototype.hasOwnProperty.call(uMap, k)) {
          uMap[k] = gMap[k];
          if (bucket === 'mcqs' && merged.mcqEdits[k]?.answer) ZZQuizState.regrade(merged, k, merged.mcqEdits[k].answer);
          changed = true;
        }
      });
    });

    if (ZZQuizState.mergeEdits(merged, guestSt.mcqEdits)) changed = true;
    Object.keys(guestSt.hl).forEach(function (sk) {
      var gList = guestSt.hl[sk];
      if (!Array.isArray(gList) || gList.length === 0) return;
      if (!Object.prototype.hasOwnProperty.call(merged.hl, sk) || merged.hl[sk].length === 0) {
        merged.hl[sk] = gList.map(function (it) { return Object.assign({}, it); });
        changed = true;
      } else {
        var uList = merged.hl[sk].slice();
        var addedAny = false;
        for (var i = 0; i < gList.length; i++) {
          var gh = gList[i];
          var dup = uList.some(function (uh) {
            if (Number.isInteger(uh.start) && Number.isInteger(uh.end) && Number.isInteger(gh.start) && Number.isInteger(gh.end)) {
              return uh.start === gh.start && uh.end === gh.end;
            }
            return uh.q === gh.q && !Number.isInteger(uh.start) && !Number.isInteger(gh.start);
          });
          if (!dup) {
            uList.push(Object.assign({}, gh));
            addedAny = true;
          }
        }
        if (addedAny) {
          merged.hl[sk] = uList;
          changed = true;
        }
      }
    });

    Object.keys(guestSt.notes).forEach(function (nk) {
      var gList = guestSt.notes[nk];
      if (!Array.isArray(gList) || gList.length === 0) return;
      const existing = merged.notes[nk] || [];
      var uList = existing.slice();
      var byId = new Map();
      for (var i = 0; i < uList.length; i++) if (uList[i].id) byId.set(uList[i].id, i);
      for (var j = 0; j < gList.length; j++) {
        var gn = gList[j];
        if (!gn.id && existing.some(n => !n.id && JSON.stringify(n) === JSON.stringify(gn))) continue;
        if (gn.id && byId.has(gn.id)) {
          var existIdx = byId.get(gn.id);
          if ((gn.updatedAt || 0) > (uList[existIdx].updatedAt || 0)) {
            uList[existIdx] = { ...gn };
            changed = true;
          }
        } else {
          uList.push({ ...gn });
          changed = true;
        }
      }
      if (uList.length > 0) merged.notes[nk] = uList;
    });

    Object.keys(guestSt.mcqMarks).forEach(function (mkKey) {
      var gMarks = guestSt.mcqMarks[mkKey];
      if (!Array.isArray(gMarks) || gMarks.length === 0) return;
      const account = merged.mcqMarks[mkKey] || [];
      var uMarks = account.slice();
      var addedAny = false;
      for (var i = 0; i < gMarks.length; i++) {
        var gm = gMarks[i];
        var overlaps = account.some(function (um) {
          return gm.id ? gm.id === um.id : !um.id && JSON.stringify(um) === JSON.stringify(gm);
        });
        if (!overlaps) {
          uMarks.push({ ...gm });
          addedAny = true;
        }
      }
      if (addedAny) {
        merged.mcqMarks[mkKey] = uMarks;
        changed = true;
      }
    });

    const deferredInk = {};
    Object.keys(guestSt.drawings).forEach(function (uid) {
      var gStrokes = guestSt.drawings[uid];
      if (!Array.isArray(gStrokes) || gStrokes.length === 0) return;
      var uStrokes = Array.isArray(merged.drawings[uid]) ? merged.drawings[uid].slice() : [];
      var seen = new Set(uStrokes.map(function (st) { return st.id; }));
      var addedAny = false;
      for (var di = 0; di < gStrokes.length; di++) {
        var gs = gStrokes[di];
        if (!gs || seen.has(gs.id)) continue;
        seen.add(gs.id);
        uStrokes.push({ ...gs, pts: gs.pts.map(p => p.slice()) });
        addedAny = true;
      }
      if (addedAny && (uStrokes.length > 400 || utf8ByteLength(JSON.stringify({
        ...merged, drawings: { ...merged.drawings, [uid]: uStrokes }
      })) > MAX_STATE_BYTES)) {
        // Defer the whole page so an over-budget merge cannot split a long stroke.
        deferredInk[uid] = gStrokes;
      } else if (addedAny) {
        merged.drawings[uid] = uStrokes;
        changed = true;
      }
    });

    if (!userStateRaw || !userStateRaw.ui || !userStateRaw.ui.section) {
      merged.ui = Object.assign({}, guestSt.ui);
    }

    return { merged, changed, deferredInk };
  }

  var state = emptyState();

  function setSyncDot(st) {
    syncStatus = st;
    if (!authArea) return;
    var dot = authArea.querySelector('.sync-dot');
    if (!dot) return;
    dot.className = 'sync-dot' + (st === 'syncing' ? ' syncing' : (st === 'err' ? ' err' : ''));
    dot.title = st === 'syncing'
      ? '正在同步到云端…'
      : (st === 'err' ? '云端同步失败（已保存在本地）' : '已自动同步到账号');
  }

  const owner = () => currentUser?.id ?? 'guest';
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  async function request(path, body, keepalive) {
    const response = await fetch('/api/modules/gongji/' + path, {
      method: body ? 'PUT' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: !!keepalive }),
    });
    if (!response.ok) throw Object.assign(Error('同步失败 ' + response.status), { status: response.status });
    const data = await response.json();
    if (data.ownerId !== undefined && data.ownerId !== owner()) throw Error('账号已切换');
    return data;
  }

  // Merge deltas from the revision actually read. A conflict on the same record is never a blind overwrite.
  function reconcile(base, mine, remote, field = '') {
    if (same(base, mine)) return remote;
    if (same(base, remote) || same(mine, remote) || field === 'ui') return mine;
    if (['optMarks', 'pkMarks', 'stmtFlags'].includes(field)) {
      // Deleting the last letter also removes the question container, never its other letters.
      if ((!mine || !remote) && [base, mine, remote].some(v => v && typeof v === 'object')) {
        const merged = reconcile(base || {}, mine || {}, remote || {}, field + ':row');
        return Object.keys(merged).length ? merged : undefined;
      }
    }
    const versions = [base, mine, remote];
    if (versions.every(v => v == null || Array.isArray(v)) && mine && remote &&
        versions.every(v => !v || v.every(x => x?.id))) {
      const maps = versions.map(v => Object.fromEntries((v || []).map(x => [x.id, x])));
      const list = Object.values(reconcile(...maps, field));
      if (field === 'added') list.sort((a, b) => a.start - b.start);
      return list;
    }
    if (mine && remote && versions.every(v => v == null || (typeof v === 'object' && !Array.isArray(v)))) {
      const result = Object.create(null);
      for (const key of new Set(versions.flatMap(v => Object.keys(v || {})))) {
        const value = reconcile(base?.[key], mine[key], remote[key], field || key);
        if (value !== undefined) result[key] = value;
      }
      return result;
    }
    throw Error('同一条记录已在另一页面修改，本机草稿已保留，请先核对');
  }

  function currentBlanks() {
    return { ownerId: owner(), contentVersion: 2, revision: blankRevision, added: blankOverrides.added,
      activeIds: V2.activeIds(bookIndex.next, state, blankOverrides.added) };
  }

  function cacheDraft() {
    const key = getActiveStorageKey();
    const written = [];
    const write = (name, value) => value === null ? localStorage.removeItem(name) : localStorage.setItem(name, value);
    try {
      const pending = currentUser && (syncDirty || overridesDirty) ? JSON.stringify({
        ownerId: owner(), syncDirty, overridesDirty, stateRevision, blankRevision,
        stateBase: syncDirty ? stateBase : undefined, blankBase: overridesDirty ? blankBase : undefined,
      }) : null;
      for (const [name, value] of [[key, JSON.stringify(state)], [key + '_blanks_v2', JSON.stringify(currentBlanks())], [key + '_pending', pending]]) {
        const old = localStorage.getItem(name);
        if (old === value) continue;
        write(name, value);
        written.push([name, old]);
      }
      return true;
    } catch {
      // A quota failure on the pending marker must not leave a half-written reset.
      for (const [name, old] of written.reverse()) {
        try { write(name, old); } catch { /* Storage was disabled during the write. */ }
      }
      showToast('本机空间不足，原记录未裁剪。请释放空间后重试', 5000);
      return false;
    }
  }

  function flushCloudSync(keepalive) {
    if (reading || !currentUser || !cloudReady) return Promise.resolve(!currentUser);
    if (saving) return saving;
    if (!syncDirty && !overridesDirty) return Promise.resolve(true);
    const seq = authSeq, ownerId = owner();
    clearTimeout(syncTimer);
    setSyncDot('syncing');
    saving = (async () => {
      let retries = 0;
      while (seq === authSeq && (syncDirty || overridesDirty)) {
        const isState = syncDirty;
        const path = isState ? 'state' : 'user-blanks';
        const sent = structuredClone(isState ? state : blankOverrides.added);
        try {
          const result = await request(path, isState
            ? { ownerId, revision: stateRevision, state: sent }
            : { ownerId, revision: blankRevision, contentVersion: 2, added: sent }, keepalive);
          if (seq !== authSeq) return false;
          if (isState) {
            stateRevision = result.revision;
            needsProjection = false;
            stateBase = sent;
            syncDirty = !same(sent, state);
          } else {
            blankRevision = result.revision;
            blankBase = result.added;
            overridesDirty = !same(sent, blankOverrides.added);
          }
          cacheDraft();
        } catch (err) {
          if (err.status !== 409 || ++retries > 3 || seq !== authSeq) throw err;
          const latest = await request(path);
          if (seq !== authSeq) return false;
          let paintOnly = false;
          if (isState) {
            const remote = toCurrent(latest.state, latest.revision);
            const merged = normalizeState(reconcile(stateBase, state, remote));
            const rest = ({ optMarks, pkMarks, stmtFlags, ...other }) => other;
            paintOnly = same(rest(state), rest(merged));
            state = merged;
            stateBase = remote;
            stateRevision = latest.revision;
            resumeView();
          } else {
            blankOverrides.added = reconcile(blankBase, blankOverrides.added, latest.added, 'added');
            blankBase = latest.added;
            blankRevision = latest.revision;
            blankUndo.length = 0;
          }
          cacheDraft();
          if (paintOnly) tri.refresh(contentRoot, state);
          else refreshLecture();
        }
      }
      if (seq !== authSeq) return false;
      setSyncDot('ok');
      overridesSyncStatus = 'ok';
      return true;
    })().catch(err => {
      if (seq === authSeq) {
        setSyncDot('err');
        overridesSyncStatus = 'err';
        showToast(err.message + '，请点同步标记重试', 5000);
      }
      return false;
    }).finally(() => {
      if (seq === authSeq) { saving = null; updateEditRibbonSyncBadges(); }
    });
    return saving;
  }

  function persistState(skipCloud) {
    if (reading || !versionSession) return;
    if (currentUser && !skipCloud) syncDirty = true;
    if (!cacheDraft()) return false;
    if (!skipCloud && currentUser && cloudReady) {
      setSyncDot('syncing');
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => flushCloudSync(false), 350);
    }
  }

  function saveState(skipCloud) {
    if (reading) return;
    if (persistState(skipCloud) === false) return false;
    updateGlobalStats();
    updateSectionBar();
  }

  // ===== Blank Overrides Normalization, Cache & Sync =====
  function getOverridesSyncBadgeInfo() {
    if (!currentUser) {
      return { text: '仅此设备 · 游客', cls: 'is-local' };
    }
    if (overridesSyncStatus === 'saving') return { text: '同步中…', cls: 'is-saving' };
    if (overridesSyncStatus === 'err') return { text: '同步失败（已存本地）', cls: 'is-err' };
    if (overridesSyncStatus === 'local') return { text: '已存本地', cls: 'is-local' };
    return { text: '已同步云端', cls: '' };
  }

  function updateEditRibbonSyncBadges() {
    var info = getOverridesSyncBadgeInfo();
    contentRoot.querySelectorAll('.gj-be-sync').forEach(function (el) {
      el.className = 'gj-be-sync' + (info.cls ? (' ' + info.cls) : '');
      el.textContent = info.text;
    });
  }

  window.addEventListener('pagehide', () => flushCloudSync(true));
  window.addEventListener('online', () => flushCloudSync(false));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushCloudSync(true);
  });
  authArea?.addEventListener('click', e => {
    if (e.target.closest('.sync-dot.err')) flushCloudSync(false);
  });

  function updateGlobalStats() {
    if (!bookIndex || !manifest) return;
    const active = currentBlanks();
    statBlanksOk.closest('.gj-stat-pill').hidden = !active.activeIds.length;
    const summary = window.ZZModuleProgress.gongji(state, null, active);
    summary.parts.forEach(function (p) {
      if (p.key === 'blanks') {
        if (statBlanksOk) statBlanksOk.textContent = String(p.done);
        if (statBlanksTotal) statBlanksTotal.textContent = String(p.total);
      } else if (p.key === 'pk') {
        if (statPkOk) statPkOk.textContent = String(p.done);
        if (statPkTotal) statPkTotal.textContent = String(p.total);
      } else if (p.key === 'mcqs') {
        if (statMcqsOk) statMcqsOk.textContent = String(p.done);
        if (statMcqsTotal) statMcqsTotal.textContent = String(p.total);
      }
    });
  }

  // ===== Slot & Block Parsing, Blank Overrides Resolution & Highlight Slicing =====
  function parseBoldMarkup(raw) {
    var src = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
    if (src.indexOf('**') === -1) {
      return { plainText: src, boldRanges: [], indexMap: null };
    }
    var re = /\*\*((?:(?!\*\*)[^\n])+?)\*\*/g;
    var out = [];
    var boldRanges = [];
    var indexMap = new Array(src.length + 1);
    var last = 0;
    var pos = 0;
    var m;

    while ((m = re.exec(src)) !== null) {
      for (var i = last; i < m.index; i++) {
        indexMap[i] = pos;
        pos++;
      }
      if (m.index > last) out.push(src.slice(last, m.index));
      indexMap[m.index] = pos;
      indexMap[m.index + 1] = pos;
      var inner = m[1];
      var bStart = pos;
      var innerStart = m.index + 2;
      for (var j = 0; j < inner.length; j++) {
        indexMap[innerStart + j] = pos;
        pos++;
      }
      out.push(inner);
      var bEnd = pos;
      if (bEnd > bStart) boldRanges.push({ start: bStart, end: bEnd });
      indexMap[innerStart + inner.length] = pos;
      indexMap[innerStart + inner.length + 1] = pos;
      last = re.lastIndex;
    }

    for (var k = last; k < src.length; k++) {
      indexMap[k] = pos;
      pos++;
    }
    indexMap[src.length] = pos;
    if (last < src.length) out.push(src.slice(last));
    return { plainText: out.join(''), boldRanges: boldRanges, indexMap: indexMap };
  }

  function getSlotEditedText(slotKey) {
    if (!state || !state.textEdits || !Object.prototype.hasOwnProperty.call(state.textEdits, slotKey)) return null;
    var entry = state.textEdits[slotKey];
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry.text === 'string') return entry.text;
    return null;
  }

  function syncSlotPlainText(slotKey) {
    var meta = slotMap.get(slotKey);
    if (!meta) return;
    var edited = getSlotEditedText(slotKey);
    if (edited !== null) {
      var parsedEdited = parseBoldMarkup(edited);
      meta.plainText = parsedEdited.plainText;
      meta.boldRanges = parsedEdited.boldRanges;
    } else {
      meta.plainText = meta.origPlainText;
      meta.boldRanges = Array.isArray(meta.origBoldRanges) ? meta.origBoldRanges : [];
    }
  }

  function syncBlockRestoredText(blockId) {
    var entry = blockMap.get(blockId);
    if (!entry || !entry.parsed) return;
    if (entry.parsed.type === 'para' || entry.parsed.type === 'heading') {
      var m = slotMap.get(entry.parsed.slotKey);
      entry.parsed.restoredText = m ? m.plainText : '';
    } else if (entry.parsed.type === 'table') {
      var parts = [];
      var offset = 0;
      entry.parsed.rows.forEach(function (row) {
        row.cellSlotKeys.forEach(function (ck) {
          var cm = slotMap.get(ck);
          if (!cm) return;
          cm.blockOffset = offset;
          parts.push(cm.plainText);
          parts.push('\n');
          offset += cm.plainText.length + 1;
        });
      });
      entry.parsed.restoredText = parts.join('');
    }
  }

  function syncAllSlotPlainTexts() {
    slotMap.forEach(function (_, slotKey) {
      syncSlotPlainText(slotKey);
    });
    blockMap.forEach(function (_, blockId) {
      syncBlockRestoredText(blockId);
    });
  }

  function registerSlot(slotMeta) {
    slotMeta.origPlainText = String(slotMeta.plainText || '');
    slotMeta.origMarkupText = typeof slotMeta.origMarkupText === 'string' ? slotMeta.origMarkupText : slotMeta.origPlainText;
    slotMeta.origBoldRanges = Array.isArray(slotMeta.boldRanges) ? slotMeta.boldRanges : [];
    var edited = getSlotEditedText(slotMeta.slotKey);
    if (edited !== null) {
      var parsedEdited = parseBoldMarkup(edited);
      slotMeta.plainText = parsedEdited.plainText;
      slotMeta.boldRanges = parsedEdited.boldRanges;
    } else {
      slotMeta.plainText = slotMeta.origPlainText;
      slotMeta.boldRanges = slotMeta.origBoldRanges;
    }
    slotMap.set(slotMeta.slotKey, slotMeta);
    var uSlots = unitSlotKeysMap.get(slotMeta.unitId);
    if (!uSlots) {
      uSlots = [];
      unitSlotKeysMap.set(slotMeta.unitId, uSlots);
    }
    uSlots.push(slotMeta.slotKey);
  }

  function registerSectionSlots(units) {
    const ids = new Set(units.map(u => u.id));
    for (const [key, slot] of bookIndex.next) {
      if (key !== slot.canonical || !ids.has(slot.unitId) || !(slot.text.trim() || getSlotEditedText(key))) continue;
      registerSlot({ ...slot, slotKey: key, plainText: slot.text, blockOffset: 0,
        origMarkupText: slot.markup, boldRanges: parseBoldMarkup(slot.markup).boldRanges });
    }
  }

  function parseBlock(block) {
    if (block.type === 'table') {
      const rows = [...block.headers, ...block.rows].map(r => ({
        ...r, cellSlotKeys: r.cells.map((cell, i) => cell.vContinue ? null : r.id + ':c' + i),
      }));
      return { type: 'table', rows, titleKey: block.id + ':title' };
    }
    return { type: block.type, slotKey: block.id + (block.type === 'heading' ? ':heading' : ''), level: block.level };
  }

  // One canonical source slot per printed cell. A historical alias never creates a second input.
  function getSlotActiveBlanks(slotKey) {
    const meta = slotMap.get(slotKey);
    if (!meta) return [];
    const { blockId, unitId, plainText } = meta;
    const list = blankOverrides.added[slotKey] || [];
    return list.filter(b => b.answer && !b.answer.includes('\n') && plainText.slice(b.start, b.end) === b.answer)
      .map(b => ({ ...b, alts: [], slotKey, blockId, unitId, isCustom: true }));
  }

  function rebuildActiveBlanks() {
    blankMap.clear();
    slotMap.forEach(function (meta, slotKey) {
      var actives = getSlotActiveBlanks(slotKey);
      for (var i = 0; i < actives.length; i++) {
        blankMap.set(actives[i].id, actives[i]);
      }
    });
  }

  function unitOverrides(uid) {
    return (unitSlotKeysMap.get(uid) || []).flatMap(key => blankOverrides.added[key] || []);
  }

  function aligned(key, item) {
    const before = item.lectureView === 'personal' ?
      { ...state, lectureView: 'personal', textEdits: state.personalEdits } : { ...state, lectureView: 'official' };
    return V2.alignAnchor(bookIndex.next.get(key), before, state, item);
  }

  function buildSlotHighlightSpans(slotKey, blockId) {
    var meta = slotMap.get(slotKey);
    if (!meta) return [];
    var plainText = meta.plainText || '';
    var spans = [];
    var hlList = state.hl && state.hl[slotKey];
    if (Array.isArray(hlList)) {
      for (var i = 0; i < hlList.length; i++) {
        var item = hlList[i];
        if (!item || !item.q) continue;
        const hit = aligned(slotKey, item);
        if (!hit) continue;
        const { start, end } = hit;
        spans.push({
          start: start,
          end: end,
          c: item.c || 0,
          hlKey: slotKey,
          hlIdx: i,
          isFlash: false,
        });
      }
    }
    if (flashTarget && flashTarget.blockId === blockId && (!flashTarget.slotKey || slotKey === flashTarget.slotKey) && flashTarget.quote) {
      var fPos = plainText.indexOf(flashTarget.quote);
      if (fPos !== -1) {
        spans.push({ start: fPos, end: fPos + flashTarget.quote.length, isFlash: true });
      } else {
        var entry = blockMap.get(blockId);
        if (!meta.annotationOnly && entry && entry.parsed && entry.parsed.restoredText) {
          var bPos = entry.parsed.restoredText.indexOf(flashTarget.quote);
          if (bPos !== -1) {
            var relS = bPos - (meta.blockOffset || 0);
            var relE = bPos + flashTarget.quote.length - (meta.blockOffset || 0);
            if (relE > 0 && relS < plainText.length) {
              spans.push({
                start: Math.max(0, relS),
                end: Math.min(plainText.length, relE),
                isFlash: true,
              });
            }
          }
        }
      }
    }
    return spans;
  }

  // 手账沿原存储键回写，定位只在原槽内进行。无槽的旧表格注必须在整个块内唯一。
  let margins;
  function scopeKey(id) {
    if (unitMap.has(id)) return 'unit:' + id;
    if (pkMap.has(id)) return 'paikeng:' + id;
    if (mcqMap.has(id)) return 'mcq:' + id;
    return 'block:' + id;
  }
  function projectLecture(key, note, blocks, headers) {
    const unit = unitMap.has(key);
    const blockId = slotMap.get(key)?.blockId || key;
    const pk = pkMap.get(blockId);
    const uid = unit ? key : pk?.unitId || blockMap.get(blockId)?.unitId;
    if (!uid || !headers.has(uid) || note.deleted || (pk && !blocks.has(blockId))) return;
    const body = typeof note.text === 'string' && note.text.trim() ? note.text : note.content;
    if (typeof body !== 'string' || !body.trim()) return;
    const quote = String(note.anchorText || note.quote || '').trim();
    const item = {
      scopeKey: scopeKey(blockId), body, quote, color: note.color, editableQuote: unit,
      change: ZZMarginNotes.journalChange(() => state, saveProjected, key, note, unit),
    };
    if (unit) {
      // 手账标题可以改名，落在单元标题旁但不把标题伪装成选区。
      return { ...item, el: headers.get(uid), verified: true, markerOnly: true };
    }
    const block = blocks.get(blockId);
    if (!block || globalEditMode || editingTipBlocks.has(blockId)) {
      return { ...item, collapsed: true, headerEl: headers.get(uid) };
    }
    if (!quote) return item;
    if (pk) return { ...item, slotEl: block.querySelector('[data-gj-pk-text]'),
      start: note.start ?? note.anchorStart, end: note.end };
    let explicit = note.slotKey || (slotMap.has(key) ? key : '');
    if (/^h:\d+$/.test(explicit)) explicit = blockId + ':' + explicit;
      explicit = bookIndex.next.get(explicit)?.canonical || explicit;
    const slots = [...block.querySelectorAll('[data-gj-slot]')].filter(el => {
      if (explicit) return el.dataset.gjSlot === explicit;
      return slotMap.get(el.dataset.gjSlot)?.plainText.includes(quote);
    });
    if (slots.length !== 1) return item;
    const el = slots[0], plain = slotMap.get(el.dataset.gjSlot)?.plainText;
    if (!plain) return item;
      const hit = aligned(el.dataset.gjSlot, { ...note, anchorText: quote });
      if (!hit) return item;
      const { start } = hit;
    const found = ZZMarginNotes.fragments(el, start, start + quote.length, node => {
      const id = node.dataset.gjBlankWrap;
      if (!id) return;
      const b = blankMap.get(id);
      return { length: b ? b.end - b.start : 0, masked: !!node.querySelector('input') };
    });
    return { ...item, ranges: found.ranges, verified: true, collapsed: found.masked, headerEl: block };
  }

  function saveProjected() {
    if (utf8ByteLength(JSON.stringify(state)) > MAX_STATE_BYTES) return false;
    return persistState(false);
  }
  function studyAnchors() {
    const quoteNotes = [], marginSlots = [], headers = new Map(), blocks = new Map(), questions = new Map();
    const questionHeaders = new Map();
    function slot(el, blockId, part, label, rowId) {
      if (el && !globalEditMode) marginSlots.push({ el, blockId, rowId, part, label, scopeKey: scopeKey(blockId) });
    }
    for (const el of contentRoot.querySelectorAll('[data-gj-unit-head]')) {
      const uid = el.dataset.gjUnitHead;
      headers.set(uid, el.querySelector('.gj-unit-title'));
      for (const mid of unitMap.get(uid)?.mcqIds || []) questionHeaders.set(mid, headers.get(uid));
      slot(el, uid, 'header', '单元');
    }
    for (const el of contentRoot.querySelectorAll('[data-gj-block]')) {
      const id = el.dataset.gjBlock;
      blocks.set(id, el);
      if (el.matches('.gj-table-block')) {
        slot(el.querySelector('.gj-table-caption'), id, 'caption', '表格标题');
        slot(el.querySelector('thead'), id, 'thead', '表头');
        for (const tr of el.querySelectorAll('tr[data-gj-row]')) {
          if (tr.dataset.gjRow) slot(tr, id, 'row', '表格行', tr.dataset.gjRow);
        }
      } else slot(el, id, 'paragraph', '段落');
    }
    for (const el of contentRoot.querySelectorAll('[data-gj-pk-card]')) {
      const id = el.dataset.gjPkCard;
      blocks.set(id, el);
      slot(el, id, 'paikeng', '排坑条目');
    }
    for (const [key, notes] of Object.entries(state.notes)) {
      for (const n of notes) {
        const item = projectLecture(key, n, blocks, headers);
        if (item) quoteNotes.push(item);
      }
    }
    for (const el of contentRoot.querySelectorAll('[data-gj-mcq-card]')) {
      const mid = el.dataset.gjMcqCard;
      questions.set(mid, el);
      slot(el.querySelector('.gj-mcq-stem'), mid, 'stem', '题干');
      slot(el.querySelector('.gj-mcq-exp'), mid, 'exp', '解析');
      for (const target of el.querySelectorAll('[data-gj-mcq-mark]')) {
        if (state.mcqMarks[target.dataset.gjMcqMark]?.length) {
          quoteNotes.push(...ZZMarginNotes.markNotes(target, mcqData, 'mcq', scopeKey(mid)));
        }
      }
    }
    // 收起单元时题卡会从 DOM 移除，仍计入抽屉，只显示所属标题，不带出答案。
    for (const [key, list] of Object.entries(state.mcqMarks)) {
      const [mid, part] = key.split(':');
      const card = questions.get(mid);
      const headerEl = card?.querySelector('.gj-mcq-stem') || questionHeaders.get(mid);
      if (!card || !headerEl || part !== 'exp' || card.querySelector('.gj-mcq-exp')) continue;
      for (const m of list) {
        if (m.kind === 'note' && !m.deleted && m.note) quoteNotes.push({ scopeKey: scopeKey(mid), collapsed: true, headerEl });
      }
    }
    const marginNotes = [];
    for (const n of state.marginNotes) {
      const t = n.target, block = t.blockId, mcq = questions.get(block);
      const headerEl = headers.get(blockMap.get(block)?.unitId || pkMap.get(block)?.unitId || block) || questionHeaders.get(block);
      if ((!mcq && (mcqMap.has(block) || !headerEl)) || (pkMap.has(block) && !blocks.has(block))) continue;
      const folded = globalEditMode || (mcq ? t.part === 'exp' && !mcq.querySelector('.gj-mcq-exp') :
        !headers.has(block) && !blocks.has(block));
      marginNotes.push(folded ? { ...n, collapsed: true, headerEl: headerEl || mcq } : n);
    }
    return { quoteNotes, marginSlots, marginNotes };
  }

  function mountMargins() {
    if (reading) return;
    try {
      const pref = JSON.parse(localStorage.getItem(getActiveStorageKey() + '_sidebar'));
      if (pref) {
        state.ui.sidebar = { unit: pref.unit !== false, quiz: pref.quiz === true };
        sizeSidebar();
      }
    } catch {}
    margins = ZZMarginNotes.mountStudy({
      moduleId: MODULE_ID, paperEl: document.getElementById('gjMain'), contentEl: contentRoot, getAnchors: studyAnchors,
      getObstructions: () => ({ directory: sidebar, topbar: subbar, drawing: draw.isOn() }),
      getState: () => state, maxBytes: MAX_STATE_BYTES, save: saveProjected,
      sync: () => currentUser && cloudReady ? flushCloudSync(false) : true,
      saveLocal: () => persistState(true),
    });
  }

  // Only highlights, search results and bold text participate in inline layout.
  function renderTextTokenWithSpans(token, slotKey, spans, boldRanges) {
    var slotStart = token.start;
    var slotEnd = token.end;
    var relevantSpans = [];
    if (spans && spans.length > 0) {
      for (var i = 0; i < spans.length; i++) {
        var sp = spans[i];
        if (sp.end > slotStart && sp.start < slotEnd) {
          relevantSpans.push(sp);
        }
      }
    }
    var relevantBold = [];
    if (boldRanges && boldRanges.length > 0) {
      for (var b = 0; b < boldRanges.length; b++) {
        var br = boldRanges[b];
        if (br.end > slotStart && br.start < slotEnd) {
          relevantBold.push(br);
        }
      }
    }
    if (relevantSpans.length === 0 && relevantBold.length === 0) return esc(token.text);

    var pts = [slotStart, slotEnd];
    for (var j = 0; j < relevantSpans.length; j++) {
      var s = Math.max(slotStart, relevantSpans[j].start);
      var e = Math.min(slotEnd, relevantSpans[j].end);
      if (pts.indexOf(s) === -1) pts.push(s);
      if (pts.indexOf(e) === -1) pts.push(e);
    }
    for (var bi = 0; bi < relevantBold.length; bi++) {
      var bs = Math.max(slotStart, relevantBold[bi].start);
      var be = Math.min(slotEnd, relevantBold[bi].end);
      if (pts.indexOf(bs) === -1) pts.push(bs);
      if (pts.indexOf(be) === -1) pts.push(be);
    }
    pts.sort(function (a, b) { return a - b; });

    var out = '';
    for (var k = 0; k < pts.length - 1; k++) {
      var segS = pts[k];
      var segE = pts[k + 1];
      if (segE <= segS) continue;
      var slice = token.text.slice(segS - slotStart, segE - slotStart);

      var flashMatch = null;
      var hlMatch = null;
      for (var r = 0; r < relevantSpans.length; r++) {
        var cand = relevantSpans[r];
        if (cand.start <= segS && cand.end >= segE) {
          if (cand.isFlash) flashMatch = cand;
          else hlMatch = cand;
        }
      }

      var isBold = false;
      for (var bj = 0; bj < relevantBold.length; bj++) {
        if (relevantBold[bj].start <= segS && relevantBold[bj].end >= segE) {
          isBold = true;
          break;
        }
      }

      var inner = esc(slice);
      if (isBold) {
        inner = '<strong class="gj-term-bold">' + inner + '</strong>';
      }
      if (flashMatch) {
        out += '<mark class="gj-span-flash">' + inner + '</mark>';
      } else if (hlMatch) {
        var rmKey = hlMatch.hlKey || slotKey;
        out += '<mark class="gj-hl gj-hl-c' + hlMatch.c + '" data-gj-rm-hl="' + esc(rmKey) + '|' + hlMatch.hlIdx + '" title="点击取消重点高亮">' + inner + '</mark>';
      } else {
        out += inner;
      }
    }
    return out;
  }

  function renderBlankHtml(blankObj, isFlashed) {
    var id = blankObj.id;
    var st = state.blanks[id];
    var flashCls = isFlashed ? ' gj-blank-flash' : '';
    var inner = '';
    var val = st && typeof st.val === 'string' ? st.val : '';
    var w = blankWidthEm(blankObj.answer, val);

    if (st && (st.revealed || (st.graded && st.ok))) {
      const answer = st.revealed ? blankObj.answer : (st.matched || blankObj.answer);
      inner =
        '<span class="gj-blank-graded ' + (st.revealed ? 'is-revealed' : 'is-ok') + '" data-gj-blank-reedit="' + esc(id) + '" title="点击重新作答">' +
          '<span class="gj-blank-diff" style="width:' + w + '">' + esc(answer) + '</span>' +
          '<span class="gj-d-check" data-gj-ignore-offset="1">' + (st.revealed ? '' : '✓') + '</span>' +
        '</span>';
    } else if (st && st.graded) {
      var diffHtml = buildInlineDiffHtml(st.val, blankObj.answer);
      inner =
        '<span class="gj-blank-graded is-err" data-gj-blank-reedit="' + esc(id) + '" title="点击重新作答">' +
          '<span class="gj-blank-diff">' + diffHtml + '</span>' +
          (val.trim() ? '<span class="gj-blank-ans-pill" data-gj-ignore-offset="1">✓ ' + esc(blankObj.answer) + '</span>' : '') +
        '</span>';
    } else {
      inner =
        '<input class="gj-blank-input" type="text" maxlength="120" data-gj-blank-input="' + esc(id) + '" value="' + esc(val) + '" style="width:' + w + '" autocomplete="off" spellcheck="false" aria-label="填空作答" />' +
        '<button class="gj-blank-peek" type="button" data-gj-blank-peek="' + esc(id) + '" data-gj-ignore-offset="1" title="查看本空答案">看</button>';
    }

    return '<span class="gj-blank-wrap' + flashCls + '" data-gj-blank-wrap="' + esc(id) + '">' + inner + '</span>';
  }

  function getSlotLineRanges(plainText) {
    var txt = String(plainText || '');
    if (txt.indexOf('\n') === -1) return null;
    var ranges = [];
    var start = 0;
    var idx = txt.indexOf('\n', start);
    while (idx !== -1) {
      ranges.push({ start: start, end: idx });
      start = idx + 1;
      idx = txt.indexOf('\n', start);
    }
    ranges.push({ start: start, end: txt.length });
    return ranges;
  }

  function renderSlotNormalRangeHtml(plainText, rangeStart, rangeEnd, active, slotKey, spans, boldRanges) {
    var html = '';
    var pos = rangeStart;
    for (var i = 0; i < active.length; i++) {
      var ab = active[i];
      if (ab.end <= rangeStart || ab.start >= rangeEnd) continue;
      var abStart = Math.max(rangeStart, ab.start);
      var abEnd = Math.min(rangeEnd, ab.end);
      if (abStart > pos) {
        var gapTok = {
          type: 'text',
          text: plainText.slice(pos, abStart),
          start: pos,
          end: abStart,
        };
        html += renderTextTokenWithSpans(gapTok, slotKey, spans, boldRanges);
      }
      var flashed = false;
      for (var j = 0; j < spans.length; j++) {
        if (spans[j].isFlash && spans[j].end > abStart && spans[j].start < abEnd) {
          flashed = true;
          break;
        }
      }
      html += renderBlankHtml(ab, flashed);
      pos = abEnd;
    }
    if (pos < rangeEnd) {
      var tailTok = {
        type: 'text',
        text: plainText.slice(pos, rangeEnd),
        start: pos,
        end: rangeEnd,
      };
      html += renderTextTokenWithSpans(tailTok, slotKey, spans, boldRanges);
    }
    return html;
  }

  function renderSlotNormalHtml(slotKey, blockId) {
    var meta = slotMap.get(slotKey);
    if (!meta) return '';
    var active = getSlotActiveBlanks(slotKey);
    var spans = buildSlotHighlightSpans(slotKey, blockId);
    var boldRanges = meta.boldRanges || [];
    var lineRanges = getSlotLineRanges(meta.plainText);
    var html = '';

    if (lineRanges) {
      for (var li = 0; li < lineRanges.length; li++) {
        var lr = lineRanges[li];
        var lineInner = renderSlotNormalRangeHtml(meta.plainText, lr.start, lr.end, active, slotKey, spans, boldRanges);
        var lineCls = 'gj-para-line' + (lr.end === lr.start ? ' is-empty' : '');
        html += '<span class="' + lineCls + '"' + (li > 0 ? ' data-gj-nl-before="1"' : '') + '>' + lineInner + '</span>';
      }
    } else {
      html = renderSlotNormalRangeHtml(meta.plainText, 0, meta.plainText.length, active, slotKey, spans, boldRanges);
    }
    return html;
  }

  function renderSlotEditRangeHtml(plainText, rangeStart, rangeEnd, chips, slotKey, boldRanges) {
    var inner = '';
    var pos = rangeStart;
    for (var j = 0; j < chips.length; j++) {
      var ch = chips[j];
      if (ch.end <= rangeStart || ch.start >= rangeEnd) continue;
      var chStart = Math.max(rangeStart, ch.start);
      var chEnd = Math.min(rangeEnd, ch.end);
      if (chStart > pos) {
        var editGapTok = {
          type: 'text',
          text: plainText.slice(pos, chStart),
          start: pos,
          end: chStart,
        };
        inner += renderTextTokenWithSpans(editGapTok, slotKey, [], boldRanges);
      }
      inner += '<button type="button" class="gj-be-chip is-custom" data-gj-be-remove="' +
        esc(slotKey) + '|' + esc(ch.id) + '" aria-label="取消挖空 ' + esc(ch.text) +
        '"><span class="gj-be-text">' + esc(ch.text) + '</span></button>';
      pos = chEnd;
    }
    if (pos < rangeEnd) {
      var editTailTok = {
        type: 'text',
        text: plainText.slice(pos, rangeEnd),
        start: pos,
        end: rangeEnd,
      };
      inner += renderTextTokenWithSpans(editTailTok, slotKey, [], boldRanges);
    }
    return inner;
  }

  function renderSlotEditHtml(slotKey) {
    var meta = slotMap.get(slotKey);
    if (!meta) return '';
    var active = getSlotActiveBlanks(slotKey);
    var boldRanges = meta.boldRanges || [];
    var chips = active.map(function (ab) {
      return {
        kind: ab.isCustom ? 'custom' : 'orig',
        id: ab.id,
        start: ab.start,
        end: ab.end,
        text: ab.answer,
      };
    });
    chips.sort(function (a, b) { return a.start - b.start; });

    var lineRanges = getSlotLineRanges(meta.plainText);
    var inner = '';
    if (lineRanges) {
      for (var li = 0; li < lineRanges.length; li++) {
        var lr = lineRanges[li];
        var editLineHtml = renderSlotEditRangeHtml(meta.plainText, lr.start, lr.end, chips, slotKey, boldRanges);
        var lineCls = 'gj-para-line' + (lr.end === lr.start ? ' is-empty' : '');
        inner += '<span class="' + lineCls + '"' + (li > 0 ? ' data-gj-nl-before="1"' : '') + '>' + editLineHtml + '</span>';
      }
    } else {
      inner = renderSlotEditRangeHtml(meta.plainText, 0, meta.plainText.length, chips, slotKey, boldRanges);
    }
    return '<span class="gj-be-slot" data-gj-be-slot="' + esc(slotKey) + '">' + inner + '</span>';
  }

  function tipKindClass(kind) {
    if (kind === '口诀') return ' is-koujue';
    if (kind === '做题方法') return ' is-fangfa';
    if (kind === '公式') return ' is-gongshi';
    return '';
  }

  function renderSlotEditTriggerBtnHtml(slotKey, compact, title) {
    var isEdited = getSlotEditedText(slotKey) !== null;
    return (
      '<button type="button" class="gj-slot-edit-btn' +
      (compact ? ' is-compact' : '') +
      (isEdited ? ' is-edited' : '') +
      '" data-gj-text-edit="' + esc(slotKey) + '" data-gj-ignore-offset="1" aria-label="' + esc(title || '改字') + '" title="' + esc(title || '编辑此处文字') + '">' +
        '✎<span> 改字</span>' +
      '</button>'
    );
  }

  function renderSlotTextEditorHtml(slotKey, compact, rows) {
    var meta = slotMap.get(slotKey);
    var edited = getSlotEditedText(slotKey);
    var curVal = edited !== null
      ? edited
      : (meta ? (typeof meta.origMarkupText === 'string' ? meta.origMarkupText : (meta.plainText || '')) : '');
    return (
      '<div class="gj-text-editor' + (compact ? ' is-compact' : '') + '" data-gj-text-editor="' + esc(slotKey) + '" data-gj-ignore-offset="1">' +
        '<textarea class="gj-text-editor-input" rows="' + (rows || (compact ? 2 : 3)) + '" maxlength="8000" data-gj-text-editor-input="' + esc(slotKey) + '" placeholder="编辑文字（已还原全部挖空词，保存后可继续划词设挖空）...">' + esc(curVal) + '</textarea>' +
        '<div class="gj-text-editor-foot">' +
          '<button class="gj-tip-btn is-restore" type="button" data-gj-text-restore="' + esc(slotKey) + '">恢复原文</button>' +
          '<div class="gj-tip-editor-right">' +
            '<button class="gj-tip-btn" type="button" data-gj-text-cancel="' + esc(slotKey) + '">取消</button>' +
            '<button class="gj-tip-btn is-save" type="button" data-gj-text-save="' + esc(slotKey) + '">保存 (Ctrl+Enter)</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function slotContent(key, canEdit = true) {
    const meta = slotMap.get(key);
    if (!meta) return '';
    if (!globalEditMode) return renderSlotNormalHtml(key, meta.blockId);
    if (editingTextSlots.has(key)) return renderSlotTextEditorHtml(key, true, 3);
    return renderSlotEditHtml(key) + (canEdit ? renderSlotEditTriggerBtnHtml(key, true, '编辑文字') : '');
  }

  function renderBlockHtml(blockId) {
    var entry = blockMap.get(blockId);
    if (!entry) return '';
    var block = entry.block;
    var parsed = entry.parsed;
    var isEditMode = globalEditMode;
    var isBlockFlashed = !isEditMode && flashTarget && flashTarget.blockId === blockId;
    var flashCls = isBlockFlashed ? ' gj-block-flash' : '';

    if (block.type === 'heading') {
      var lvl = parsed.level || 3;
      var tag = lvl === 1 ? 'h1' : (lvl === 2 ? 'h2' : (lvl === 4 ? 'h4' : 'h3'));
      const isHeadingTextEditing = isEditMode && editingTextSlots.has(parsed.slotKey);
      const hInner = slotContent(parsed.slotKey);
      return (
        '<div class="gj-block gj-heading-block gj-heading-block-l' + lvl + (isHeadingTextEditing ? ' is-text-editing' : '') + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-block="' + esc(blockId) + '" data-gj-hl-block="' + esc(blockId) + '">' +
          '<' + tag + ' class="gj-heading gj-heading-l' + lvl + '" data-gj-slot="' + esc(parsed.slotKey) + '">' + hInner + '</' + tag + '>' +

        '</div>'
      );
    }

    if (block.type === 'para') {
      var isParaTextEditing = isEditMode && editingTextSlots.has(parsed.slotKey);
      var paraInner = isParaTextEditing
        ? renderSlotTextEditorHtml(parsed.slotKey, false, 3)
        : (isEditMode
            ? renderSlotEditHtml(parsed.slotKey) + renderSlotEditTriggerBtnHtml(parsed.slotKey, false, '编辑此段文字')
            : renderSlotNormalHtml(parsed.slotKey, blockId));
      return (
        '<div class="gj-block' + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-block="' + esc(blockId) + '" data-gj-hl-block="' + esc(blockId) + '">' +
          '<p class="gj-para" data-gj-slot="' + esc(parsed.slotKey) + '">' + paraInner + '</p>' +
        '</div>'
      );
    }

    if (block.type === 'table') {
      const cols = block.colWidths.map(w => '<col style="width:' + Number(w) + '%">').join('');
      function rowHtml(row, head) {
        const tag = head ? 'th' : 'td';
        const cells = row.cells.map((cell, i) => {
          if (cell.vContinue) return '';
          const key = row.id + ':c' + i;
          const note = cell.originalMarginNote ? '<small class="gj-original-note" data-gj-ignore-offset="1">' +
            esc(cell.originalMarginNote) + '</small>' : '';
          return '<' + tag + (head ? ' scope="col"' : '') + (cell.rowspan > 1 ? ' rowspan="' + cell.rowspan + '"' : '') +
            (cell.colspan > 1 ? ' colspan="' + cell.colspan + '"' : '') +
            (slotMap.has(key) ? ' data-gj-slot="' + esc(key) + '"' : '') + '>' +
            slotContent(key) + note + '</' + tag + '>';
        }).join('');
        return '<tr data-row-id="' + esc(row.id) + '" data-gj-row="' + esc(row.id) +
          '" data-row-unit="' + esc(row.unitId || entry.unitId) + '">' + cells +
          (row.gridAfter ? '<' + tag + ' aria-hidden="true" colspan="' + row.gridAfter + '"></' + tag + '>' : '') + '</tr>';
      }
      const caption = slotMap.has(parsed.titleKey) ? '<div class="gj-table-caption gj-table-title" data-gj-slot="' +
        esc(parsed.titleKey) + '">' + slotContent(parsed.titleKey) + '</div>' : '';
      return '<div class="gj-block gj-table-block' + flashCls + '" data-block-id="' + esc(blockId) +
        '" data-gj-block="' + esc(blockId) + '" data-gj-hl-block="' + esc(blockId) + '">' + caption +
        '<div class="gj-table-scroll"><table class="gj-table" data-cols="' + block.colWidths.length + '"><colgroup>' + cols + '</colgroup>' +
        (block.hasHeader ? '<thead>' + block.headers.map(r => rowHtml(r, true)).join('') + '</thead>' : '') +
        '<tbody>' + block.rows.map(r => rowHtml(r, false)).join('') + '</tbody></table></div></div>';
    }

    const kind = block.kind;
    const kindKey = blockId + ':kind', tipTitleKey = blockId + ':title', textKey = blockId + ':text';
    const tipTitle = getSlotEditedText(tipTitleKey) ?? block.title;
    const tipText = getSlotEditedText(textKey) ?? block.text;
    const hasTipEdit = tipTitle !== block.title || tipText !== block.text;
    var isTipEditing = editingTipBlocks.has(blockId);

    if (isTipEditing) {
      return (
        '<div class="gj-block gj-tip' + tipKindClass(kind) + ' is-editing" data-block-id="' + esc(blockId) + '">' +
          '<div class="gj-tip-head">' +
            '<span class="gj-tip-kind">' + esc(kind) + '</span>' +
            '<span class="gj-tip-edit-badge">仅保存在个人账号，不共享</span>' +
          '</div>' +
          '<div class="gj-tip-editor" data-gj-tip-editor="' + esc(blockId) + '">' +
            '<input class="gj-tip-title-input" type="text" maxlength="200" data-gj-tip-title-input="' + esc(blockId) + '" value="' + esc(tipTitle) + '" placeholder="卡片标题（可选）..." autocomplete="off" />' +
            '<textarea class="gj-tip-text-input" rows="4" maxlength="4000" data-gj-tip-text-input="' + esc(blockId) + '" placeholder="写下你的专属记忆要点、口诀或易错提醒...">' + esc(tipText) + '</textarea>' +
            '<div class="gj-tip-editor-foot">' +
              '<button class="gj-tip-btn is-restore" type="button" data-gj-tip-restore="' + esc(blockId) + '">恢复原文</button>' +
              '<div class="gj-tip-editor-right">' +
                '<button class="gj-tip-btn" type="button" data-gj-tip-cancel="' + esc(blockId) + '">取消</button>' +
                '<button class="gj-tip-btn is-save" type="button" data-gj-tip-save="' + esc(blockId) + '">保存 (Ctrl+Enter)</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    // Refresh the slot text on every render, including private edits and restores.
    var tipEditBtnHtml = isEditMode
      ? '<button class="gj-tip-edit-btn is-visible' + (hasTipEdit ? ' is-edited' : '') + '" type="button" data-gj-tip-edit="' + esc(blockId) + '" data-gj-ignore-offset="1" title="编辑提示卡文字">✎ 改字</button>'
      : '<button class="gj-tip-edit-btn" type="button" data-gj-tip-edit="' + esc(blockId) + '" data-gj-ignore-offset="1" title="编辑个人卡片">编辑</button>';

    return (
      '<div class="gj-block gj-tip' + tipKindClass(kind) + (hasTipEdit ? ' is-customized' : '') + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-block="' + esc(blockId) + '">' +
        '<div class="gj-tip-head">' +
          '<span class="gj-tip-kind" data-gj-slot="' + esc(kindKey) + '">' + slotContent(kindKey, false) + '</span>' +
          (tipTitle ? '<span class="gj-tip-title" data-gj-slot="' + esc(tipTitleKey) + '">' + slotContent(tipTitleKey, false) + '</span>' : '') +
          tipEditBtnHtml +
        '</div>' +
        '<div class="gj-tip-text" data-gj-slot="' + esc(textKey) + '">' + slotContent(textKey, false) + '</div>' +

      '</div>'
    );
  }

  // ===== Render & Grade 排坑手册 Item =====
  function getPkText(item) {
    if (!item) return '';
    return String(item.text != null ? item.text : (item.wrong != null ? item.wrong : ''));
  }

  function isPkItemCorrect(item) {
    return !!(item && item.isCorrect === true);
  }

  function getPkWrongSpan(item, text) {
    if (!item || isPkItemCorrect(item)) return null;
    var wp = typeof item.wrongPhrase === 'string' ? item.wrongPhrase : '';
    if (wp) {
      var idx = text.indexOf(wp);
      if (idx !== -1) {
        return { start: idx, end: idx + wp.length, text: wp };
      }
    }
    if (typeof item.right === 'string' && item.right && item.right !== text) {
      var core = getMinimalCoreCorrection(text, item.right);
      if (core.minOrig) {
        return { start: core.pre, end: text.length - core.suf, text: core.minOrig };
      }
    }
    return null;
  }

  function getPkCandidateCorrections(item, text, wrongSpan) {
    var list = [];
    if (Array.isArray(item.corrections)) {
      item.corrections.forEach(function (c) {
        if (typeof c === 'string' && c.trim()) list.push(c.trim());
      });
    }
    if (list.length) return list;
    if (typeof item.right === 'string' && item.right.trim()) {
      var rightTrim = item.right.trim();
      var core = getMinimalCoreCorrection(text, rightTrim);
      if (core.minCorr && list.indexOf(core.minCorr) === -1) {
        list.push(core.minCorr);
      }
      if (wrongSpan && rightTrim.indexOf(text.slice(0, wrongSpan.start)) === 0) {
        var tail = text.slice(wrongSpan.end);
        if (!tail || rightTrim.slice(rightTrim.length - tail.length) === tail) {
          var mid = rightTrim.slice(wrongSpan.start, rightTrim.length - tail.length).trim();
          if (mid && list.indexOf(mid) === -1) list.push(mid);
        }
      }
      if (list.indexOf(rightTrim) === -1) list.push(rightTrim);
    }
    return list;
  }

  function extractPkCoreKeywords(item, text, wrongSpan, candidates) {
    var diffKws = new Set();
    var fullKws = new Set();
    var textSem = pkSemNorm(text);

    function addTo(targetSet, raw, allowSingle) {
      var k = pkLooseNorm(raw);
      if (isValidPkKeyword(k, allowSingle)) targetSet.add(k);
      var base = normStandaloneCnNum(pkSemNorm(raw));
      if (isValidPkKeyword(base, allowSingle)) targetSet.add(base);
    }

    function addSplitPhrases(targetSet, raw, allowSingle) {
      var segs = String(raw || '').split(/[，。、；：！？（）()【】《》“”‘’"'—·…\s,.;:!?]+/).filter(Boolean);
      for (var s = 0; s < segs.length; s++) {
        addTo(targetSet, segs[s], allowSingle);
      }
    }

    // A. From item.corrections[]
    for (var i = 0; i < candidates.length; i++) {
      var corr = candidates[i];
      var corrLoose = pkLooseNorm(corr);
      if (corrLoose) addTo(fullKws, corr, true);

      // Concise explicit corrections go into diffKws unless mostly identical to wrongSpan (e.g. only adding "不")
      var isShortCand = corrLoose && corrLoose.length <= 8;
      if (isShortCand) {
        var sharesMostOfWrong = false;
        if (wrongSpan) {
          var wSem = pkSemNorm(wrongSpan.text);
          var cSem = pkSemNorm(corr);
          var mcShort = getMinimalCoreCorrection(wSem, cSem);
          if (cSem && mcShort.minCorr && mcShort.minCorr.length <= cSem.length * 0.45) {
            sharesMostOfWrong = true;
          }
        }
        if (!sharesMostOfWrong && (!textSem || textSem.indexOf(corrLoose) === -1 || (wrongSpan && pkSemNorm(wrongSpan.text).indexOf(corrLoose) !== -1))) {
          addTo(diffKws, corr, true);
        }
      }

      if (wrongSpan) {
        // Clause-aligned diff handles multi-error and swapped-clause statements cleanly
        var wClauses = wrongSpan.text.split(/[，。、；：！？,.;:!?]+/).filter(Boolean);
        var cClauses = corr.split(/[，。、；：！？,.;:!?]+/).filter(Boolean);
        if (wClauses.length > 1 && wClauses.length === cClauses.length) {
          for (var ci = 0; ci < cClauses.length; ci++) {
            var cDiff = computeCharLcsDiff(wClauses[ci], cClauses[ci]);
            for (var bi = 0; bi < cDiff.bDiffs.length; bi++) {
              var cExp = expandDiffSpanKeywords(cClauses[ci], cDiff.bDiffs[bi]);
              for (var ei = 0; ei < cExp.length; ei++) addSplitPhrases(diffKws, cExp[ei], false);
            }
            if (pkLooseNorm(wClauses[ci]) !== pkLooseNorm(cClauses[ci])) {
              addTo(fullKws, cClauses[ci], false);
            }
          }
        }
        // Whole-span LCS diff between wrongSpan and candidate correction
        var spanDiff = computeCharLcsDiff(wrongSpan.text, corr);
        for (var sbi = 0; sbi < spanDiff.bDiffs.length; sbi++) {
          var sExp = expandDiffSpanKeywords(corr, spanDiff.bDiffs[sbi]);
          for (var sei = 0; sei < sExp.length; sei++) addSplitPhrases(diffKws, sExp[sei], false);
        }
        // Minimal prefix/suffix core diff
        var mc = getMinimalCoreCorrection(wrongSpan.text, corr);
        if (mc.minCorr) {
          addTo(diffKws, mc.minCorr, true);
          addSplitPhrases(diffKws, mc.minCorr, false);
        }
      } else {
        addSplitPhrases(diffKws, corr, false);
      }
    }

    // B. From item.right relative to text (newly added / replaced words)
    if (typeof item.right === 'string' && item.right && item.right !== text) {
      var rDiff = computeCharLcsDiff(text, item.right);
      for (var ri = 0; ri < rDiff.bDiffs.length; ri++) {
        var rExp = expandDiffSpanKeywords(item.right, rDiff.bDiffs[ri]);
        for (var rei = 0; rei < rExp.length; rei++) {
          addSplitPhrases(diffKws, rExp[rei], false);
        }
      }
    }

    return {
      diffKws: Array.from(diffKws),
      fullKws: Array.from(fullKws),
    };
  }

  function evaluatePkSelectionEdit(item, selStart, selEnd, replaceVal) {
    var text = getPkText(item);
    var wrongSpan = getPkWrongSpan(item, text);
    var candidates = getPkCandidateCorrections(item, text, wrongSpan);

    // 1. Full resulting sentence check against item.right
    var userSent = text.slice(0, selStart) + replaceVal + text.slice(selEnd);
    if (pkSemNorm(userSent) === pkSemNorm(text) || !pkSemNorm(replaceVal)) return { ok: false, hitWrong: false };
    if (item.right && isPkValueMatch(userSent, item.right)) {
      return { ok: true, hitWrong: true };
    }

    // 2. Relaxed selection check: overlaps any valid core char of wrongSpan OR any actual diff span between text and right
    var hitWrong = !wrongSpan;
    if (wrongSpan) {
      var ovStart = Math.max(selStart, wrongSpan.start);
      var ovEnd = Math.min(selEnd, wrongSpan.end);
      if (ovEnd > ovStart) {
        var ovText = text.slice(ovStart, ovEnd);
        if (pkLooseNorm(ovText).length >= 1 || pkSemNorm(ovText).length >= 1) {
          hitWrong = true;
        }
      }
    }
    if (!hitWrong && typeof item.right === 'string' && item.right && item.right !== text) {
      var rightDiff = computeCharLcsDiff(text, item.right);
      for (var d = 0; d < rightDiff.aDiffs.length; d++) {
        var ds = rightDiff.aDiffs[d];
        var dovS = Math.max(selStart, ds.start);
        var dovE = Math.min(selEnd, ds.end);
        if (dovE > dovS && (pkLooseNorm(text.slice(dovS, dovE)).length >= 1 || pkSemNorm(text.slice(dovS, dovE)).length >= 1)) {
          hitWrong = true;
          break;
        }
      }
    }

    if (!hitWrong) {
      return { ok: false, hitWrong: false };
    }

    // 3. Direct / window / minimal-core match against candidates
    for (var i = 0; i < candidates.length; i++) {
      var corr = candidates[i];
      if (isPkValueMatch(replaceVal, corr)) {
        return { ok: true, hitWrong: true };
      }
      if (wrongSpan) {
        var uStart = Math.min(selStart, wrongSpan.start);
        var uEnd = Math.max(selEnd, wrongSpan.end);
        var userWin = text.slice(uStart, selStart) + replaceVal + text.slice(selEnd, uEnd);
        var expWin = text.slice(uStart, wrongSpan.start) + corr + text.slice(wrongSpan.end, uEnd);
        if (isPkValueMatch(userWin, expWin)) {
          return { ok: true, hitWrong: true };
        }
        var minCore = getMinimalCoreCorrection(wrongSpan.text, corr);
        if (minCore.minCorr && selStart <= wrongSpan.start + minCore.pre && selEnd >= wrongSpan.end - minCore.suf && isPkValueMatch(replaceVal, minCore.minCorr)) {
          return { ok: true, hitWrong: true };
        }
      }
    }

    // 4. Loose keyword match: userCore contains any core keyword OR is contained by any core keyword
    var userCore = pkLooseNorm(replaceVal);
    var selCore = pkLooseNorm(text.slice(selStart, selEnd));
    if (userCore && userCore !== selCore) {
      var extracted = extractPkCoreKeywords(item, text, wrongSpan, candidates);
      var diffKws = extracted.diffKws;
      var fullKws = extracted.fullKws;
      var userIsValidSub = userCore.length >= 2 || PK_SINGLE_CORE_RE.test(userCore);
      var userInSelOrig = !!(selCore && selCore.indexOf(userCore) !== -1);
      var textSem = pkSemNorm(text);
      var userInOriginalText = !!(textSem && textSem.indexOf(userCore) !== -1);

      for (var ki = 0; ki < diffKws.length; ki++) {
        var dk = diffKws[ki];
        if (!dk) continue;
        if (userCore === dk) return { ok: true, hitWrong: true };
        if (dk.length >= 2 && userCore.indexOf(dk) !== -1) {
          return { ok: true, hitWrong: true };
        }
        if (userIsValidSub && !userInSelOrig && dk.indexOf(userCore) !== -1) {
          return { ok: true, hitWrong: true };
        }
      }

      for (var fi = 0; fi < fullKws.length; fi++) {
        var fk = fullKws[fi];
        if (!fk) continue;
        if (userCore === fk) return { ok: true, hitWrong: true };
        if (fk.length >= 2 && userCore.indexOf(fk) !== -1) {
          return { ok: true, hitWrong: true };
        }
        if (userIsValidSub && !userInSelOrig && !userInOriginalText && fk.indexOf(userCore) !== -1) {
          return { ok: true, hitWrong: true };
        }
      }
    }

    return { ok: false, hitWrong: true };
  }

  function renderPkSentenceHtml(item, st) {
    var text = getPkText(item);
    var isCorr = isPkItemCorrect(item);
    var isLegacyBad = !!(st && st.mode === 'graded' && st.status === 'bad' && !st.userJudge && !st.judged && !st.edit && !st.revealed);
    var showOfficial = !!(st && (st.revealed || isLegacyBad || (st.judged === 'wrong' && !isCorr)));

    if (showOfficial && !isCorr) {
      var wrongSpan = getPkWrongSpan(item, text);
      if (wrongSpan) {
        var corr0 = Array.isArray(item.corrections) && item.corrections[0] ? item.corrections[0] : '';
        return (
          esc(text.slice(0, wrongSpan.start)) +
          '<span class="gj-pk-wrong-strike">' + esc(text.slice(wrongSpan.start, wrongSpan.end)) + '</span>' +
          (corr0 ? '<span class="gj-pk-trap-fix" data-mn-skip>' + esc(corr0) + '</span>' : '') +
          esc(text.slice(wrongSpan.end))
        );
      }
      return esc(text);
    }

    if (st && st.edit && typeof st.edit.start === 'number' && typeof st.edit.end === 'number') {
      var s = Math.max(0, Math.min(text.length, st.edit.start));
      var e = Math.max(s, Math.min(text.length, st.edit.end));
      var insCls = isCorr ? 'gj-pk-edit-ins is-err' : (st.status === 'ok' ? 'gj-pk-edit-ins is-ok' : 'gj-pk-edit-ins is-user');
      return (
        esc(text.slice(0, s)) +
        '<span class="gj-pk-edit-del">' + esc(text.slice(s, e)) + '</span>' +
        '<span class="' + insCls + '" data-mn-skip>' + esc(st.edit.replace || '') + '</span>' +
        esc(text.slice(e))
      );
    }

    return esc(text);
  }

  function renderPkItemHtml(pkId) {
    var meta = pkMap.get(pkId);
    if (!meta) return '';
    var item = meta.item;
    var isCorr = isPkItemCorrect(item);
    var st = state.pk[pkId] || null;
    var isGraded = !!(st && st.mode === 'graded');
    var isLegacyBad = !!(isGraded && st.status === 'bad' && !st.userJudge && !st.judged && !st.edit && !st.revealed);
    var isRevealed = !!(st && (st.revealed || isLegacyBad));
    var isCalmEditReview = !!(isGraded && st.status !== 'ok' && !isCorr && st.edit);

    var cardCls = 'gj-pk-card';
    if (isGraded) {
      if (st.status === 'ok') cardCls += ' is-ok';
      else if (isCalmEditReview) cardCls += ' is-info';
      else cardCls += ' is-bad';
    }

    var actionsHtml = '';
    if (!isGraded) {
      actionsHtml =
        '<button class="gj-pk-btn is-wrong" type="button" data-gj-pk-judge-wrong="' + esc(pkId) + '">✗ 错误</button>' +
        '<button class="gj-pk-btn is-right" type="button" data-gj-pk-judge-ok="' + esc(pkId) + '">✓ 正确</button>' +
        '<button class="gj-pk-btn is-primary" type="button" data-gj-pk-reveal="' + esc(pkId) + '">查看纠错</button>';
    } else if (st.status === 'ok') {
      if (st.judged === 'wrong') {
        actionsHtml += '<button class="gj-pk-btn is-wrong chosen-ok" type="button" disabled>✗ 错误</button>';
      } else if (st.userJudge === 'ok') {
        actionsHtml += '<button class="gj-pk-btn is-right chosen-ok" type="button" disabled>✓ 正确</button>';
      }
      actionsHtml += '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else if (st.judged === 'wrong') {
      actionsHtml =
        '<button class="gj-pk-btn is-wrong chosen-err" type="button" disabled>✗ 错误</button>' +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else if (isCorr && st.edit) {
      actionsHtml =
        '<button class="gj-pk-btn is-right" type="button" data-gj-pk-judge-ok="' + esc(pkId) + '">✓ 正确</button>' +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else if (isCalmEditReview) {
      actionsHtml =
        '<button class="gj-pk-btn is-ok" type="button" data-gj-pk-force-ok="' + esc(pkId) + '" title="表达不同但意思一致，标为通过">算我对</button>' +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else if (isRevealed) {
      actionsHtml = '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else if (st.userJudge === 'ok') {
      actionsHtml =
        '<button class="gj-pk-btn is-primary" type="button" data-gj-pk-reveal="' + esc(pkId) + '">查看纠错</button>' +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else {
      actionsHtml =
        '<button class="gj-pk-btn is-primary" type="button" data-gj-pk-reveal="' + esc(pkId) + '">查看纠错</button>' +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    }

    var spansHtml = '';
    if (Array.isArray(item.spans) && item.spans.length > 0) {
      spansHtml = '<div class="gj-pk-spans">' + item.spans.map(function (sp) {
        if (!sp || !sp.blockId || !sp.quote) return '';
        return '<button class="gj-pk-span-btn" type="button" data-gj-jump-block="' + esc(sp.blockId) + '" data-gj-jump-slot="' + esc(sp.slotKey) + '" data-gj-jump-quote="' + esc(sp.quote) + '" title="点击定位并闪亮原文">📍 定位「' + esc(sp.quote) + '」</button>';
      }).join('') + '</div>';
    }

    var revealHtml = '';
    if (isGraded) {
      var parts = [];
      var showNoteAndSpans = false;
      var rightDisplay = item.right || (Array.isArray(item.corrections) && item.corrections[0]) || '';

      if (st.status === 'ok') {
        var okMsg = isCorr
          ? '✓ 判断正确！该表述无误。'
          : (st.judged === 'wrong' ? '✓ 判断正确！该表述有误。' : '✓ 排坑通过');
        parts.push('<div class="gj-pk-fb is-ok">' + okMsg + '</div>');
        if (!isCorr && rightDisplay) {
          parts.push('<div class="gj-pk-right">✓ 正确表述：' + esc(rightDisplay) + '</div>');
        }
        showNoteAndSpans = true;
      } else if (st.judged === 'wrong') {
        parts.push('<div class="gj-pk-fb is-bad">✗ 判断有误，该表述其实正确无误。</div>');
        showNoteAndSpans = true;
      } else if (isCorr && st.edit) {
        parts.push('<div class="gj-pk-fb is-bad">✗ 该句本身正确无误，无需修改！</div>');
        showNoteAndSpans = true;
      } else if (isCalmEditReview) {
        parts.push('<div class="gj-pk-user-recap">你的修改：「' + esc(st.edit.orig || '') + '」→「' + esc(st.edit.replace || '') + '」</div>');
        if (rightDisplay) {
          parts.push('<div class="gj-pk-right">✓ 正确表述：' + esc(rightDisplay) + '</div>');
        }
        showNoteAndSpans = true;
      } else if (isRevealed) {
        if (isCorr) {
          parts.push('<div class="gj-pk-fb is-ok">✓ 该句表述正确，无陷阱。</div>');
        } else if (rightDisplay) {
          parts.push('<div class="gj-pk-right">✓ 正确表述：' + esc(rightDisplay) + '</div>');
        }
        showNoteAndSpans = true;
      } else if (st.userJudge === 'ok') {
        parts.push('<div class="gj-pk-fb is-bad">✗ 该表述有坑！请拖选句中错误词并输入修改，或点查看纠错</div>');
      }

      if (showNoteAndSpans) {
        if (item.note) {
          parts.push('<div class="gj-pk-note">解析：' + esc(item.note) + '</div>');
        }
        if (item.isExtended && item.extensionNote) parts.push('<div class="gj-pk-note">' + esc(item.extensionNote) + '</div>');
        if (spansHtml) {
          parts.push('<div class="gj-pk-reveal-foot">' + spansHtml + '</div>');
        }
      }

      if (parts.length > 0) {
        revealHtml = '<div class="gj-pk-reveal">' + parts.join('') + '</div>';
      }
    }

    return (
      '<div class="' + cardCls + '" data-gj-pk-card="' + esc(pkId) + '" data-gj-pk-id="' + esc(pkId) + '">' +
        '<div class="gj-pk-top tri-pit">' +
          '<div class="gj-pk-wrong-wrap">' +
            '<span class="gj-pk-num">' + esc(meta.num) + '.</span>' +
            (item.isExtended ? '<span class="gj-extension">拓展</span>' : '') +
            '<span class="gj-pk-text" data-gj-pk-text="' + esc(pkId) + '">' + renderPkSentenceHtml(item, st) + '</span>' +
          '</div>' +
        tri.self(state, pkId) +
        '<div class="gj-pk-actions"><span class="tri-answer">作答</span>' + actionsHtml + '</div>' +
        '</div>' +
        revealHtml +
      '</div>'
    );
  }

  // ===== Render MCQ Card (Single & Multi, shared by Unit & Quiz Views) =====
  // NOTE: Never render q.sourceNotes!
  function formatMcqDisplayNum(id) {
    var m = /(\d+)$/.exec(String(id || ''));
    return m ? ('T' + m[1]) : String(id || '');
  }

  function renderMcqExplanation(original, q, key) {
    const marks = state.mcqMarks[key];
    const view = ZZMcqFormat.project(q, marks, [], original);
    return ZZMcqFormat.answerNote(original, state.mcqEdits[q.id]) +
      '<div class="gj-mcq-exp">' + ZZMcqFormat.title +
      '<span class="gj-mcq-markable" data-gj-mcq-mark="' + esc(key) + '">' +
      ta.render(view.raw, marks, true, 'gj-exp-kw', true, view) + '</span></div>' +
      ZZMcqFormat.history(view);
  }

  function renderMcqMarkedText(text, key) {
    return ta.render(text, state.mcqMarks[key], false, '', true);
  }

  function mcqHasAnyMarks(mcqId) {
    if (!state.mcqMarks) return false;
    var prefix = mcqId + ':';
    var keys = Object.keys(state.mcqMarks);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(prefix) === 0 && Array.isArray(state.mcqMarks[keys[i]]) && state.mcqMarks[keys[i]].length > 0) {
        return true;
      }
    }
    return false;
  }

  function renderMcqCardHtml(original) {
    var q = ZZQuizState.effective(original, state.mcqEdits[original.id]);
    if (!q || q.deprecated) return '';
    var st = state.mcqs[q.id];
    var isMulti = q.qType === '多选';
    var isLocked = !!st;
    var expected = normMcqAnswer(q.answer);
    var picked = st ? normMcqAnswer(st.picked) : '';
    var draftSet = multiDrafts.get(q.id) || new Set();

    var cardCls = 'gj-mcq-card';
    if (st) cardCls += isMcqResolved(st) ? ' is-ok' : ' is-err';

    var options = getMcqOptionsList(q);
    var statementsHtml = '';
    if (Array.isArray(q.statements) && q.statements.length > 0) {
      statementsHtml = '<div class="gj-mcq-statements">' + q.statements.map(function (line, idx) {
        var stmtMarkKey = q.id + ':stmt:' + idx;
        return (
          '<div class="gj-mcq-stmt-row">' +
            '<div class="gj-stmt-text gj-mcq-markable" data-gj-mcq-mark="' + esc(stmtMarkKey) + '">' + renderMcqMarkedText(line, stmtMarkKey) + '</div>' +
          tri.statement(state, q.id, idx) +
          '</div>'
        );
      }).join('') + '</div>';
    }

    var optsHtml = options.map(function (opt) {
      var k = opt.key;
      var optMarkKey = q.id + ':opt:' + k;
      var cls = 'gj-mcq-opt';
      var tagHtml = '';
      if (isLocked) {
        cls += ' is-locked';
        var inAns = expected.indexOf(k) !== -1;
        var inPick = picked.indexOf(k) !== -1;
        if (inAns && inPick) {
          cls += ' is-correct';
        } else if (!inAns && inPick) {
          cls += ' is-wrong';
        } else if (inAns && !inPick) {
          cls += isMulti ? ' is-missed' : ' is-correct';
          if (isMulti) tagHtml = '<span class="gj-opt-tag">漏选</span>';
        }
      } else if (isMulti && draftSet.has(k)) {
        cls += ' is-selected';
      }

      var roleAttrs = isMulti
        ? ' role="checkbox" aria-checked="' + (isLocked ? picked.indexOf(k) !== -1 : draftSet.has(k)) + '"'
        : ' role="button" aria-pressed="' + (picked === k) + '"';
      var lockAttrs = isLocked ? ' aria-disabled="true" tabindex="-1"' : ' tabindex="0"';

      return tri.row(state, q.id, k,
        '<div class="' + cls + '" data-gj-mcq-opt="' + esc(q.id) + '|' + esc(k) + '"' + roleAttrs + lockAttrs + '>' +
          '<span class="gj-opt-key">' + esc(k) + '</span>' +
          '<span class="gj-opt-text gj-mcq-markable" data-gj-mcq-mark="' + esc(optMarkKey) + '">' + renderMcqMarkedText(opt.text, optMarkKey) + '</span>' +
          tagHtml +
        '</div>'
      );
    }).join('');

    var multiBarHtml = '';
    if (isMulti && !isLocked) {
      var pickedArr = Array.from(draftSet).sort();
      multiBarHtml =
        '<div class="gj-mcq-multi-bar">' +
          '<span class="gj-multi-hint">' + (pickedArr.length > 0 ? ('已勾选：' + esc(pickedArr.join('、'))) : '多选题：请勾选后提交') + '</span>' +
          '<button type="button" class="gj-mcq-submit" data-gj-mcq-submit="' + esc(q.id) + '"' + (pickedArr.length < 1 ? ' disabled' : '') + '>提交答案</button>' +
        '</div>';
    }

    var showExp = (isLocked || mcqPeekExp.has(q.id)) && !!q.explanation;
    var hasMarks = mcqHasAnyMarks(q.id);
    var resultHtml = '<span></span>';
    if (st) {
      resultHtml = st.fixed === true
        ? '<span class="gj-mcq-res-ok">✓ 已在错题本订正（答案：' + esc(expected) + '）</span>'
        : st.ok ? '<span class="gj-mcq-res-ok">✓ 回答正确（答案：' + esc(expected) + '）</span>'
        : '<span class="gj-mcq-res-err">✗ 你选了 ' + esc(picked || '无') + '<span class="gj-ans">正确答案：' + esc(expected) + '</span></span>';
    }

    var footHtml =
      '<div class="gj-mcq-foot">' +
        resultHtml +
        '<div class="gj-mcq-foot-right">' +
          (isLocked || showExp ? ZZMcqEditor.button(original, state.mcqEdits[q.id]) : '') +
          (hasMarks ? '<button type="button" class="mini-btn" data-gj-mcq-clear-marks="' + esc(q.id) + '" title="清除本题全部划词批注">清批注</button>' : '') +
          (!isLocked && q.explanation
            ? '<button type="button" class="mini-btn" data-gj-mcq-peek="' + esc(q.id) + '">' + (mcqPeekExp.has(q.id) ? '收起解析' : '看解析') + '</button>'
            : '') +
          (isLocked ? '<button type="button" class="mini-btn" data-gj-mcq-reset="' + esc(q.id) + '">重做</button>' : '') +
        '</div>' +
      '</div>';

    var expMarkKey = q.id + ':exp';
    var expHtml = showExp ? renderMcqExplanation(original, q, expMarkKey) : '';

    var dupBadge = q.dupOf
      ? '<span class="gj-dup-badge" title="与 ' + esc(formatMcqDisplayNum(q.dupOf)) + ' 考点重复，进度独立记账">重复题 · 同 ' + esc(formatMcqDisplayNum(q.dupOf)) + '</span>'
      : '';

    var stemMarkKey = q.id + ':stem';
    return (
      '<article class="' + cardCls + '" data-gj-mcq-card="' + esc(q.id) + '" data-gj-mcq="' + esc(q.id) + '">' +
        '<div class="gj-mcq-meta">' +
          '<span class="gj-mcq-type' + (isMulti ? ' is-multi' : '') + '">' + esc(isMulti ? '多选' : '单选') + '</span>' +
          '<span class="gj-mcq-id">' + esc(formatMcqDisplayNum(q.id)) + '</span>' +
          dupBadge +
        '</div>' +
        '<div class="gj-mcq-stem gj-mcq-markable" data-gj-mcq-mark="' + esc(stemMarkKey) + '">' + renderMcqMarkedText(q.stem || '', stemMarkKey) + '</div>' +
        statementsHtml +
        '<div class="gj-mcq-options">' + optsHtml + '</div>' +
        multiBarHtml +
        footHtml +
        expHtml +
      '</article>'
    );
  }

  // ===== Section Indexing =====
  function indexSectionData(secData) {
    unitMap.clear();
    blockMap.clear();
    slotMap.clear();
    unitSlotKeysMap.clear();
    blankMap.clear();
    pkMap.clear();
    mcqMap.clear();

    var units = Array.isArray(secData.units) ? secData.units : [];
    var mcqs = Array.isArray(secData.mcqs) ? secData.mcqs : [];

    mcqs.forEach(function (q) {
      if (q && q.id && !q.deprecated) {
        mcqMap.set(q.id, q);
      }
    });

    registerSectionSlots(units);
    units.forEach(function (u) {
      if (!u || !u.id || u.deprecated) return;
      unitMap.set(u.id, u);
      (Array.isArray(u.blocks) ? u.blocks : []).forEach(function (b) {
        if (!b || !b.id) return;
        var parsed = parseBlock(b, u.id);
        blockMap.set(b.id, { block: b, unitId: u.id, parsed: parsed });
      });
      (Array.isArray(u.paikengGroups) ? u.paikengGroups : []).forEach(function (g) {
        if (!g) return;
        var seqNum = 0;
        (Array.isArray(g.items) ? g.items : []).forEach(function (it) {
          if (!it || !it.id || it.deprecated) return;
          seqNum++;
          var displayNum = typeof it.num === 'number' && it.num > 0 ? it.num : seqNum;
          pkMap.set(it.id, { item: it, unitId: u.id, groupId: g.id, num: displayNum });
        });
      });
    });
    syncAllSlotPlainTexts();

    rebuildActiveBlanks();
  }

  function getUnitStats(u) {
    var blanksTotal = 0, blanksDone = 0;
    var pkTotal = 0, pkDone = 0;
    var mcqsTotal = 0, mcqsDone = 0;

    blankMap.forEach(function (b) {
      if (b.unitId !== u.id) return;
      blanksTotal++;
      var st = state.blanks[b.id];
      if (st && st.graded && st.ok) blanksDone++;
    });

    pkMap.forEach(function (p) {
      if (p.unitId !== u.id) return;
      pkTotal++;
      var st = state.pk[p.item.id];
      if (st && st.mode === 'graded' && st.status === 'ok') pkDone++;
    });

    var ids = Array.isArray(u.mcqIds) ? u.mcqIds : [];
    ids.forEach(function (mid) {
      if (!mcqMap.has(mid)) return;
      mcqsTotal++;
      var st = state.mcqs[mid];
      if (isMcqResolved(st)) mcqsDone++;
    });

    return {
      blanksDone: blanksDone, blanksTotal: blanksTotal,
      pkDone: pkDone, pkTotal: pkTotal,
      mcqsDone: mcqsDone, mcqsTotal: mcqsTotal,
    };
  }

  function getOrphanMcqs() {
    if (!activeSectionData) return [];
    var linked = new Set();
    unitMap.forEach(function (u) {
      (Array.isArray(u.mcqIds) ? u.mcqIds : []).forEach(function (mid) { linked.add(mid); });
    });
    var orphans = [];
    mcqMap.forEach(function (q) {
      if (q.unitId == null || !linked.has(q.id)) {
        orphans.push(q);
      }
    });
    orphans.sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });
    return orphans;
  }

  // ===== Render Tabs, Section Bar, Unit View & Quiz View =====
  function renderTabs() {
    if (!tabsEl || !manifest || !Array.isArray(manifest.sections)) return;
    tabsEl.innerHTML = manifest.sections.map(function (sec) {
      var isAct = sec.id === activeSectionId;
      var mcqCnt = sec.stats && typeof sec.stats.mcqs === 'number' ? sec.stats.mcqs : 0;
      return (
        '<button type="button" role="tab" class="gj-tab' + (isAct ? ' active' : '') + '" aria-selected="' + (isAct ? 'true' : 'false') + '" data-gj-section="' + esc(sec.id) + '">' +
          '<span>' + esc(sec.title) + '</span>' +
          (mcqCnt > 0 ? '<span class="gj-tab-count">' + mcqCnt + '</span>' : '') +
        '</button>'
      );
    }).join('');
  }

  function updateViewButtons() {
    if (activeView === 'quiz') ZZReturnAnchor.clearLocal();
    if (!viewSwitchEl) return;
    viewSwitchEl.querySelectorAll('[data-gj-view]').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.gjView === activeView);
    });
  }

  // The directory and search share sectionCache. Only selectSection activates a
  // section, so a background index fetch can never switch the reader's view.
  const sidebar = document.getElementById('gjSidebar');
  const tree = document.getElementById('gjTree');
  const tocButton = document.getElementById('gjToggleToc');
  const narrow = matchMedia('(max-width: 960px)');
  const subbar = document.getElementById('gjSubbar');
  let drawerOpen = false;
  const stack = () => document.querySelector('header.topbar').offsetHeight + subbar.offsetHeight;

  function sizeSidebar() {
    sidebar.style.setProperty('--gj-stack', stack() + 'px');
    sidebar.hidden = narrow.matches ? !drawerOpen : !(state.ui.sidebar?.[activeView] ?? (activeView === 'unit'));
    tocButton.setAttribute('aria-expanded', String(!sidebar.hidden));
    document.querySelector('.gj-shell').classList.toggle('is-quiz', activeView === 'quiz');
    ta.schedule();
  }

  function hideDrawer() {
    drawerOpen = false;
    sizeSidebar();
  }
  tocButton.onclick = () => {
    if (narrow.matches) drawerOpen = !drawerOpen;
    else {
      (state.ui.sidebar ||= {})[activeView] = sidebar.hidden;
      try { localStorage.setItem(getActiveStorageKey() + '_sidebar', JSON.stringify(state.ui.sidebar)); } catch {}
    }
    sizeSidebar();
  };
  document.addEventListener('pointerdown', e => {
    if (drawerOpen && !sidebar.contains(e.target) && !tocButton.contains(e.target)) hideDrawer();
  });
  narrow.addEventListener('change', hideDrawer);
  if (window.ResizeObserver) new ResizeObserver(sizeSidebar).observe(subbar);

  function totals(s) {
    return [s.blanksDone + s.pkDone + s.mcqsDone, s.blanksTotal + s.pkTotal + s.mcqsTotal];
  }

  function unitProgress(u) {
    if (unitMap.has(u.id)) return totals(getUnitStats(u));
    const blanks = Object.entries(blankOverrides.added).flatMap(([key, list]) => {
      const slot = bookIndex.next.get(key);
      if (slot?.unitId !== u.id) return [];
      const text = V2.visibleText(slot, state);
      return list.filter(b => !b.answer.includes('\n') && text.slice(b.start, b.end) === b.answer);
    });
    const items = (u.paikengGroups || []).flatMap(g => g.items || []).filter(p => !p.deprecated);
    const questions = u.mcqIds || [];
    const done = blanks.filter(b => state.blanks[b.id]?.graded && state.blanks[b.id].ok).length +
      items.filter(p => state.pk[p.id]?.mode === 'graded' && state.pk[p.id].status === 'ok').length +
      questions.filter(id => isMcqResolved(state.mcqs[id])).length;
    return [done, blanks.length + items.length + questions.length];
  }

  function updateDot(btn, done, total) {
    if (!btn) return;
    btn.dataset.progress = !done ? 'empty' : done >= total ? 'full' : 'partial';
    btn.title = btn.textContent + ' · 已完成 ' + done + '/' + total;
    btn.setAttribute('aria-label', btn.title);
  }

  function currentInTree(key) {
    const btn = tree.querySelector('[data-toc-id="' + cssEsc(key) + '"]');
    if (!btn || btn.hasAttribute('aria-current')) return;
    tree.querySelector('[aria-current]')?.removeAttribute('aria-current');
    btn.setAttribute('aria-current', 'true');
    if (sidebar.hidden) return;
    const r = btn.getBoundingClientRect(), bounds = sidebar.getBoundingClientRect();
    if (r.bottom > bounds.bottom || r.top < bounds.top) sidebar.scrollTop += r.top - bounds.top - bounds.height / 3;
  }

  function renderTree() {
    if (!manifest) return;
    sizeSidebar();
    const list = document.createDocumentFragment();
    function line(cls, label) {
      const node = document.createElement('div');
      node.className = cls;
      node.textContent = label;
      list.append(node);
    }
    function item(key, sec, label, stats) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.tocId = key;
      btn.dataset.tocSection = sec;
      btn.append(Object.assign(document.createElement('span'), { textContent: label }));
      updateDot(btn, ...stats);
      list.append(btn);
    }
    if (activeView === 'quiz') {
      line('gj-toc-section', getSectionMetaInfo(activeSectionId).title + ' · 题号索引');
      for (const el of contentRoot.querySelectorAll('[data-gj-mcq-card]')) {
        const id = el.dataset.gjMcqCard, q = mcqMap.get(id);
        item(id, activeSectionId, formatMcqDisplayNum(id) + '　' + q.stem, [Number(isMcqResolved(state.mcqs[id])), 1]);
      }
    } else {
      for (const sec of manifest.sections) {
        line('gj-toc-section', sec.title);
        let part = '';
        for (const u of sectionCache.get(sec.id)?.units || []) {
          if (u.deprecated) continue;
          if (u.partTitle && u.partTitle !== part) line('gj-toc-part', u.partTitle);
          part = u.partTitle;
          item(u.id, sec.id, u.title, unitProgress(u));
        }
        if (sec.id === activeSectionId) {
          const extra = getOrphanMcqs();
          if (extra.length) item('__orphan__', sec.id, '本板块拓展 / 通用题组',
            [extra.filter(q => isMcqResolved(state.mcqs[q.id])).length, extra.length]);
        }
      }
    }
    tree.replaceChildren(list);
    currentInTree(activeView === 'unit' && unitMap.has(state.ui.unitId) ? state.ui.unitId :
      contentRoot.querySelector('[data-gj-unit],[data-gj-mcq-card]')?.getAttribute(activeView === 'unit' ? 'data-gj-unit' : 'data-gj-mcq-card') || '');
  }

  tree.addEventListener('click', async e => {
    const btn = e.target.closest('[data-toc-id]');
    if (!btn) return;
    const { tocId: key, tocSection: sectionId } = btn.dataset;
    hideDrawer();
    if (key === '__orphan__') {
      openUnits.add(key);
      renderUnitView();
      applyJumpFlash(contentRoot.querySelector('[data-gj-unit="__orphan__"]'));
    } else {
      const hit = activeView === 'quiz' ? { targetType: 'mcq', mcqId: key } : { targetType: 'unit', unitId: key };
      await jumpToSearchResult({ ...hit, sectionId });
    }
  });

  let scrollFrame;
  window.addEventListener('scroll', () => {
    if (scrollFrame || !activeSectionData || sidebar.hidden) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      const line = stack() + 20;
      const selector = activeView === 'unit'
        ? '[data-gj-unit-head], [data-gj-unit-xh] .gj-block:not(.gj-table-block), tr[data-row-unit], [data-gj-practice], [data-gj-unit="__orphan__"]'
        : '[data-gj-mcq-card]';
      for (const el of contentRoot.querySelectorAll(selector)) {
        if (el.getBoundingClientRect().bottom <= line) continue;
        const d = el.dataset;
        currentInTree(d.gjMcqCard || d.gjUnitHead || d.rowUnit || d.gjPractice?.split(':')[0] ||
          d.gjUnit || el.closest('[data-gj-unit-xh]')?.dataset.gjUnitXh);
        break;
      }
    });
  }, { passive: true });

  function updateSectionBar() {
    if (!sectionBarEl || !manifest) return;
    var secMeta = manifest.sections.find(function (s) { return s.id === activeSectionId; });
    if (!secMeta || !activeSectionData) {
      sectionBarEl.style.display = 'none';
      return;
    }

    var blanksDone = 0, blanksTotal = blankMap.size;
    blankMap.forEach(function (b) {
      if (state.blanks[b.id] && state.blanks[b.id].graded && state.blanks[b.id].ok) blanksDone++;
    });
    var pkDone = 0, pkTotal = pkMap.size;
    pkMap.forEach(function (p) {
      if (state.pk[p.item.id] && state.pk[p.item.id].mode === 'graded' && state.pk[p.item.id].status === 'ok') pkDone++;
    });
    var mcqDone = 0, mcqTotal = mcqMap.size;
    mcqMap.forEach(function (q) {
      if (isMcqResolved(state.mcqs[q.id])) mcqDone++;
    });

    var actionsHtml = activeView === 'unit'
      ? '<button class="mini-btn" type="button" id="gjExpandAllUnits">全部展开</button>' +
        '<button class="mini-btn" type="button" id="gjCollapseAllUnits">全部收起</button>'
      : '<button class="mini-btn" type="button" data-gj-view-jump="unit">返回单元学习</button>';
    if (!reading) actionsHtml = '<button type="button" class="mini-btn gj-version" data-gj-version>' +
      (state.lectureView === 'personal' ? '我的版本' : '跟课正本') + ' ⌄</button>' +
      (ledger?.counts.total ? '<button type="button" class="mini-btn" data-gj-history>旧版记录（' + ledger.counts.total + '）</button>' : '') + actionsHtml;

    sectionBarEl.style.display = '';
    sectionBarEl.innerHTML =
      '<div class="gj-sec-info">' +
        '<h1 class="gj-sec-title">' + esc(secMeta.title) + '</h1>' +
        '<span class="gj-sec-progress">本板块：' + (blanksTotal ? '挖空 <b>' + blanksDone + '</b>/' + blanksTotal + ' · ' : '') + '排坑 <b>' + pkDone + '</b>/' + pkTotal + ' · 选择题 <b>' + mcqDone + '</b>/' + mcqTotal + '</span>' +
      '</div>' +
      '<div class="gj-sec-actions">' + actionsHtml + '</div>';
  }

  // ===== Global Cross-7-Section Search Engine & Spotlight Jump =====
  var SEARCH_PUNCT_RE = /[\s\u3000.,;:!?'"`~@#$%^&*()\-_=+\[\]{}\\|/<>，。、；：！？“”‘’（）【】《》〈〉「」『』〔〕—–·…～￥]/g;
  var SEARCH_PARTICLE_RE = /[的之了在是与和及中里省]/g;

  function stripBlanksSyntax(raw) {
    return String(raw == null ? '' : raw)
      .replace(/\{\{([^{}]+)\}\}/g, '$1')
      .replace(/\*\*((?:(?!\*\*)[^\r\n])+?)\*\*/g, '$1');
  }

  function normBasicRaw(s) {
    return toHalfWidth(String(s == null ? '' : s)).toLowerCase();
  }

  function normBasic(s) {
    return normBasicRaw(s).trim();
  }

  function normCompact(s) {
    return normBasicRaw(s).replace(SEARCH_PUNCT_RE, '');
  }

  function normLoose(s) {
    return normCompact(s).replace(SEARCH_PARTICLE_RE, '');
  }

  function parseMcqNum(id) {
    var m = /(\d+)$/.exec(String(id || ''));
    return m ? parseInt(m[1], 10) : null;
  }

  function parseQueryMcqNum(qBasic) {
    var m = /^(?:t|题|第)?0*(\d{1,3})(?:题)?$/.exec(qBasic);
    if (!m) return null;
    var n = parseInt(m[1], 10);
    return n > 0 ? n : null;
  }

  function makeSearchField(kind, text, weight, label) {
    var clean = String(text == null ? '' : text);
    if (!clean.trim()) return null;
    return {
      kind: kind,
      label: label || '',
      text: clean,
      weight: weight,
      nb: normBasicRaw(clean),
      nc: normCompact(clean),
      nl: normLoose(clean),
    };
  }

  function getSectionMetaInfo(secId) {
    if (!manifest || !Array.isArray(manifest.sections)) {
      return { id: secId, title: secId, order: 99 };
    }
    for (var i = 0; i < manifest.sections.length; i++) {
      if (manifest.sections[i].id === secId) {
        return { id: secId, title: manifest.sections[i].title || secId, order: i };
      }
    }
    return { id: secId, title: secId, order: 99 };
  }

  function ensureSectionSearchDocs(secId, secData) {
    if (!secData || typeof secData !== 'object') return [];
    if (sectionSearchDocs.has(secId)) return sectionSearchDocs.get(secId);

    var secMeta = getSectionMetaInfo(secId);
    var docs = [];
    var docSeq = 0;
    var units = Array.isArray(secData.units) ? secData.units : [];
    var mcqs = Array.isArray(secData.mcqs) ? secData.mcqs : [];
    var localUnitTitleMap = new Map();
    var prevPartTitle = '';

    for (var ui = 0; ui < units.length; ui++) {
      var u = units[ui];
      if (!u || !u.id || u.deprecated) continue;
      var uTitle = String(u.title || '');
      var uPartTitle = typeof u.partTitle === 'string' ? u.partTitle.trim() : '';
      localUnitTitleMap.set(u.id, uTitle);
      globalUnitMeta.set(u.id, {
        sectionId: secId,
        sectionTitle: secMeta.title,
        sectionOrder: secMeta.order,
        unitId: u.id,
        unitTitle: uTitle,
        partTitle: uPartTitle,
      });

      // Unit title doc (+ first occurrence of partTitle banner)
      var uFields = [];
      if (uPartTitle && uPartTitle !== prevPartTitle) {
        var ptf = makeSearchField('partTitle', uPartTitle, 620, '编：');
        if (ptf) uFields.push(ptf);
        prevPartTitle = uPartTitle;
      }
      var uf = makeSearchField('unitTitle', uTitle, 600, '');
      if (uf) uFields.push(uf);
      if (uFields.length > 0) {
        docs.push({
          key: 'unit:' + u.id,
          category: 'knowledge',
          targetType: 'unit',
          typeBadge: '单元',
          typeClass: 'is-knowledge',
          sectionId: secId,
          sectionTitle: secMeta.title,
          sectionOrder: secMeta.order,
          docOrder: docSeq++,
          unitId: u.id,
          unitTitle: uTitle,
          fields: uFields,
        });
      }

      // Knowledge blocks (heading / para / table / tip)
      var blocks = Array.isArray(u.blocks) ? u.blocks : [];
      for (var bi = 0; bi < blocks.length; bi++) {
        var b = blocks[bi];
        if (!b || !b.id) continue;
        globalBlockMeta.set(b.id, {
          sectionId: secId,
          sectionTitle: secMeta.title,
          sectionOrder: secMeta.order,
          unitId: u.id,
          unitTitle: uTitle,
        });

        if (b.type === 'heading') {
          var hLvl = Number(b.level);
          if (!Number.isInteger(hLvl) || hLvl < 1 || hLvl > 4) hLvl = 3;
          var hf = makeSearchField('heading', b.text || '', 580, '');
          if (hf) {
            docs.push({
              key: 'block:' + b.id,
              category: 'knowledge',
              targetType: 'block',
              typeBadge: hLvl <= 3 ? '小节标题' : '知识点',
              typeClass: 'is-knowledge',
              isHeadingBlock: true,
              slotKey: b.id + ':heading',
              sectionId: secId,
              sectionTitle: secMeta.title,
              sectionOrder: secMeta.order,
              docOrder: docSeq++,
              unitId: u.id,
              unitTitle: uTitle,
              blockId: b.id,
              fields: [hf],
            });
          }
        } else if (b.type === 'para') {
          var pText = stripBlanksSyntax(b.text);
          var pf = makeSearchField('para', pText, 450, '');
          if (pf) {
            docs.push({
              key: 'block:' + b.id,
              category: 'knowledge',
              targetType: 'block',
              typeBadge: '知识点',
              typeClass: 'is-knowledge',
              isParaBlock: true,
              slotKey: b.id,
              sectionId: secId,
              sectionTitle: secMeta.title,
              sectionOrder: secMeta.order,
              docOrder: docSeq++,
              unitId: u.id,
              unitTitle: uTitle,
              blockId: b.id,
              fields: [pf],
            });
          }
        } else if (b.type === 'tip') {
          var tipFields = [];
          var tHead = (b.kind ? b.kind + ' · ' : '') + (b.title || '');
          var tf1 = makeSearchField('tipTitle', tHead, 600, '');
          var tf2 = makeSearchField('tipText', b.text || '', 450, '');
          if (tf1) tipFields.push(tf1);
          if (tf2) tipFields.push(tf2);
          if (tipFields.length > 0) {
            docs.push({
              key: 'block:' + b.id,
                origTitle: b.title, origText: b.text,
              category: 'knowledge',
              targetType: 'block',
              typeBadge: b.kind || '知识点',
              typeClass: 'is-knowledge',
              isTipBlock: true,
              tipKind: b.kind || '',
              sectionId: secId,
              sectionTitle: secMeta.title,
              sectionOrder: secMeta.order,
              docOrder: docSeq++,
              unitId: u.id,
              unitTitle: uTitle,
              blockId: b.id,
              fields: tipFields,
            });
          }
        } else if (b.type === 'table') {
          const header = b.headers.flatMap(r => r.cells.map((c, i) => ({ key: r.id + ':c' + i, orig: c.text, col: c.col, skip: c.vContinue }))).filter(c => !c.skip);
          const cols = header.map(c => c.orig);
          var capFields = [];
          if (b.caption) {
            var cf = makeSearchField('tableCaption', b.caption, 600, '表格：');
            if (cf) capFields.push(cf);
          }
          if (cols.length > 0) {
            var colsf = makeSearchField('tableCols', cols.join(' / '), 450, '表头：');
            if (colsf) capFields.push(colsf);
          }
          if (capFields.length > 0) {
            docs.push({
              key: 'block:' + b.id,
              category: 'knowledge',
              targetType: 'block',
              typeBadge: '知识点 · 表格',
              typeClass: 'is-knowledge',
              tableMeta: {
                titleKey: b.caption ? (b.id + ':title') : '',
                origCaption: b.caption || '',
                cols: header,
              },
              sectionId: secId,
              sectionTitle: secMeta.title,
              sectionOrder: secMeta.order,
              docOrder: docSeq++,
              unitId: u.id,
              unitTitle: uTitle,
              blockId: b.id,
              fields: capFields,
            });
          }

          var rows = Array.isArray(b.rows) ? b.rows : [];
          for (var ri = 0; ri < rows.length; ri++) {
            var row = rows[ri];
            if (!row || !row.id) continue;
            var cells = Array.isArray(row.cells) ? row.cells : [];
            var rowFields = [];
            var cleanCells = [];
            var rowCellsMeta = [];
            for (var ci = 0; ci < cells.length; ci++) {
              if (cells[ci].vContinue) continue;
              var cText = stripBlanksSyntax(cells[ci].text);
              cleanCells.push(cText);
              rowCellsMeta.push({
                slotKey: row.id + ':c' + ci,
                origText: cText,
                colKey: header.find(h => h.col === cells[ci].col)?.key || '',
                origCol: cols[ci] || '',
              });
              var cLabel = ci === 0 ? '' : (cols[ci] ? cols[ci] + '：' : '');
              var rcf = makeSearchField(ci === 0 ? 'rowTitle' : 'rowCell', cText, ci === 0 ? 600 : 450, cLabel);
              if (rcf) rowFields.push(rcf);
            }
            if (cleanCells.length > 1) {
              var combinedRow = makeSearchField('rowAll', cleanCells.join(' · '), 420, '');
              if (combinedRow) rowFields.push(combinedRow);
            }
            if (rowFields.length > 0) {
              docs.push({
                key: 'row:' + row.id,
                category: 'knowledge',
                targetType: 'row',
                typeBadge: '知识点 · 表格',
                typeClass: 'is-knowledge',
                rowCellsMeta: rowCellsMeta,
                sectionId: secId,
                sectionTitle: secMeta.title,
                sectionOrder: secMeta.order,
                docOrder: docSeq++,
                unitId: row.unitId || u.id,
                unitTitle: uTitle,
                blockId: b.id,
                rowId: row.id,
                fields: rowFields,
              });
            }
          }
        }
      }

      // Paikeng items
      var groups = Array.isArray(u.paikengGroups) ? u.paikengGroups : [];
      for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi];
        if (!g) continue;
        var items = Array.isArray(g.items) ? g.items : [];
        var seqNum = 0;
        for (var pi = 0; pi < items.length; pi++) {
          var item = items[pi];
          if (!item || !item.id || item.deprecated) continue;
          seqNum++;
          var pFields = [];
          var pkTextStr = getPkText(item);
          var pkf1 = makeSearchField('pkText', pkTextStr, 450, '');
          if (pkf1) pFields.push(pkf1);
          if (!item.isCorrect && item.right) {
            var pkf2 = makeSearchField('pkRight', item.right, 430, '正确：');
            if (pkf2) pFields.push(pkf2);
          }
          if (item.note) {
            var pkf3 = makeSearchField('pkNote', item.note, 200, '简析：');
            if (pkf3) pFields.push(pkf3);
          }
          if (pFields.length > 0) {
            docs.push({
              key: 'pk:' + item.id,
              category: 'paikeng',
              targetType: 'paikeng',
              typeBadge: '排坑 #' + (typeof item.num === 'number' && item.num > 0 ? item.num : seqNum),
              typeClass: 'is-paikeng',
              sectionId: secId,
              sectionTitle: secMeta.title,
              sectionOrder: secMeta.order,
              docOrder: docSeq++,
              unitId: u.id,
              unitTitle: uTitle,
              pkId: item.id,
              fields: pFields,
            });
          }
        }
      }
    }

    // MCQs (never index q.sourceNotes!)
    for (var mi = 0; mi < mcqs.length; mi++) {
      var q = mcqs[mi];
      if (!q || !q.id || q.deprecated) continue;
      var qFields = [];
      var sf = makeSearchField('stem', q.stem || '', 600, '');
      if (sf) qFields.push(sf);
      if (Array.isArray(q.statements)) {
        for (var si = 0; si < q.statements.length; si++) {
          var stf = makeSearchField('stmt', q.statements[si], 450, '');
          if (stf) qFields.push(stf);
        }
      }
      var opts = getMcqOptionsList(q);
      for (var oi = 0; oi < opts.length; oi++) {
        var of = makeSearchField('opt', opts[oi].text, 380, opts[oi].key + '. ');
        if (of) qFields.push(of);
      }
      q = ZZQuizState.effective(q, state.mcqEdits[q.id]);
      if (q.explanation) {
        var expPlain = ZZMcqFormat.parse(q.explanation).plain;
        var ef = makeSearchField('exp', expPlain, 200, '解析：');
        if (ef) qFields.push(ef);
      }
      var dispNum = formatMcqDisplayNum(q.id);
      docs.push({
        key: 'mcq:' + q.id,
        category: 'mcq',
        targetType: 'mcq',
        typeBadge: '选择题 ' + dispNum,
        typeClass: 'is-mcq',
        sectionId: secId,
        sectionTitle: secMeta.title,
        sectionOrder: secMeta.order,
        docOrder: docSeq++,
        unitId: q.unitId || null,
        unitTitle: q.unitId ? (localUnitTitleMap.get(q.unitId) || '') : '本板块拓展 / 通用题组',
        mcqId: q.id,
        mcqNum: parseMcqNum(q.id),
        displayNum: dispNum,
        dupOf: q.dupOf || null,
        stemPreview: String(q.stem || ''),
        fields: qFields,
      });
    }

    sectionSearchDocs.set(secId, docs);
    return docs;
  }

  function getSectionOnce(id) {
    if (sectionCache.has(id)) return Promise.resolve(sectionCache.get(id));
    if (pendingSections.has(id)) return pendingSections.get(id);
    const sec = manifest.sections.find(s => s.id === id);
    if (!sec || !/^(falv|makesi|zhengzhi|wenshi|shengqing|jingji|gongwen)$/.test(id) ||
        sec.file !== id + '.json') return Promise.reject(Error('板块无效'));
    const task = Promise.all([
      fetch('/data/gongji/' + sec.file, { credentials:'same-origin', redirect:'error' })
        .then(r => { if (!r.ok) throw Error('HTTP ' + r.status); return r.json(); }),
      ZZMcqFormat.read('gongji', sec.file),
    ]).then(([source, overlay]) => {
        const data = { ...source, mcqs: ZZMcqFormat.merge(source.mcqs, overlay) };
        if (data.sectionId !== id || data.schemaVersion !== 2 || !Array.isArray(data.units)) throw Error('板块格式异常');
        sectionCache.set(id,data);
        return data;
      }).finally(() => pendingSections.delete(id));
    pendingSections.set(id,task);
    return task;
  }

  function ensureAllSectionsLoaded() {
    if (!allSectionsPromise) {
      const todo = manifest.sections.slice();
      async function load() {
        while (todo.length) {
          try { await getSectionOnce(todo.shift().id); } catch {}
        }
      }
      allSectionsPromise = Promise.all([load(),load(),load()]).finally(() => { allSectionsPromise = null; });
    }
    return allSectionsPromise;
  }

  function buildQuerySpec(rawQuery) {
    var raw = String(rawQuery == null ? '' : rawQuery).trim();
    var basic = normBasic(raw);
    var compact = normCompact(raw);
    var looseRaw = normLoose(raw);
    var loose = looseRaw.length > 0 ? looseRaw : '';
    var mcqNum = parseQueryMcqNum(basic);
    var rawTokens = basic.split(/\s+/).filter(Boolean);
    var tokens = [];
    for (var i = 0; i < rawTokens.length; i++) {
      var tc = normCompact(rawTokens[i]);
      if (!tc) continue;
      var tl = normLoose(rawTokens[i]);
      tokens.push({ raw: rawTokens[i], compact: tc, loose: tl });
    }
    var seed = '';
    var seedMode = 'loose';
    if (loose.length >= 4 && /[\u4e00-\u9fff]/.test(loose)) {
      seed = loose;
      seedMode = 'loose';
    } else if (compact.length >= 4 && /[\u4e00-\u9fff]/.test(compact)) {
      seed = compact;
      seedMode = 'compact';
    }
    var bigrams = [];
    if (seed.length >= 4) {
      for (var j = 0; j < seed.length - 1; j++) {
        bigrams.push(seed.slice(j, j + 2));
      }
    }
    return {
      raw: raw,
      basic: basic,
      compact: compact,
      loose: loose,
      mcqNum: mcqNum,
      tokens: tokens,
      seed: seed,
      seedMode: seedMode,
      bigrams: bigrams,
    };
  }

  function matchOrderedBigrams(hay, bigrams, seedLen) {
    var m = bigrams.length;
    if (m < 3 || !hay || hay.length < 4) return null;
    var maxSpan = Math.max(seedLen * 3, seedLen + 18);
    var minRequired = Math.ceil(m * 0.8);

    // Collect up to 6 candidate start anchors from the first two bigrams
    var starts = [];
    for (var probe = 0; probe < 2 && starts.length < 6; probe++) {
      var from = 0;
      while (starts.length < 6) {
        var found = hay.indexOf(bigrams[probe], from);
        if (found === -1) break;
        starts.push({ startPos: found, firstBigramIdx: probe });
        from = found + 1;
      }
    }
    if (starts.length === 0) return null;

    var best = null;
    for (var s = 0; s < starts.length; s++) {
      var anchor = starts[s];
      var cursor = anchor.startPos;
      var firstPos = -1;
      var lastPos = -1;
      var matched = [];
      for (var i = anchor.firstBigramIdx; i < m; i++) {
        var pos = hay.indexOf(bigrams[i], cursor);
        if (pos === -1) continue;
        if (firstPos !== -1 && (pos - firstPos) > maxSpan) continue;
        if (firstPos === -1) firstPos = pos;
        lastPos = pos + 2;
        matched.push(pos);
        cursor = pos + 1;
      }
      if (matched.length >= minRequired) {
        var span = lastPos - firstPos;
        if (!best || matched.length > best.matched.length || (matched.length === best.matched.length && span < best.span)) {
          best = { matched: matched, firstPos: firstPos, lastPos: lastPos, span: span, ratio: matched.length / m };
        }
      }
    }
    return best;
  }

  function matchField(field, qSpec) {
    // Tier 1a: normBasic direct match
    if (qSpec.basic && field.nb.indexOf(qSpec.basic) !== -1) {
      var exactBasic = field.nb.trim() === qSpec.basic ? 140 : 0;
      return {
        tier: 1,
        mode: 'basic',
        score: 3000 + field.weight + 80 + exactBasic,
        field: field,
      };
    }
    // Tier 1b: normCompact direct match
    if (qSpec.compact && field.nc.indexOf(qSpec.compact) !== -1) {
      var exactCompact = field.nc === qSpec.compact ? 140 : 0;
      return {
        tier: 1,
        mode: 'compact',
        score: 3000 + field.weight + exactCompact,
        field: field,
      };
    }
    // Tier 2: normLoose (particle-stripped) match
    if (qSpec.loose && field.nl.indexOf(qSpec.loose) !== -1) {
      var exactLoose = field.nl === qSpec.loose ? 100 : 0;
      return {
        tier: 2,
        mode: 'loose',
        score: 2200 + field.weight + exactLoose,
        field: field,
      };
    }
    // Tier 3a: Multi-token whitespace query (all tokens hit)
    if (qSpec.tokens.length >= 2) {
      var minPos = Infinity;
      var maxPos = -1;
      var prevPos = -1;
      var ordered = true;
      for (var ti = 0; ti < qSpec.tokens.length; ti++) {
        var tok = qSpec.tokens[ti];
        var p = field.nc.indexOf(tok.compact);
        var pLen = tok.compact.length;
        if (p === -1 && tok.loose) {
          p = field.nl.indexOf(tok.loose);
          pLen = tok.loose.length;
        }
        if (p === -1) return null;
        if (p < minPos) minPos = p;
        if (p + pLen > maxPos) maxPos = p + pLen;
        if (p < prevPos) ordered = false;
        prevPos = p;
      }
      var tSpan = Math.max(0, maxPos - minPos);
      var tCompactBonus = Math.max(0, 160 - Math.min(160, tSpan * 2));
      var tOrderBonus = ordered ? 80 : 0;
      return {
        tier: 3,
        mode: 'tokens',
        score: 1500 + field.weight + tCompactBonus + tOrderBonus,
        field: field,
      };
    }
    // Tier 3b: Continuous Chinese >= 4 chars ordered 2-gram >= 80% + compact span
    if (qSpec.bigrams.length >= 3) {
      var hay = qSpec.seedMode === 'loose' ? field.nl : field.nc;
      var bgRes = matchOrderedBigrams(hay, qSpec.bigrams, qSpec.seed.length);
      if (bgRes) {
        var ratioBonus = Math.round(bgRes.ratio * 120);
        var bgCompactBonus = Math.max(0, 100 - Math.min(100, Math.max(0, bgRes.span - qSpec.seed.length) * 4));
        return {
          tier: 3,
          mode: 'bigrams',
          score: 1100 + field.weight + ratioBonus + bgCompactBonus,
          field: field,
          bgRes: bgRes,
        };
      }
    }
    return null;
  }

  function evaluateDocMatch(doc, qSpec) {
    // 1. Exact MCQ ID or display number match (highest priority)
    if (doc.targetType === 'mcq') {
      if (
        (qSpec.mcqNum !== null && doc.mcqNum === qSpec.mcqNum) ||
        (qSpec.basic && qSpec.basic === String(doc.mcqId || '').toLowerCase())
      ) {
        return {
          score: 10000 - (doc.dupOf ? 30 : 0),
          matchMode: 'mcqNum',
          matchKind: 'num',
          matchedField: doc.fields[0] || null,
          bgRes: null,
        };
      }
    }

    var fieldsToSearch = doc.fields;
    if (doc.isTipBlock && doc.blockId) {
      const uTipEdit = {
        title: getSlotEditedText(doc.blockId + ':title') ?? doc.origTitle,
        text: getSlotEditedText(doc.blockId + ':text') ?? doc.origText,
      };
      var liveTipFields = [];
      const kind = getSlotEditedText(doc.blockId + ':kind') ?? doc.tipKind;
      var liveHead = (kind ? kind + ' · ' : '') + (uTipEdit.title || '');
      var ltf1 = makeSearchField('tipTitle', liveHead, 600, '');
      var ltf2 = makeSearchField('tipText', uTipEdit.text || '', 450, '');
      if (ltf1) liveTipFields.push(ltf1);
      if (ltf2) liveTipFields.push(ltf2);
      if (liveTipFields.length > 0) fieldsToSearch = liveTipFields;
    } else if (state && state.textEdits) {
      if ((doc.isParaBlock || doc.isHeadingBlock) && doc.slotKey) {
        var editedText = getSlotEditedText(doc.slotKey);
        if (editedText !== null) {
          var lf = makeSearchField(doc.isHeadingBlock ? 'heading' : 'para', editedText, doc.isHeadingBlock ? 580 : 450, '');
          if (lf) fieldsToSearch = [lf];
        }
      } else if (doc.tableMeta) {
        var tm = doc.tableMeta;
        var capEdited = tm.titleKey ? getSlotEditedText(tm.titleKey) : null;
        var anyColEdited = false;
        var liveCols = tm.cols.map(function (c) {
          var ce = getSlotEditedText(c.key);
          if (ce !== null) anyColEdited = true;
          return ce !== null ? ce : c.orig;
        });
        if (capEdited !== null || anyColEdited) {
          var liveCapFields = [];
          var effCap = capEdited !== null ? capEdited : tm.origCaption;
          if (effCap) {
            var lcf = makeSearchField('tableCaption', effCap, 600, '表格：');
            if (lcf) liveCapFields.push(lcf);
          }
          if (liveCols.length > 0) {
            var lcolf = makeSearchField('tableCols', liveCols.join(' / '), 450, '表头：');
            if (lcolf) liveCapFields.push(lcolf);
          }
          if (liveCapFields.length > 0) fieldsToSearch = liveCapFields;
        }
      } else if (Array.isArray(doc.rowCellsMeta) && doc.rowCellsMeta.length > 0) {
        var anyCellEdited = false;
        for (var rci = 0; rci < doc.rowCellsMeta.length; rci++) {
          var rcm = doc.rowCellsMeta[rci];
          if (getSlotEditedText(rcm.slotKey) !== null || getSlotEditedText(rcm.colKey) !== null) {
            anyCellEdited = true;
            break;
          }
        }
        if (anyCellEdited) {
          var liveRowFields = [];
          var liveCleanCells = [];
          for (var rci2 = 0; rci2 < doc.rowCellsMeta.length; rci2++) {
            var rcm2 = doc.rowCellsMeta[rci2];
            var ceText = getSlotEditedText(rcm2.slotKey);
            var effCell = ceText !== null ? ceText : rcm2.origText;
            var ceCol = getSlotEditedText(rcm2.colKey);
            var effCol = ceCol !== null ? ceCol : rcm2.origCol;
            liveCleanCells.push(effCell);
            var rcLabel = rci2 === 0 ? '' : (effCol ? effCol + '：' : '');
            var lrcf = makeSearchField(rci2 === 0 ? 'rowTitle' : 'rowCell', effCell, rci2 === 0 ? 600 : 450, rcLabel);
            if (lrcf) liveRowFields.push(lrcf);
          }
          if (liveCleanCells.length > 1) {
            var lcomb = makeSearchField('rowAll', liveCleanCells.join(' · '), 420, '');
            if (lcomb) liveRowFields.push(lcomb);
          }
          if (liveRowFields.length > 0) fieldsToSearch = liveRowFields;
        }
      }
    }

    var best = null;
    for (var i = 0; i < fieldsToSearch.length; i++) {
      var res = matchField(fieldsToSearch[i], qSpec);
      if (res && (!best || res.score > best.score)) {
        best = res;
      }
    }
    if (!best) return null;
    return {
      score: best.score - (doc.dupOf ? 30 : 0),
      matchMode: best.mode,
      matchKind: best.field.kind,
      matchedField: best.field,
      bgRes: best.bgRes || null,
    };
  }

  function collectUserNoteHits(qSpec) {
    var out = [];
    if (!state || !state.notes || typeof state.notes !== 'object') return out;
    var keys = Object.keys(state.notes);
    for (var i = 0; i < keys.length; i++) {
      var targetKey = keys[i];
      var list = state.notes[targetKey];
      if (!Array.isArray(list) || list.length === 0) continue;
      var meta = globalBlockMeta.get(targetKey) || globalUnitMeta.get(targetKey);
      if (!meta) continue;
      var isBlock = globalBlockMeta.has(targetKey);
      for (var j = 0; j < list.length; j++) {
        var n = list[j];
        if (!n || n.deleted) continue;
        var nFields = [];
        var qTxt = n.anchorText || n.quote || '';
        var cTxt = n.text || n.content || '';
        var nf1 = makeSearchField('noteTitle', qTxt, 440, '笔记「引文」：');
        var nf2 = makeSearchField('noteText', cTxt, 380, '手账：');
        if (nf1) nFields.push(nf1);
        if (nf2) nFields.push(nf2);
        var best = null;
        for (var f = 0; f < nFields.length; f++) {
          var res = matchField(nFields[f], qSpec);
          if (res && (!best || res.score > best.score)) best = res;
        }
        if (best) {
          out.push({
            key: 'note:' + targetKey + ':' + (n.id || j),
            category: 'knowledge',
            targetType: isBlock ? 'block' : 'unit',
            typeBadge: '手账笔记',
            typeClass: 'is-note',
            sectionId: meta.sectionId,
            sectionTitle: meta.sectionTitle,
            sectionOrder: meta.sectionOrder,
            docOrder: 90000 + j,
            unitId: meta.unitId,
            unitTitle: meta.unitTitle,
            blockId: isBlock ? targetKey : null,
            score: best.score,
            matchMode: best.mode,
            matchKind: best.field.kind,
            matchedField: best.field,
            bgRes: best.bgRes || null,
          });
        }
      }
    }
    return out;
  }

  function runGlobalSearch(rawQuery) {
    var qSpec = buildQuerySpec(rawQuery);
    if (!qSpec.raw) return [];

    var hits = [];
    var sectionsOrder = (manifest && Array.isArray(manifest.sections)) ? manifest.sections : [];
    for (var s = 0; s < sectionsOrder.length; s++) {
      var secId = sectionsOrder[s].id;
      if (!sectionCache.has(secId)) continue;
      var docs = ensureSectionSearchDocs(secId, sectionCache.get(secId));
      for (var d = 0; d < docs.length; d++) {
        var doc = docs[d];
        var m = evaluateDocMatch(doc, qSpec);
        if (!m) continue;
        hits.push({
          key: doc.key,
          category: doc.category,
          targetType: doc.targetType,
          typeBadge: doc.typeBadge,
          typeClass: doc.typeClass,
          sectionId: doc.sectionId,
          sectionTitle: doc.sectionTitle,
          sectionOrder: doc.sectionOrder,
          docOrder: doc.docOrder,
          unitId: doc.unitId,
          unitTitle: doc.unitTitle,
          blockId: doc.blockId || null,
          rowId: doc.rowId || null,
          pkId: doc.pkId || null,
          mcqId: doc.mcqId || null,
          displayNum: doc.displayNum || '',
          stemPreview: doc.stemPreview || '',
          score: m.score,
          matchMode: m.matchMode,
          matchKind: m.matchKind,
          matchedField: m.matchedField,
          bgRes: m.bgRes,
        });
      }
    }

    var noteHits = collectUserNoteHits(qSpec);
    for (var ni = 0; ni < noteHits.length; ni++) hits.push(noteHits[ni]);

    hits.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (a.sectionOrder !== b.sectionOrder) return a.sectionOrder - b.sectionOrder;
      return a.docOrder - b.docOrder;
    });

    return hits;
  }

  function applyJumpFlash(targetEl, viewportTop) {
    clearTimeout(jumpFlashTimer);
    if (lastJumpFlashEl && lastJumpFlashEl !== targetEl) {
      lastJumpFlashEl.classList.remove('gj-jump-flash');
    }
    if (!targetEl) {
      lastJumpFlashEl = null;
      return;
    }
    targetEl.classList.remove('gj-jump-flash');
    try { void targetEl.offsetWidth; } catch (e) {}
    targetEl.classList.add('gj-jump-flash');
    lastJumpFlashEl = targetEl;
    if (typeof targetEl.scrollIntoView === 'function') {
      const key = activeView === 'quiz' ? targetEl.closest('[data-gj-mcq-card]')?.dataset.gjMcqCard
        : targetEl.closest('[data-row-unit]')?.dataset.rowUnit || targetEl.closest('[data-gj-unit-xh]')?.dataset.gjUnitXh ||
          targetEl.closest('[data-gj-practice]')?.dataset.gjPractice.split(':')[0] || targetEl.closest('[data-gj-unit]')?.dataset.gjUnit;
      if (key) {
        currentInTree(key);
        if (activeView === 'unit' && key !== '__orphan__') { state.ui.unitId = key; saveState(true); }
      }
      const offset = viewportTop ?? (stack() + 12);
      const align = () => window.scrollTo({ top: window.scrollY + targetEl.getBoundingClientRect().top - offset, behavior: 'instant' });
      align();
      // 原文的平滑滚动还没结束就点返回时，合成线程可能晚一帧送达最后的滚动量。
      if (viewportTop != null) requestAnimationFrame(() => {
        if (targetEl.isConnected && lastJumpFlashEl === targetEl && !flashTarget) align();
      });
    }
    jumpFlashTimer = setTimeout(function () {
      if (targetEl) targetEl.classList.remove('gj-jump-flash');
      if (lastJumpFlashEl === targetEl) lastJumpFlashEl = null;
    }, 1800);
  }

  function unitTarget(uid) {
    const id = cssEsc(uid);
    return contentRoot.querySelector('[data-gj-unit="' + id + '"],tr[data-row-unit="' + id + '"],[data-gj-unit-xh="' + id + '"]:not(:empty)');
  }

  // A search for a correction or explanation must never grade/reveal the pit.
  function pitDestination(card, field) {
    if (!field?.plain) return card;
    const source = card.querySelector('.gj-pk-text');
    if (field.role === '原句') return source || card;
    const shown = [...card.querySelectorAll('.gj-pk-right,.gj-pk-note')].find(n => n.textContent === field.plain);
    if (shown) return shown;
    const excerpt = document.createElement('aside');
    excerpt.className = 'gj-pk-reveal gj-pk-search';
    const label = document.createElement('b');
    label.textContent = field.role + '　';
    const body = document.createElement('span');
    body.textContent = field.plain;
    excerpt.append(label, body);
    card.append(excerpt);
    refreshLayers();
    return body;
  }

  async function jumpToSearchResult(hit, opts) {
    if (!hit || !hit.sectionId) return false;
    var myJump = ++jumpSeq;
    contentRoot.querySelector('.gj-pk-search')?.remove();
    closeAllPopovers();

    var desiredView = hit.targetType === 'mcq' && !opts?.fromLecture ? activeView : 'unit';
    var viewChanged = desiredView !== activeView;
    if (viewChanged) {
      activeView = desiredView;
      state.ui.view = activeView;
      saveState(true);
    }

    var sectionSwitched = hit.sectionId !== activeSectionId || !activeSectionData;
    if (sectionSwitched) {
      await selectSection(hit.sectionId, false, { skipInitialRender: true });
      if (myJump !== jumpSeq) return false;
      if (activeSectionId !== hit.sectionId || !activeSectionData) return false;
      if (opts?.openUnits) openUnits = new Set(opts.openUnits);
    }

    var needRender = sectionSwitched || viewChanged;

    if (hit.targetType === 'mcq') {
      var q = mcqMap.get(hit.mcqId);
      if (q && hit.matchKind === 'exp' && !state.mcqs[q.id] && !mcqPeekExp.has(q.id)) {
        mcqPeekExp.add(q.id);
        needRender = true;
      }
      if (activeView === 'quiz') {
        if (q && q.dupOf && !showDuplicates) {
          showDuplicates = true;
          needRender = true;
        }
        if (q && quizFilter !== 'all') {
          var qSt = state.mcqs[q.id];
          var hiddenByFilter =
            (quizFilter === 'todo' && !!qSt) ||
            (quizFilter === 'wrong' && !(qSt && !isMcqResolved(qSt))) ||
            (quizFilter === 'multi' && q.qType !== '多选');
          if (hiddenByFilter) {
            quizFilter = 'all';
            needRender = true;
          }
        }
      } else {
        var mcqUnitId = (hit.unitId && unitMap.has(hit.unitId)) ? hit.unitId : '__orphan__';
          if (!openPractice.has(mcqUnitId + ':mcq')) { openPractice.add(mcqUnitId + ':mcq'); needRender = true; }
        if (!openUnits.has(mcqUnitId)) {
          openUnits.add(mcqUnitId);
          if (mcqUnitId !== '__orphan__') {
            state.ui.unitId = mcqUnitId;
            saveState(true);
          }
          needRender = true;
        }
      }
    } else {
      if (hit.unitId && unitMap.has(hit.unitId)) {
        if (hit.pkId && !openPractice.has(hit.unitId + ':pk')) { openPractice.add(hit.unitId + ':pk'); needRender = true; }
        if (!openUnits.has(hit.unitId)) {
          openUnits.add(hit.unitId);
          state.ui.unitId = hit.unitId;
          saveState(true);
          needRender = true;
        }
        if (globalEditMode) {
          setGlobalEditMode(false, { silent: true });
          needRender = true;
        }
      }
    }

    if (needRender) {
      renderMain();
    }

    var targetEl = null;
    if (hit.targetType === 'mcq') {
      targetEl = contentRoot.querySelector('[data-gj-mcq="' + cssEsc(hit.mcqId) + '"]');
    } else if (hit.targetType === 'row') {
      targetEl = contentRoot.querySelector('tr[data-gj-row="' + cssEsc(hit.rowId) + '"]');
      if (!targetEl && hit.blockId) {
        targetEl = contentRoot.querySelector('[data-gj-block="' + cssEsc(hit.blockId) + '"]');
      }
    } else if (hit.targetType === 'block') {
      targetEl = contentRoot.querySelector('[data-gj-block="' + cssEsc(hit.blockId) + '"]');
    } else if (hit.targetType === 'paikeng') {
      targetEl = contentRoot.querySelector('[data-gj-pk-id="' + cssEsc(hit.pkId) + '"]');
    } else if (hit.targetType === 'unit') {
      targetEl = unitTarget(hit.unitId);
    }

    if (!targetEl && !needRender) {
      renderMain();
      if (hit.targetType === 'mcq') targetEl = contentRoot.querySelector('[data-gj-mcq="' + cssEsc(hit.mcqId) + '"]');
      else if (hit.targetType === 'row') targetEl = contentRoot.querySelector('tr[data-gj-row="' + cssEsc(hit.rowId) + '"]');
      else if (hit.targetType === 'block') targetEl = contentRoot.querySelector('[data-gj-block="' + cssEsc(hit.blockId) + '"]');
      else if (hit.targetType === 'paikeng') targetEl = contentRoot.querySelector('[data-gj-pk-id="' + cssEsc(hit.pkId) + '"]');
      else if (hit.targetType === 'unit') targetEl = unitTarget(hit.unitId);
    }

    if (opts?.scroll === false) return targetEl;
    if (targetEl && hit.pkId && ['pkNote', 'pkRight'].includes(hit.matchKind)) {
      targetEl = pitDestination(targetEl, { plain: hit.matchedField?.text, role: hit.matchKind === 'pkNote' ? '简析' : '正确说法' });
    }
    applyJumpFlash(targetEl);
    return !!targetEl;
  }

  function connectKnowledge(confirmed) {
    const names = { stem:'题干', stmt:'题干', exp:'解析', opt:'选项' };
    knowledge = ZZKnowledge.mount({
      moduleId:'gongji', input:searchInput, clear:searchClear, panel:searchDropdown,
      owner:confirmed ? ZZKnowledge.ownerOf(currentUser) : null,
      manifest, gongji:getSectionOnce, sticky:stack,
      overlay:() => ({ textEdits:state.textEdits,tipEdits:state.tipEdits }),
      blanks:f => ZZKnowledgeIndex.activeBlanks(f.plain,f.blanks,blankOverrides,f.slot),
      suggestLocal(term) {
        return runGlobalSearch(term).map(h => {
          const text = h.matchedField?.text || h.stemPreview || '';
          const start = Math.max(0,text.indexOf(term)-14);
          const coords = !h.mcqId && h.typeClass !== 'is-note' ? {
            source:'gongji',section:h.sectionId,unit:h.unitId,kind:h.pkId ? 'pk' : h.targetType,
            block:h.blockId || undefined,row:h.rowId || undefined,pk:h.pkId || undefined
          } : null;
          return { key:h.key, category:h.category, hit:h, coords,
            fuzzy:['loose','tokens','bigrams'].includes(h.matchMode),
            title:h.mcqId ? h.displayNum + ' · ' + (names[h.matchKind] || '选择题') : h.unitTitle,
            badge:h.mcqId ? h.sectionTitle : h.typeBadge, snippet:text.slice(start,start+56) };
        });
      },
      commitLocal:item => jumpToSearchResult(item.hit),
      card:'article[data-gj-mcq-card]',
      label:id => id ? mcqMap.get(id).qType + ' ' + formatMcqDisplayNum(id) :
        activeView === 'quiz' ? '筛选列表' : '原单元',
      live:() => !!(editingTextSlots.size || editingTipBlocks.size || multiDrafts.size || globalEditMode ||
        document.querySelector('.mcq-editor,.gj-text-editor,.gj-tip-editor')),
      capture:() => ({
        section:activeSectionId,view:activeView,unit:state.ui.unitId,open:[...openUnits],
        filter:quizFilter,duplicates:showDuplicates,sidebar:{...state.ui.sidebar},toc:sidebar.scrollTop,
        practice:[...openPractice], peek:[...mcqPeekExp]
      }),
      async restore(s,id) {
        if (!manifest.sections.some(m => m.id === s.section)) return;
        await selectSection(s.section,false,{skipInitialRender:true});
        activeView = state.ui.view = s.view === 'quiz' ? 'quiz' : 'unit';
        state.ui.unitId = unitMap.has(s.unit) ? s.unit : '';
        state.ui.sidebar = {unit:s.sidebar.unit !== false,quiz:!!s.sidebar.quiz};
        openUnits = new Set(s.open.filter(uid => unitMap.has(uid) || uid === '__orphan__'));
        openPractice.clear();
        for (const k of s.practice || []) openPractice.add(k);
        mcqPeekExp = new Set(s.peek.filter(mid => mcqMap.has(mid)));
        quizFilter = ['all','todo','wrong','multi'].includes(s.filter) ? s.filter : 'all';
        showDuplicates = !!s.duplicates;
        renderMain();
        sidebar.scrollTop = s.toc;
        saveState(true);
        if (id) return contentRoot.querySelector('[data-gj-mcq-card="' + cssEsc(id) + '"]');
      },
      async locate(t,f) {
        const mcq = /^gj-q-bs-\d{3}$/.test(t.block) ? t.block : null;
        const node = await jumpToSearchResult({sectionId:t.section,unitId:t.unit,blockId:t.block,rowId:t.row,
          pkId:t.pk,mcqId:mcq,targetType:t.pk ? 'paikeng' : mcq ? 'mcq' : t.kind},{scroll:false,fromLecture:true});
        if (!node) return;
        if (mcq) return node.querySelector('.gj-mcq-stem') || node;
        state.ui.unitId = t.unit;
        currentInTree(t.unit);
        if (t.pk) return pitDestination(node, f);
        if (t.kind === 'unit') {
          if (f?.plain === unitMap.get(t.unit)?.partTitle) {
            const banner = [...contentRoot.querySelectorAll('.gj-part-title')].find(n => n.textContent === f.plain);
            if (banner) return banner;
          }
          return contentRoot.querySelector('[data-gj-unit-head="' + cssEsc(t.unit) + '"] .gj-unit-title') || node;
        }
        return t.slot && node.querySelector('[data-gj-slot="' + cssEsc(t.slot) + '"]') || node;
      }
    });
    return knowledge.ready;
  }

  function updateGlobalEditButtonUI() {
    if (!globalEditBtn) return;
    globalEditBtn.classList.toggle('is-active', globalEditMode);
    globalEditBtn.setAttribute('aria-pressed', globalEditMode ? 'true' : 'false');
    globalEditBtn.textContent = globalEditMode ? '✓ 完成编辑' : '✎ 调挖空';
    globalEditBtn.title = globalEditMode
      ? '退出调挖空与改字模式，恢复正常学习'
      : '全局开关调挖空与改字编辑模式';
  }

  function setGlobalEditMode(nextOn, opts) {
    if (reading) return;
    var target = !!nextOn;
    var silent = !!(opts && opts.silent);
    var switchedFromQuiz = false;

    if (target) {
      closeAllPopovers();
      if (draw.isOn()) draw.setOn(false);
      if (activeView === 'quiz') {
        activeView = 'unit';
        state.ui.view = 'unit';
        saveState(true);
        switchedFromQuiz = true;
      }
      globalEditMode = true;
    } else {
      globalEditMode = false;
      editingTextSlots.clear();
      editingTipBlocks.clear();
      if (overridesDirty) flushCloudSync(false);
    }

    updateGlobalEditButtonUI();
    if (!silent) {
      if (switchedFromQuiz) {
        renderMain();
      } else if (activeSectionData && activeView === 'unit') {
        renderUnitView();
        updateSectionBar();
        updateGlobalStats();
      }
    }
  }

  function isMcqResolved(m) {
    return !!m && (m.ok || m.fixed === true);
  }

  var drawHost = {
    id: 'gongji',
    anchors: function () {
      var list = [];
      contentRoot.querySelectorAll('[data-gj-mcq-card],[data-gj-block],[data-gj-pk-card]').forEach(function (el) {
        var d = el.dataset;
        var key = d.gjMcqCard ? 'q:' + activeSectionId + ':' + d.gjMcqCard
          : d.gjPkCard ? 'pk:' + d.gjPkCard : 'b:' + d.gjBlock;
        list.push([key, el]);
      });
      contentRoot.querySelectorAll('.gj-quiz-list,.gj-unit-body').forEach(function (el) {
        var key = el.dataset.gjUnitBody || 'quiz:' + activeSectionId;
        if (state?.drawings[key]?.length) list.push([key, el, true]);
      });
      return list;
    },
    load: function (uid) { return state.drawings[uid] || []; },
    save: function (uid, strokes) {
      const next = { ...state, drawings: { ...state.drawings, [uid]: strokes } };
      if (strokes.length && utf8ByteLength(JSON.stringify(next)) > MAX_STATE_BYTES) throw Error('笔迹未保存，请精简后重试');
      const prior = state.drawings[uid];
      if (strokes.length) state.drawings[uid] = strokes;
      else delete state.drawings[uid];
      // Ink changes no progress counts. Replacing the section bar here used to
      // trigger a full annotation layout (and a scroll jump) on every pen-up.
      if (persistState() === false) {
        if (prior) state.drawings[uid] = prior;
        else delete state.drawings[uid];
        throw Error('笔迹未保存');
      }
    },
    clear: function (uid) {
      this.save(uid, []);
    },
  };
  draw.registerHost(drawHost);
  document.addEventListener('zz:draw-mode', function (e) {
    if (e.detail.hostId !== 'gongji' || !e.detail.on) return;
    knowledge?.reset();
    closeAllPopovers();
    if (globalEditMode) setGlobalEditMode(false);
  });

  function renderUnitXhHeaderActionsHtml(uid, hasBlanks) {
    if (reading) {
      return '';
    }
    var html = '';
    if (hasBlanks) {
      html +=
        '<button class="mini-btn primary" type="button" data-gj-unit-grade-blanks="' + esc(uid) + '">' + (globalEditMode ? '核对' : '核对本单元填空') + '</button>' +
        '<button class="mini-btn" type="button" data-gj-unit-reveal-blanks="' + esc(uid) + '">' + (globalEditMode ? '看全部' : '全部看答案') + '</button>' +
        '<button class="mini-btn" type="button" data-gj-unit-clear-blanks="' + esc(uid) + '">' + (globalEditMode ? '重练' : '隐藏重练') + '</button>';
    }
    if (globalEditMode) return html;
    html += '<button class="mini-btn gj-note-add-btn" type="button" data-gj-unit-add-note="' + esc(uid) + '" title="给本单元写一条手账总结笔记">+ 记笔记</button>';
    return html;
  }

  function renderUnitXhRibbonHtml(uid) {
    if (!globalEditMode) return '';
    const count = unitOverrides(uid).length;
    var syncInfo = getOverridesSyncBadgeInfo();
    return (
      '<div class="gj-be-ribbon" data-gj-be-ribbon="' + esc(uid) + '">' +
        '<span>划词挖空 · 点标签取消 · 改字存入我的版本</span>' +
        '<span class="gj-be-ribbon-actions">' +
          '<span class="gj-be-sync' + (syncInfo.cls ? (' ' + syncInfo.cls) : '') + '">' + esc(syncInfo.text) + '</span>' +
          (count ? '<button class="mini-btn gj-be-reset-btn" type="button" data-gj-unit-reset-overrides="' + esc(uid) +
            '">清除此单元自建空（' + count + '）</button>' : '') +
          (blankUndo.length ? '<button type="button" class="mini-btn" data-gj-undo-blanks>撤销上次调整</button>' : '') +
          '<button class="mini-btn gj-be-done-btn" type="button" data-gj-exit-global-edit="1">✓ 完成编辑</button>' +
        '</span>' +
      '</div>'
    );
  }

  function refreshLayers() {
    if (!refreshFrame) refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0;
      margins?.refresh();
      draw.refresh();
    });
  }

  function practiceInfo(u, type) {
    const pk = type === 'pk';
    const ids = pk ? u.paikengGroups.flatMap(g => g.items.filter(it => pkMap.has(it.id)).map(it => it.id)) :
      u.mcqIds.filter(id => mcqMap.has(id));
    const scores = pk ? state.pk : state.mcqs;
    const done = ids.filter(id => pk ? scores[id]?.mode === 'graded' : !!scores[id]).length;
    const ok = ids.filter(id => pk ? scores[id]?.mode === 'graded' && scores[id]?.status === 'ok' : isMcqResolved(scores[id])).length;
    const dirty = ids.some(id => scores[id] || (!pk && (multiDrafts.get(id)?.size || mcqPeekExp.has(id))));
    return { ids, scores, dirty, label: '已做 ' + done + '/' + ids.length + '，已掌握 ' + ok };
  }

  function practiceHtml(u, type) {
    const key = u.id + ':' + type;
    const { ids, dirty, label } = practiceInfo(u, type);
    const isPk = type === 'pk';
    const expanded = ids.length > 0 && openPractice.has(key);
    const panel = 'gj-practice-' + u.id + '-' + type;
    const title = (isPk ? '排坑手册' : '配套选择题') + '（' + ids.length + ' 题）';
    let body = '';
    if (expanded) {
      body = isPk ? u.paikengGroups.map(g => '<div class="gj-pk-group">' +
        (g.title ? '<h3 class="gj-pk-group-title">' + esc(g.title) + '</h3>' : '') +
        g.items.filter(it => pkMap.has(it.id)).map(it => renderPkItemHtml(it.id)).join('') + '</div>').join('') :
        ids.map(mid => renderMcqCardHtml(mcqMap.get(mid))).join('');
    }
    return '<section class="gj-sub gj-sub-' + type + ' gj-practice" data-gj-practice="' + key + '">' +
      '<div class="gj-sub-head"><button type="button" class="gj-sub-title" data-gj-practice-toggle="' + key +
      '" aria-controls="' + panel + '" aria-expanded="' + expanded + '"' + (ids.length ? '' : ' disabled') + '>' +
      '<span class="gj-sub-dot"></span>' + title + '<span class="gj-pill">' + (ids.length ? label : '') + '</span></button>' +
      (reading ? '' : (practiceUndo.has(key) ? '<button type="button" class="mini-btn" data-gj-practice-undo="' + key + '">撤销</button>' : '') +
        '<button type="button" class="mini-btn gj-redo" data-gj-practice-reset="' + key + '"' +
        (dirty ? '' : ' disabled') + '>一键重做</button>') +
      '</div><div id="' + panel + '" class="gj-practice-content"' + (expanded ? '' : ' hidden') + '>' + body + '</div></section>';
  }

  function changePractice(btn) {
    const { gjPracticeToggle, gjPracticeReset, gjPracticeUndo } = btn.dataset;
    const key = gjPracticeToggle || gjPracticeReset || gjPracticeUndo;
    const [uid, type] = key.split(':');
    const u = unitMap.get(uid);
    const { ids, scores, dirty } = practiceInfo(u, type);
    if (!ids.length || reading && !gjPracticeToggle) return;
    const old = btn.closest('[data-gj-practice]');
    const y = old.getBoundingClientRect().top;
    if (gjPracticeToggle) {
      if (openPractice.has(key)) openPractice.delete(key);
      else openPractice.add(key);
    } else {
      const previous = practiceUndo.get(key);
      const before = ids.map(id => [id, scores[id], multiDrafts.get(id), mcqPeekExp.has(id)]);
      if (gjPracticeReset) {
        if (!dirty) return;
        for (const id of ids) {
          delete scores[id];
          if (type === 'mcq') { multiDrafts.delete(id); mcqPeekExp.delete(id); }
        }
      } else {
        for (const [id, score, draft, peek] of previous || []) {
          if (score && !scores[id]) scores[id] = score;
          if (type === 'mcq' && !multiDrafts.has(id) && scores[id] === score) {
            if (draft) multiDrafts.set(id, draft);
            if (peek) mcqPeekExp.add(id);
          }
        }
      }
      const wasDirty = syncDirty;
      if (saveState() === false) {
        syncDirty = wasDirty;
        for (const [id, score, draft, peek] of before) {
          if (score === undefined) delete scores[id];
          else scores[id] = score;
          if (type === 'mcq') {
            if (draft) multiDrafts.set(id, draft);
            else multiDrafts.delete(id);
            if (peek) mcqPeekExp.add(id);
            else mcqPeekExp.delete(id);
          }
        }
        return;
      }
      if (gjPracticeReset) practiceUndo.set(key, before);
      else practiceUndo.delete(key);
      openPractice.add(key);
    }
    closeAllPopovers();
    old.outerHTML = practiceHtml(u, type);
    const toggle = contentRoot.querySelector('[data-gj-practice-toggle="' + key + '"]');
    toggle.focus({ preventScroll: true });
    const drift = toggle.closest('section').getBoundingClientRect().top - y;
    if (drift) window.scrollBy({ top: drift, behavior: 'instant' });
    refreshUnitMiniStats(uid);
    refreshLayers();
  }

  function courseGroups() {
    const groups = [];
    for (const u of unitMap.values()) {
      if (!groups.length || !u.continuousWithPrev) groups.push([]);
      groups.at(-1).push(u);
    }
    return groups;
  }

  function unitHeader(u, expanded) {
    const key = u.id + ':title';
    return '<div class="gj-unit-head" data-gj-unit-head="' + u.id + '">' +
      '<div class="gj-unit-head-left"><h2 class="gj-unit-title" data-gj-slot="' + key + '">' + slotContent(key) + '</h2></div>' +
      '<button type="button" class="gj-unit-head-right" data-gj-unit-toggle="' + u.id + '" aria-expanded="' + expanded +
      '" aria-label="展开或收起' + esc(u.title) + '"><span class="gj-unit-mini-stats" data-gj-unit-stats="' +
      u.id + '">' + totals(getUnitStats(u)).join('/') + '</span><span class="gj-unit-chevron" aria-hidden="true">▼</span></button></div>';
  }

  function unitTools(u) {
    const actions = renderUnitXhHeaderActionsHtml(u.id, getUnitStats(u).blanksTotal > 0);
    return '<div class="gj-sub-head"><div class="gj-sub-title"><span class="gj-sub-dot"></span>消化清单</div>' +
      '<div class="gj-sub-actions" data-gj-xh-actions="' + u.id + '">' + actions + '</div>' +
      renderUnitXhRibbonHtml(u.id) + '</div>';
  }

  // A table can span multiple curriculum units. Keep the printed flow contiguous;
  // each owner still has separate controls and two independent practice panels.
  function renderCourseGroup(group, idx, groups) {
    const first = group[0];
    const expanded = group.some(u => openUnits.has(u.id));
    if (expanded) group.forEach(u => openUnits.add(u.id));
    let body = '';
    if (expanded) {
      body = '<section class="gj-sub gj-sub-xh">' + unitTools(first) +
        group.map(u => '<div class="gj-blocks" data-gj-unit-xh="' + u.id + '">' +
          u.blocks.map(b => '<div class="gj-block-wrap">' + renderBlockHtml(b.id) + '</div>').join('') + '</div>').join('') + '</section>' +
        group.map((u, i) => '<div class="gj-unit-practice">' + (i ? unitHeader(u, true) + unitTools(u) : '') +
          practiceHtml(u, 'pk') + practiceHtml(u, 'mcq') + '</div>').join('');
    }
    const title = first.id + ':partTitle';
    const banner = first.partTitle && first.partTitle !== groups[idx - 1]?.[0].partTitle
      ? '<div class="gj-part-banner" data-gj-part-unit="' + first.id + '"><div>' + esc(getSectionMetaInfo(activeSectionId).title) +
        '</div><h1 class="gj-part-title" data-gj-slot="' + title + '">' + slotContent(title) + '</h1></div>' : '';
    return banner + '<section class="gj-unit-card' + (expanded ? ' is-open' : '') +
      (globalEditMode ? ' is-editing-blanks gj-mode-blank' : '') + '" data-gj-unit-card="' + first.id + '" data-gj-unit="' + first.id +
      '">' + unitHeader(first, expanded) + '<div class="gj-unit-body" data-gj-unit-body="' + first.id + '">' + body + '</div></section>';
  }


  function renderUnitView() {
    var units = [];
    unitMap.forEach(function (u) { units.push(u); });

    var orphans = getOrphanMcqs();

    if (units.length === 0 && orphans.length === 0) {
      contentRoot.innerHTML =
        '<div class="gj-state-card">' +
          '<div class="gj-state-title">本板块暂无学习单元</div>' +
          '<div class="gj-state-desc">当前板块尚未收录单元数据。</div>' +
        '</div>';
      return;
    }

    var html = courseGroups().map(renderCourseGroup).join('');

    if (orphans.length > 0) {
      var orphanId = '__orphan__';
      var isOrphanOpen = openUnits.has(orphanId) || units.length === 0;
      var orphanDone = orphans.filter(function (q) { return isMcqResolved(state.mcqs[q.id]); }).length;
      html +=
        '<section class="gj-unit-card' + (isOrphanOpen ? ' is-open' : '') + '" data-gj-unit-card="' + orphanId + '" data-gj-unit="' + orphanId + '">' +
          '<button type="button" class="gj-unit-head" data-gj-unit-toggle="' + orphanId + '" aria-expanded="' + (isOrphanOpen ? 'true' : 'false') + '">' +
            '<div class="gj-unit-head-left">' +
              '<h2 class="gj-unit-title">本板块拓展 / 通用题组</h2>' +
            '</div>' +
            '<div class="gj-unit-head-right">' +
              '<div class="gj-unit-mini-stats" data-gj-unit-stats="__orphan__"><span class="gj-mini-pill' + (orphanDone >= orphans.length ? ' is-done' : '') + '">选择 ' + orphanDone + '/' + orphans.length + '</span></div>' +
              '<span class="gj-unit-chevron" aria-hidden="true">▼</span>' +
            '</div>' +
          '</button>' +
          '<div class="gj-unit-body" data-gj-unit-body="' + orphanId + '">' +
            (isOrphanOpen
              ? '<section class="gj-sub gj-sub-mcq">' +
                  '<div class="gj-sub-head"><div class="gj-sub-title"><span class="gj-sub-dot"></span><span>讲义未单独分节的专项真题（' + orphans.length + ' 题）</span></div></div>' +
                  orphans.map(renderMcqCardHtml).join('') +
                '</section>'
              : '') +
          '</div>' +
        '</section>';
    }

    contentRoot.innerHTML = html;
    renderTree();
    refreshLayers();
  }

  function renderQuizView() {
    var allList = [];
    mcqMap.forEach(function (q) { allList.push(q); });
    allList.sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });

    var dupCount = 0;
    allList.forEach(function (q) { if (q.dupOf) dupCount++; });

    var baseList = allList.filter(function (q) {
      if (!showDuplicates && q.dupOf) return false;
      return true;
    });

    var counts = { all: baseList.length, todo: 0, wrong: 0, multi: 0 };
    baseList.forEach(function (q) {
      var st = state.mcqs[q.id];
      if (!st) counts.todo++;
      else if (!isMcqResolved(st)) counts.wrong++;
      if (q.qType === '多选') counts.multi++;
    });

    var visible = baseList.filter(function (q) {
      var st = state.mcqs[q.id];
      if (quizFilter === 'todo') return !st;
      if (quizFilter === 'wrong') return !!st && !isMcqResolved(st);
      if (quizFilter === 'multi') return q.qType === '多选';
      return true;
    });

    var filterBar =
      '<div class="gj-quiz-bar">' +
        '<div class="gj-filter-chips">' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'all' ? ' active' : '') + '" data-gj-filter="all">全部 <span data-gj-fcount="all">' + counts.all + '</span></button>' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'todo' ? ' active' : '') + '" data-gj-filter="todo">未做 <span data-gj-fcount="todo">' + counts.todo + '</span></button>' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'wrong' ? ' active-err' : '') + '" data-gj-filter="wrong">错题 <span data-gj-fcount="wrong">' + counts.wrong + '</span></button>' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'multi' ? ' active' : '') + '" data-gj-filter="multi">多选 <span data-gj-fcount="multi">' + counts.multi + '</span></button>' +
        '</div>' +
        (dupCount > 0
          ? '<label class="gj-dup-toggle"><input type="checkbox" id="gjToggleDup"' + (showDuplicates ? ' checked' : '') + ' /> 显示重复题（' + dupCount + '）</label>'
          : '') +
      '</div>';

    var cardsHtml = visible.length > 0
      ? visible.map(renderMcqCardHtml).join('')
      : '<div class="gj-state-card"><div class="gj-state-title">当前筛选条件下没有题目</div><div class="gj-state-desc">切换上方筛选项或清除搜索条件即可查看其他题目。</div></div>';

    contentRoot.innerHTML = filterBar + '<div class="gj-quiz-list">' + cardsHtml + '</div>';
    renderTree();
    refreshLayers();
  }

  function renderMain() {
    updateViewButtons();
    updateSectionBar();
    if (!activeSectionData) return;
    if (activeView === 'quiz') renderQuizView();
    else renderUnitView();
  }

  function rerenderBlock(blockId) {
    if (unitMap.has(blockId)) {
      for (const key of [blockId + ':title', blockId + ':partTitle']) {
        const el = contentRoot.querySelector('[data-gj-slot="' + cssEsc(key) + '"]');
        if (el) el.innerHTML = slotContent(key);
      }
    }
    refreshLayers();
    var el = contentRoot.querySelector('[data-block-id="' + cssEsc(blockId) + '"]');
    if (el) el.outerHTML = renderBlockHtml(blockId);
  }

  function refreshLecture() {
    const y = window.scrollY;
    sectionSearchDocs.clear();
    indexSectionData(activeSectionData);
    renderMain();
    updateGlobalStats();
    refreshLayers();
    knowledge?.invalidate();
    window.scrollTo({ top: y, behavior: 'instant' });
  }

  function changeBlanks(added, uid, undo = false) {
    if (reading || utf8ByteLength(JSON.stringify(added)) > MAX_OVERRIDES_BYTES) {
      showToast('自建空过多，请精简后重试');
      return false;
    }
    const before = blankOverrides.added;
    const flags = [syncDirty, overridesDirty, overridesSyncStatus];
    blankOverrides.added = added;
    overridesDirty = !!currentUser;
    if (currentUser && needsProjection) syncDirty = true;
    overridesSyncStatus = currentUser ? 'saving' : 'local';
    if (!cacheDraft()) {
      blankOverrides.added = before;
      [syncDirty, overridesDirty, overridesSyncStatus] = flags;
      return false;
    }
    if (!undo) {
      blankUndo.push({ uid, added: before });
      if (blankUndo.length > 30) blankUndo.shift();
    } else blankUndo.pop();
    const y = window.scrollY;
    rebuildActiveBlanks();
    const affected = Object.keys({ ...before, ...added }).filter(k => before[k] !== added[k]);
    for (const key of affected) {
      const slot = contentRoot.querySelector('[data-gj-slot="' + cssEsc(key) + '"]');
      if (slot) slot.innerHTML = slotContent(key, !/:(kind|title|text)$/.test(key) || !blockMap.has(slotMap.get(key)?.blockId));
    }
    const actions = contentRoot.querySelector('[data-gj-xh-actions="' + cssEsc(uid) + '"]');
    if (actions) actions.innerHTML = renderUnitXhHeaderActionsHtml(uid, getUnitStats(unitMap.get(uid)).blanksTotal > 0);
    for (const ribbon of contentRoot.querySelectorAll('[data-gj-be-ribbon]')) ribbon.outerHTML = renderUnitXhRibbonHtml(ribbon.dataset.gjBeRibbon);
    updateSectionBar();
    updateGlobalStats();
    refreshUnitMiniStats(uid);
    refreshLayers();
    knowledge?.invalidate();
    window.scrollTo({ top:y, behavior:'instant' });
    if (currentUser) flushCloudSync(false);
    return true;
  }

  function rerenderBlank(blankId) {
    var info = blankMap.get(blankId);
    if (!info) return;
    var wrap = contentRoot.querySelector('[data-gj-blank-wrap="' + cssEsc(blankId) + '"]');
    if (wrap) wrap.outerHTML = renderBlankHtml(info, false);
    refreshUnitMiniStats(info.unitId);
  }

  // Unit actions only change these answers. Keep other units, notes, ink and
  // open question editors mounted, including everything above the viewport.
  function rerenderUnitBlanks(uid) {
    for (const wrap of contentRoot.querySelectorAll('[data-gj-blank-wrap]')) {
      const info = blankMap.get(wrap.dataset.gjBlankWrap);
      if (info?.unitId === uid) wrap.outerHTML = renderBlankHtml(info, false);
    }
    refreshUnitMiniStats(uid);
  }

  function rerenderPk(pkId) {
    var meta = pkMap.get(pkId);
    if (!meta) return;
    var card = contentRoot.querySelector('[data-gj-pk-card="' + cssEsc(pkId) + '"]');
    if (card) card.outerHTML = renderPkItemHtml(pkId);
    refreshUnitMiniStats(meta.unitId);
    refreshLayers();
  }

  function updateQuizFilterCounts() {
    var counts = { all: 0, todo: 0, wrong: 0, multi: 0 };
    mcqMap.forEach(function (q) {
      if (!showDuplicates && q.dupOf) return;
      counts.all++;
      var st = state.mcqs[q.id];
      if (!st) counts.todo++;
      else if (!isMcqResolved(st)) counts.wrong++;
      if (q.qType === '多选') counts.multi++;
    });
    ['all', 'todo', 'wrong', 'multi'].forEach(function (k) {
      var el = contentRoot.querySelector('[data-gj-fcount="' + k + '"]');
      if (el) el.textContent = String(counts[k]);
    });
  }

  function rerenderMcq(mcqId) {
    var q = mcqMap.get(mcqId);
    if (!q) return;
    var card = contentRoot.querySelector('[data-gj-mcq-card="' + cssEsc(mcqId) + '"]');
    if (card) card.outerHTML = renderMcqCardHtml(q);
    refreshLayers();
    if (activeView === 'quiz') {
      updateQuizFilterCounts();
      updateDot(tree.querySelector('[data-toc-id="' + cssEsc(mcqId) + '"]'), Number(isMcqResolved(state.mcqs[mcqId])), 1);
      return;
    }
    if (q.unitId && unitMap.has(q.unitId)) refreshUnitMiniStats(q.unitId);
    else refreshUnitMiniStats('__orphan__');
  }

  function refreshUnitMiniStats(unitId) {
    const slot = contentRoot.querySelector('[data-gj-unit-stats="' + cssEsc(unitId) + '"]');
    const u = unitMap.get(unitId);
    if (u) for (const type of ['pk','mcq']) {
      const panel = contentRoot.querySelector('[data-gj-practice="' + unitId + ':' + type + '"]');
      if (!panel) continue;
      const info = practiceInfo(u, type);
      panel.querySelector('.gj-pill').textContent = info.ids.length ? info.label : '';
      const redo = panel.querySelector('.gj-redo');
      if (redo) redo.disabled = !info.dirty;
    }
    const extra = u ? [] : getOrphanMcqs();
    const count = u ? totals(getUnitStats(u)) : [extra.filter(q => isMcqResolved(state.mcqs[q.id])).length, extra.length];
    if (slot) slot.textContent = count.join('/');
    updateDot(tree.querySelector('[data-toc-id="' + cssEsc(unitId) + '"]'), ...count);
  }

  // ===== Lazy Section Loader =====
  function showSectionLoading(secTitle) {
    sectionBarEl.style.display = 'none';
    contentRoot.innerHTML =
      '<div class="gj-state-card" role="status" aria-live="polite">' +
        '<div class="gj-state-title">正在加载「' + esc(secTitle) + '」板块…</div>' +
        '<div class="gj-state-desc">按需拉取本板块消化清单、排坑手册与配套选择题</div>' +
        '<div class="gj-skeleton-bar"></div>' +
        '<div class="gj-skeleton-bar short"></div>' +
      '</div>';
  }

  function showSectionError(secMeta, msg) {
    sectionBarEl.style.display = 'none';
    contentRoot.innerHTML =
      '<div class="gj-state-card is-error" role="alert">' +
        '<div class="gj-state-title">「' + esc(secMeta.title) + '」板块暂未就绪或加载失败</div>' +
        '<div class="gj-state-desc">' + esc(msg || '网络异常或该板块数据文件尚未生成，可稍后点击重试或切换到其他板块。') + '</div>' +
        '<button class="gj-retry-btn" type="button" data-gj-retry-section="' + esc(secMeta.id) + '">重新加载</button>' +
      '</div>';
  }

  async function selectSection(sectionId, forceReload, opts) {
    if (!manifest || !Array.isArray(manifest.sections)) return;
    var secMeta = manifest.sections.find(function (s) { return s.id === sectionId; }) || manifest.sections[0];
    if (!secMeta) return;

    if (!opts?.skipInitialRender) jumpSeq++;
    activeSectionId = secMeta.id;
    state.ui.section = activeSectionId;
    saveState(true); // UI navigation saved locally without hammering cloud PUT
    renderTabs();
    closeAllPopovers();
    editingTextSlots.clear();
    editingTipBlocks.clear();
    if (overridesDirty) flushCloudSync(false);

    var mySeq = ++loadSeq;
    if (!forceReload && sectionCache.has(secMeta.id)) {
      activateLoadedSection(sectionCache.get(secMeta.id), opts);
      return;
    }

    activeSectionData = null;
    showSectionLoading(secMeta.title);

    try {
      if (forceReload) sectionCache.delete(secMeta.id);
      var data = await getSectionOnce(secMeta.id);
      if (mySeq !== loadSeq) return;
      activateLoadedSection(data, opts);
    } catch (err) {
      if (mySeq !== loadSeq) return;
      showSectionError(secMeta, '网络连接失败，请稍后重试。');
    }
  }

  function activateLoadedSection(data, opts) {
    activeSectionData = data;
    indexSectionData(data);
    openUnits.clear();
    editingTextSlots.clear();
    editingTipBlocks.clear();
    if (state.ui.unitId && unitMap.has(state.ui.unitId)) {
      openUnits.add(state.ui.unitId);
    } else {
      var firstUnit = unitMap.keys().next();
      if (!firstUnit.done) openUnits.add(firstUnit.value);
    }
    if (!(opts && opts.skipInitialRender)) {
      renderMain();
    }
  }

  // ===== Popovers & Unified Selection Handling =====
  function closeHlPopover() {
    ta.close();
    activeNote = null;
  }

  function closePkPopover() {
    if (pkPopover) pkPopover.classList.remove('show');
    activePkSel = null;
  }

  function closeAllPopovers() {
    closeHlPopover();
    closePkPopover();
  }

  function markJustFinishedDragSelect() {
    justFinishedDragSelect = true;
    clearTimeout(dragSelectTimer);
    dragSelectTimer = setTimeout(function () {
      justFinishedDragSelect = false;
    }, 240);
  }

  function openNotePopover(opts) {
    closePkPopover();
    var color = normNoteColor(opts.color || DEFAULT_NOTE_COLOR);
    var startEditing = !!opts.startEditing || !!opts.editId || opts.mode === 'unit' || opts.mode === 'edit';
    activeNote = {
      mode: opts.mode || 'selection',
      targetKey: opts.targetKey,
      slotKey: opts.slotKey || '',
      blockId: opts.blockId || null,
      anchorScope: opts.anchorScope || (opts.mode === 'unit' ? 'unit' : 'para'),
      anchorStart: typeof opts.anchorStart === 'number' ? opts.anchorStart : -1,
      anchorEnd: typeof opts.anchorEnd === 'number' ? opts.anchorEnd : -1,
      quote: opts.quote || '',
      hlQuote: opts.hlQuote || '',
      hlStart: typeof opts.hlStart === 'number' ? opts.hlStart : -1,
      hlEnd: typeof opts.hlEnd === 'number' ? opts.hlEnd : -1,
      editId: opts.editId || null,
      editableQuote: !!opts.editableQuote,
      color: color,
      rect: opts.rect || { left: 16, top: 80, bottom: 100, width: 40, height: 20 },
      isEditing: startEditing,
    };
    ta.open({
      variant: 'lecture', rect: activeNote.rect, value: opts.content, color,
      editableQuote: activeNote.editableQuote, quote: activeNote.quote,
      highlight: activeNote.hlQuote ? applyHighlightColor : null,
      save: saveJournalNote
    });
  }

  function saveJournalNote(content, color, title) {
    if (!activeNote) return false;
    var targetKey = activeNote.targetKey;
    var blockId = activeNote.blockId;
    var slotKey = activeNote.slotKey || '';
    var anchorScope = activeNote.anchorScope || (unitMap.has(targetKey) ? 'unit' : 'para');
    var anchorStart = typeof activeNote.anchorStart === 'number' ? activeNote.anchorStart : -1;
    var anchorEnd = typeof activeNote.anchorEnd === 'number' ? activeNote.anchorEnd : -1;
    var anchorText = activeNote.editableQuote
      ? (title || activeNote.quote || '单元手账笔记').slice(0, 160)
      : (activeNote.quote || '').slice(0, 160);
    if (anchorStart >= 0 && anchorEnd <= anchorStart && anchorText) {
      anchorEnd = anchorStart + anchorText.length;
    }
    color = normNoteColor(color);
    var now = Date.now();

    if (!state.notes || typeof state.notes !== 'object') state.notes = {};
    const prior = state.notes[targetKey];
    state.notes[targetKey] = (prior || []).slice();
    var newItem = {
      id: 'n-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      lectureView: state.lectureView,
      slotKey: slotKey,
      anchorText: anchorText,
      anchorScope: anchorScope,
      quote: anchorText,
      color: color,
      text: content,
      content: content,
      createdAt: now,
      updatedAt: now,
    };
    if (anchorStart >= 0) newItem.anchorStart = anchorStart;
    if (anchorStart >= 0 && anchorEnd > anchorStart) {
      newItem.start = anchorStart;
      newItem.end = anchorEnd;
    }
    state.notes[targetKey].push(newItem);

    if (utf8ByteLength(JSON.stringify(state)) > MAX_STATE_BYTES || saveState() === false) {
      if (prior) state.notes[targetKey] = prior;
      else delete state.notes[targetKey];
      return false;
    }
    closeHlPopover();
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    margins?.refresh();
    showToast('已保存手账笔记');
  }

  function isOffsetIgnoredNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.getAttribute && node.getAttribute('data-gj-ignore-offset') === '1') return true;
    if (node.classList && (node.classList.contains('gj-nt'))) return true;
    return false;
  }

  function getOffsetWithinElement(root, targetContainer, targetOffset) {
    if (!root || !targetContainer) return 0;
    var count = 0;
    var found = false;

    function walk(node) {
      if (found || !node) return;
      if (node !== root && isOffsetIgnoredNode(node)) {
        if (node === targetContainer || (node.contains && node.contains(targetContainer))) {
          found = true;
        }
        return;
      }
      if (node.nodeType === 3) {
        var txt = node.nodeValue || '';
        if (node === targetContainer) {
          count += Math.max(0, Math.min(targetOffset, txt.length));
          found = true;
        } else {
          count += txt.length;
        }
        return;
      }
      if (node.nodeType === 1) {
        if (node !== root && node.getAttribute && node.getAttribute('data-gj-nl-before') === '1') {
          count += 1;
        }
        var children = node.childNodes || [];
        for (var i = 0; i < children.length; i++) {
          if (node === targetContainer && i === targetOffset) {
            found = true;
            return;
          }
          walk(children[i]);
          if (found) return;
        }
        if (node === targetContainer && targetOffset >= children.length) {
          found = true;
        }
      }
    }

    walk(root);
    return count;
  }

  function getSlotPlainOffset(slotEl, targetContainer, targetOffset) {
    if (!slotEl || !targetContainer) return 0;
    var count = 0;
    var found = false;

    function walk(node) {
      if (found || !node) return;
      if (node !== slotEl && isOffsetIgnoredNode(node)) {
        if (node === targetContainer || (node.contains && node.contains(targetContainer))) {
          found = true;
        }
        return;
      }
      if (node.nodeType === 1 && node.dataset && node.dataset.gjBlankWrap) {
        var bInfo = blankMap.get(node.dataset.gjBlankWrap);
        if (node === targetContainer || (node.contains && node.contains(targetContainer))) {
          found = true;
          return;
        }
        count += bInfo ? Math.max(0, bInfo.end - bInfo.start) : 0;
        return;
      }
      if (node.nodeType === 3) {
        var txt = node.nodeValue || '';
        if (node === targetContainer) {
          count += Math.max(0, Math.min(targetOffset, txt.length));
          found = true;
        } else {
          count += txt.length;
        }
        return;
      }
      if (node.nodeType === 1) {
        if (node !== slotEl && node.getAttribute && node.getAttribute('data-gj-nl-before') === '1') {
          count += 1;
        }
        var children = node.childNodes || [];
        for (var i = 0; i < children.length; i++) {
          if (node === targetContainer && i === targetOffset) {
            found = true;
            return;
          }
          walk(children[i]);
          if (found) return;
        }
        if (node === targetContainer && targetOffset >= children.length) {
          found = true;
        }
      }
    }

    walk(slotEl);
    return count;
  }

  function getCleanRangeText(range, fallbackStr) {
    if (range && typeof range.cloneContents === 'function') {
      try {
        var frag = range.cloneContents();
        if (frag && typeof frag.querySelectorAll === 'function') {
          var ignored = frag.querySelectorAll('[data-gj-ignore-offset="1"], .gj-nt, .gj-blank-peek, .gj-blank-ans-pill, .gj-d-check');
          for (var i = 0; i < ignored.length; i++) {
            if (ignored[i].parentNode) ignored[i].parentNode.removeChild(ignored[i]);
          }
          var nlNodes = frag.querySelectorAll('[data-gj-nl-before="1"]');
          for (var n = 0; n < nlNodes.length; n++) {
            if (nlNodes[n].previousSibling && nlNodes[n].parentNode) {
              nlNodes[n].parentNode.insertBefore(document.createTextNode('\n'), nlNodes[n]);
            }
          }
        }
        if (frag && typeof frag.textContent === 'string') return frag.textContent;
      } catch (e) {}
    }
    return String(fallbackStr || '');
  }

  function mcqData(slot) {
    const key = slot.dataset.gjMcqMark;
    const list = state.mcqMarks[key] || [];
    const original = key.endsWith(':exp') && mcqMap.get(key.slice(0, -4));
    return {
      list,
      view: original ? ZZMcqFormat.project(ZZQuizState.effective(original, state.mcqEdits[original.id]), list, [], original) : null,
      set(list) {
        const prior = state.mcqMarks[key];
        if (list.length) state.mcqMarks[key] = list;
        else delete state.mcqMarks[key];
        if (utf8ByteLength(JSON.stringify(state)) > MAX_STATE_BYTES || saveState() === false) {
          if (prior) state.mcqMarks[key] = prior;
          else delete state.mcqMarks[key];
          return false;
        }
        rerenderMcq(key.split(':')[0]);
      }
    };
  }
  ta.bind(contentRoot, '[data-gj-mcq-mark]', mcqData);


  function openPkNote(pkId, selection) {
    if (!selection || reading || globalEditMode) return;
    markJustFinishedDragSelect();
    const quote = selection.quote.slice(0, 160);
    openNotePopover({ targetKey: pkId, blockId: pkId, slotKey: pkId, quote,
      anchorStart: selection.start, anchorEnd: selection.start + quote.length, rect: selection.rect });
  }
  function handlePkDragSelection(pkTextEl, range) {
    var pkId = pkTextEl.dataset.gjPkText;
    var meta = pkMap.get(pkId);
    if (!meta) return;
    var st = state.pk[pkId];
    // Allow drag-select on ungraded items OR after clicking "✓ 正确" on a false sentence (unrevealed)
    var canSelect = !st || (st.mode === 'graded' && st.status !== 'ok' && st.userJudge === 'ok' && !st.revealed);
    if (!canSelect) return openPkNote(pkId, ZZMarginNotes.originalSelection(pkTextEl, range));
    if (!pkTextEl.contains(range.startContainer) || !pkTextEl.contains(range.endContainer)) return;

    var text = getPkText(meta.item);
    var rawStart = getOffsetWithinElement(pkTextEl, range.startContainer, range.startOffset);
    var rawEnd = getOffsetWithinElement(pkTextEl, range.endContainer, range.endOffset);
    var start = Math.max(0, rawStart);
    var end = Math.min(text.length, rawEnd);
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && /\s/.test(text[end - 1])) end--;
    if (end <= start) return;

    var orig = text.slice(start, end);
    if (!orig.trim()) return;

    closeAllPopovers();
    activePkSel = { pkId, start, end, orig, rect: range.getBoundingClientRect() };
    if (pkPopTarget) pkPopTarget.textContent = orig;
    if (pkPopInput) pkPopInput.value = '';
    if (pkNoteChoice) pkNoteChoice.hidden = globalEditMode;
    if (pkPopover) window.ZZPositionPopover(pkPopover, activePkSel.rect);
    if (pkPopInput) setTimeout(function () { if (activePkSel) pkPopInput.focus({ preventScroll: true }); }, 15);
  }

  function applyPkPopoverEdit() {
    if (!activePkSel) return;
    var replaceVal = pkPopInput ? pkPopInput.value.trim() : '';
    if (!replaceVal) {
      if (pkPopInput) pkPopInput.focus();
      return;
    }
    var pkId = activePkSel.pkId;
    var selStart = activePkSel.start;
    var selEnd = activePkSel.end;
    var orig = activePkSel.orig;
    var meta = pkMap.get(pkId);
    closePkPopover();
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    if (!meta) return;

    var item = meta.item;
    if (isPkItemCorrect(item)) {
      state.pk[pkId] = {
        mode: 'graded',
        status: 'bad',
        edit: { start: selStart, end: selEnd, orig: orig, replace: replaceVal },
      };
      saveState();
      rerenderPk(pkId);
      return;
    }

    var evalRes = evaluatePkSelectionEdit(item, selStart, selEnd, replaceVal);
    state.pk[pkId] = {
      mode: 'graded',
      status: evalRes.ok ? 'ok' : 'bad',
      edit: { start: selStart, end: selEnd, orig: orig, replace: replaceVal },
      hitWrong: evalRes.hitWrong,
    };
    saveState();
    rerenderPk(pkId);
  }

  function handleBlankEditDragSelection(slotEl, range) {
    var slotKey = slotEl.dataset.gjBeSlot;
    var meta = slotMap.get(slotKey);
    if (!meta || !globalEditMode) return;
    if (!slotEl.contains(range.startContainer) || !slotEl.contains(range.endContainer)) {
      showToast('自定义挖空不能跨越多个段落或表格单元格');
      try { window.getSelection().removeAllRanges(); } catch (e) {}
      return;
    }

    var rawStart = getOffsetWithinElement(slotEl, range.startContainer, range.startOffset);
    var rawEnd = getOffsetWithinElement(slotEl, range.endContainer, range.endOffset);
    try { window.getSelection().removeAllRanges(); } catch (e) {}

    if (rawEnd <= rawStart) return;
    var start = Math.max(0, rawStart);
    var end = Math.min(meta.plainText.length, rawEnd);
    while (start < end && /\s/.test(meta.plainText[start])) start++;
    while (end > start && /\s/.test(meta.plainText[end - 1])) end--;
    if (end <= start) return;

    const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(meta.plainText);
    if (segments.containing(start)?.index !== start || (end < meta.plainText.length && segments.containing(end).index !== end)) {
      return showToast('请选择完整的字形');
    }
    const list = (blankOverrides.added[slotKey] || []).slice();
    const batch = [];
    for (const match of meta.plainText.slice(start, end).matchAll(/[^\n]+/g)) {
      const answer = match[0].trim();
      if (!answer || !/[\p{L}\p{N}]/u.test(answer)) continue;
      const left = start + match.index + match[0].indexOf(answer), right = left + answer.length;
      if (answer.length > 80 || right > 16000) return showToast('请分段选择，每行最多 80 字');
      if (list.some(b => left < b.end && b.start < right)) return showToast('所选内容与已有自建空重叠');
      const id = 'gj-cb-' + crypto.randomUUID();
      batch.push({ id, start: left, end: right, answer });
    }
    if (!batch.length) return showToast('请至少选择一个字或数字');
    markJustFinishedDragSelect();
    list.push(...batch);
    list.sort((a, b) => a.start - b.start);
    changeBlanks({ ...blankOverrides.added, [slotKey]: list }, meta.unitId);
  }

  function handleContentSelection() {
    if (reading || draw.isOn()) return;
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    var selectedStr = sel.toString().trim();
    if (!selectedStr) return;
    var range = sel.getRangeAt(0);
    var anchorEl = range.commonAncestorContainer.nodeType === 1
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
    var startEl = range.startContainer.nodeType === 1
      ? range.startContainer
      : range.startContainer.parentElement;
    if (!anchorEl || !startEl) return;
    if (!contentRoot.contains(startEl)) return;
    var guardSel = 'input, textarea, button, .ta-pop, .gj-pk-popover, .gj-be-btn, .gj-nt, .gj-text-editor, .gj-slot-edit-btn';
    if (anchorEl.closest(guardSel) || startEl.closest(guardSel)) return;

    // 1. 排坑原句默认纠错，只有显式点“写笔记”或纠错结束后才打开批注。
    var pkTextEl = anchorEl.closest('.gj-pk-text[data-gj-pk-text]') || startEl.closest('.gj-pk-text[data-gj-pk-text]');
    if (pkTextEl) {
      handlePkDragSelection(pkTextEl, range);
      return;
    }
    if (anchorEl.closest('.gj-pk-card, .gj-sub-pk') || startEl.closest('.gj-pk-card, .gj-sub-pk')) return;

    // 2. 调挖空 mode drag-select to add custom blank (strictly isolated from notes/highlight popover!)
    var beSlotEl = anchorEl.closest('.gj-be-slot[data-gj-be-slot]') || startEl.closest('.gj-be-slot[data-gj-be-slot]');
    if (beSlotEl) {
      handleBlankEditDragSelection(beSlotEl, range);
      return;
    }

    if (anchorEl.closest('.gj-mcq-card, .gj-sub-mcq') || startEl.closest('.gj-mcq-card, .gj-sub-mcq')) return;

    // 4. 消化清单 highlight + inline journal note popover (paused when unit is in 调挖空 mode)
    var blockEl = anchorEl.closest('[data-gj-hl-block], [data-gj-block]') || startEl.closest('[data-gj-hl-block], [data-gj-block]');
    if (!blockEl) return;
    if (!blockEl.contains(range.startContainer)) return;
    var blockId = blockEl.dataset.gjBlock || blockEl.dataset.gjHlBlock || blockEl.dataset.blockId;
    var entry = blockMap.get(blockId);
    if (!entry) return;
    if (globalEditMode) return;

    var cleanSelStr = getCleanRangeText(range, selectedStr).trim();
    var rawText = cleanSelStr.replace(/✓/g, '').replace(/\s+/g, ' ').trim();
    if (!rawText) return;

    var endEl = range.endContainer.nodeType === 1
      ? range.endContainer
      : range.endContainer.parentElement;
    var startSlotEl = startEl.closest('[data-gj-slot]');
    var endSlotEl = endEl ? endEl.closest('[data-gj-slot]') : null;
    var slotEl = startSlotEl || anchorEl.closest('[data-gj-slot]');
    var slotKey = slotEl ? (slotEl.dataset.gjSlot || '') : (entry.parsed && entry.parsed.slotKey ? entry.parsed.slotKey : '');
    if (!slotKey || !slotMap.has(slotKey)) return;
    var anchorScope = entry.block.type === 'table' ? (slotKey === entry.parsed.titleKey ? 'table' : 'cell') : 'para';
    var crossesSlots = startSlotEl !== endSlotEl;
    if (!slotEl || !slotEl.contains(range.endContainer) || crossesSlots) return;

    var slotMeta = slotKey ? slotMap.get(slotKey) : null;
    var selStart = -1;
    var selEnd = -1;
    var matchedSlotQuote = '';
    if (slotMeta && slotEl.contains(range.startContainer)) {
      var plain = slotMeta.plainText || '';
      var rawStart = getSlotPlainOffset(slotEl, range.startContainer, range.startOffset);
      var rawEnd = slotEl.contains(range.endContainer)
        ? getSlotPlainOffset(slotEl, range.endContainer, range.endOffset)
        : -1;
      if (rawEnd > rawStart) {
        var s = Math.max(0, Math.min(plain.length, rawStart));
        var e = Math.max(s, Math.min(plain.length, rawEnd));
        while (s < e && /\s/.test(plain[s])) s++;
        while (e > s && /\s/.test(plain[e - 1])) e--;
        if (e > s) {
          var exactSlice = plain.slice(s, e);
        if (exactSlice === cleanSelStr || exactSlice === rawText ||
            exactSlice.replace(/\s+/g,'') === cleanSelStr.replace(/\s+/g,'')) {
            selStart = s;
            selEnd = e;
            matchedSlotQuote = exactSlice;
          }
        }
      }
      if (selStart === -1) {
        if (plain.slice(rawStart, rawStart + rawText.length) === rawText) {
          selStart = rawStart;
          selEnd = rawStart + rawText.length;
          matchedSlotQuote = rawText;
        } else if (plain.slice(rawStart, rawStart + cleanSelStr.length) === cleanSelStr) {
          selStart = rawStart;
          selEnd = rawStart + cleanSelStr.length;
          matchedSlotQuote = cleanSelStr;
        } else {
          var nearIdx = plain.indexOf(rawText, Math.max(0, rawStart - 4));
          if (nearIdx !== -1 && nearIdx <= rawStart + 4) {
            selStart = nearIdx;
            selEnd = nearIdx + rawText.length;
            matchedSlotQuote = rawText;
          }
        }
      }
    }

    // Verify if selected text belongs to this exact slot for 3-color highlight
    var hlQuote = '';
    var hlStart = -1;
    var hlEnd = -1;
    if (slotMeta) {
      if (matchedSlotQuote && matchedSlotQuote.length <= 120 && selStart >= 0 && selEnd > selStart) {
        hlQuote = matchedSlotQuote;
        hlStart = selStart;
        hlEnd = selEnd;
      } else if (rawText.length <= 120 && slotMeta.plainText.indexOf(rawText) !== -1) {
        hlQuote = rawText;
      } else if (cleanSelStr.length <= 120 && slotMeta.plainText.indexOf(cleanSelStr) !== -1) {
        hlQuote = cleanSelStr;
      }
    }

    var noteQuote = (hlQuote || matchedSlotQuote || cleanSelStr).slice(0, 120);
    markJustFinishedDragSelect();
    openNotePopover({
      mode: 'selection',
      targetKey: blockId,
      slotKey: slotKey,
      blockId: blockId,
      anchorScope: anchorScope,
      anchorStart: selStart,
      anchorEnd: selEnd,
      quote: noteQuote,
      hlQuote: hlQuote,
      hlStart: hlStart,
      hlEnd: hlEnd,
      editId: null,
      editableQuote: false,
      color: DEFAULT_NOTE_COLOR,
      content: '',
      rect: range.getBoundingClientRect(),
      startEditing: false,
    });
  }

  function applyHighlightColor(colorIdx) {
    if (!activeNote || !activeNote.hlQuote) return;
    var hlKey = activeNote.slotKey || activeNote.blockId;
    var blockId = activeNote.blockId || (slotMap.has(hlKey) ? slotMap.get(hlKey).blockId : null);
    if (!hlKey || !blockId) return;
    var quote = activeNote.hlQuote;
    var start = activeNote.hlStart;
    var end = activeNote.hlEnd;
    var hasExactRange = Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start;
    var slotMeta = slotMap.get(hlKey);
    var slotPlain = slotMeta ? (slotMeta.plainText || '') : '';
    if (hasExactRange && slotPlain && slotPlain.slice(start, end) !== quote) {
      hasExactRange = false;
    }

    if (!Array.isArray(state.hl[hlKey])) state.hl[hlKey] = [];
    var existing = state.hl[hlKey].find(function (it) {
      if (it.q !== quote) return false;
      if (hasExactRange) {
        if (Number.isInteger(it.start) && Number.isInteger(it.end)) {
          return it.start === start && it.end === end;
        }
        return it.q === quote && slotPlain && slotPlain.indexOf(it.q) === start;
      }
      return it.q === quote && !Number.isInteger(it.start);
    });
    if (existing) {
      existing.c = colorIdx;
      existing.t = Date.now();
      if (hasExactRange) {
        existing.q = quote;
        existing.start = start;
        existing.end = end;
      }
    } else {
      var newItem = { q: quote, lectureView: state.lectureView, c: colorIdx, t: Date.now() };
      if (hasExactRange) {
        newItem.start = start;
        newItem.end = end;
      }
      state.hl[hlKey].push(newItem);
    }
    closeHlPopover();
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    saveState();
    rerenderBlock(blockId);
  }

  // ===== Span Jump & Flash =====
  function clearQuoteFlash() {
    clearTimeout(flashTimer);
    const id = flashTarget?.blockId;
    flashTarget = null;
    if (!id || globalEditMode || !blockMap.has(id)) return;
    const selector = '[data-block-id="' + cssEsc(id) + '"] .gj-table-scroll';
    const left = contentRoot.querySelector(selector)?.scrollLeft;
    rerenderBlock(id);
    if (left) contentRoot.querySelector(selector).scrollLeft = left;
  }

  async function returnToPit(origin) {
    clearQuoteFlash();
    if (drawerOpen) hideDrawer();
    const card = await jumpToSearchResult(origin, { scroll: false, openUnits: origin.openUnits });
    if (!card?.isConnected) {
      showToast('暂时无法返回该排坑题');
      return false;
    }
    // 切换板块或收起单元后会重建题卡。结束父区的入场位移再量原题，避免几像素偏差。
    const panel = card.closest('.gj-practice-content');
    for (const animation of panel.getAnimations()) {
      if (animation.animationName === 'gj-panel-in') animation.finish();
    }
    applyJumpFlash(card, origin.top);
    card.querySelectorAll('[data-gj-jump-block]')[origin.link]?.focus({ preventScroll: true });
  }

  function jumpToBlockQuote(button) {
    const { gjJumpBlock: blockId, gjJumpQuote: quote, gjJumpSlot: slotKey } = button.dataset;
    var entry = blockMap.get(blockId);
    if (!entry) {
      showToast('未在当前板块找到对应讲义段落');
      return;
    }
    if (slotKey && !slotMap.get(slotKey)?.plainText.includes(quote)) {
      showToast('当前版本的引文已变化，可切换至跟课正本查看');
      return;
    }
    const card = button.closest('[data-gj-pk-card]');
    const pkId = card.dataset.gjPkCard;
    const meta = pkMap.get(pkId);
    // 题号是组内显示序号，跨板块回跳按稳定 ID 重新找题、展开所属单元和排坑区。
    const origin = {
      sectionId: activeSectionId, unitId: meta.unitId, pkId, targetType: 'paikeng',
      openUnits: [...openUnits], top: card.getBoundingClientRect().top,
      link: [...card.querySelectorAll('[data-gj-jump-block]')].indexOf(button),
    };
    clearQuoteFlash();
    if (!openUnits.has(entry.unitId)) {
      openUnits.add(entry.unitId);
      if (globalEditMode) setGlobalEditMode(false, { silent: true });
      renderUnitView();
    } else if (globalEditMode) {
      setGlobalEditMode(false);
    }

    flashTarget = { blockId, quote, slotKey };
    rerenderBlock(blockId);

    const targetEl = contentRoot.querySelector(slotKey ? '[data-gj-slot="' + cssEsc(slotKey) + '"]' : '[data-block-id="' + cssEsc(blockId) + '"]');
    if (targetEl) {
      // 一格可有多行原著，窄屏上只居中整格可能看不到末行引文。
      const mark = targetEl.querySelector('.gj-span-flash,.gj-blank-flash') || targetEl;
      mark.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        block: 'center', inline: 'center' });
      ZZReturnAnchor.showLocal('排坑第 ' + meta.num + ' 题', () => returnToPit(origin));
    }
    flashTimer = setTimeout(clearQuoteFlash, 2800);
  }

  // ===== Event Delegation =====
  if (tabsEl) {
    tabsEl.addEventListener('click', function (e) {
      var tab = e.target.closest('[data-gj-section]');
      if (!tab) return;
      var secId = tab.dataset.gjSection;
      if (secId && secId !== activeSectionId) {
        state.ui.unitId = '';
        selectSection(secId, false).then(() => {
          if (secId === activeSectionId) window.scrollTo({ top: 0, behavior: 'instant' });
        });
      }
    });
  }

  if (globalEditBtn) {
    globalEditBtn.addEventListener('click', function () {
      setGlobalEditMode(!globalEditMode);
    });
  }

  if (viewSwitchEl) {
    viewSwitchEl.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-gj-view]');
      if (!btn) return;
      var v = btn.dataset.gjView;
      if (v !== 'unit' && v !== 'quiz') return;
      if (v === activeView) return;
      jumpSeq++;
      drawerOpen = false;
      activeView = v;
      state.ui.view = v;
      saveState(true);
      closeAllPopovers();
      if (v === 'quiz' && globalEditMode) {
        setGlobalEditMode(false, { silent: true });
      } else {
        editingTextSlots.clear();
        editingTipBlocks.clear();
        if (overridesDirty) flushCloudSync(false);
      }
      renderMain();
    });
  }

  if (sectionBarEl) {
    sectionBarEl.addEventListener('click', function (e) {
      if (e.target.closest('[data-gj-version],[data-gj-history]')) {
        openVersionDialog(!!e.target.closest('[data-gj-history]'));
        return;
      }
      if (e.target.closest('#gjExpandAllUnits')) {
        unitMap.forEach(function (u) { openUnits.add(u.id); });
        renderUnitView();
        return;
      }
      if (e.target.closest('#gjCollapseAllUnits')) {
        openUnits.clear();
        editingTextSlots.clear();
        editingTipBlocks.clear();
        if (overridesDirty) flushCloudSync(false);
        renderUnitView();
        return;
      }
      var jumpBtn = e.target.closest('[data-gj-view-jump]');
      if (jumpBtn) {
        activeView = jumpBtn.dataset.gjViewJump === 'quiz' ? 'quiz' : 'unit';
        state.ui.view = activeView;
        saveState(true);
        renderMain();
      }
    });
  }

  window.addEventListener('resize', () => draw.refresh());

  // Reset progress
  if (btnReset) {
    btnReset.addEventListener('click', function () {
      if (!confirm('确定清空「公共基础知识」的全部作答记录和辅助标记吗？（重点高亮、手账笔记、涂鸦与个人批注将保留）')) return;
      state = { ...state, optMarks: {}, pkMarks: {}, stmtFlags: {}, blanks: {}, pk: {}, mcqs: {} };
      practiceUndo.clear();
      multiDrafts.clear();
      mcqPeekExp.clear();
      closeAllPopovers();
      saveState();
      renderMain();
      showToast('已重置作答进度（已保留重点高亮、手账笔记、涂鸦与批注）');
    });
  }

  if (pkPopover) {
    pkPopover.addEventListener('mousedown', function (e) { e.stopPropagation(); });
  }

  // Paikeng replacement popover events
  const pkNoteChoice = !reading && pkPopClose && ZZMarginNotes.addNoteChoice(pkPopClose, () => {
    if (activePkSel) openPkNote(activePkSel.pkId, { ...activePkSel, quote: activePkSel.orig });
  });
  if (pkPopSubmit) pkPopSubmit.addEventListener('click', applyPkPopoverEdit);
  if (pkPopClose) pkPopClose.addEventListener('click', closePkPopover);
  if (pkPopInput) {
    pkPopInput.addEventListener('compositionstart', function () { isComposing = true; });
    pkPopInput.addEventListener('compositionend', function () { isComposing = false; });
    pkPopInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
        e.preventDefault();
        applyPkPopoverEdit();
      } else if (e.key === 'Escape') {
        closePkPopover();
      }
    });
  }


  document.addEventListener('mousedown', function (e) {
    if (e.target.closest('[data-ks-ui]')) return;
    if (pkPopover && pkPopover.classList.contains('show')) {
      if (!pkPopover.contains(e.target) && !e.target.closest('.gj-pk-text')) closePkPopover();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (e.target.closest?.('[data-ks-ui]')) return;
      var hadPopup = ta.isOpen() || pkPopover?.classList.contains('show');
      closeAllPopovers();
      if (!hadPopup && draw.isOn()) {
        draw.setOn(false);
      }
    }
  });

  // Content Root Interactions
  contentRoot.addEventListener('compositionstart', function () { isComposing = true; });
  contentRoot.addEventListener('compositionend', function () { isComposing = false; });

  document.addEventListener('mouseup', function (e) {
    if (e.target && e.target.closest && e.target.closest('button, input, textarea, .gj-nt, .ta-pop, .gj-pk-popover, .gj-search-dropdown, .gj-text-editor, .gj-slot-edit-btn')) return;
    handleContentSelection();
  });
  contentRoot.addEventListener('touchend', function (e) {
    if (e.target && e.target.closest && e.target.closest('button, input, textarea, .gj-nt, .gj-text-editor, .gj-slot-edit-btn')) return;
    setTimeout(handleContentSelection, 120);
  });

  contentRoot.addEventListener('input', function (e) {
    var inp = e.target.closest('[data-gj-blank-input]');
    if (!inp) return;
    var bid = inp.dataset.gjBlankInput;
    var info = blankMap.get(bid);
    if (!info) return;
    inp.style.width = blankWidthEm(info.answer, inp.value);
    state.blanks[bid] = { val: inp.value, graded: false, ok: false };
    saveState(true);
  });

  function changeVersion(view, changes = [], undo = false) {
    if (reading) return;
    let next = V2.setView(versionSession, view);
    if (undo) next = V2.undo(next);
    for (const [key, choice] of changes) next = V2.setSlot(bookIndex, next, key, choice);
    const nextState = V2.applyView(bookIndex, next, { ownerId: owner(), state });
    if (utf8ByteLength(JSON.stringify(nextState)) > MAX_STATE_BYTES) {
      return showToast('进度空间不足，请先导出旧版记录并精简，未删除原有内容');
    }
    versionSession = next;
    state = nextState;
    refreshLecture();
    saveState();
  }

  function oldRecords() {
    const raw = JSON.parse(backup.rawState), config = JSON.parse(backup.rawOverrides);
    const counts = ledger.counts;
    const labels = { automatic: '已迁移', equivalent: '原位保留', pending: '待核对', history: '仅存档' };
    const groups = { pending: [], history: [], automatic: [], equivalent: [] };
    for (const rec of ledger.records) {
      const [field] = rec.path;
      const value = rec.path.reduce((v, k) => v?.[k], ['added','disabled'].includes(field) ? config : raw);
      const category = ({ drawings: '画笔快照', hl: '高亮', notes: '批注', blanks: '旧空作答', added: '自建空',
        marginNotes: '页边笔记', textEdits: '改字', tipEdits: '卡片改字' })[field] || field;
      groups[rec.status].push('<details><summary>' + esc(category + ' · ' + rec.path.slice(1).join(' / ')) +
        '</summary><pre>' + esc(JSON.stringify(value, null, 2)) + '</pre></details>');
    }
    return '<p>共 ' + counts.total + ' 条原始记录。待核对的引文、画笔和旧空成绩保留在此，不会自动挂到相似文字。</p>' +
      '<button type="button" class="mini-btn" data-gj-export>下载原始快照</button>' +
      Object.keys(groups).filter(k => groups[k].length).map(k => '<details ' + (k === 'pending' ? 'open' : '') +
        '><summary>' + labels[k] + '（' + counts[k] + '）</summary>' + groups[k].join('') + '</details>').join('');
  }

  function comparisonHtml() {
    const keys = new Set([...Object.keys(versionSession.drafts), ...Object.keys(versionSession.choices)]);
    for (const oldKey of Object.keys(versionSession.edits)) {
      for (const { slotKey } of V2.aliases(bookIndex, oldKey)) keys.add(slotKey);
    }
    const details = [...keys].map(key => {
      const { official, personal, origins } = V2.compare(bookIndex, versionSession, key);
      return '<details><summary>' + esc((official || personal).slice(0, 36)) + '</summary>' +
        '<b>最新正本</b><pre>' + esc(official) + '</pre><b>我的版本</b><pre>' + esc(personal) + '</pre>' +
        origins.filter(o => o.status !== 'unchanged').map(o =>
          '<b>原版</b><pre>' + esc(o.original) + '</pre><b>我的原改字</b><pre>' + esc(o.edited) +
          '</pre><button type="button" class="mini-btn" data-gj-adopt="' + esc(key) + '" data-old="' + esc(o.oldSlotKey) +
          '">使用这份原改字</button>').join('') + '<button type="button" class="mini-btn" data-gj-adopt="' +
          esc(key) + '">采纳最新正本</button></details>';
    }).join('');
    return '<p>跟课正本按原书排版。修改文字只影响我的版本，切换后原文不匹配的自建空会暂停。</p>' +
      '<button type="button" class="mini-btn" data-gj-view="official" aria-pressed="' + (state.lectureView === 'official') +
      '">跟课正本</button><button type="button" class="mini-btn" data-gj-view="personal" aria-pressed="' +
      (state.lectureView === 'personal') + '">我的版本</button>' +
      (versionSession.history.length ? '<button type="button" class="mini-btn" data-gj-version-undo>撤销上次改字</button>' : '') +
      (currentUser?.isAdmin ? '<button type="button" class="mini-btn" data-gj-legacy>查看旧共享挖空</button>' : '') +
      (details ? '<h3>查看我的原改字</h3>' + details : '');
  }

  async function legacyBlanks(dialog) {
    if (!currentUser?.isAdmin) return;
    const seq = authSeq;
    const { overrides } = await request('blank-overrides');
    if (seq !== authSeq || !dialog.open) return;
    const prior = JSON.parse(backup.rawState);
    const projected = projectBackup(V2.snapshot({ ownerId: owner(), state: prior, overrides }), true);
    const candidates = new Map();
    for (const [slot, items] of Object.entries(projected.added)) {
      for (const current of items) candidates.set(current.id, { slot, current });
    }
    const list = Object.entries(overrides.added || {}).flatMap(([key, items]) => items.map(b => {
      const id = projected.blankAliases[b.id];
      const { slot, current } = candidates.get(id) || {};
      const row = document.createElement('p');
      row.textContent = key + ' · ' + b.answer + ' ';
      if (current && !current.answer.includes('\n') && projected.activeIds.includes(id)) {
        const btn = document.createElement('button');
        btn.className = 'mini-btn';
        btn.textContent = '导入到我的自建空';
        btn.onclick = () => {
          if (seq !== authSeq) return;
          const existing = blankOverrides.added[slot] || [];
          const meta = bookIndex.next.get(slot);
          if (V2.visibleText(meta, state).slice(current.start, current.end) !== current.answer ||
              existing.some(x => x.start < current.end && x.end > current.start)) {
            btn.textContent = '已有重叠或版本不同';
            return;
          }
          const added = { ...blankOverrides.added, [slot]: [...existing, current].sort((a,b) => a.start - b.start) };
          if (changeBlanks(added, meta.unitId)) { btn.disabled = true; btn.textContent = '已导入'; refreshLecture(); }
        };
        row.append(btn);
      } else row.append('待核对');
      return row;
    }));
    dialog.querySelector('article').replaceChildren('只读存档 · ' + list.length + ' 个旧共享挖空', ...list);
  }

  function openVersionDialog(history) {
    if (reading) return;
    versionDialog?.remove();
    const dialog = versionDialog = document.createElement('dialog');
    dialog.className = 'gj-version-dialog';
    dialog.innerHTML = '<header><strong>' + (history ? '旧版记录' : '讲义版本') +
      '</strong><form method="dialog"><button class="mini-btn">关闭</button></form></header><article>' +
      (history ? oldRecords() : comparisonHtml()) + '</article>';
    dialog.addEventListener('click', e => {
      const b = e.target.closest('button')?.dataset;
      if (!b) return;
      if (b.gjView) {
        dialog.close();
        changeVersion(b.gjView);
      } else if (b.gjAdopt || b.gjVersionUndo != null) {
        changeVersion(versionSession.view, b.gjAdopt ? [[b.gjAdopt, b.old ? { oldSlotKey: b.old } : 'official']] : [], !b.gjAdopt);
        dialog.querySelector('article').innerHTML = comparisonHtml();
      } else if (b.gjLegacy != null) legacyBlanks(dialog).catch(() => showToast('旧版存档暂时无法读取'));
      else if (b.gjExport != null) {
        const link = document.createElement('a');
        link.download = 'gongji-v1.json';
        link.href = URL.createObjectURL(new Blob([backup.rawState], { type: 'application/json' }));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 5000);
      }
    });
    document.body.append(dialog);
    dialog.showModal();
  }

  function saveTipEdit(blockId) {
    var entry = blockMap.get(blockId);
    if (!entry || !entry.block || entry.block.type !== 'tip') return;
    var editorEl = contentRoot.querySelector('[data-gj-tip-editor="' + cssEsc(blockId) + '"]');
    if (!editorEl) return;
    var titleInp = editorEl.querySelector('[data-gj-tip-title-input]');
    var textInp = editorEl.querySelector('[data-gj-tip-text-input]');
    var newTitle = titleInp ? String(titleInp.value || '').trim().slice(0, 200) : '';
    var newText = textInp ? String(textInp.value || '').slice(0, 4000) : '';
    if (!newTitle && !newText.trim()) {
      showToast('卡片内容不能为空');
      if (textInp) textInp.focus();
      return;
    }
    editingTipBlocks.delete(blockId);
    changeVersion('personal', [[blockId + ':title', { text: newTitle }], [blockId + ':text', { text: newText }]]);
  }

  function cancelTipEdit(blockId) {
    editingTipBlocks.delete(blockId);
    rerenderBlock(blockId);
  }

  function restoreTipEdit(blockId) {
    editingTipBlocks.delete(blockId);
    changeVersion(versionSession.view, [[blockId + ':title', 'official'], [blockId + ':text', 'official']]);
  }

  function saveTextEdit(slotKey) {
    var meta = slotMap.get(slotKey);
    if (!meta) return;
    var editorEl = contentRoot.querySelector('[data-gj-text-editor="' + cssEsc(slotKey) + '"]');
    if (!editorEl) return;
    var inp = editorEl.querySelector('[data-gj-text-editor-input]');
    var newText = inp ? String(inp.value || '').replace(/\r\n?/g, '\n').trim().slice(0, 8000) : '';
    if (!newText) {
      showToast('文字内容不能为空');
      if (inp) inp.focus();
      return;
    }
    editingTextSlots.delete(slotKey);
    changeVersion('personal', [[slotKey, { text: newText }]]);
  }

  function cancelTextEdit(slotKey) {
    var meta = slotMap.get(slotKey);
    editingTextSlots.delete(slotKey);
    if (meta) rerenderBlock(meta.blockId);
  }

  function restoreTextEdit(slotKey) {
    editingTextSlots.delete(slotKey);
    changeVersion(versionSession.view, [[slotKey, 'official']]);
  }

  contentRoot.addEventListener('keydown', function (e) {
    var textEditorEl = e.target && e.target.closest ? e.target.closest('[data-gj-text-editor]') : null;
    if (textEditorEl) {
      var tSlotKey = textEditorEl.dataset.gjTextEditor;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
        e.preventDefault();
        saveTextEdit(tSlotKey);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelTextEdit(tSlotKey);
        return;
      }
      return;
    }
    var tipEditorEl = e.target && e.target.closest ? e.target.closest('[data-gj-tip-editor]') : null;
    if (tipEditorEl) {
      var tipBid = tipEditorEl.dataset.gjTipEditor;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
        e.preventDefault();
        saveTipEdit(tipBid);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelTipEdit(tipBid);
        return;
      }
      return;
    }
    var optKeyEl = e.target.closest('[data-gj-mcq-opt]');
    if (optKeyEl && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      optKeyEl.click();
      return;
    }
    var inp = e.target.closest('[data-gj-blank-input]');
    if (!inp) return;
    if (e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
      e.preventDefault();
      var bid = inp.dataset.gjBlankInput;
      var info = blankMap.get(bid);
      if (!info) return;
      var val = inp.value;
      if (!val.trim()) return;
      var res = gradeBlankValue(info, val);
      state.blanks[bid] = { val: val, graded: true, ok: res.ok, matched: res.matched };
      saveState();
      rerenderBlank(bid);
      if (!res.ok) return;
      // Grading replaces the whole wrapper. Use its stable id in the new DOM,
      // including table cells and custom blanks, and never wrap to the top.
      const current = contentRoot.querySelector('[data-gj-blank-wrap="' + cssEsc(bid) + '"]');
      for (const next of contentRoot.querySelectorAll('input[data-gj-blank-input]:enabled')) {
        if (blankMap.get(next.dataset.gjBlankInput)?.unitId !== info.unitId) continue;
        if (!(current.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        if (next.value.trim() || !next.getClientRects().length) continue;
        next.focus({ preventScroll: true });
        const rect = next.getBoundingClientRect();
        if (rect.top < stack() || rect.bottom > innerHeight) next.scrollIntoView({ block: 'center' });
        break;
      }
    }
  });

  contentRoot.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'gjToggleDup') {
      showDuplicates = !!e.target.checked;
      renderQuizView();
    }
  });

  tri.bind(contentRoot, {
    bank: 'gongji', getState: () => state, notice: showToast,
    save() {
      const pending = syncDirty;
      if (persistState(false) !== false) return true;
      syncDirty = pending;
      return false;
    },
    enabled: () => !reading && !!versionSession && !globalEditMode
  });

  contentRoot.addEventListener('click', function (e) {
    const practice = e.target.closest('[data-gj-practice-toggle],[data-gj-practice-reset],[data-gj-practice-undo]');
    if (practice) {
      e.stopPropagation();
      changePractice(practice);
      return;
    }
    // Retry failed section load
    var retryBtn = e.target.closest('[data-gj-retry-section]');
    if (retryBtn) {
      selectSection(retryBtn.dataset.gjRetrySection, true);
      return;
    }

    // Private Tip Card inline editing controls
    var tipEditBtn = e.target.closest('[data-gj-tip-edit]');
    if (tipEditBtn) {
      var tipBid = tipEditBtn.dataset.gjTipEdit;
      if (tipBid && blockMap.has(tipBid)) {
        closeAllPopovers();
        editingTipBlocks.add(tipBid);
        rerenderBlock(tipBid);
        var tipField = contentRoot.querySelector('[data-gj-tip-text-input="' + cssEsc(tipBid) + '"]');
        tipField?.focus();
      }
      return;
    }
    var tipSaveBtn = e.target.closest('[data-gj-tip-save]');
    if (tipSaveBtn) {
      saveTipEdit(tipSaveBtn.dataset.gjTipSave);
      return;
    }
    var tipCancelBtn = e.target.closest('[data-gj-tip-cancel]');
    if (tipCancelBtn) {
      cancelTipEdit(tipCancelBtn.dataset.gjTipCancel);
      return;
    }
    var tipRestoreBtn = e.target.closest('[data-gj-tip-restore]');
    if (tipRestoreBtn) {
      restoreTipEdit(tipRestoreBtn.dataset.gjTipRestore);
      return;
    }

    // Inline Slot Text Editing controls (✎ 改字 / 保存 / 取消 / 恢复原文)
    var textEditBtn = e.target.closest('[data-gj-text-edit]');
    if (textEditBtn) {
      var tSlotKey = textEditBtn.dataset.gjTextEdit;
      var tMeta = tSlotKey ? slotMap.get(tSlotKey) : null;
      if (tMeta) {
        closeAllPopovers();
        editingTextSlots.add(tSlotKey);
        rerenderBlock(tMeta.blockId);
        var tArea = contentRoot.querySelector('[data-gj-text-editor-input="' + cssEsc(tSlotKey) + '"]');
        if (tArea && typeof tArea.focus === 'function') tArea.focus();
      }
      return;
    }
    var textSaveBtn = e.target.closest('[data-gj-text-save]');
    if (textSaveBtn) {
      saveTextEdit(textSaveBtn.dataset.gjTextSave);
      return;
    }
    var textCancelBtn = e.target.closest('[data-gj-text-cancel]');
    if (textCancelBtn) {
      cancelTextEdit(textCancelBtn.dataset.gjTextCancel);
      return;
    }
    var textRestoreBtn = e.target.closest('[data-gj-text-restore]');
    if (textRestoreBtn) {
      restoreTextEdit(textRestoreBtn.dataset.gjTextRestore);
      return;
    }

    // Exit global edit mode button inside unit ribbon
    var exitGlobalEditBtn = e.target.closest('[data-gj-exit-global-edit]');
    if (exitGlobalEditBtn) {
      setGlobalEditMode(false);
      return;
    }

    // Blank Edit Mode controls (恢复默认 / 取消原空 / 恢复原空 / 删除自定义空)

    if (globalEditMode) {
      if (e.target.closest('[data-gj-undo-blanks]')) {
        const prev = blankUndo.at(-1);
        if (prev) changeBlanks(prev.added, prev.uid, true);
        return;
      }
      const reset = e.target.closest('[data-gj-unit-reset-overrides]');
      if (reset) {
        const uid = reset.dataset.gjUnitResetOverrides;
        const count = unitOverrides(uid).length;
        if (count && confirm('清除此单元的 ' + count + ' 个自建空？本次编辑中可撤销。')) {
          const added = { ...blankOverrides.added };
          for (const key of unitSlotKeysMap.get(uid) || []) delete added[key];
          changeBlanks(added, uid);
        }
        return;
      }
      const remove = e.target.closest('[data-gj-be-remove]');
      if (remove) {
        if (e.detail && justFinishedDragSelect) return;
        const [key, id] = remove.dataset.gjBeRemove.split('|');
        const added = { ...blankOverrides.added };
        added[key] = added[key].filter(b => b.id !== id);
        if (!added[key].length) delete added[key];
        changeBlanks(added, slotMap.get(key).unitId);
        return;
      }
    }

    // Add unit-level journal note (+ 记笔记)
    var addUnitNoteBtn = e.target.closest('[data-gj-unit-add-note]');
    if (addUnitNoteBtn) {
      var noteUid = addUnitNoteBtn.dataset.gjUnitAddNote;
      var noteUnit = unitMap.get(noteUid);
      if (noteUnit) {
        openNotePopover({
          mode: 'unit',
          targetKey: noteUid,
          slotKey: '',
          blockId: null,
          anchorScope: 'unit',
          quote: noteUnit.title || '单元手账笔记',
          hlQuote: '',
          editId: null,
          editableQuote: true,
          color: DEFAULT_NOTE_COLOR,
          content: '',
          rect: addUnitNoteBtn.getBoundingClientRect(),
          startEditing: true,
        });
      }
      return;
    }

    // Remove highlight on click
    var rmHl = e.target.closest('[data-gj-rm-hl]');
    if (rmHl) {
      if (justFinishedDragSelect) return;
      var sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      var rmVal = rmHl.dataset.gjRmHl || '';
      var pipeIdx = rmVal.lastIndexOf('|');
      if (pipeIdx === -1) return;
      var hlKey = rmVal.slice(0, pipeIdx);
      var idx = parseInt(rmVal.slice(pipeIdx + 1), 10);
      var hlSlotMeta = slotMap.get(hlKey);
      var bid = hlSlotMeta ? hlSlotMeta.blockId : hlKey;
      var hlEntry = blockMap.get(bid);
      if (hlEntry && globalEditMode) return;
      if (Array.isArray(state.hl[hlKey]) && idx >= 0 && idx < state.hl[hlKey].length) {
        state.hl[hlKey].splice(idx, 1);
        if (state.hl[hlKey].length === 0) delete state.hl[hlKey];
        saveState();
        rerenderBlock(bid);
      }
      return;
    }

    // Toggle unit accordion
    var unitToggle = e.target.closest('[data-gj-unit-toggle]');
    if (!unitToggle && !globalEditMode && !e.target.closest('input,button,textarea,[data-gj-blank-wrap]') && getSelection()?.isCollapsed) {
      unitToggle = e.target.closest('[data-gj-unit-head]')?.querySelector('[data-gj-unit-toggle]');
    }
    if (unitToggle) {
      var uid = unitToggle.dataset.gjUnitToggle;
      if (openUnits.has(uid)) {
        const group = courseGroups().find(g => g.some(u => u.id === uid));
        if (group) group.forEach(u => openUnits.delete(u.id));
        else openUnits.delete(uid);
        editingTextSlots.forEach(function (sk) {
          var sm = slotMap.get(sk);
          if (sm && sm.unitId === uid) editingTextSlots.delete(sk);
        });
        editingTipBlocks.forEach(function (bid) {
          var be = blockMap.get(bid);
          if (be && be.unitId === uid) editingTipBlocks.delete(bid);
        });
        if (overridesDirty) flushCloudSync(false);
      } else {
        openUnits.add(uid);
        if (uid !== '__orphan__') {
          state.ui.unitId = uid;
          saveState(true);
        }
      }
      renderUnitView();
      return;
    }

    // Blank peek single answer
    var peekBtn = e.target.closest('[data-gj-blank-peek]');
    if (peekBtn) {
      var pBid = peekBtn.dataset.gjBlankPeek;
      state.blanks[pBid] = { revealed: true, graded: false, ok: false };
      saveState();
      rerenderBlank(pBid);
      return;
    }

    // Blank click to re-edit (ignore when drag-selecting for notes/highlights!)
    var reeditEl = e.target.closest('[data-gj-blank-reedit]');
    if (reeditEl) {
      if (justFinishedDragSelect || ta.isOpen()) return;
      var selBlank = window.getSelection && window.getSelection();
      if (selBlank && selBlank.toString().trim().length > 0) return;
      var rBid = reeditEl.dataset.gjBlankReedit;
      var prev = state.blanks[rBid];
      var keepVal = (prev && prev.graded && !prev.ok && prev.val) ? prev.val : '';
      if (keepVal) state.blanks[rBid] = { val: keepVal, graded: false, ok: false };
      else delete state.blanks[rBid];
      saveState();
      rerenderBlank(rBid);
      var newInp = contentRoot.querySelector('[data-gj-blank-input="' + cssEsc(rBid) + '"]');
      if (newInp) {
        newInp.focus({ preventScroll: true });
        newInp.select();
      }
      return;
    }

    // Unit-wide blank actions
    if (globalEditMode && e.target.closest('[data-gj-unit-grade-blanks],[data-gj-unit-reveal-blanks],[data-gj-unit-clear-blanks]')) {
      setGlobalEditMode(false);
    }
    var gradeUnitBtn = e.target.closest('[data-gj-unit-grade-blanks]');
    if (gradeUnitBtn) {
      var gUid = gradeUnitBtn.dataset.gjUnitGradeBlanks;
      var gradedCnt = 0;
      blankMap.forEach(function (info) {
        if (info.unitId !== gUid) return;
        var st = state.blanks[info.id];
        if (st && (st.graded || st.revealed)) return;
        var val = st && typeof st.val === 'string' ? st.val : '';
        if (!val.trim()) return;
        var res = gradeBlankValue(info, val);
        state.blanks[info.id] = { val: val, graded: true, ok: res.ok, matched: res.matched };
        gradedCnt++;
      });
      if (gradedCnt === 0) {
        showToast('请先在本单元填空槽中输入答案，或点「全部看答案」');
        return;
      }
      saveState();
      rerenderUnitBlanks(gUid);
      return;
    }

    var revealUnitBtn = e.target.closest('[data-gj-unit-reveal-blanks]');
    if (revealUnitBtn) {
      var rvUid = revealUnitBtn.dataset.gjUnitRevealBlanks;
      blankMap.forEach(function (info) {
        if (info.unitId !== rvUid) return;
        if (state.blanks[info.id] && state.blanks[info.id].graded && state.blanks[info.id].ok) return;
        state.blanks[info.id] = { revealed: true, graded: false, ok: false };
      });
      saveState();
      rerenderUnitBlanks(rvUid);
      return;
    }

    var clearUnitBtn = e.target.closest('[data-gj-unit-clear-blanks]');
    if (clearUnitBtn) {
      var clUid = clearUnitBtn.dataset.gjUnitClearBlanks;
      blankMap.forEach(function (info) {
        if (info.unitId === clUid) delete state.blanks[info.id];
      });
      saveState();
      rerenderUnitBlanks(clUid);
      return;
    }

    // Paikeng interactions (✗ 错误 / ✓ 正确 / 查看纠错 / 算我对 / 重做)
    var pkJudgeWrongBtn = e.target.closest('[data-gj-pk-judge-wrong]');
    if (pkJudgeWrongBtn) {
      var pkIdWrong = pkJudgeWrongBtn.dataset.gjPkJudgeWrong;
      var pkMetaWrong = pkMap.get(pkIdWrong);
      if (!pkMetaWrong) return;
      closePkPopover();
      var isCorrWrong = isPkItemCorrect(pkMetaWrong.item);
      state.pk[pkIdWrong] = {
        mode: 'graded',
        status: isCorrWrong ? 'err' : 'ok',
        judged: 'wrong',
      };
      saveState();
      rerenderPk(pkIdWrong);
      return;
    }

    var pkJudgeOkBtn = e.target.closest('[data-gj-pk-judge-ok]');
    if (pkJudgeOkBtn) {
      var pkIdOk = pkJudgeOkBtn.dataset.gjPkJudgeOk;
      var pkMetaOk = pkMap.get(pkIdOk);
      if (!pkMetaOk) return;
      closePkPopover();
      var isCorrOk = isPkItemCorrect(pkMetaOk.item);
      state.pk[pkIdOk] = {
        mode: 'graded',
        status: isCorrOk ? 'ok' : 'bad',
        userJudge: 'ok',
        revealed: false,
      };
      saveState();
      rerenderPk(pkIdOk);
      return;
    }

    var pkRevealBtn = e.target.closest('[data-gj-pk-reveal]');
    if (pkRevealBtn) {
      var pkIdRev = pkRevealBtn.dataset.gjPkReveal;
      closePkPopover();
      var prevPk = state.pk[pkIdRev];
      state.pk[pkIdRev] = Object.assign({}, prevPk || {}, {
        mode: 'graded',
        status: 'bad',
        revealed: true,
      });
      saveState();
      rerenderPk(pkIdRev);
      return;
    }

    var pkForceOkBtn = e.target.closest('[data-gj-pk-force-ok]');
    if (pkForceOkBtn) {
      var pkIdForce = pkForceOkBtn.dataset.gjPkForceOk;
      var prevForce = state.pk[pkIdForce];
      if (prevForce) {
        prevForce.mode = 'graded';
        prevForce.status = 'ok';
        prevForce.forcedOk = true;
        saveState();
        rerenderPk(pkIdForce);
      }
      return;
    }

    var pkResetBtn = e.target.closest('[data-gj-pk-reset]');
    if (pkResetBtn) {
      var pkIdReset = pkResetBtn.dataset.gjPkReset;
      closePkPopover();
      delete state.pk[pkIdReset];
      saveState();
      rerenderPk(pkIdReset);
      return;
    }

    // Jump to block & quote from paikeng span
    var jumpSpanBtn = e.target.closest('[data-gj-jump-block]');
    if (jumpSpanBtn) {
      jumpToBlockQuote(jumpSpanBtn);
      return;
    }

    // Quiz filter chip
    var filterChip = e.target.closest('[data-gj-filter]');
    if (filterChip) {
      quizFilter = filterChip.dataset.gjFilter || 'all';
      renderQuizView();
      return;
    }

    // Statement personal ✓/✗ flag

    // Clear all personal marks on an MCQ card
    var clearMcqMarksBtn = e.target.closest('[data-gj-mcq-clear-marks]');
    if (clearMcqMarksBtn) {
      var cmMid = clearMcqMarksBtn.dataset.gjMcqClearMarks;
      if (cmMid && state.mcqMarks) {
        const keys = Object.keys(state.mcqMarks).filter(k => k.startsWith(cmMid + ':'));
        const notes = keys.some(k => state.mcqMarks[k].some(m => m.kind === 'note'));
        if (notes && !ta.confirmClear(clearMcqMarksBtn)) return;
        for (const k of keys) delete state.mcqMarks[k];
        saveState();
        rerenderMcq(cmMid);
      }
      return;
    }

    var editBtn = e.target.closest('[data-mcq-edit]');
    if (editBtn) {
      const id = editBtn.closest('[data-gj-mcq-card]').dataset.gjMcqCard;
      const question = mcqMap.get(id);
      ZZMcqEditor.open(editBtn, question, state.mcqEdits[id], draft => {
        ZZQuizState.commitEdit(state, question, draft);
        sectionSearchDocs.delete(activeSectionId);
        saveState();
        flushCloudSync(false);
        rerenderMcq(id);
      });
      return;
    }

    // MCQ option click (ignore if user was drag-selecting text for personal annotation!)
    var optBtn = e.target.closest('[data-gj-mcq-opt]');
    if (optBtn) {
      if (justFinishedDragSelect) return;
      var selOpt = window.getSelection && window.getSelection();
      if (selOpt && selOpt.toString().trim().length > 0) return;
      var op = optBtn.dataset.gjMcqOpt.split('|');
      var mid = op[0];
      var key = op[1];
      var q = mcqMap.get(mid);
      if (!q || state.mcqs[mid]) return;

      if (q.qType === '多选') {
        var set = multiDrafts.get(mid);
        if (!set) {
          set = new Set();
          multiDrafts.set(mid, set);
        }
        if (set.has(key)) set.delete(key);
        else set.add(key);
        rerenderMcq(mid);
      } else {
        var expectedSingle = normMcqAnswer(ZZQuizState.effective(q, state.mcqEdits[mid]).answer);
        var okSingle = normMcqAnswer(key) === expectedSingle;
        state.mcqs[mid] = { ok: okSingle, picked: key, t: Date.now() };
        mcqPeekExp.delete(mid);
        saveState();
        rerenderMcq(mid);
      }
      return;
    }

    // Multi-choice submit
    var submitMultiBtn = e.target.closest('[data-gj-mcq-submit]');
    if (submitMultiBtn) {
      var mMid = submitMultiBtn.dataset.gjMcqSubmit;
      var mQ = mcqMap.get(mMid);
      if (!mQ || state.mcqs[mMid]) return;
      var draft = multiDrafts.get(mMid);
      if (!draft || draft.size < 1) return;
      var pickedMulti = Array.from(draft).sort().join('');
      var expectedMulti = normMcqAnswer(ZZQuizState.effective(mQ, state.mcqEdits[mMid]).answer);
      var okMulti = pickedMulti === expectedMulti;
      state.mcqs[mMid] = { ok: okMulti, picked: pickedMulti, t: Date.now() };
      multiDrafts.delete(mMid);
      mcqPeekExp.delete(mMid);
      saveState();
      rerenderMcq(mMid);
      return;
    }

    // MCQ peek explanation
    var peekExpBtn = e.target.closest('[data-gj-mcq-peek]');
    if (peekExpBtn) {
      var pMid = peekExpBtn.dataset.gjMcqPeek;
      if (mcqPeekExp.has(pMid)) mcqPeekExp.delete(pMid);
      else mcqPeekExp.add(pMid);
      rerenderMcq(pMid);
      return;
    }

    // MCQ redo
    var resetMcqBtn = e.target.closest('[data-gj-mcq-reset]');
    if (resetMcqBtn) {
      var rMid = resetMcqBtn.dataset.gjMcqReset;
      delete state.mcqs[rMid];
      multiDrafts.delete(rMid);
      mcqPeekExp.delete(rMid);
      saveState();
      rerenderMcq(rMid);
      return;
    }
  });

  // Scroll-to-top FAB
  if (fabTop) {
    fabTop.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    window.addEventListener('scroll', function () {
      fabTop.classList.toggle('show', window.scrollY > 420);
    }, { passive: true });
  }

  // ===== Auth Integration & Cloud State Hydration =====
  // Flush pending sync before ZZAuth's logout button triggers /api/logout
  if (authArea) {
    authArea.addEventListener('click', function (e) {
      if (e.target.closest('#btnLogout')) {
        flushCloudSync(true);
      }
    }, true);
  }

  function projectBackup(snap, shared = false) {
    const original = JSON.parse(snap.rawState);
    const own = shared ? JSON.parse(snap.rawOverrides) : original.userBlanks || {};
    const ownedBlankIds = Object.values(own.added || {}).flat().map(x => x.id);
    return V2.project(bookIndex, V2.begin(bookIndex, snap, { ownedBlankIds }));
  }

  function toCurrent(raw, revision) {
    return normalizeState(raw?.contentVersion === 2 ? raw :
      projectBackup(V2.snapshot({ ownerId: owner(), state: raw || {}, revision })).state);
  }

  function resumeView() {
    versionSession = V2.resume(bookIndex, { ownerId: owner(), state }, backup);
    state = V2.applyView(bookIndex, versionSession, { ownerId: owner(), state });
  }

  async function hydrateUserState(user, skipSectionSwitch) {
    const seq = ++authSeq;
    ++loadSeq;
    ++jumpSeq;
    clearTimeout(jumpFlashTimer);
    clearTimeout(flashTimer);
    lastJumpFlashEl = flashTarget = null;
    margins?.destroy();
    margins = saving = versionSession = backup = ledger = null;
    versionDialog?.remove();
    versionDialog = null;
    clearTimeout(syncTimer);
    currentUser = user;
    cloudReady = syncDirty = overridesDirty = false;
    overridesSyncStatus = 'local';
    state = emptyState();
    blankOverrides = { contentVersion: 2, added: {} };
    stateBase = blankBase = null;
    multiDrafts.clear(); mcqPeekExp.clear();
    openUnits.clear(); openPractice.clear(); practiceUndo.clear(); blankUndo.length = 0;
    sectionSearchDocs.clear();
    slotMap.clear(); blankMap.clear();
    tree.replaceChildren();
    statBlanksOk.closest('.gj-stat-pill').hidden = true;
    closeAllPopovers();
    setGlobalEditMode(false, { silent: true });
    draw.registerHost(drawHost);
    contentRoot.replaceChildren();
    sectionBarEl.replaceChildren();
    const key = getActiveStorageKey();
    const cached = local(key), draft = local(key + '_pending');
    const cachedBlanks = local(key + '_blanks_v2');
    const ownerId = owner();
    let remote, privateBlanks, archived;
    if (user) {
      try {
        [remote, privateBlanks] = await Promise.all([request('state'), request('user-blanks')]);
        if (remote.state?.contentVersion === 2) archived = await request('state?version=1');
      } catch {
        if (seq !== authSeq) return;
        remote = privateBlanks = null;
        showToast('未能读取云端，暂存本账号草稿。请联网后刷新', 5000);
      }
    }
    if (seq !== authSeq) return;
    cloudReady = !!remote;
    const pending = draft?.ownerId === ownerId ? draft : null;
    const raw = remote?.state ?? cached ?? {};
    needsProjection = !!user && raw.contentVersion !== 2;
    stateRevision = remote?.revision ?? pending?.stateRevision ?? 0;
    blankRevision = privateBlanks?.revision ?? cachedBlanks?.revision ?? 0;
    const prior = raw.contentVersion === 2 ? archived?.state ?? local(key + '_v1') ?? {} : raw;
    backup = V2.snapshot({ ownerId, state: prior, revision: archived?.revision ?? stateRevision });
    ledger = projectBackup(backup);
    if (!reading && raw.contentVersion !== 2 && ledger.counts.total && (!user || !remote)) {
      localStorage.setItem(key + '_v1', backup.rawState);
    }
    state = normalizeState(raw.contentVersion === 2 ? raw : ledger.state);
    stateBase = structuredClone(state);
    const ownCache = cachedBlanks?.ownerId === ownerId ? cachedBlanks.added : null;
    blankBase = privateBlanks?.added ?? ownCache ?? {};
    blankOverrides.added = structuredClone(blankBase);
    if (raw.contentVersion !== 2 && !blankRevision && !Object.keys(ownCache || {}).length) {
      blankOverrides.added = ledger.added;
      overridesDirty = !!user && Object.keys(ledger.added).length > 0;
    }
    // Replay unsent deltas with their original revision; a stale write triggers the same guarded merge as a live tab.
    if (user && pending?.syncDirty && cached) {
      state = toCurrent(cached, pending.stateRevision);
      stateBase = pending.stateBase;
      stateRevision = pending.stateRevision;
      syncDirty = true;
    } else if (user && draft === 1 && cached) {
      state = mergeGuestIntoUser(state, toCurrent(cached)).merged;
      syncDirty = true;
    }
    if (user && pending?.overridesDirty && ownCache) {
      blankBase = pending.blankBase;
      blankOverrides.added = ownCache;
      blankRevision = pending.blankRevision;
      overridesDirty = true;
    }
    if (cached?.ui && user) state.ui = normalizeState(cached).ui;
    const guest = user && !reading && remote && local(GUEST_KEY);
    let transfer;
    if (hasProgressEntries(guest)) {
      transfer = mergeGuestIntoUser(state, toCurrent(guest));
      state = transfer.merged;
      syncDirty ||= transfer.changed;
    }
    resumeView();
    if (reading) {
      state = { ...emptyState(), lectureView: state.lectureView, textEdits: state.textEdits, personalEdits: state.personalEdits };
    } else {
      if (overridesDirty && raw.contentVersion !== 2) syncDirty = true;
      if (cacheDraft() && transfer?.changed) {
        const rest = ZZQuizState.unmergedMargins(state, guest);
        // Guest blanks and their scores belong to this device, not to the next account.
        if (guest.contentVersion === 2) localStorage.setItem(GUEST_KEY, JSON.stringify({
          ...guest, notes: {}, pk: {}, mcqs: {}, mcqEdits: {}, mcqMarks: {}, hl: {},
          ...tri.remainder(state, guest, 'gongji'),
          marginNotes: rest, drawings: transfer.deferredInk,
        }));
      }
      if (user) {
        overridesSyncStatus = cloudReady ? 'ok' : 'err';
        setSyncDot(cloudReady ? 'ok' : 'err');
        if (cloudReady && (syncDirty || overridesDirty)) flushCloudSync(false);
      }
    }
    activeView = state.ui.view === 'quiz' ? 'quiz' : 'unit';
    updateGlobalStats();
    if (!skipSectionSwitch) await selectSection(state.ui.section, false);
    return seq === authSeq;
  }

  async function boot() {
    searchInput.disabled = true;
    if (!reading && !authUI && window.ZZAuth && authArea && authModal) {
      authUI = window.ZZAuth.mountAuthUI({
        authArea: authArea,
        modal: authModal,
        onAuthChange: async function (user) {
          knowledge?.dispose(true);
          ZZKnowledge.accessChanged();
          searchInput.disabled = true;
          if (!await hydrateUserState(user, false)) return;
          mountMargins();
          searchInput.disabled = false;
          connectKnowledge(true);
        },
      });
    }

    // Fetch manifest + check session + blank-overrides in parallel
    var manifestPromise = fetch(MANIFEST_URL, { credentials: 'same-origin',redirect:'error' })
      .then(function (r) {
        if (!r.ok) throw new Error('清单加载失败（HTTP ' + r.status + '）');
        return r.json();
      });
    var mePromise = window.ZZAuth ? window.ZZAuth.me().catch(function () { return { user: null }; }) : Promise.resolve({ user: null });
    const migration = fetch('/data/gongji/migration-v1-v2.json', { redirect: 'error' })
      .then(r => { if (!r.ok) throw Error('讲义迁移表不可用'); return r.json(); });
    try {
      const [book, meRes, mapping] = await Promise.all([manifestPromise, mePromise, migration]);
      manifest = book;
      if (!manifest?.sections?.length) throw Error('讲义清单无效');
      const sections = await Promise.all(manifest.sections.map(s => getSectionOnce(s.id)));
      bookIndex = V2.createIndex(mapping, sections);
      if (meRes?.user) authUI?.setUser(meRes.user);
      if (!await hydrateUserState(meRes?.user || null, true)) return;
      // Resolve initial section: query param > state.ui.section > first section
      var params = new URLSearchParams(location.search);
      var qSec = params.get('section');
      var initialSec = manifest.sections[0].id;
      if (qSec && manifest.sections.some(function (s) { return s.id === qSec; })) {
        initialSec = qSec;
      } else if (state.ui.section && manifest.sections.some(function (s) { return s.id === state.ui.section; })) {
        initialSec = state.ui.section;
      }

      activeView = state.ui.view === 'quiz' ? 'quiz' : 'unit';
      renderTabs();
      updateViewButtons();
      updateGlobalEditButtonUI();
      await selectSection(initialSec, false);
      mountMargins();
      searchInput.disabled = reading;
      const navigated = await connectKnowledge(!!meRes?.ok);
      if (!navigated && activeView === 'unit' && unitMap.has(state.ui.unitId)) {
        applyJumpFlash(unitTarget(state.ui.unitId));
      }
      if (!reading) ensureAllSectionsLoaded().then(renderTree);
    } catch (err) {
      contentRoot.innerHTML =
        '<div class="gj-state-card is-error" role="alert">' +
          '<div class="gj-state-title">公共基础知识模块初始化失败</div>' +
          '<div class="gj-state-desc">' + esc(err && err.message ? err.message : '无法加载板块清单') + '</div>' +
          '<button class="gj-retry-btn" type="button" id="gjRetryBoot">重新加载</button>' +
        '</div>';
      var rb = document.getElementById('gjRetryBoot');
      if (rb) rb.addEventListener('click', function () { boot(); });
    }
  }

  boot();
})();
