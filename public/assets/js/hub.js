/**
 * Hub Homepage Controller (`/`)
 * - Fetches registered modules from GET /api/modules (falls back to built-in manifest on file:// or error)
 * - Integrates shared auth via window.ZZAuth
 * - Fetches per-module user states via GET /api/modules/:id/state and summarizes via window.ZZModuleProgress[id]
 */
(function () {
  'use strict';

  var FALLBACK_MODULES = [
    {
      id: 'zhengzhi',
      route: '/zhengzhi',
      title: '政治理论',
      subtitle: '消化清单 · 排坑手册 · 讲义选择题',
      icon: '政',
      order: 10,
      entry: 'index.html',
      stats: [
        { key: 'blanks', label: '挖空', total: 836 },
        { key: 'pk', label: '排坑', total: 519 },
        { key: 'mcqs', label: '选择', total: 200 },
      ],
    },
  ];

  var overviewEl = document.getElementById('hubOverview');
  var gridEl = document.getElementById('hubGrid');
  var countEl = document.getElementById('hubModuleCount');
  var authArea = document.getElementById('authArea');
  var authModal = document.getElementById('authModal');

  var loadedProgressScripts = {};
  var dashboardVersion = 0;
  var currentUser = null;
  var lastMeState = null;

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function isOnline() {
    return window.ZZApi ? window.ZZApi.isOnline() : (location.protocol === 'http:' || location.protocol === 'https:');
  }

  function moduleHref(mod) {
    if (!isOnline()) {
      return 'modules/' + encodeURIComponent(mod.id) + '/' + (mod.entry || 'index.html');
    }
    return mod.route || ('/' + encodeURIComponent(mod.id));
  }

  function loadLocalModuleState(moduleId, user) {
    var keys = [];
    if (moduleId === 'zhengzhi') {
      if (user) {
        keys.push('zhengzhi_lilun_study_user_' + user.id);
      } else {
        keys.push('zhengzhi_lilun_study_guest', 'zhengzhi_lilun_study_v2', 'zhengzhi_lilun_study_v1');
      }
    } else {
      if (user) {
        keys.push(moduleId + '_study_user_' + user.id);
      } else {
        keys.push(moduleId + '_study_guest');
      }
    }

    for (var i = 0; i < keys.length; i++) {
      try {
        var raw = localStorage.getItem(keys[i]);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') return parsed;
        }
      } catch (e) {}
    }
    return null;
  }

  function ensureProgressScript(mod) {
    if (window.ZZModuleProgress && typeof window.ZZModuleProgress[mod.id] === 'function') {
      return Promise.resolve();
    }
    if (loadedProgressScripts[mod.id]) {
      return loadedProgressScripts[mod.id];
    }
    var src = isOnline()
      ? '/modules/' + encodeURIComponent(mod.id) + '/progress.js'
      : 'modules/' + encodeURIComponent(mod.id) + '/progress.js';

    loadedProgressScripts[mod.id] = new Promise(function (resolve) {
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { resolve(); };
      document.head.appendChild(s);
    });
    return loadedProgressScripts[mod.id];
  }

  function summarizeModule(mod, state, blankOverrides) {
    var fn = window.ZZModuleProgress && window.ZZModuleProgress[mod.id];
    if (typeof fn === 'function') {
      try {
        var res = fn(state || {}, mod, blankOverrides);
        if (res && typeof res.total === 'number' && Array.isArray(res.parts)) {
          return res;
        }
      } catch (e) {}
    }

    var stats = Array.isArray(mod.stats) ? mod.stats : [];
    var parts = stats.map(function (s) {
      return { key: s.key, label: s.label, done: 0, total: Number(s.total) || 0 };
    });
    var total = parts.reduce(function (acc, p) { return acc + p.total; }, 0);
    return { done: 0, total: total, parts: parts };
  }

  async function fetchModules() {
    if (!isOnline() || !window.ZZApi) {
      return FALLBACK_MODULES.slice();
    }
    var res = await window.ZZApi.getModules();
    if (res.ok && Array.isArray(res.data) && res.data.length > 0) {
      return res.data.slice().sort(function (a, b) {
        return (Number(a.order) || 100) - (Number(b.order) || 100);
      });
    }
    return FALLBACK_MODULES.slice();
  }

  async function fetchStatesForModules(modules, user, meState) {
    var pairs = await Promise.all(
      modules.map(async function (mod) {
        if (!user) {
          return [mod.id, loadLocalModuleState(mod.id, null)];
        }
        if (!isOnline() || !window.ZZApi) {
          return [mod.id, loadLocalModuleState(mod.id, user)];
        }
        var res = await window.ZZApi.getModuleState(mod.id);
        if (res.ok && res.data && typeof res.data.state === 'object') {
          return [mod.id, res.data.state];
        }
        if (mod.id === 'zhengzhi' && meState && typeof meState === 'object') {
          return [mod.id, meState];
        }
        return [mod.id, loadLocalModuleState(mod.id, user)];
      })
    );

    var stateMap = {};
    for (var i = 0; i < pairs.length; i++) {
      stateMap[pairs[i][0]] = pairs[i][1];
    }
    return stateMap;
  }

  function renderOverview(summaries, authUI) {
    if (!overviewEl) return;

    if (!currentUser) {
      overviewEl.innerHTML =
        '<div class="hub-overview-guest">' +
          '<div class="hub-overview-guest-title">' +
            '<span class="hub-overview-guest-dot"></span>' +
            '<span>登录后同步学习进度</span>' +
          '</div>' +
          '<p class="hub-overview-guest-desc">登录账号即可自动汇总并跨设备同步各学科做题记录与个人批注；未登录时仅保存在当前浏览器。</p>' +
          '<div class="hub-overview-actions">' +
            '<button class="btn-auth" id="hubOverviewLoginBtn" type="button">登录 / 注册</button>' +
          '</div>' +
        '</div>';
      var btn = document.getElementById('hubOverviewLoginBtn');
      if (btn) btn.addEventListener('click', function () { authUI.openModal('login'); });
      return;
    }

    var totalDone = 0;
    var totalAll = 0;
    for (var i = 0; i < summaries.length; i++) {
      totalDone += summaries[i].done;
      totalAll += summaries[i].total;
    }
    var pct = totalAll > 0 ? Math.round((totalDone / totalAll) * 100) : 0;

    overviewEl.innerHTML =
      '<div class="hub-overview-head">' +
        '<span class="hub-overview-label">全部模块总完成率（' + esc(currentUser.username) + '）</span>' +
        '<span class="hub-overview-pct">' + pct + '%</span>' +
      '</div>' +
      '<div class="hub-overview-bar" role="progressbar" aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100">' +
        '<div class="hub-overview-fill" style="width:' + pct + '%"></div>' +
      '</div>' +
      '<div class="hub-overview-meta">' +
        '<span>已完成 <b>' + totalDone + '</b> / ' + totalAll + ' 项练习</span>' +
        '<span>' + (isOnline() ? '云端自动同步中' : '本地离线账号') + '</span>' +
      '</div>';
  }

  function localLink(href) {
    return typeof href === 'string' && /^\/(?![\\/])/.test(href) && !/[\x00-\x1f]/.test(href);
  }

  function renderActions(mod, actions, fallback) {
    if (!Array.isArray(actions) || !actions.length) {
      return '<a class="hub-enter-btn" href="' + esc(moduleHref(mod)) + '">' + fallback + '</a>';
    }
    return '<div class="hub-actions">' + actions.map(function (action) {
      if (action.kind === 'button') {
        return '<button type="button" class="hub-secondary" data-hub-action="' + esc(action.key) + '">' +
          esc(action.label) + '</button>';
      }
      var href = localLink(action.href) ? action.href : moduleHref(mod);
      return '<a class="hub-enter-btn" href="' + esc(href) + '">' + esc(action.label) + '</a>';
    }).join('') + '</div>';
  }

  async function openMix(button, mod, state) {
    button.disabled = true;
    try {
      if (!window.ZZHubMix) {
        await new Promise(function (resolve, reject) {
          var script = document.createElement('script');
          script.src = '/assets/js/hub-mix.js';
          script.onload = resolve;
          script.onerror = reject;
          document.head.appendChild(script);
        });
      }
      if (button.isConnected) await window.ZZHubMix.open(mod, state, currentUser);
    } catch (error) {
      window.alert('调配组卷加载失败，请稍后重试');
    } finally {
      button.disabled = false;
    }
  }

  function renderGrid(modules, summaries, stateMap) {
    if (!gridEl) return;
    if (countEl) {
      countEl.textContent = '共 ' + modules.length + ' 个可用学科模块';
    }

    if (modules.length === 0) {
      gridEl.className = 'hub-grid';
      gridEl.innerHTML = '<div class="hub-card-empty">暂无已启用的学习模块</div>';
      return;
    }

    gridEl.className = modules.length === 1 ? 'hub-grid hub-grid-single' : 'hub-grid';

    var html = modules.map(function (mod, idx) {
      var sum = summaries[idx];
      var pct = sum.total > 0 ? Math.round((sum.done / sum.total) * 100) : 0;
      var iconChar = mod.icon || (mod.title ? mod.title.slice(0, 1) : '学');
      var badgeHtml = (currentUser || sum.done > 0)
        ? '<span class="hub-card-badge has-progress">完成 ' + pct + '%</span>'
        : '<span class="hub-card-badge">共 ' + sum.total + ' 题</span>';

      var statsHtml = sum.parts.map(function (p, pIdx) {
        var link = localLink(p.href);
        if (p.key === 'wrong' || (p.total == null && link)) {
          var wrongCount = Number(p.done) || 0;
          var twiceCount = Number(p.twice) || 0;
          if (!twiceCount && typeof p.label === 'string') {
            var m = /二次错误\s*(\d+)/.exec(p.label);
            if (m) twiceCount = Number(m[1]) || 0;
          }
          var pillsHtml = wrongCount === 0
            ? '<span class="hub-pill hub-pill-muted">暂无错题</span>'
            : '<span class="hub-pill hub-pill-warn">待攻克 ' + esc(wrongCount) + ' 题</span>' +
              (twiceCount > 0 ? '<span class="hub-pill hub-pill-danger">二次错误 ' + esc(twiceCount) + '</span>' : '');
          return (
            (link ? '<a href="' + esc(p.href) + '" class="hub-stat-row hub-stat-wrong is-link"' : '<div class="hub-stat-row hub-stat-wrong"') +
            ' data-stat-idx="' + pIdx + '">' +
              '<span class="hub-stat-label">错题本</span>' +
              '<span class="hub-wrong-pills">' + pillsHtml + '</span>' +
              '<span class="hub-stat-num"><b>' + esc(wrongCount) + '</b> 题</span>' +
            (link ? '</a>' : '</div>')
          );
        }
        var base = p.total == null ? sum.total : p.total;
        var pPct = base > 0 ? Math.min(100, Math.round((p.done / base) * 100)) : 0;
        return (
          (link ? '<a href="' + esc(p.href) + '" class="hub-stat-row is-link"' : '<div class="hub-stat-row"') +
          ' data-stat-idx="' + pIdx + '">' +
            '<span class="hub-stat-label">' + esc(p.label) + '</span>' +
            '<div class="hub-bar-track"><div class="hub-bar-fill" style="width:' + pPct + '%"></div></div>' +
            '<span class="hub-stat-num"><b>' + esc(p.done) + '</b>' +
              (p.total == null ? ' 题' : '/' + esc(p.total)) + '</span>' +
          (link ? '</a>' : '</div>')
        );
      }).join('');

      var hintText = sum.done > 0
        ? ('已掌握 ' + sum.done + ' / ' + sum.total + ' 项' + (currentUser ? '' : '（本机记录）'))
        : (currentUser ? '尚未开始，点击立即练习' : '点击进入互动学习');

      var ctaLabel = sum.done > 0 ? '继续学习 →' : '进入学习 →';

      return (
        '<article class="hub-card" data-module-id="' + esc(mod.id) + '">' +
          '<div class="hub-card-head">' +
            '<span class="hub-card-icon">' + esc(iconChar) + '</span>' +
            '<div class="hub-card-titles">' +
              '<h3 class="hub-card-title">' + esc(mod.title) + '</h3>' +
              '<p class="hub-card-subtitle">' + esc(mod.subtitle || '') + '</p>' +
            '</div>' +
            badgeHtml +
          '</div>' +
          (statsHtml ? '<div class="hub-stat-list">' + statsHtml + '</div>' : '') +
          '<div class="hub-card-foot">' +
            '<span class="hub-card-hint">' + esc(hintText) + '</span>' +
            renderActions(mod, sum.actions, ctaLabel) +
          '</div>' +
        '</article>'
      );
    }).join('');

    gridEl.innerHTML = html;
    gridEl.querySelectorAll('[data-hub-action="mix"]').forEach(function (button) {
      var mod = modules.find(m => m.id === button.closest('article').dataset.moduleId);
      button.onclick = function () { openMix(button, mod, stateMap[mod.id]); };
    });
  }

  function loadLocalBlankOverrides(moduleId) {
    if (moduleId !== 'zhengzhi') return null;
    try {
      var raw = localStorage.getItem('zz_shared_blank_overrides_v1');
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (e) {}
    return null;
  }

  async function fetchBlankOverridesForModules(modules) {
    var pairs = await Promise.all(
      modules.map(async function (mod) {
        if (!isOnline() || !window.ZZApi || typeof window.ZZApi.getModuleBlankOverrides !== 'function') {
          return [mod.id, loadLocalBlankOverrides(mod.id)];
        }
        var res = await window.ZZApi.getModuleBlankOverrides(mod.id);
        if (res.ok && res.data && res.data.overrides && typeof res.data.overrides === 'object') {
          return [mod.id, res.data.overrides];
        }
        return [mod.id, loadLocalBlankOverrides(mod.id)];
      })
    );
    var map = {};
    for (var i = 0; i < pairs.length; i++) {
      map[pairs[i][0]] = pairs[i][1];
    }
    return map;
  }

  async function refreshDashboard(authUI, initialModules) {
    var version = ++dashboardVersion;
    gridEl.replaceChildren();
    overviewEl.replaceChildren();
    countEl.textContent = '';
    var cachedModules = initialModules || await fetchModules();
    if (version !== dashboardVersion) return;
    var fetched = await Promise.all([
      fetchStatesForModules(cachedModules, currentUser, lastMeState),
      fetchBlankOverridesForModules(cachedModules),
      Promise.all(cachedModules.map(ensureProgressScript)),
    ]);
    if (version !== dashboardVersion) return;
    var stateMap = fetched[0];
    var overridesMap = fetched[1];
    var summaries = cachedModules.map(function (mod) {
      return summarizeModule(mod, stateMap[mod.id], overridesMap[mod.id]);
    });
    renderOverview(summaries, authUI);
    renderGrid(cachedModules, summaries, stateMap);
  }

  async function init() {
    var authUI = window.ZZAuth.mountAuthUI({
      authArea: authArea,
      modal: authModal,
      onAuthChange: function (user, meState) {
        currentUser = user;
        lastMeState = meState;
        refreshDashboard(authUI);
      },
    });

    var results = await Promise.all([
      fetchModules(),
      window.ZZAuth.me(),
    ]);

    if (dashboardVersion) return;
    var meRes = results[1];
    currentUser = meRes && meRes.user ? meRes.user : null;
    lastMeState = meRes && meRes.state ? meRes.state : null;
    authUI.setUser(currentUser);

    await refreshDashboard(authUI, results[0]);
  }

  init();
})();
