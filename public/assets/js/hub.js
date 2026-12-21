/**
 * Hub Homepage Controller (`/`)
 * - Fetches registered modules from GET /api/modules (falls back to built-in manifest on file://)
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
      s.onerror = function () { delete loadedProgressScripts[mod.id]; s.remove(); resolve(); };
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

    return null;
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
    return [];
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
        if (mod.id === 'gongji' && res.data?.ownerId !== user.id) return [mod.id, undefined];
        if (res.ok && res.data?.state && typeof res.data.state === 'object') {
          return [mod.id, res.data.state];
        }
        return [mod.id, undefined];
      })
    );

    var stateMap = {};
    for (var i = 0; i < pairs.length; i++) {
      stateMap[pairs[i][0]] = pairs[i][1];
    }
    return stateMap;
  }

  function renderOverview(summaries, authUI) {
    const valid = summaries.filter(s => s?.total > 0);
    const done = valid.reduce((n, s) => n + s.done, 0);
    const total = valid.reduce((n, s) => n + s.total, 0);
    overviewEl.innerHTML = `<div class="hub-overview-head">
      <span>总完成率　<b>${esc(percentage(done, total))}</b>　${total ? done + ' / ' + total + ' 项' : '暂无可计进度'}</span>
      ${currentUser ? '' : '<button id="hubOverviewLoginBtn" type="button">登录同步</button>'}
      </div><div class="hub-meter"><i style="width:${total ? done * 100 / total : 0}%"></i></div>`;
    document.getElementById('hubOverviewLoginBtn')?.addEventListener('click', () => authUI.openModal('login'));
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
        await window.ZZHubMix.open(mod, state, currentUser);
      }
    } catch (error) {
      window.alert('调配组卷加载失败，请稍后重试');
    } finally {
      button.disabled = false;
    }
  }

  const guestOrder = 'zz.hub.homeOrder';
  const orderKey = () => currentUser ? guestOrder + '.' + currentUser.id : guestOrder;
  function readOrder() {
    try {
      const saved = JSON.parse(localStorage.getItem(orderKey()) || localStorage.getItem(guestOrder));
      if (Array.isArray(saved)) return saved;
    } catch {}
    return [];
  }

  function cacheOrder(order) {
    try { localStorage.setItem(orderKey(), JSON.stringify(order)); return true; } catch { return false; }
  }

  const live = document.getElementById('hubLive');
  let liveTimer;
  function retryOrder(label, action) {
    clearTimeout(liveTimer);
    const retry = document.createElement('button');
    retry.textContent = label;
    retry.className = 'hub-retry';
    retry.onclick = () => { retry.remove(); action(); };
    live.replaceChildren(retry);
  }

  let saving = Promise.resolve();
  function upload(homeOrder) {
    const owner = currentUser;
    if (!owner) return;
    saving = saving.then(async () => {
      if (owner !== currentUser) return;
      const result = await window.ZZApi.putPrefs({ homeOrder });
      if (result?.ok === false) throw Error();
    }).catch(() => {
      if (owner !== currentUser) return;
      retryOrder('排序未同步，点击重试', () => upload(readOrder()));
    });
  }

  async function preferredOrder(version) {
    const local = readOrder();
    if (currentUser) {
      try {
        const result = await window.ZZApi?.getPrefs?.();
        if (!result?.ok) throw Error();
        if (version === dashboardVersion) {
          const cloud = result.data?.prefs?.homeOrder;
          if (Array.isArray(cloud) && cloud.length) {
            cacheOrder(cloud);
            return cloud;
          }
          if (local.length) upload(local);
        }
      } catch {
        if (version === dashboardVersion) retryOrder('未读取到云端排序，点击重试', init);
      }
    }
    return local;
  }

  const covers = {
    zhengzhi: ['#28463f', '卷一　理论'],
    gongji: ['#854634', '卷二　串讲'],
    zhishiku: ['#594153', '六卷　典藏'],
    moni: ['#95462f', '模拟卷'],
    chongci: ['#95462f', '冲刺卷'],
    xingce: ['#354a5b', '行测　文理'],
    cuoti: ['#884033', '复习']
  };

  function engraving(id) {
    let lines = '';
    if (id === 'zhishiku') {
      // Two mirrored signatures fan out from the binding.
      for (let k = 0; k < 13; k++) {
        const x = 10 + 6 * k, y = 66 - 4.5 * k;
        lines += `<path d="M100 105 Q${x + 21} ${y - 8} ${x} ${y} L${x} ${y + 30} Q${x + 22} ${y + 23} 100 105"/>`;
      }
      return `<svg class="cover-art" viewBox="0 0 200 130" fill="none" stroke="currentColor" stroke-width=".65" aria-hidden="true">
        <g stroke-linejoin="round">${lines}<g transform="translate(200 0) scale(-1 1)">${lines}</g></g>
        <path d="M6 71v30q42-5 90 9h8q48-14 90-9V71M100 97V29" stroke-width="1.25"/>
        <path d="M100 9l3 7-3 7-3-7z" fill="currentColor"/></svg>`;
    }
    const sun = id === 'zhengzhi';
    for (let k = 0; k < 24; k++) {
      const r = k * 2.75;
      if (sun) lines += `<path d="M-4 ${76+r}Q26 ${64+r} 45 ${49+r}T100 ${57+r}T159 ${45+r}T222 ${40+r}"/>`;
      else if (id === 'gongji') lines += `<ellipse cx="103" cy="65" rx="87" ry="28" transform="rotate(${k*4-46} 103 65)"/>`;
      else lines += `<path d="M0 ${74+r}C50 ${6+r} 130 ${10+r} 200 ${88+r}M0 ${50+r}Q130 ${120+r} 196 ${8+r}"/>`;
    }
    return `<svg class="cover-art" viewBox="0 0 200 130" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width=".46" aria-hidden="true">
      <circle cx="${sun ? 82 : 103}" cy="${sun ? 25 : 65}" r="${sun ? 12 : 6}" fill="currentColor"/>${lines}</svg>`;
  }

  function stamp(n) {
    return `<svg class="medal" viewBox="0 0 90 90" aria-hidden="true" fill="#fffdf6" stroke="currentColor">
      <circle cx="45" cy="45" r="40" stroke-width="1.4"/><circle cx="45" cy="45" r="35" stroke-width=".6"/>
      <path d="M19 51h52M26 56h38"/><g fill="currentColor" stroke="none" text-anchor="middle" font-family="Georgia">
      <text x="45" y="44" font-size="28">${esc(String(n).padStart(2, '0'))}</text>
      <text x="45" y="68" font-size="8" letter-spacing="1.3">PAPERS</text></g></svg>`;
  }

  function percentage(done, total) {
    if (!total) return '—';
    if (done >= total) return '100%';
    if (done && done * 100 < total) return '<1%';
    return Math.min(99, Math.round(done * 100 / total)) + '%';
  }

  function cover(mod, sum, style) {
    const title = '<span class="hub-card-title bookname">' + esc(mod.title) + '</span>';
    if (style === 'is-notebook') {
      return `<span class="hub-label"><b class="hub-card-title">${esc(mod.title)}</b>
        <small>收录 <strong>${sum?.done ?? '—'}</strong> 道</small></span><i class="band"></i>`;
    }
    const foil = '<span class="foil">' + esc(covers[mod.id]?.[1] || mod.icon) + '</span>';
    if (style === 'is-book') return foil + title + engraving(mod.id) + '<i class="rib"></i>';
    const count = sum?.parts.find(p => p.key === 'papers')?.total ?? mod.totals?.papers ?? 34;
    return foil + title + `<span class="count">${sum?.total ?? '—'} 题　·　模拟试卷</span>${stamp(count)}<i class="pin"></i>`;
  }

  function progress(mod, sum) {
    if (mod.id === 'zhishiku') return `<div class="hub-reading">${esc(mod.subtitle)}</div>`;
    if (!sum) return '<div class="hub-reading">— <button class="hub-retry">进度未加载，重试</button></div>';
    if (mod.id === 'cuoti') return `<div class="hub-reading"><span>收录 <b>${sum.done}</b> 题</span>
        <span>二次错题 <b>${sum.parts[0]?.twice || 0}</b> 题</span></div>`;
    const { done, total } = sum;
    if (!(total > 0) || !Number.isFinite(total) || !Number.isFinite(done)) return '<div class="hub-reading">暂无可计进度</div>';
    const pct = percentage(done, total);
    const unit = ['zhengzhi','gongji'].includes(mod.id) ? '项' : '题';
    return `<div class="hub-reading"><b>${esc(pct)}</b><span>${done} / ${total} ${unit}</span></div>
      <div class="hub-meter" role="progressbar" aria-label="${esc(mod.title)}完成率" aria-valuetext="${esc(pct)}"
        aria-valuemin="0" aria-valuenow="${done}" aria-valuemax="${total}"><i style="width:${Math.min(100, Math.max(0, 100 * done / total))}%"></i></div>`;
  }

  function details(mod, sum) {
    if (mod.id === 'zhishiku') return '';
    if (mod.id === 'moni' || mod.id === 'cuoti') return renderActions(mod, (sum || summarizeModule(mod, {}))?.actions, '打开');
    if (!sum) return '';
    if (mod.id === 'chongci') {
      const papers = sum.parts.find(p => p.key === 'papers');
      return papers ? '已完成 ' + papers.done + ' / ' + papers.total + ' 套' : '';
    }
    if (mod.id === 'xingce') return '已刷 ' + sum.done + ' 道专项题';
    return sum.parts.filter(part => mod.id !== 'gongji' || part.total > 0)
      .map(part => esc(part.label) + ' ' + part.done).join('　');
  }

  function renderGrid(modules, summaries, stateMap) {
    countEl.textContent = '共 ' + modules.length + ' 册';
    gridEl.innerHTML = modules.map((mod, i) => {
      const sum = summaries[i], style = shape(mod.id);
      return `<article class="hub-card ${style}" data-module-id="${esc(mod.id)}">
        <a class="face ${style.slice(3)}" href="${esc(moduleHref(mod))}" draggable="false" aria-label="打开${esc(mod.title)}"
          style="--cloth:${covers[mod.id]?.[0]}">${cover(mod, sum, style)}</a>
        <div class="hub-card-foot"><div class="hub-stat" style="--fill:${covers[mod.id]?.[0]}">${progress(mod, sum)}</div>
          <button class="hub-card-grip" type="button" title="拖动排序 · Alt + ← / →" aria-label="调整${esc(mod.title)}顺序" aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight">⠿</button>
        </div>
        <div class="hub-detail">${details(mod, sum)}</div>
      </article>`;
    }).join('') || '<button class="hub-retry">未能加载学习模块，点击重试</button>';
    gridEl.querySelectorAll('.hub-retry').forEach(button => { button.onclick = init; });
    gridEl.querySelectorAll('[data-hub-action="mix"]').forEach(button => {
      const mod = modules.find(m => m.id === button.closest('article').dataset.moduleId);
      button.onclick = () => openMix(button, mod, stateMap[mod.id] || {});
    });
  }

  let drag, suppressClick = false;
  const cards = () => [...gridEl.querySelectorAll('.hub-card')];
  function commit(card) {
    const list = cards();
    const order = list.map(el => el.dataset.moduleId);
    // Replace only visible slots so a temporarily unavailable book keeps its rank.
    const saved = [...new Set(readOrder())].filter(id => Object.hasOwn(covers, id));
    let index = 0;
    const full = saved.map(id => order.includes(id) ? order[index++] : id).concat(order.slice(index));
    if (!cacheOrder(full) && !currentUser) {
      retryOrder('排序未保存，点击重试', () => { if (card.isConnected) commit(card); });
      return;
    }
    upload(full);
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => { live.textContent = ''; }, 2400);
    live.textContent =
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
    suppressClick = true;
    setTimeout(() => suppressClick = false, 0);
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
    gridEl.addEventListener('click', e => {
      if (suppressClick) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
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
      if (!grip && (e.pointerType !== 'mouse' || e.target.closest('a:not(.face), button, input, select, textarea, [role="button"]'))) return;
      drag = { card, startX: e.clientX, startY: e.clientY, pointerId: e.pointerId };
      if (grip || !e.target.closest('.face')) gridEl.setPointerCapture?.(e.pointerId);
    });
    gridEl.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const d = drag;
      d.x = e.clientX;
      d.y = e.clientY;
      if (!d.slot) {
        if (Math.hypot(d.x - d.startX, d.y - d.startY) <= 6) return;
        gridEl.setPointerCapture?.(e.pointerId);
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

  async function fetchBlankOverridesForModules(modules, user) {
    var pairs = await Promise.all(
      modules.map(async function (mod) {
        if (mod.id === 'gongji') {
          if (!user) {
            try {
              const guest = JSON.parse(localStorage.getItem('gongji_study_guest_blanks_v2'));
              if (guest?.ownerId === 'guest' && guest.contentVersion === 2) return [mod.id, guest];
            } catch {}
            return [mod.id, null];
          }
          if (!isOnline()) return [mod.id, null];
          try {
            const response = await fetch('/api/modules/gongji/user-blanks?progress=1', {
              credentials: 'same-origin', cache: 'no-store',
            });
            const info = response.ok && await response.json();
            if (info && info.ownerId === user.id && info.contentVersion === 2) return [mod.id, info];
          } catch {}
          return [mod.id, undefined];
        }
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
    live.textContent = '';
    gridEl.replaceChildren();
    overviewEl.replaceChildren();
    countEl.textContent = '';
    var cachedModules = initialModules || await fetchModules();
    if (version !== dashboardVersion) return;
    const tracked = cachedModules.filter(mod => mod.id !== 'zhishiku');
    var fetched = await Promise.all([
      fetchStatesForModules(tracked, currentUser, lastMeState),
      fetchBlankOverridesForModules(tracked, currentUser),
      Promise.all(tracked.map(ensureProgressScript)),
      preferredOrder(version),
    ]);
    if (version !== dashboardVersion) return;
    var stateMap = fetched[0];
    var overridesMap = fetched[1];
    const visibleIds = tracked.map(mod => mod.id);
    cachedModules = orderedModules(cachedModules, fetched[3]);
    var summaries = cachedModules.map(function (mod) {
      if (mod.id === 'zhishiku') return {done: 0, total: 0, parts: []};
      if (mod.id === 'gongji' && overridesMap.gongji === undefined) return null;
      if (stateMap[mod.id] === undefined || (mod.id === 'cuoti' && Object.values(stateMap).includes(undefined))) return null;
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
  function invalidate() {
    dashboardVersion++;
    live.textContent = '';
    finish(false);
    gridEl.replaceChildren();
    overviewEl.replaceChildren();
    countEl.textContent = '';
    document.querySelector('.hub-mix')?.close();
  }
  window.addEventListener('pagehide', invalidate);
  window.addEventListener('pageshow', e => { if (e.persisted) init(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      if (!document.querySelector('.hub-mix[open]')) invalidate();
      init();
    }
  });
  init();
})();
