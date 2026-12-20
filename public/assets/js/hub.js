/**
 * Hub Homepage Controller (`/`)
 * - Fetches registered modules from GET /api/modules (falls back to built-in manifest on file:// or error)
 * - Integrates shared auth via window.ZZAuth
 * - Fetches per-module user states via GET /api/modules/:id/state and summarizes via window.ZZModuleProgress[id]
 */
(function () {
  'use strict';

  const shape = id => id === 'cuoti' ? 'is-notebook' : ['moni', 'chongci'].includes(id) ? 'is-paper' : 'is-book';

  function orderedModules(modules, saved) {
    const visible = new Map(modules.map(m => [m.id, m]));
    const ordered = [];
    for (const id of saved) {
      if (!visible.has(id)) continue;
      ordered.push(visible.get(id));
      visible.delete(id);
    }
    return ordered.concat([...visible.values()].sort((a, b) => a.order - b.order));
  }

  window.ZZHub = { shape, orderedModules };
  if (!window.document) return;

  var FALLBACK_MODULES = [
    {
      id: 'zhengzhi',
      route: '/zhengzhi',
      title: '小黑政治理论',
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
      s.onload = function () { s.remove(); resolve(); };
      s.onerror = function () { s.remove(); resolve(); };
      document.head.appendChild(s);
    });
    return loadedProgressScripts[mod.id];
  }

  function summarizeModule(mod, state, blankOverrides) {
    var fn = window.ZZModuleProgress && window.ZZModuleProgress[mod.id];
    if (typeof fn === 'function') {
      try {
        var res = fn(state || {}, mod, blankOverrides);
        if (res && (typeof res.total === 'number' || mod.id === 'cuoti') && Array.isArray(res.parts)) {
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
      if (summaries[i].total == null) continue;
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
      return '<a class="hub-enter-btn" href="' + esc(href) + '">' + esc(action.label) + (mod.id === 'cuoti' ? ' →' : '') + '</a>';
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
      if (button.isConnected) {
        // A cached profile must never re-enable a pool hidden by /api/modules.
        const allowed = gridEl.querySelector('[data-module-id="xingce"]');
        const user = currentUser && !allowed ? { ...currentUser, grants: [], isAdmin: false } : currentUser;
        await window.ZZHubMix.open(mod, state, user);
      }
    } catch (error) {
      window.alert('调配组卷加载失败，请稍后重试');
    } finally {
      button.disabled = false;
    }
  }

  const orderKey = 'zz.hub.homeOrder';
  function readOrder() {
    try {
      const saved = JSON.parse(localStorage.getItem(orderKey));
      if (Array.isArray(saved)) return saved;
    } catch {}
    return [];
  }

  function cacheOrder(order) {
    try { localStorage.setItem(orderKey, JSON.stringify(order)); } catch {}
  }

  let saving = Promise.resolve();
  function upload(homeOrder) {
    const owner = currentUser;
    if (!owner) return;
    saving = saving.then(() => {
      if (owner === currentUser) return window.ZZApi?.putPrefs?.({ homeOrder });
    }).catch(() => {});
  }

  async function preferredOrder(version) {
    const local = readOrder();
    if (currentUser) {
      try {
        const result = await window.ZZApi?.getPrefs?.();
        if (result?.ok && version === dashboardVersion) {
          const cloud = result.data?.prefs?.homeOrder;
          if (Array.isArray(cloud) && cloud.length) {
            cacheOrder(cloud);
            return cloud;
          }
          if (local.length) upload(local);
        }
      } catch {}
    }
    return local;
  }

  function notebook(mod, sum, modules) {
    const twice = sum.parts[0]?.twice || 0;
    const breakdown = modules.filter(m => sum.bySrc?.[m.id]).map(m =>
      `<span title="${esc(m.title)}">${esc(m.icon)} ${sum.bySrc[m.id]}</span>`).join('');
    return `<div class="hub-label">
      <h3 class="hub-card-title">${esc(mod.title)}</h3>
      ${sum.done ? `<div>共 <strong>${sum.done}</strong> 题 · 二次错题 <strong>${twice}</strong> 题</div>
        <div class="hub-stamps">${breakdown}</div>` : '<div class="hub-zero">暂无错题</div>'}
    </div>`;
  }

  function cover(mod, sum, paper) {
    const pct = sum.total ? Math.min(100, Math.round(sum.done * 100 / sum.total)) : 0;
    const papers = sum.parts.find(p => p.key === 'papers')?.total ?? mod.totals?.papers ?? 34;
    const mark = paper
      ? `<div class="hub-paper-head">${mod.id === 'moni' ? '公益模拟卷' : '全真冲刺卷'} · ${papers} 套 · ${sum.total} 题</div>`
      : `<span class="hub-ribbon" aria-hidden="true"></span><span class="hub-seal">${esc(mod.icon)}</span>`;
    const parts = sum.parts.map(p =>
      `<div class="hub-stat-row"><span>${esc(p.label)}</span><span><b>${esc(p.done)}</b>/${esc(p.total)}</span></div>`).join('');
    return `${mark}<h3 class="hub-card-title">${esc(mod.title)}</h3>
      <div class="hub-obi">
        <div class="hub-card-subtitle">${esc(mod.subtitle || '')}</div>
        <div class="hub-progress"><div class="hub-bar-track"><div style="width:${pct}%"></div></div>${pct}%</div>
        <div class="hub-stats">${parts}</div>
      </div>`;
  }

  function renderGrid(modules, summaries, stateMap) {
    countEl.textContent = `共 ${modules.length} 个模块`;
    gridEl.innerHTML = modules.map((mod, i) => {
      const sum = summaries[i], style = shape(mod.id);
      const face = style === 'is-notebook' ? notebook(mod, sum, modules) : cover(mod, sum, style === 'is-paper');
      const action = renderActions(mod, sum.actions, mod.id === 'chongci' ? '进入模考 →' : '进入学习 →');
      return `<article class="hub-card ${style}" data-module-id="${esc(mod.id)}">
        <button class="hub-card-grip" type="button" title="拖动排序 · Alt + ← / →" aria-label="调整${esc(mod.title)}顺序" aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight">⠿</button>
        ${face}
        <div class="hub-card-foot">${action}</div>
      </article>`;
    }).join('') || '<div class="hub-card-empty">暂无已启用的学习模块</div>';
    gridEl.querySelectorAll('[data-hub-action="mix"]').forEach(button => {
      const mod = modules.find(m => m.id === button.closest('article').dataset.moduleId);
      button.onclick = () => openMix(button, mod, stateMap[mod.id]);
    });
  }

  let drag;
  const cards = () => [...gridEl.querySelectorAll('.hub-card')];
  function commit(card) {
    const list = cards();
    const order = list.map(el => el.dataset.moduleId);
    cacheOrder(order);
    upload(order);
    document.getElementById('hubLive').textContent =
      `${card.querySelector('.hub-card-title').textContent}已移至第 ${list.indexOf(card) + 1} 位`;
  }

  function move(item, target) {
    const list = [...gridEl.children];
    const animate = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const before = animate && list.map(el => el.getBoundingClientRect());
    gridEl.insertBefore(item, list.indexOf(item) < list.indexOf(target) ? target.nextSibling : target);
    if (!animate) return;
    list.forEach((el, i) => {
      if (el === drag?.card || el === drag?.slot) return;
      el.getAnimations?.().forEach(animation => animation.cancel());
      const rect = el.getBoundingClientRect();
      const dx = before[i].left - rect.left, dy = before[i].top - rect.top;
      if (dx || dy) el.animate?.([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }],
        { duration: 155, easing: 'ease-out' });
    });
  }

  function finish(save) {
    if (!drag) return;
    const { card, slot, pointerId, frame } = drag;
    drag = null;
    if (frame) cancelAnimationFrame(frame);
    if (gridEl.hasPointerCapture?.(pointerId)) gridEl.releasePointerCapture(pointerId);
    if (!slot) return;
    if (save) gridEl.insertBefore(card, slot);
    slot.remove();
    card.classList.remove('is-dragging');
    card.removeAttribute('style');
    gridEl.classList.remove('is-sorting');
    if (save) commit(card);
  }

  function position() {
    const d = drag;
    d.frame = 0;
    d.card.style.transform = `translate(${d.x - d.startX}px,${d.y - d.startY}px) scale(1.02)`;
    const target = document.elementFromPoint(d.x, d.y)?.closest('.hub-card, .hub-slot');
    if (target && target !== d.slot && target !== d.card && target.parentNode === gridEl && target !== d.last) {
      move(d.slot, target);
    }
    d.last = target;
    const scroll = d.y < 48 ? -12 : d.y > innerHeight - 48 ? 12 : 0;
    if (scroll) {
      window.scrollBy({ top: scroll, behavior: 'instant' });
      d.frame = requestAnimationFrame(position);
    }
  }

  function bindSorting() {
    gridEl.addEventListener('keydown', e => {
      if (drag || !e.target.closest('.hub-card-grip') || !e.altKey || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      const card = e.target.closest('.hub-card');
      const other = e.key === 'ArrowLeft' ? card.previousElementSibling : card.nextElementSibling;
      if (!other) return;
      move(card, other);
      e.target.focus();
      commit(card);
    });
    gridEl.addEventListener('pointerdown', e => {
      if (drag || e.button !== 0 || e.isPrimary === false) return;
      const card = e.target.closest('.hub-card');
      if (!card) return;
      const grip = e.target.closest('.hub-card-grip');
      if (!grip && (e.pointerType !== 'mouse' || e.target.closest('a, button, input, select, textarea, [role="button"]'))) return;
      drag = { card, startX: e.clientX, startY: e.clientY, pointerId: e.pointerId };
      gridEl.setPointerCapture?.(e.pointerId);
    });
    gridEl.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const d = drag;
      d.x = e.clientX;
      d.y = e.clientY;
      if (!d.slot) {
        if (Math.hypot(d.x - d.startX, d.y - d.startY) <= 6) return;
        const rect = d.card.getBoundingClientRect();
        d.slot = document.createElement('div');
        d.slot.className = 'hub-slot';
        d.slot.style.height = rect.height + 'px';
        gridEl.insertBefore(d.slot, d.card);
        gridEl.classList.add('is-sorting');
        d.card.classList.add('is-dragging');
        for (const prop of ['left', 'top', 'height', 'width']) d.card.style[prop] = rect[prop] + 'px';
      }
      if (d.frame) cancelAnimationFrame(d.frame);
      position();
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      gridEl.addEventListener(name, e => { if (drag?.pointerId === e.pointerId) finish(name === 'pointerup'); });
    }
    document.addEventListener('keydown', e => { if (e.key === 'Escape') finish(false); });
    window.addEventListener('blur', () => finish(false));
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
    finish(false);
    document.getElementById('hubLive').textContent = '';
    gridEl.replaceChildren();
    overviewEl.replaceChildren();
    countEl.textContent = '';
    var cachedModules = initialModules || await fetchModules();
    if (version !== dashboardVersion) return;
    var fetched = await Promise.all([
      fetchStatesForModules(cachedModules, currentUser, lastMeState),
      fetchBlankOverridesForModules(cachedModules),
      Promise.all(cachedModules.map(ensureProgressScript)),
      preferredOrder(version),
    ]);
    if (version !== dashboardVersion) return;
    var stateMap = fetched[0];
    var overridesMap = fetched[1];
    const visibleIds = cachedModules.map(mod => mod.id);
    cachedModules = orderedModules(cachedModules, fetched[3]);
    var summaries = cachedModules.map(function (mod) {
      if (mod.id === 'cuoti') return summarizeModule(mod, window.ZZWrongAgg.count(stateMap, visibleIds));
      return summarizeModule(mod, stateMap[mod.id], overridesMap[mod.id]);
    });
    renderOverview(summaries, authUI);
    renderGrid(cachedModules, summaries, stateMap);
  }

  let authUI;
  async function init() {
    const version = dashboardVersion;
    authUI ||= window.ZZAuth.mountAuthUI({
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

    if (version !== dashboardVersion) return;
    var meRes = results[1];
    const nextUser = meRes?.user || null;
    const dialog = document.querySelector('.hub-mix');
    if (dialog) {
      // Keep unsaved quotas only while the same account and pools remain available.
      const hadPool = !!gridEl.querySelector('[data-module-id="xingce"]');
      if (currentUser?.id !== nextUser?.id || hadPool !== results[0].some(m => m.id === 'xingce')) {
        dialog.close();
      }
    }
    currentUser = nextUser;
    lastMeState = meRes && meRes.state ? meRes.state : null;
    authUI.setUser(currentUser);

    await refreshDashboard(authUI, results[0]);
  }

  bindSorting();
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) init();
  });
  init();
})();
