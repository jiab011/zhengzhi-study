/**
 * 公共基础知识（/gongji）模块前端主逻辑
 * - 7 大板块吸顶 Tab 懒加载 + 内存 Map 缓存
 * - 双视图（按单元学 / 本板块刷题）进度完全互通
 * - 消化清单（para / table 挖空 + tip 卡片 + 划词三色重点高亮）
 * - 排坑手册（自测纠错 + wrongPhrase 红线划错 + spans 定位闪亮跳转）
 * - 选择题（单选 / 多选集合判分 / statements 分行 / 待核对徽章 / 重复题折叠）
 * - 本地存储 + 云端 /api/modules/gongji/state 节流同步 + 游客→登录合并 + 1.5MB 体积保护
 */
(function () {
  'use strict';

  var MODULE_ID = 'gongji';
  var GUEST_KEY = 'gongji_study_guest';
  var MANIFEST_URL = '/data/gongji/manifest.json';
  var MAX_HL_COUNT = 3000;
  var MAX_STATE_BYTES = 1572864; // 1.5 MB soft cap (server limit 2 MB)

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
  var viewSwitchEl = document.getElementById('gjViewSwitch');
  var sectionBarEl = document.getElementById('gjSectionBar');
  var contentRoot = document.getElementById('gjContentRoot');
  var searchInput = document.getElementById('gjSearchInput');
  var searchClear = document.getElementById('gjSearchClear');
  var btnReset = document.getElementById('gjBtnReset');
  var authArea = document.getElementById('authArea');
  var authModal = document.getElementById('authModal');
  var hlPopover = document.getElementById('gjHlPopover');
  var hlPopQuote = document.getElementById('gjHlPopQuote');
  var hlPopClose = document.getElementById('gjHlPopClose');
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
  var blankMap = new Map();           // blankId -> { id, answer, alts, blockId, unitId }
  var pkMap = new Map();              // pkId -> { item, unitId, groupId }
  var mcqMap = new Map();             // mcqId -> mcq

  // Transient UI state (not persisted)
  var openUnits = new Set();          // expanded unitIds in current section
  var openPkItems = new Set();        // paikeng items expanded before grading
  var multiDrafts = new Map();        // mcqId -> Set<string>
  var mcqPeekExp = new Set();         // mcqId -> user clicked "看解析" before answering
  var stmtFlags = new Map();          // `${mcqId}|${idx}` -> 'ok' | 'err'
  var quizFilter = 'all';             // 'all' | 'todo' | 'wrong' | 'verify' | 'multi'
  var showDuplicates = false;
  var searchQuery = '';
  var flashTarget = null;             // { blockId, quote }
  var flashTimer = null;
  var pendingHl = null;               // { blockId, quote }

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
    return false;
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
  function emptyState() {
    return {
      v: 1,
      blanks: {},
      pk: {},
      mcqs: {},
      hl: {},
      ui: { section: 'falv', view: 'unit', unitId: '' },
    };
  }

  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object') return emptyState();
    var ui = raw.ui && typeof raw.ui === 'object' ? raw.ui : {};
    var hlClean = {};
    if (raw.hl && typeof raw.hl === 'object') {
      Object.keys(raw.hl).forEach(function (bid) {
        var arr = raw.hl[bid];
        if (!Array.isArray(arr)) return;
        var filtered = arr.filter(function (item) {
          return item && typeof item.q === 'string' && item.q.trim().length > 0;
        }).map(function (item) {
          var c = Number(item.c);
          return {
            q: item.q,
            c: (c === 1 || c === 2) ? c : 0,
            t: typeof item.t === 'number' && isFinite(item.t) ? item.t : 0,
          };
        });
        if (filtered.length > 0) hlClean[bid] = filtered;
      });
    }
    return {
      v: 1,
      blanks: raw.blanks && typeof raw.blanks === 'object' && !Array.isArray(raw.blanks) ? Object.assign({}, raw.blanks) : {},
      pk: raw.pk && typeof raw.pk === 'object' && !Array.isArray(raw.pk) ? Object.assign({}, raw.pk) : {},
      mcqs: raw.mcqs && typeof raw.mcqs === 'object' && !Array.isArray(raw.mcqs) ? Object.assign({}, raw.mcqs) : {},
      hl: hlClean,
      ui: {
        section: typeof ui.section === 'string' && ui.section ? ui.section : 'falv',
        view: ui.view === 'quiz' ? 'quiz' : 'unit',
        unitId: typeof ui.unitId === 'string' ? ui.unitId : '',
      },
    };
  }

  function getActiveStorageKey() {
    return currentUser ? ('gongji_study_user_' + currentUser.id) : GUEST_KEY;
  }

  function loadLocalState(key, optional) {
    try {
      var raw = localStorage.getItem(key);
      if (raw) return normalizeState(JSON.parse(raw));
    } catch (e) {}
    return optional ? null : emptyState();
  }

  function hasProgressEntries(st) {
    if (!st || typeof st !== 'object') return false;
    return (
      Object.keys(st.blanks || {}).length > 0 ||
      Object.keys(st.pk || {}).length > 0 ||
      Object.keys(st.mcqs || {}).length > 0 ||
      Object.keys(st.hl || {}).length > 0
    );
  }

  // Merge guest state into server user state (user state wins on key conflicts)
  function mergeGuestIntoUser(userStateRaw, guestStateRaw) {
    var userSt = normalizeState(userStateRaw);
    var guestSt = normalizeState(guestStateRaw);
    var merged = normalizeState(userSt);
    var changed = false;

    ['blanks', 'pk', 'mcqs'].forEach(function (bucket) {
      var gMap = guestSt[bucket];
      var uMap = merged[bucket];
      Object.keys(gMap).forEach(function (k) {
        if (!Object.prototype.hasOwnProperty.call(uMap, k)) {
          uMap[k] = gMap[k];
          changed = true;
        }
      });
    });

    Object.keys(guestSt.hl).forEach(function (bid) {
      if (!Object.prototype.hasOwnProperty.call(merged.hl, bid) || merged.hl[bid].length === 0) {
        merged.hl[bid] = guestSt.hl[bid].slice();
        changed = true;
      }
    });

    if (!userStateRaw || !userStateRaw.ui || !userStateRaw.ui.section) {
      merged.ui = Object.assign({}, guestSt.ui);
    }

    return { merged: merged, changed: changed };
  }

  var state = loadLocalState(GUEST_KEY);

  function enforceStateBudget() {
    var allHl = [];
    Object.keys(state.hl).forEach(function (bid) {
      var list = state.hl[bid];
      if (!Array.isArray(list)) return;
      for (var i = 0; i < list.length; i++) {
        allHl.push({ bid: bid, idx: i, t: list[i].t || 0, item: list[i] });
      }
    });

    var serialized = JSON.stringify(state);
    var byteLen = utf8ByteLength(serialized);
    if (allHl.length <= MAX_HL_COUNT && byteLen <= MAX_STATE_BYTES) {
      return serialized;
    }

    // Sort oldest first and evict until under both highlight count & 1.5 MB byte limit
    allHl.sort(function (a, b) { return a.t - b.t; });
    var evicted = 0;
    var removedSet = new Set();

    for (var k = 0; k < allHl.length; k++) {
      if (allHl.length - evicted <= MAX_HL_COUNT && byteLen <= MAX_STATE_BYTES) break;
      var target = allHl[k];
      removedSet.add(target.item);
      evicted++;
      // Each removal frees at least the JSON of the item and one separator.
      byteLen -= utf8ByteLength(JSON.stringify(target.item)) + 1;
    }

    if (evicted > 0) {
      rebuildHlExcluding(removedSet);
      serialized = JSON.stringify(state);
      showToast('学习记录体积接近上限，已自动清理较早的 ' + evicted + ' 条重点高亮', 3200);
    }
    return serialized;
  }

  function rebuildHlExcluding(removedSet) {
    Object.keys(state.hl).forEach(function (bid) {
      var next = state.hl[bid].filter(function (it) { return !removedSet.has(it); });
      if (next.length === 0) delete state.hl[bid];
      else state.hl[bid] = next;
    });
  }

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

  function flushCloudSync(keepalive) {
    if (!IS_ONLINE || !cloudReady || !currentUser || !syncDirty || !window.ZZApi) return;
    var seq = authSeq;
    var pendingKey = getActiveStorageKey() + '_pending';
    syncDirty = false;
    setSyncDot('syncing');
    window.ZZApi.putModuleState(MODULE_ID, state, !!keepalive).then(function (res) {
      if (seq !== authSeq) return;
      if (res && res.ok) {
        if (!syncDirty) {
          try { localStorage.removeItem(pendingKey); } catch (e) {}
        }
        setSyncDot('ok');
      }
      else { syncDirty = true; setSyncDot('err'); }
    }).catch(function () {
      if (seq !== authSeq) return;
      syncDirty = true;
      setSyncDot('err');
    });
  }

  function saveState(skipCloud) {
    var serialized = enforceStateBudget();
    try {
      localStorage.setItem(getActiveStorageKey(), serialized);
      if (currentUser && !skipCloud) localStorage.setItem(getActiveStorageKey() + '_pending', '1');
    } catch (e) {}
    updateGlobalStats();
    updateSectionBar();
    if (!skipCloud && IS_ONLINE && currentUser && cloudReady) {
      syncDirty = true;
      setSyncDot('syncing');
      clearTimeout(syncTimer);
      syncTimer = setTimeout(function () { flushCloudSync(false); }, 450);
    }
  }

  window.addEventListener('pagehide', function () { flushCloudSync(true); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushCloudSync(true);
  });

  // ===== Global Stats (via progress.js) =====
  function getManifestModuleMeta() {
    if (!manifest || !manifest.totals) return null;
    return {
      stats: [
        { key: 'blanks', label: '挖空', total: manifest.totals.blanks },
        { key: 'pk', label: '排坑', total: manifest.totals.paikeng },
        { key: 'mcqs', label: '选择题', total: manifest.totals.mcqs },
      ],
    };
  }

  function updateGlobalStats() {
    var fn = window.ZZModuleProgress && window.ZZModuleProgress.gongji;
    if (typeof fn !== 'function') return;
    var summary = fn(state, getManifestModuleMeta());
    if (!summary || !Array.isArray(summary.parts)) return;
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

  // ===== Block Parsing & Safe Highlight Slicing =====
  function parseTextWithBlanks(text, blanksArr, cursorRef, blockId, offsetRef) {
    var src = String(text == null ? '' : text);
    var tokens = [];
    var re = /\{\{([^{}]+)\}\}/g;
    var last = 0;
    var m;

    while ((m = re.exec(src)) !== null) {
      if (m.index > last) {
        var plain = src.slice(last, m.index);
        tokens.push({ type: 'text', text: plain, start: offsetRef.pos, end: offsetRef.pos + plain.length });
        offsetRef.pos += plain.length;
      }
      var inner = m[1];
      var bIdx = cursorRef.idx++;
      var defined = Array.isArray(blanksArr) ? blanksArr[bIdx] : null;
      if (!defined || !defined.id) throw new Error('缺少挖空 ID ' + blockId);
      var blankObj = { id: defined.id, answer: String(defined.answer != null ? defined.answer : inner), alts: Array.isArray(defined.alts) ? defined.alts : [] };

      tokens.push({
        type: 'blank',
        blank: blankObj,
        rawText: inner,
        start: offsetRef.pos,
        end: offsetRef.pos + inner.length,
      });
      offsetRef.pos += inner.length;
      last = re.lastIndex;
    }

    if (last < src.length) {
      var tail = src.slice(last);
      tokens.push({ type: 'text', text: tail, start: offsetRef.pos, end: offsetRef.pos + tail.length });
      offsetRef.pos += tail.length;
    }
    return tokens;
  }

  function parseBlock(block, unitId) {
    var cursorRef = { idx: 0 };
    var offsetRef = { pos: 0 };
    var restoredParts = [];

    if (block.type === 'para') {
      var tokens = parseTextWithBlanks(block.text, block.blanks, cursorRef, block.id, offsetRef);
      tokens.forEach(function (tok) {
        restoredParts.push(tok.type === 'text' ? tok.text : tok.rawText);
        if (tok.type === 'blank') {
          blankMap.set(tok.blank.id, Object.assign({}, tok.blank, { blockId: block.id, unitId: unitId }));
        }
      });
      return { type: 'para', tokens: tokens, restoredText: restoredParts.join('') };
    }

    if (block.type === 'table') {
      var rowsParsed = (Array.isArray(block.rows) ? block.rows : []).map(function (row) {
        var cells = (Array.isArray(row.cells) ? row.cells : []).map(function (cell) {
          var cellTokens = parseTextWithBlanks(cell, block.blanks, cursorRef, block.id, offsetRef);
          cellTokens.forEach(function (tok) {
            restoredParts.push(tok.type === 'text' ? tok.text : tok.rawText);
            if (tok.type === 'blank') {
              blankMap.set(tok.blank.id, Object.assign({}, tok.blank, { blockId: block.id, unitId: unitId }));
            }
          });
          restoredParts.push('\n');
          offsetRef.pos += 1;
          return cellTokens;
        });
        return { id: row.id, cells: cells };
      });
      return { type: 'table', rows: rowsParsed, restoredText: restoredParts.join('') };
    }

    return { type: block.type || 'tip', restoredText: String(block.text || '') };
  }

  function buildBlockHighlightSpans(blockId, restoredText) {
    var spans = [];
    var hlList = state.hl[blockId];
    if (Array.isArray(hlList)) {
      for (var i = 0; i < hlList.length; i++) {
        var item = hlList[i];
        if (!item || !item.q) continue;
        var pos = restoredText.indexOf(item.q);
        if (pos === -1) continue; // silently ignore unfound quotes
        spans.push({ start: pos, end: pos + item.q.length, c: item.c || 0, hlIdx: i, isFlash: false });
      }
    }
    if (flashTarget && flashTarget.blockId === blockId && flashTarget.quote) {
      var fPos = restoredText.indexOf(flashTarget.quote);
      if (fPos !== -1) {
        spans.push({ start: fPos, end: fPos + flashTarget.quote.length, isFlash: true });
      }
    }
    return spans;
  }

  // Safely slice a single text token against highlight & flash intervals without overlapping tags
  function renderTextTokenWithSpans(token, blockId, spans) {
    if (!spans || spans.length === 0) return esc(token.text);
    var relevant = [];
    for (var i = 0; i < spans.length; i++) {
      var sp = spans[i];
      if (sp.end > token.start && sp.start < token.end) {
        relevant.push(sp);
      }
    }
    if (relevant.length === 0) return esc(token.text);

    var pts = [token.start, token.end];
    for (var j = 0; j < relevant.length; j++) {
      var s = Math.max(token.start, relevant[j].start);
      var e = Math.min(token.end, relevant[j].end);
      if (pts.indexOf(s) === -1) pts.push(s);
      if (pts.indexOf(e) === -1) pts.push(e);
    }
    pts.sort(function (a, b) { return a - b; });

    var out = '';
    for (var k = 0; k < pts.length - 1; k++) {
      var segS = pts[k];
      var segE = pts[k + 1];
      if (segE <= segS) continue;
      var slice = token.text.slice(segS - token.start, segE - token.start);

      var flashMatch = null;
      var hlMatch = null;
      for (var r = 0; r < relevant.length; r++) {
        var cand = relevant[r];
        if (cand.start <= segS && cand.end >= segE) {
          if (cand.isFlash) flashMatch = cand;
          else hlMatch = cand;
        }
      }

      if (flashMatch) {
        out += '<mark class="gj-span-flash">' + esc(slice) + '</mark>';
      } else if (hlMatch) {
        out += '<mark class="gj-hl gj-hl-c' + hlMatch.c + '" data-gj-rm-hl="' + esc(blockId) + '|' + hlMatch.hlIdx + '" title="点击取消重点高亮">' + esc(slice) + '</mark>';
      } else {
        out += esc(slice);
      }
    }
    return out;
  }

  function renderBlankHtml(blankObj, isFlashed) {
    var id = blankObj.id;
    var st = state.blanks[id];
    var flashCls = isFlashed ? ' gj-blank-flash' : '';
    var inner = '';

    if (st && st.revealed) {
      inner =
        '<span class="gj-blank-graded is-revealed" data-gj-blank-reedit="' + esc(id) + '" title="点击重新作答">' +
          '<span class="gj-blank-diff">' + esc(blankObj.answer) + '</span>' +
        '</span>';
    } else if (st && st.graded) {
      if (st.ok) {
        inner =
          '<span class="gj-blank-graded is-ok" data-gj-blank-reedit="' + esc(id) + '" title="点击重新作答">' +
            '<span class="gj-blank-diff">' + esc(st.matched || blankObj.answer) + '<span class="gj-d-check">✓</span></span>' +
          '</span>';
      } else {
        var diffHtml = buildInlineDiffHtml(st.val, blankObj.answer);
        var hasTyped = String(st.val || '').trim().length > 0;
        inner =
          '<span class="gj-blank-graded is-err" data-gj-blank-reedit="' + esc(id) + '" title="点击重新作答">' +
            '<span class="gj-blank-diff">' + diffHtml + '</span>' +
            (hasTyped ? '<span class="gj-blank-ans-pill">✓ ' + esc(blankObj.answer) + '</span>' : '') +
          '</span>';
      }
    } else {
      var val = st && typeof st.val === 'string' ? st.val : '';
      var w = blankWidthEm(blankObj.answer, val);
      inner =
        '<input class="gj-blank-input" type="text" maxlength="120" data-gj-blank-input="' + esc(id) + '" value="' + esc(val) + '" style="width:' + w + '" autocomplete="off" spellcheck="false" aria-label="填空作答" />' +
        '<button class="gj-blank-peek" type="button" data-gj-blank-peek="' + esc(id) + '" title="查看本空答案">看</button>';
    }

    return '<span class="gj-blank-wrap' + flashCls + '" data-gj-blank-wrap="' + esc(id) + '">' + inner + '</span>';
  }

  function renderTokensHtml(tokens, blockId, spans) {
    var html = '';
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (tok.type === 'text') {
        html += renderTextTokenWithSpans(tok, blockId, spans);
      } else {
        var flashed = false;
        for (var j = 0; j < spans.length; j++) {
          if (spans[j].isFlash && spans[j].end > tok.start && spans[j].start < tok.end) {
            flashed = true;
            break;
          }
        }
        html += renderBlankHtml(tok.blank, flashed);
      }
    }
    return html;
  }

  function tipKindClass(kind) {
    if (kind === '口诀') return ' is-koujue';
    if (kind === '做题方法') return ' is-fangfa';
    if (kind === '公式') return ' is-gongshi';
    return '';
  }

  function renderBlockHtml(blockId) {
    var entry = blockMap.get(blockId);
    if (!entry) return '';
    var block = entry.block;
    var parsed = entry.parsed;
    var isBlockFlashed = flashTarget && flashTarget.blockId === blockId;
    var flashCls = isBlockFlashed ? ' gj-block-flash' : '';

    if (block.type === 'para') {
      var spans = buildBlockHighlightSpans(blockId, parsed.restoredText);
      return (
        '<div class="gj-block' + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-hl-block="' + esc(blockId) + '">' +
          '<p class="gj-para">' + renderTokensHtml(parsed.tokens, blockId, spans) + '</p>' +
        '</div>'
      );
    }

    if (block.type === 'table') {
      var tSpans = buildBlockHighlightSpans(blockId, parsed.restoredText);
      var cols = Array.isArray(block.columns) ? block.columns : [];
      var thead = cols.length > 0
        ? '<thead><tr>' + cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead>'
        : '';
      var tbody = '<tbody>' + parsed.rows.map(function (row) {
        return '<tr data-row-id="' + esc(row.id || '') + '">' +
          row.cells.map(function (cellTokens) {
            return '<td>' + renderTokensHtml(cellTokens, blockId, tSpans) + '</td>';
          }).join('') +
        '</tr>';
      }).join('') + '</tbody>';

      return (
        '<div class="gj-block gj-table-block' + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-hl-block="' + esc(blockId) + '">' +
          (block.caption ? '<div class="gj-table-caption">' + esc(block.caption) + '</div>' : '') +
          '<div class="gj-table-scroll"><table class="gj-table">' + thead + tbody + '</table></div>' +
        '</div>'
      );
    }

    // tip block (no blanks)
    var kind = block.tipKind || '易错点';
    return (
      '<div class="gj-block gj-tip' + tipKindClass(kind) + flashCls + '" data-block-id="' + esc(blockId) + '">' +
        '<div class="gj-tip-head">' +
          '<span class="gj-tip-kind">' + esc(kind) + '</span>' +
          (block.title ? '<span class="gj-tip-title">' + esc(block.title) + '</span>' : '') +
        '</div>' +
        '<div class="gj-tip-text">' + esc(block.text || '') + '</div>' +
      '</div>'
    );
  }

  // ===== Render 排坑手册 Item =====
  function renderWrongTextWithPhrase(wrongText, wrongPhrase, showStrike) {
    var text = String(wrongText || '');
    if (!showStrike || !wrongPhrase) return esc(text);
    var idx = text.indexOf(wrongPhrase);
    if (idx === -1) return esc(text);
    return (
      esc(text.slice(0, idx)) +
      '<span class="gj-pk-wrong-strike">' + esc(wrongPhrase) + '</span>' +
      esc(text.slice(idx + wrongPhrase.length))
    );
  }

  function renderPkItemHtml(pkId) {
    var meta = pkMap.get(pkId);
    if (!meta) return '';
    var item = meta.item;
    var st = state.pk[pkId];
    var isGraded = !!(st && st.mode === 'graded');
    var isExpanded = isGraded || openPkItems.has(pkId);
    var cardCls = 'gj-pk-card';
    if (isGraded) cardCls += st.status === 'ok' ? ' is-ok' : ' is-bad';

    var actionsHtml = '';
    if (!isGraded) {
      if (!isExpanded) {
        actionsHtml =
          '<button class="gj-pk-btn is-primary" type="button" data-gj-pk-open="' + esc(pkId) + '">查看纠错</button>';
      } else {
        actionsHtml =
          '<button class="gj-pk-btn is-ok" type="button" data-gj-pk-grade="' + esc(pkId) + '|ok">我避开了 ✓</button>' +
          '<button class="gj-pk-btn is-bad" type="button" data-gj-pk-grade="' + esc(pkId) + '|bad">踩坑了 ✗</button>';
      }
    } else {
      actionsHtml =
        (st.status === 'bad'
          ? '<button class="gj-pk-btn is-ok" type="button" data-gj-pk-grade="' + esc(pkId) + '|ok">改为已掌握</button>'
          : '') +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重测</button>';
    }

    var spansHtml = '';
    if (Array.isArray(item.spans) && item.spans.length > 0) {
      spansHtml = '<div class="gj-pk-spans">' + item.spans.map(function (sp) {
        if (!sp || !sp.blockId || !sp.quote) return '';
        return '<button class="gj-pk-span-btn" type="button" data-gj-jump-block="' + esc(sp.blockId) + '" data-gj-jump-quote="' + esc(sp.quote) + '" title="点击定位并闪亮原文">📍 定位「' + esc(sp.quote) + '」</button>';
      }).join('') + '</div>';
    }

    var revealHtml = '';
    if (isExpanded) {
      var statusPill = isGraded
        ? (st.status === 'ok'
            ? '<span class="gj-pk-status-pill is-ok">✓ 已成功排坑</span>'
            : '<span class="gj-pk-status-pill is-bad">✗ 曾踩坑，建议复盘</span>')
        : '<span class="gj-sub-hint">请先核对正确表述，再标记自己是否避坑</span>';

      revealHtml =
        '<div class="gj-pk-reveal">' +
          '<div class="gj-pk-right">✓ 正确表述：' + esc(item.right || '') + '</div>' +
          (item.note ? '<div class="gj-pk-note">简析：' + esc(item.note) + '</div>' : '') +
          '<div class="gj-pk-reveal-foot">' + statusPill + spansHtml + '</div>' +
        '</div>';
    }

    return (
      '<div class="' + cardCls + '" data-gj-pk-card="' + esc(pkId) + '">' +
        '<div class="gj-pk-top">' +
          '<div class="gj-pk-wrong-wrap">' +
            '<span class="gj-pk-tag">误区</span>' +
            renderWrongTextWithPhrase(item.wrong, item.wrongPhrase || item.wrong, isExpanded) +
          '</div>' +
          '<div class="gj-pk-actions">' + actionsHtml + '</div>' +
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

  function renderMcqCardHtml(q) {
    if (!q || q.deprecated) return '';
    var st = state.mcqs[q.id];
    var isMulti = q.qType === '多选';
    var isLocked = !!st;
    var expected = normMcqAnswer(q.answer);
    var picked = st ? normMcqAnswer(st.picked) : '';
    var draftSet = multiDrafts.get(q.id) || new Set();

    var cardCls = 'gj-mcq-card';
    if (st) cardCls += st.ok ? ' is-ok' : ' is-err';

    var options = getMcqOptionsList(q);
    var maxOptLen = 0;
    options.forEach(function (o) {
      if (o.text.length > maxOptLen) maxOptLen = o.text.length;
    });
    var gridCls = maxOptLen <= 10 ? ' is-compact' : (maxOptLen <= 22 ? ' is-two-col' : '');

    var statementsHtml = '';
    if (Array.isArray(q.statements) && q.statements.length > 0) {
      statementsHtml = '<div class="gj-mcq-statements">' + q.statements.map(function (line, idx) {
        var fKey = q.id + '|' + idx;
        var fl = stmtFlags.get(fKey);
        var fCls = fl === 'ok' ? ' is-ok' : (fl === 'err' ? ' is-err' : '');
        var fTxt = fl === 'ok' ? '✓' : (fl === 'err' ? '✗' : '标');
        return (
          '<div class="gj-mcq-stmt-row">' +
            '<div class="gj-stmt-text">' + esc(line) + '</div>' +
            '<button class="gj-stmt-flag' + fCls + '" type="button" data-gj-stmt-flag="' + esc(fKey) + '" title="个人临时标记（✓/✗）">' + fTxt + '</button>' +
          '</div>'
        );
      }).join('') + '</div>';
    }

    var optsHtml = options.map(function (opt) {
      var k = opt.key;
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

      var keyCls = 'gj-opt-key' + (isMulti ? ' is-box' : '');
      var checkAttrs = isMulti ? ' role="checkbox" aria-checked="' +
        (isLocked ? picked.indexOf(k) !== -1 : draftSet.has(k)) + '"' : '';
      var keyLabel = isMulti && !isLocked && draftSet.has(k) ? '✓' : k;

      return (
        '<button type="button" class="' + cls + '" data-gj-mcq-opt="' + esc(q.id) + '|' + esc(k) + '"' + checkAttrs + (isLocked ? ' disabled' : '') + '>' +
          '<span class="' + keyCls + '">' + esc(keyLabel) + '</span>' +
          '<span class="gj-opt-text">' + esc(opt.text) + '</span>' +
          tagHtml +
        '</button>'
      );
    }).join('');

    var multiBarHtml = '';
    if (isMulti && !isLocked) {
      var pickedArr = Array.from(draftSet).sort();
      multiBarHtml =
        '<div class="gj-mcq-multi-bar">' +
          '<span class="gj-multi-hint">' + (pickedArr.length > 0 ? ('已勾选：' + esc(pickedArr.join('、'))) : '多选题：请勾选 2 个及以上选项后提交') + '</span>' +
          '<button type="button" class="gj-mcq-submit" data-gj-mcq-submit="' + esc(q.id) + '"' + (pickedArr.length < 2 ? ' disabled' : '') + '>提交答案</button>' +
        '</div>';
    }

    var showExp = (isLocked || mcqPeekExp.has(q.id)) && !!q.explanation;
    var resultHtml = '<span></span>';
    if (st) {
      resultHtml = st.ok
        ? '<span class="gj-mcq-res-ok">✓ 回答正确（答案：' + esc(expected) + '）</span>'
        : '<span class="gj-mcq-res-err">✗ 你选了 ' + esc(picked || '无') + '<span class="gj-ans">正确答案：' + esc(expected) + '</span></span>';
    }

    var footHtml =
      '<div class="gj-mcq-foot">' +
        resultHtml +
        '<div class="gj-mcq-foot-right">' +
          (!isLocked && q.explanation
            ? '<button type="button" class="mini-btn" data-gj-mcq-peek="' + esc(q.id) + '">' + (mcqPeekExp.has(q.id) ? '收起解析' : '看解析') + '</button>'
            : '') +
          (isLocked ? '<button type="button" class="mini-btn" data-gj-mcq-reset="' + esc(q.id) + '">重做</button>' : '') +
        '</div>' +
      '</div>';

    var verifyNoteHtml = (q.needsVerify && q.verifyNote)
      ? '<div class="gj-verify-note">⚠️ 核对备注：' + esc(q.verifyNote) + '</div>'
      : '';

    var expHtml = showExp
      ? '<div class="gj-mcq-exp"><b>解析：</b>' + esc(q.explanation) + verifyNoteHtml + '</div>'
      : '';

    var verifyBadge = q.needsVerify
      ? '<span class="gj-verify-badge" title="' + esc(q.verifyNote || '该题答案待核对课上口径') + '">⚠️ 待核对课上答案</span>'
      : '';

    var dupBadge = q.dupOf
      ? '<span class="gj-dup-badge" title="与 ' + esc(formatMcqDisplayNum(q.dupOf)) + ' 考点重复，进度独立记账">重复题 · 同 ' + esc(formatMcqDisplayNum(q.dupOf)) + '</span>'
      : '';

    return (
      '<article class="' + cardCls + '" data-gj-mcq-card="' + esc(q.id) + '">' +
        '<div class="gj-mcq-meta">' +
          '<span class="gj-mcq-type' + (isMulti ? ' is-multi' : '') + '">' + esc(isMulti ? '多选' : '单选') + '</span>' +
          '<span class="gj-mcq-id">' + esc(formatMcqDisplayNum(q.id)) + '</span>' +
          verifyBadge +
          dupBadge +
        '</div>' +
        '<div class="gj-mcq-stem">' + esc(q.stem || '') + '</div>' +
        statementsHtml +
        '<div class="gj-mcq-options' + gridCls + '">' + optsHtml + '</div>' +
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
        (Array.isArray(g.items) ? g.items : []).forEach(function (it) {
          if (!it || !it.id || it.deprecated) return;
          pkMap.set(it.id, { item: it, unitId: u.id, groupId: g.id });
        });
      });
    });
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
      if (st && st.ok) mcqsDone++;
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
    if (!viewSwitchEl) return;
    viewSwitchEl.querySelectorAll('[data-gj-view]').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.gjView === activeView);
    });
  }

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
      if (state.mcqs[q.id] && state.mcqs[q.id].ok) mcqDone++;
    });

    var actionsHtml = activeView === 'unit'
      ? '<button class="mini-btn" type="button" id="gjExpandAllUnits">全部展开</button>' +
        '<button class="mini-btn" type="button" id="gjCollapseAllUnits">全部收起</button>'
      : '<button class="mini-btn" type="button" data-gj-view-jump="unit">返回单元学习</button>';

    sectionBarEl.style.display = '';
    sectionBarEl.innerHTML =
      '<div class="gj-sec-info">' +
        '<h1 class="gj-sec-title">' + esc(secMeta.title) + '</h1>' +
        (secMeta.bookRef ? '<span class="gj-sec-ref">' + esc(secMeta.bookRef) + '</span>' : '') +
        '<span class="gj-sec-progress">本板块：挖空 <b>' + blanksDone + '</b>/' + blanksTotal + ' · 排坑 <b>' + pkDone + '</b>/' + pkTotal + ' · 选择题 <b>' + mcqDone + '</b>/' + mcqTotal + '</span>' +
      '</div>' +
      '<div class="gj-sec-actions">' + actionsHtml + '</div>';
  }

  function matchesSearchText(haystack, needle) {
    if (!needle) return true;
    return String(haystack || '').toLowerCase().indexOf(needle) !== -1;
  }

  function unitMatchesSearch(u, needle) {
    if (!needle) return true;
    if (matchesSearchText(u.title, needle)) return true;
    var blocks = Array.isArray(u.blocks) ? u.blocks : [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (matchesSearchText(b.title, needle) || matchesSearchText(b.text, needle) || matchesSearchText(b.caption, needle)) return true;
      var entry = blockMap.get(b.id);
      if (entry && matchesSearchText(entry.parsed.restoredText, needle)) return true;
    }
    var groups = Array.isArray(u.paikengGroups) ? u.paikengGroups : [];
    for (var g = 0; g < groups.length; g++) {
      var items = Array.isArray(groups[g].items) ? groups[g].items : [];
      for (var it = 0; it < items.length; it++) {
        if (matchesSearchText(items[it].wrong, needle) || matchesSearchText(items[it].right, needle) || matchesSearchText(items[it].note, needle)) return true;
      }
    }
    var mids = Array.isArray(u.mcqIds) ? u.mcqIds : [];
    for (var m = 0; m < mids.length; m++) {
      var q = mcqMap.get(mids[m]);
      if (q && mcqMatchesSearch(q, needle)) return true;
    }
    return false;
  }

  function mcqMatchesSearch(q, needle) {
    if (!needle) return true;
    if (matchesSearchText(q.stem, needle) || matchesSearchText(q.explanation, needle) || matchesSearchText(q.id, needle)) return true;
    if (Array.isArray(q.statements)) {
      for (var i = 0; i < q.statements.length; i++) {
        if (matchesSearchText(q.statements[i], needle)) return true;
      }
    }
    var opts = getMcqOptionsList(q);
    for (var j = 0; j < opts.length; j++) {
      if (matchesSearchText(opts[j].text, needle)) return true;
    }
    return false;
  }

  function renderUnitCardHtml(u, index) {
    var isOpen = openUnits.has(u.id);
    var stats = getUnitStats(u);

    var miniStats = '';
    if (stats.blanksTotal > 0) {
      miniStats += '<span class="gj-mini-pill' + (stats.blanksDone >= stats.blanksTotal ? ' is-done' : '') + '">挖空 ' + stats.blanksDone + '/' + stats.blanksTotal + '</span>';
    }
    if (stats.pkTotal > 0) {
      miniStats += '<span class="gj-mini-pill' + (stats.pkDone >= stats.pkTotal ? ' is-done' : '') + '">排坑 ' + stats.pkDone + '/' + stats.pkTotal + '</span>';
    }
    if (stats.mcqsTotal > 0) {
      miniStats += '<span class="gj-mini-pill' + (stats.mcqsDone >= stats.mcqsTotal ? ' is-done' : '') + '">选择 ' + stats.mcqsDone + '/' + stats.mcqsTotal + '</span>';
    }

    var bodyHtml = '';
    if (isOpen) {
      // 1. 消化清单
      var blocks = Array.isArray(u.blocks) ? u.blocks : [];
      var hasBlanks = stats.blanksTotal > 0;
      var blocksHtml = blocks.map(function (b) { return renderBlockHtml(b.id); }).join('');
      if (blocks.length > 0) {
        bodyHtml +=
          '<section class="gj-sub">' +
            '<div class="gj-sub-head">' +
              '<div class="gj-sub-title"><span class="gj-sub-dot"></span><span>消化清单</span><span class="gj-sub-hint">划选正文可标重点</span></div>' +
              (hasBlanks
                ? '<div class="gj-sub-actions">' +
                    '<button class="mini-btn primary" type="button" data-gj-unit-grade-blanks="' + esc(u.id) + '">核对本单元填空</button>' +
                    '<button class="mini-btn" type="button" data-gj-unit-reveal-blanks="' + esc(u.id) + '">全部看答案</button>' +
                    '<button class="mini-btn" type="button" data-gj-unit-clear-blanks="' + esc(u.id) + '">隐藏重练</button>' +
                  '</div>'
                : '') +
            '</div>' +
            '<div class="gj-blocks">' + blocksHtml + '</div>' +
          '</section>';
      }

      // 2. 排坑手册
      var groups = Array.isArray(u.paikengGroups) ? u.paikengGroups : [];
      var pkGroupsHtml = groups.map(function (g) {
        var validItems = (Array.isArray(g.items) ? g.items : []).filter(function (it) { return it && it.id && !it.deprecated; });
        if (validItems.length === 0) return '';
        return (
          '<div class="gj-pk-group">' +
            (g.title ? '<h3 class="gj-pk-group-title">' + esc(g.title) + '</h3>' : '') +
            validItems.map(function (it) { return renderPkItemHtml(it.id); }).join('') +
          '</div>'
        );
      }).join('');

      if (pkGroupsHtml) {
        bodyHtml +=
          '<section class="gj-sub gj-sub-pk">' +
            '<div class="gj-sub-head">' +
              '<div class="gj-sub-title"><span class="gj-sub-dot"></span><span>排坑手册</span><span class="gj-sub-hint">先自测找错，再核对纠错</span></div>' +
            '</div>' +
            pkGroupsHtml +
          '</section>';
      }

      // 3. 配套选择题
      var unitMcqs = (Array.isArray(u.mcqIds) ? u.mcqIds : []).map(function (mid) { return mcqMap.get(mid); }).filter(Boolean);
      if (unitMcqs.length > 0) {
        bodyHtml +=
          '<section class="gj-sub gj-sub-mcq">' +
            '<div class="gj-sub-head">' +
              '<div class="gj-sub-title"><span class="gj-sub-dot"></span><span>配套选择题（' + unitMcqs.length + ' 题）</span></div>' +
            '</div>' +
            unitMcqs.map(renderMcqCardHtml).join('') +
          '</section>';
      }
    }

    return (
      '<section class="gj-unit-card' + (isOpen ? ' is-open' : '') + '" data-gj-unit-card="' + esc(u.id) + '">' +
        '<button type="button" class="gj-unit-head" data-gj-unit-toggle="' + esc(u.id) + '" aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
          '<div class="gj-unit-head-left">' +
            '<span class="gj-unit-badge">单元 ' + String(index + 1).padStart(2, '0') + '</span>' +
            (u.bookRef ? '<span class="gj-unit-ref">' + esc(u.bookRef) + '</span>' : '') +
            '<h2 class="gj-unit-title">' + esc(u.title || '') + '</h2>' +
          '</div>' +
          '<div class="gj-unit-head-right">' +
            '<div class="gj-unit-mini-stats" data-gj-unit-stats="' + esc(u.id) + '">' + miniStats + '</div>' +
            '<span class="gj-unit-chevron" aria-hidden="true">▼</span>' +
          '</div>' +
        '</button>' +
        '<div class="gj-unit-body">' + bodyHtml + '</div>' +
      '</section>'
    );
  }

  function renderUnitView() {
    var needle = searchQuery.trim().toLowerCase();
    var units = [];
    unitMap.forEach(function (u) { units.push(u); });

    var filteredUnits = units.filter(function (u) { return unitMatchesSearch(u, needle); });
    var orphans = getOrphanMcqs().filter(function (q) { return mcqMatchesSearch(q, needle); });

    if (filteredUnits.length === 0 && orphans.length === 0) {
      contentRoot.innerHTML =
        '<div class="gj-state-card">' +
          '<div class="gj-state-title">' + (needle ? '没有找到匹配内容' : '本板块暂无学习单元') + '</div>' +
          '<div class="gj-state-desc">' + (needle ? '请尝试换个关键词，或清除搜索框。' : '当前板块尚未收录单元数据。') + '</div>' +
        '</div>';
      return;
    }

    var html = filteredUnits.map(function (u, idx) {
      return renderUnitCardHtml(u, idx);
    }).join('');

    if (orphans.length > 0) {
      var orphanId = '__orphan__';
      var isOrphanOpen = openUnits.has(orphanId) || filteredUnits.length === 0;
      var orphanDone = orphans.filter(function (q) { return state.mcqs[q.id] && state.mcqs[q.id].ok; }).length;
      html +=
        '<section class="gj-unit-card' + (isOrphanOpen ? ' is-open' : '') + '" data-gj-unit-card="' + orphanId + '">' +
          '<button type="button" class="gj-unit-head" data-gj-unit-toggle="' + orphanId + '" aria-expanded="' + (isOrphanOpen ? 'true' : 'false') + '">' +
            '<div class="gj-unit-head-left">' +
              '<span class="gj-unit-badge">拓展题组</span>' +
              '<h2 class="gj-unit-title">本板块拓展 / 通用题组</h2>' +
            '</div>' +
            '<div class="gj-unit-head-right">' +
              '<div class="gj-unit-mini-stats" data-gj-unit-stats="__orphan__"><span class="gj-mini-pill' + (orphanDone >= orphans.length ? ' is-done' : '') + '">选择 ' + orphanDone + '/' + orphans.length + '</span></div>' +
              '<span class="gj-unit-chevron" aria-hidden="true">▼</span>' +
            '</div>' +
          '</button>' +
          '<div class="gj-unit-body">' +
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
  }

  function renderQuizView() {
    var needle = searchQuery.trim().toLowerCase();
    var allList = [];
    mcqMap.forEach(function (q) { allList.push(q); });
    allList.sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });

    var dupCount = 0;
    allList.forEach(function (q) { if (q.dupOf) dupCount++; });

    var baseList = allList.filter(function (q) {
      if (!showDuplicates && q.dupOf) return false;
      return mcqMatchesSearch(q, needle);
    });

    var counts = { all: baseList.length, todo: 0, wrong: 0, verify: 0, multi: 0 };
    baseList.forEach(function (q) {
      var st = state.mcqs[q.id];
      if (!st) counts.todo++;
      else if (!st.ok) counts.wrong++;
      if (q.needsVerify) counts.verify++;
      if (q.qType === '多选') counts.multi++;
    });

    var visible = baseList.filter(function (q) {
      var st = state.mcqs[q.id];
      if (quizFilter === 'todo') return !st;
      if (quizFilter === 'wrong') return !!(st && !st.ok);
      if (quizFilter === 'verify') return !!q.needsVerify;
      if (quizFilter === 'multi') return q.qType === '多选';
      return true;
    });

    var filterBar =
      '<div class="gj-quiz-bar">' +
        '<div class="gj-filter-chips">' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'all' ? ' active' : '') + '" data-gj-filter="all">全部 <span data-gj-fcount="all">' + counts.all + '</span></button>' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'todo' ? ' active' : '') + '" data-gj-filter="todo">未做 <span data-gj-fcount="todo">' + counts.todo + '</span></button>' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'wrong' ? ' active-err' : '') + '" data-gj-filter="wrong">错题 <span data-gj-fcount="wrong">' + counts.wrong + '</span></button>' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'verify' ? ' active-warn' : '') + '" data-gj-filter="verify">⚠️ 待核对 <span data-gj-fcount="verify">' + counts.verify + '</span></button>' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'multi' ? ' active' : '') + '" data-gj-filter="multi">多选 <span data-gj-fcount="multi">' + counts.multi + '</span></button>' +
        '</div>' +
        (dupCount > 0
          ? '<label class="gj-dup-toggle"><input type="checkbox" id="gjToggleDup"' + (showDuplicates ? ' checked' : '') + ' /> 显示重复题（' + dupCount + '）</label>'
          : '') +
      '</div>';

    var cardsHtml = visible.length > 0
      ? visible.map(renderMcqCardHtml).join('')
      : '<div class="gj-state-card"><div class="gj-state-title">当前筛选条件下没有题目</div><div class="gj-state-desc">切换上方筛选项或清除搜索条件即可查看其他题目。</div></div>';

    contentRoot.innerHTML = filterBar + cardsHtml;
  }

  function renderMain() {
    updateViewButtons();
    updateSectionBar();
    if (!activeSectionData) return;
    if (activeView === 'quiz') renderQuizView();
    else renderUnitView();
  }

  function rerenderBlock(blockId) {
    var el = contentRoot.querySelector('[data-block-id="' + cssEsc(blockId) + '"]');
    if (el) el.outerHTML = renderBlockHtml(blockId);
  }

  function rerenderBlank(blankId) {
    var info = blankMap.get(blankId);
    if (!info) return;
    var wrap = contentRoot.querySelector('[data-gj-blank-wrap="' + cssEsc(blankId) + '"]');
    if (wrap) wrap.outerHTML = renderBlankHtml(info, false);
    refreshUnitMiniStats(info.unitId);
  }

  function rerenderPk(pkId) {
    var meta = pkMap.get(pkId);
    if (!meta) return;
    var card = contentRoot.querySelector('[data-gj-pk-card="' + cssEsc(pkId) + '"]');
    if (card) card.outerHTML = renderPkItemHtml(pkId);
    refreshUnitMiniStats(meta.unitId);
  }

  function updateQuizFilterCounts() {
    var needle = searchQuery.trim().toLowerCase();
    var counts = { all: 0, todo: 0, wrong: 0, verify: 0, multi: 0 };
    mcqMap.forEach(function (q) {
      if (!showDuplicates && q.dupOf) return;
      if (!mcqMatchesSearch(q, needle)) return;
      counts.all++;
      var st = state.mcqs[q.id];
      if (!st) counts.todo++;
      else if (!st.ok) counts.wrong++;
      if (q.needsVerify) counts.verify++;
      if (q.qType === '多选') counts.multi++;
    });
    ['all', 'todo', 'wrong', 'verify', 'multi'].forEach(function (k) {
      var el = contentRoot.querySelector('[data-gj-fcount="' + k + '"]');
      if (el) el.textContent = String(counts[k]);
    });
  }

  function rerenderMcq(mcqId) {
    var q = mcqMap.get(mcqId);
    if (!q) return;
    var card = contentRoot.querySelector('[data-gj-mcq-card="' + cssEsc(mcqId) + '"]');
    if (card) card.outerHTML = renderMcqCardHtml(q);
    if (activeView === 'quiz') {
      updateQuizFilterCounts();
      return;
    }
    if (q.unitId && unitMap.has(q.unitId)) refreshUnitMiniStats(q.unitId);
    else refreshUnitMiniStats('__orphan__');
  }

  function refreshUnitMiniStats(unitId) {
    var slot = contentRoot.querySelector('[data-gj-unit-stats="' + cssEsc(unitId) + '"]');
    if (!slot) return;
    if (unitId === '__orphan__') {
      var orphans = getOrphanMcqs();
      var orphanDone = orphans.filter(function (q) { return state.mcqs[q.id] && state.mcqs[q.id].ok; }).length;
      slot.innerHTML = '<span class="gj-mini-pill' + (orphanDone >= orphans.length ? ' is-done' : '') + '">选择 ' + orphanDone + '/' + orphans.length + '</span>';
      return;
    }
    var u = unitMap.get(unitId);
    if (!u) return;
    var stats = getUnitStats(u);
    var html = '';
    if (stats.blanksTotal > 0) {
      html += '<span class="gj-mini-pill' + (stats.blanksDone >= stats.blanksTotal ? ' is-done' : '') + '">挖空 ' + stats.blanksDone + '/' + stats.blanksTotal + '</span>';
    }
    if (stats.pkTotal > 0) {
      html += '<span class="gj-mini-pill' + (stats.pkDone >= stats.pkTotal ? ' is-done' : '') + '">排坑 ' + stats.pkDone + '/' + stats.pkTotal + '</span>';
    }
    if (stats.mcqsTotal > 0) {
      html += '<span class="gj-mini-pill' + (stats.mcqsDone >= stats.mcqsTotal ? ' is-done' : '') + '">选择 ' + stats.mcqsDone + '/' + stats.mcqsTotal + '</span>';
    }
    slot.innerHTML = html;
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

  async function selectSection(sectionId, forceReload) {
    if (!manifest || !Array.isArray(manifest.sections)) return;
    var secMeta = manifest.sections.find(function (s) { return s.id === sectionId; }) || manifest.sections[0];
    if (!secMeta) return;

    activeSectionId = secMeta.id;
    state.ui.section = activeSectionId;
    saveState(true); // UI navigation saved locally without hammering cloud PUT
    renderTabs();
    closeHlPopover();

    var mySeq = ++loadSeq;
    if (!forceReload && sectionCache.has(secMeta.id)) {
      activateLoadedSection(sectionCache.get(secMeta.id));
      return;
    }

    activeSectionData = null;
    showSectionLoading(secMeta.title);

    try {
      var url = '/data/gongji/' + encodeURIComponent(secMeta.file);
      var resp = await fetch(url, { credentials: 'same-origin' });
      if (mySeq !== loadSeq) return;
      if (!resp.ok) {
        var errText = resp.status === 404
          ? '数据文件 ' + secMeta.file + ' 尚未生成（HTTP 404），请等待数据同步完成后重试。'
          : '加载失败（HTTP ' + resp.status + '），请检查服务状态后重试。';
        showSectionError(secMeta, errText);
        return;
      }
      var data = await resp.json();
      if (mySeq !== loadSeq) return;
      if (!data || typeof data !== 'object') {
        showSectionError(secMeta, '板块数据格式异常。');
        return;
      }
      sectionCache.set(secMeta.id, data);
      activateLoadedSection(data);
    } catch (err) {
      if (mySeq !== loadSeq) return;
      showSectionError(secMeta, '网络连接失败，请稍后重试。');
    }
  }

  function activateLoadedSection(data) {
    activeSectionData = data;
    indexSectionData(data);
    openUnits.clear();
    openPkItems.clear();
    if (state.ui.unitId && unitMap.has(state.ui.unitId)) {
      openUnits.add(state.ui.unitId);
    } else {
      var firstUnit = unitMap.keys().next();
      if (!firstUnit.done) openUnits.add(firstUnit.value);
    }
    renderMain();
  }

  // ===== Highlight Popover =====
  function closeHlPopover() {
    if (hlPopover) hlPopover.classList.remove('show');
    pendingHl = null;
  }

  function positionPopover(popEl, rect) {
    popEl.classList.add('show');
    var popW = popEl.offsetWidth || 280;
    var popH = popEl.offsetHeight || 78;
    var left = rect.left + rect.width / 2 - popW / 2;
    left = Math.max(12, Math.min(window.innerWidth - popW - 12, left));
    var top = rect.top - popH - 10;
    if (top < 64) top = rect.bottom + 10;
    popEl.style.left = left + 'px';
    popEl.style.top = top + 'px';
  }

  function handleSelectionForHighlight() {
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    var range = sel.getRangeAt(0);
    var anchorEl = range.commonAncestorContainer.nodeType === 1
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
    if (!anchorEl) return;
    if (anchorEl.closest('input, textarea, button, .gj-hl-popover')) return;

    var blockEl = anchorEl.closest('[data-gj-hl-block]');
    if (!blockEl) return;
    var blockId = blockEl.dataset.gjHlBlock;
    var rawText = sel.toString().replace(/\s+/g, ' ').trim();
    if (!rawText || rawText.length > 120) return;

    var entry = blockMap.get(blockId);
    if (!entry) return;
    // Verify the exact text (or trimmed selection) can be matched in restoredText
    var quote = entry.parsed.restoredText.indexOf(rawText) !== -1
      ? rawText
      : sel.toString().trim();
    if (!quote || entry.parsed.restoredText.indexOf(quote) === -1) return;

    pendingHl = { blockId: blockId, quote: quote };
    if (hlPopQuote) hlPopQuote.textContent = quote;
    positionPopover(hlPopover, range.getBoundingClientRect());
  }

  function applyHighlightColor(colorIdx) {
    if (!pendingHl) return;
    var blockId = pendingHl.blockId;
    var quote = pendingHl.quote;
    if (!Array.isArray(state.hl[blockId])) state.hl[blockId] = [];
    var existing = state.hl[blockId].find(function (it) { return it.q === quote; });
    if (existing) {
      existing.c = colorIdx;
      existing.t = Date.now();
    } else {
      state.hl[blockId].push({ q: quote, c: colorIdx, t: Date.now() });
    }
    closeHlPopover();
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    saveState();
    rerenderBlock(blockId);
  }

  // ===== Span Jump & Flash =====
  function jumpToBlockQuote(blockId, quote) {
    var entry = blockMap.get(blockId);
    if (!entry) {
      showToast('未在当前板块找到对应讲义段落');
      return;
    }
    if (!openUnits.has(entry.unitId)) {
      openUnits.add(entry.unitId);
      renderUnitView();
    }

    var prevBlockId = flashTarget ? flashTarget.blockId : null;
    flashTarget = { blockId: blockId, quote: quote };
    if (prevBlockId && prevBlockId !== blockId) rerenderBlock(prevBlockId);
    rerenderBlock(blockId);

    var targetEl = contentRoot.querySelector('[data-block-id="' + cssEsc(blockId) + '"]');
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () {
      var oldId = flashTarget ? flashTarget.blockId : null;
      flashTarget = null;
      if (oldId) rerenderBlock(oldId);
    }, 2800);
  }

  // ===== Event Delegation =====
  if (tabsEl) {
    tabsEl.addEventListener('click', function (e) {
      var tab = e.target.closest('[data-gj-section]');
      if (!tab) return;
      var secId = tab.dataset.gjSection;
      if (secId && secId !== activeSectionId) {
        selectSection(secId, false);
      }
    });
  }

  if (viewSwitchEl) {
    viewSwitchEl.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-gj-view]');
      if (!btn) return;
      var v = btn.dataset.gjView;
      if (v !== 'unit' && v !== 'quiz') return;
      if (v === activeView) return;
      activeView = v;
      state.ui.view = v;
      saveState(true);
      closeHlPopover();
      renderMain();
    });
  }

  if (sectionBarEl) {
    sectionBarEl.addEventListener('click', function (e) {
      if (e.target.closest('#gjExpandAllUnits')) {
        unitMap.forEach(function (u) { openUnits.add(u.id); });
        if (getOrphanMcqs().length > 0) openUnits.add('__orphan__');
        renderUnitView();
        return;
      }
      if (e.target.closest('#gjCollapseAllUnits')) {
        openUnits.clear();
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

  // Search box
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      searchQuery = searchInput.value;
      if (searchClear) searchClear.classList.toggle('show', searchQuery.length > 0);
      renderMain();
    });
  }
  if (searchClear) {
    searchClear.addEventListener('click', function () {
      searchQuery = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      searchClear.classList.remove('show');
      renderMain();
    });
  }

  // Reset progress
  if (btnReset) {
    btnReset.addEventListener('click', function () {
      if (!confirm('确定清空「公共基础知识」的全部作答记录吗？（重点高亮将保留）')) return;
      var preservedHl = state.hl || {};
      var preservedUi = state.ui || { section: activeSectionId, view: activeView, unitId: '' };
      state = emptyState();
      state.hl = preservedHl;
      state.ui = preservedUi;
      multiDrafts.clear();
      mcqPeekExp.clear();
      openPkItems.clear();
      saveState();
      renderMain();
      showToast('已重置作答进度（已保留重点高亮）');
    });
  }

  // Highlight popover clicks
  if (hlPopover) {
    hlPopover.addEventListener('click', function (e) {
      var sw = e.target.closest('[data-gj-hl-color]');
      if (sw) {
        applyHighlightColor(Number(sw.dataset.gjHlColor) || 0);
      }
    });
  }
  if (hlPopClose) hlPopClose.addEventListener('click', closeHlPopover);

  document.addEventListener('mousedown', function (e) {
    if (hlPopover && hlPopover.classList.contains('show')) {
      if (!hlPopover.contains(e.target)) closeHlPopover();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && hlPopover && hlPopover.classList.contains('show')) {
      closeHlPopover();
    }
  });

  // Content Root Interactions
  contentRoot.addEventListener('compositionstart', function () { isComposing = true; });
  contentRoot.addEventListener('compositionend', function () { isComposing = false; });

  contentRoot.addEventListener('mouseup', function () {
    setTimeout(handleSelectionForHighlight, 10);
  });
  contentRoot.addEventListener('touchend', function () {
    setTimeout(handleSelectionForHighlight, 120);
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

  contentRoot.addEventListener('keydown', function (e) {
    var inp = e.target.closest('[data-gj-blank-input]');
    if (!inp) return;
    if (e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
      e.preventDefault();
      var bid = inp.dataset.gjBlankInput;
      var info = blankMap.get(bid);
      if (!info) return;
      var val = inp.value;
      if (!val.trim()) {
        // Empty enter reveals answer gently or focuses next
        return;
      }
      var res = gradeBlankValue(info, val);
      state.blanks[bid] = { val: val, graded: true, ok: res.ok, matched: res.matched };
      saveState();
      var unitCard = inp.closest('[data-gj-unit-card]');
      rerenderBlank(bid);
      if (unitCard) {
        var nextInp = unitCard.querySelector('[data-gj-blank-input]');
        if (nextInp) nextInp.focus();
      }
    }
  });

  contentRoot.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'gjToggleDup') {
      showDuplicates = !!e.target.checked;
      renderQuizView();
    }
  });

  contentRoot.addEventListener('click', function (e) {
    // Retry failed section load
    var retryBtn = e.target.closest('[data-gj-retry-section]');
    if (retryBtn) {
      selectSection(retryBtn.dataset.gjRetrySection, true);
      return;
    }

    // Remove highlight on click
    var rmHl = e.target.closest('[data-gj-rm-hl]');
    if (rmHl) {
      var sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      var parts = rmHl.dataset.gjRmHl.split('|');
      var bid = parts[0];
      var idx = parseInt(parts[1], 10);
      if (Array.isArray(state.hl[bid]) && idx >= 0 && idx < state.hl[bid].length) {
        state.hl[bid].splice(idx, 1);
        if (state.hl[bid].length === 0) delete state.hl[bid];
        saveState();
        rerenderBlock(bid);
      }
      return;
    }

    // Toggle unit accordion
    var unitToggle = e.target.closest('[data-gj-unit-toggle]');
    if (unitToggle) {
      var uid = unitToggle.dataset.gjUnitToggle;
      if (openUnits.has(uid)) {
        openUnits.delete(uid);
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

    // Blank click to re-edit
    var reeditEl = e.target.closest('[data-gj-blank-reedit]');
    if (reeditEl) {
      var rBid = reeditEl.dataset.gjBlankReedit;
      var prev = state.blanks[rBid];
      var keepVal = (prev && prev.graded && !prev.ok && prev.val) ? prev.val : '';
      if (keepVal) state.blanks[rBid] = { val: keepVal, graded: false, ok: false };
      else delete state.blanks[rBid];
      saveState();
      rerenderBlank(rBid);
      var newInp = contentRoot.querySelector('[data-gj-blank-input="' + cssEsc(rBid) + '"]');
      if (newInp) {
        newInp.focus();
        newInp.select();
      }
      return;
    }

    // Unit-wide blank actions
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
      renderUnitView();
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
      renderUnitView();
      return;
    }

    var clearUnitBtn = e.target.closest('[data-gj-unit-clear-blanks]');
    if (clearUnitBtn) {
      var clUid = clearUnitBtn.dataset.gjUnitClearBlanks;
      blankMap.forEach(function (info) {
        if (info.unitId === clUid) delete state.blanks[info.id];
      });
      saveState();
      renderUnitView();
      return;
    }

    // Paikeng interactions
    var pkOpenBtn = e.target.closest('[data-gj-pk-open]');
    if (pkOpenBtn) {
      var pkIdOpen = pkOpenBtn.dataset.gjPkOpen;
      openPkItems.add(pkIdOpen);
      rerenderPk(pkIdOpen);
      return;
    }

    var pkGradeBtn = e.target.closest('[data-gj-pk-grade]');
    if (pkGradeBtn) {
      var gp = pkGradeBtn.dataset.gjPkGrade.split('|');
      var pkIdGrade = gp[0];
      var status = gp[1] === 'ok' ? 'ok' : 'bad';
      state.pk[pkIdGrade] = { mode: 'graded', status: status };
      openPkItems.delete(pkIdGrade);
      saveState();
      rerenderPk(pkIdGrade);
      return;
    }

    var pkResetBtn = e.target.closest('[data-gj-pk-reset]');
    if (pkResetBtn) {
      var pkIdReset = pkResetBtn.dataset.gjPkReset;
      delete state.pk[pkIdReset];
      openPkItems.delete(pkIdReset);
      saveState();
      rerenderPk(pkIdReset);
      return;
    }

    // Jump to block & quote from paikeng span
    var jumpSpanBtn = e.target.closest('[data-gj-jump-block]');
    if (jumpSpanBtn) {
      jumpToBlockQuote(jumpSpanBtn.dataset.gjJumpBlock, jumpSpanBtn.dataset.gjJumpQuote);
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
    var stmtBtn = e.target.closest('[data-gj-stmt-flag]');
    if (stmtBtn) {
      var fKey = stmtBtn.dataset.gjStmtFlag;
      var cur = stmtFlags.get(fKey);
      if (!cur) stmtFlags.set(fKey, 'ok');
      else if (cur === 'ok') stmtFlags.set(fKey, 'err');
      else stmtFlags.delete(fKey);
      var midStmt = fKey.split('|')[0];
      rerenderMcq(midStmt);
      return;
    }

    // MCQ option click
    var optBtn = e.target.closest('[data-gj-mcq-opt]');
    if (optBtn) {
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
        var expectedSingle = normMcqAnswer(q.answer);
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
      if (!draft || draft.size < 2) return;
      var pickedMulti = Array.from(draft).sort().join('');
      var expectedMulti = normMcqAnswer(mQ.answer);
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

  async function hydrateUserState(user, skipSectionSwitch) {
    var seq = ++authSeq;
    currentUser = user;
    cloudReady = false;
    multiDrafts.clear();
    mcqPeekExp.clear();
    stmtFlags.clear();
    openPkItems.clear();
    closeHlPopover();
    syncDirty = false;
    clearTimeout(syncTimer);

    if (!user) {
      state = loadLocalState(GUEST_KEY);
      activeView = state.ui.view === 'quiz' ? 'quiz' : 'unit';
      updateGlobalStats();
      await selectSection(state.ui.section, false);
      return;
    }

    var guestState = loadLocalState(GUEST_KEY);
    var localUserState = loadLocalState(getActiveStorageKey(), true);
    var serverState = null;

    if (window.ZZApi) {
      var res = await window.ZZApi.getModuleState(MODULE_ID);
      if (seq !== authSeq) return;
      if (res && res.ok && res.data && res.data.state && typeof res.data.state === 'object') {
        serverState = res.data.state;
      }
    }

    var baseUserState = serverState || localUserState;
    // Recover unsent local records without replacing conflicting account keys.
    var recovered = false;
    if (serverState && localUserState) {
      try {
        if (localStorage.getItem(getActiveStorageKey() + '_pending')) {
          var recovery = mergeGuestIntoUser(serverState, localUserState);
          baseUserState = recovery.merged;
          recovered = recovery.changed;
        }
      } catch (e) {}
    }
    var mergeRes = hasProgressEntries(guestState)
      ? mergeGuestIntoUser(baseUserState, guestState)
      : { merged: normalizeState(baseUserState), changed: false };

    cloudReady = !!serverState;
    state = mergeRes.merged;
    // Navigation is saved locally without a cloud write on every tab switch.
    if (localUserState) state.ui = localUserState.ui;
    activeView = state.ui.view === 'quiz' ? 'quiz' : 'unit';

    var shouldSync = recovered || mergeRes.changed;
    saveState(!shouldSync);
    if (cloudReady && hasProgressEntries(guestState)) {
      try {
        if (localStorage.getItem(getActiveStorageKey()) === JSON.stringify(state)) {
          localStorage.removeItem(GUEST_KEY);
        }
      } catch (e) {}
    }
    setSyncDot(!cloudReady ? 'err' : (shouldSync ? 'syncing' : 'ok'));
    if (!cloudReady) showToast('云端进度读取失败，本次仅保存在本机，请联网后刷新', 4000);

    if (!skipSectionSwitch && manifest && state.ui.section && state.ui.section !== activeSectionId) {
      await selectSection(state.ui.section, false);
    } else {
      updateGlobalStats();
      if (!skipSectionSwitch) renderMain();
    }
  }

  // ===== Boot =====
  async function boot() {
    if (!authUI && window.ZZAuth && authArea && authModal) {
      authUI = window.ZZAuth.mountAuthUI({
        authArea: authArea,
        modal: authModal,
        onAuthChange: function (user) {
          hydrateUserState(user, false);
        },
      });
    }

    // Fetch manifest + check session in parallel
    var manifestPromise = fetch(MANIFEST_URL, { credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw new Error('清单加载失败（HTTP ' + r.status + '）');
        return r.json();
      });
    var mePromise = window.ZZAuth ? window.ZZAuth.me().catch(function () { return { user: null }; }) : Promise.resolve({ user: null });

    try {
      var results = await Promise.all([manifestPromise, mePromise]);
      manifest = results[0];
      var meRes = results[1];

      if (!manifest || !Array.isArray(manifest.sections) || manifest.sections.length === 0) {
        throw new Error('manifest.json 缺少有效的 sections 列表');
      }

      if (meRes && meRes.user) {
        if (authUI) authUI.setUser(meRes.user);
        await hydrateUserState(meRes.user, true);
      } else {
        updateGlobalStats();
      }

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
      await selectSection(initialSec, false);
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
