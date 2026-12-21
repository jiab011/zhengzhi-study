// Consume transient parameters before the shell computes its drawing keys.
(() => {
  'use strict';
  const key = 'zz.ks.return.v1';
  const routes = new Set(['gongji','zhengzhi','zhishiku','cuoti','moni','chongci']);
  const id = s => typeof s === 'string' && /^[a-zA-Z0-9][\w-]{0,95}$/.test(s) && !(s in Object.prototype);
  const ticket = s => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s);
  const random = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),v => v.toString(16).padStart(2,'0')).join('');
  const url = new URL(location.href), p = url.searchParams;
  const params = ['ks','ku','kb','kr','kc','kp','kt','kback'];
  const page = url.pathname.replace(/^\/(modules\/)?/,'').split('/')[0];
  const initial = history.state || {};
  const single = name => p.getAll(name).length <= 1;
  function parse() {
    const source = page === 'zhishiku' ? p.get('book') : page;
    if (!['gongji','zhengzhi','zhishiku'].includes(page) || !id(source) ||
        p.get('ks') !== '1' || ![...params,'section','book'].every(single) || p.has('kback')) return;
    if (['ku','kb','kr','kp'].some(n => p.has(n) && !id(p.get(n))) || !p.has('ku')) return;
    if (p.has('kp') && p.has('kb') || p.has('kr') && !p.has('kb') ||
        p.has('kc') && (!p.has('kr') || !/^\d{1,2}$/.test(p.get('kc')))) return;
    const t = {source, unit:p.get('ku')};
    if (page === 'gongji' || source === 'zhishiku' && p.has('section')) {
      if (!id(p.get('section'))) return;
      t.section = p.get('section');
    }
    if (p.has('kb')) t.block = p.get('kb');
    if (p.has('kr')) t.row = p.get('kr');
    if (p.has('kp')) t.pk = p.get('kp');
    if (p.has('kc')) t.slot = t.row + ':c' + p.get('kc');
    return t;
  }
  const incoming = parse();
  const kt = single('kt') && ticket(p.get('kt')) ? p.get('kt') : null;
  const back = single('kback') && ticket(p.get('kback')) ? p.get('kback') : null;
  if (params.some(k => p.has(k))) {
    params.forEach(k => p.delete(k));
    history.replaceState(initial,'',url);
  }
  function sameTarget(t, coord) {
    return t && coord && ['source','unit','block','row','pk'].every(k => t[k] === coord[k]) &&
      (!coord.section || coord.section === t.section) && (!coord.slot || coord.slot === t.slot);
  }
  function href(t, token) {
    const book = ZZKnowledgeIndex.source(t.source);
    if (!book) throw Error('来源暂不可用');
    const dest = new URL(book.route,location.origin), q = dest.searchParams;
    if (book.format === 'book-v1') q.set('book',book.id);
    if (t.source === 'gongji') q.set('section',t.section);
    q.set('ks','1');
    q.set('ku',t.unit);
    if (t.block) q.set('kb',t.block);
    if (t.row) q.set('kr',t.row);
    if (t.pk) q.set('kp',t.pk);
    if (t.row && /:c\d+$/.test(t.slot)) q.set('kc',t.slot.split(':c').at(-1));
    if (token) q.set('kt',token);
    return dest;
  }

  // The child gains no rights. Only an existing same-origin parent dialog
  // can opt its own iframe into the more restrictive read-only boot path.
  let reader = false, activeLayer;
  try {
    reader = (incoming && kt && self !== top && parent === top &&
      parent.ZZReturnAnchor?.accept(window,kt,incoming));
  } catch {}
  if (reader) {
    document.documentElement.classList.add('ks-reader');
    const block = e => { e.stopImmediatePropagation(); e.preventDefault(); };
    for (const event of ['mouseup','pointerup','pointerdown','mousedown','touchend']) {
      window.addEventListener(event,e => e.stopImmediatePropagation(),true);
    }
    for (const event of ['click','submit','beforeinput','change','dblclick','contextmenu']) {
      window.addEventListener(event,block,true);
    }
    window.addEventListener('keydown',e => {
      if (e.key === 'Escape') parent.postMessage({ks:'exit',token:kt},location.origin);
      if (!['ArrowUp','ArrowDown','PageUp','PageDown','Home','End'].includes(e.key)) block(e);
    },true);
  }
  function accept(win, token, target) {
    if (window !== top) return false;
    const a = activeLayer;
    return a && a.iframe.contentWindow === win && a.token === token && sameTarget(a.to,target) && {to:a.to,match:a.match};
  }
  function validFrame(f,owner) {
    if (owner == null || f?.v !== 1 || !ticket(f.token) || f.owner !== owner ||
        f.expiresAt <= Date.now() || !Number.isFinite(f.expiresAt) || f.expiresAt > Date.now()+7200000 ||
        !routes.has(f.from?.module) || !['outbound','arrived','returning'].includes(f.phase)) return false;
    const t = f.to;
    if (!id(t?.unit) || !id(t.source) || /^(xingce|moni|cuoti|chongci)$/i.test(t.source)) return false;
    if ([t.section,t.block,t.row,t.pk].some(v => v != null && !id(v)) || t.row && !t.block || t.pk && t.block) return false;
    if (t.slot && !/^[\w:-]{1,160}$/.test(t.slot)) return false;
    return !/xingce|xc-[lw]-/i.test(JSON.stringify(f));
  }
  function readStack(owner) {
    try {
      const raw = JSON.parse(sessionStorage.getItem(key) || '[]');
      const valid = raw.filter(f => validFrame(f,owner));
      if (valid.length !== raw.length) save(valid);
      return valid.slice(-8);
    } catch { save([]); return []; }
  }
  function save(stack) {
    try {
      if (stack.length) sessionStorage.setItem(key,JSON.stringify(stack.slice(-8)));
      else sessionStorage.removeItem(key);
      return true;
    } catch { return false; }
  }

  // 本页原文定位只留一个临时落点。它不占用跨模块的 history / sessionStorage 栈。
  let local;
  function clearLocal() {
    local?.chip.remove();
    local = null;
  }
  function showLocal(label, restore) {
    if (reader) return;
    const {el,button,notice} = ZZKnowledge;
    const chip = local?.chip || el(document.body,'div','','ks-local-return');
    chip.dataset.ksUi = '';
    chip.replaceChildren();
    const frame = local = {chip};
    const close = () => { if (local === frame) clearLocal(); };
    const back = button(chip,'← 返回' + label,async () => {
      if (local !== frame || back.disabled) return;
      back.disabled = true;
      try {
        if (await restore() !== false) close();
      } catch {
        if (local === frame) notice('原位置暂不可用，请重试');
      } finally { back.disabled = false; }
    },'ks-local-back');
    const x = button(chip,'×',close,'ks-local-dismiss');
    x.setAttribute('aria-label','关闭本页返回提示');
    chip.onkeydown = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    };
    back.focus({preventScroll:true});
    return close;
  }

  function mount(host, ui) {
    const {el,button,notice} = ZZKnowledge;
    const stack = reader ? [] : readStack(host.owner);
    const signal = ui.signal;
    const listen = (obj,type,fn,extra) => obj.addEventListener(type,fn,{ ...extra,signal });
    const cardSelector = host.card || 'article[data-qz-qid]';
    const idOf = n => host.cardId?.(n) || n?.dataset.gjMcqCard || n?.dataset.mcqCard || n?.dataset.reviewKey || n?.dataset.qzQid || n?.dataset.paper;
    const cards = () => [...document.querySelectorAll(cardSelector)];
    let last, locked, chip, returning, live, active, busy, restoration, interacted;
    let epoch = 0;
    const stamp = data => history.replaceState({...history.state,...data},'');
    const removeChip = () => { chip?.remove(); chip = null; };
    const topFrame = () => stack.at(-1);
    const remember = () => {
      if (restoration == null) restoration = history.scrollRestoration;
      history.scrollRestoration = 'manual';
    };
    function release() {
      if (restoration) history.scrollRestoration = restoration;
      restoration = null;
    }
    function anchor() {
      const y = host.sticky(), candidates = [];
      for (const n of cards()) {
        const r = n.getBoundingClientRect();
        const visible = Math.min(innerHeight,r.bottom) - Math.max(y,r.top);
        if (visible <= 0 || !r.width) continue;
        if (idOf(n) === last) return n;
        // A clipped tail above a centered question isn't the reading position.
        const crosses = r.top <= y+28 && r.bottom > y+28 && visible >= Math.min(135,r.height*.55);
        candidates.push({n,score:crosses ? Infinity : visible});
      }
      return candidates.sort((a,b) => b.score-a.score)[0]?.n;
    }
    for (const type of ['pointerdown','click','focusin']) listen(document,type,e => {
      const card = e.target.closest(cardSelector);
      if (card) { last = idOf(card); locked = null; if (active && type !== 'focusin') interacted = true; }
    },{capture:true});
    listen(host.input,'focus',() => { locked = anchor(); });
    function capture() {
      const card = locked?.isConnected ? locked : anchor();
      const anchorId = idOf(card);
      return {module:host.moduleId, state:host.capture?.(anchorId),
        anchor:anchorId, label:host.label?.(anchorId,card) || (anchorId ? '原题' : '原位置'),
        x:scrollX,y:scrollY,offset:card ? card.getBoundingClientRect().top - host.sticky() : null};
    }
    async function geometry(origin, keep) {
      remember();
      const node = keep ? (live?.card || locked) : await host.restore?.(origin.state,origin.anchor);
      const card = node || (origin.anchor && cards().find(c => idOf(c) === origin.anchor));
      if (origin.anchor && !card) notice('原题已移出或内容已更新，已返回原列表');
      await document.fonts?.ready;
      if (signal.aborted) return;
      const stop = new AbortController();
      for (const type of ['pointerdown','wheel','touchstart','keydown']) {
        window.addEventListener(type,() => stop.abort(),{capture:true,passive:true,signal:stop.signal});
      }
      const correct = () => {
        if (stop.signal.aborted || signal.aborted) return;
        const y = card && Number.isFinite(origin.offset)
          ? scrollY + card.getBoundingClientRect().top - host.sticky() - origin.offset : origin.y;
        if (Number.isFinite(y)) scrollTo({left:origin.x || 0,top:y,behavior:'instant'});
      };
      correct();
      if (card) {
        if (!card.hasAttribute('tabindex')) card.tabIndex = -1;
        card.focus({preventScroll:true});
        card.classList.add('ks-arrived');
        setTimeout(() => card.classList.remove('ks-arrived'),1200);
      }
      const start = performance.now();
      function adjust() {
        if (!stop.signal.aborted && !signal.aborted && performance.now() - start < 500) {
          correct();
          requestAnimationFrame(adjust);
        } else { stop.abort(); release(); }
      }
      requestAnimationFrame(adjust);
    }
    function pop(f) {
      if (topFrame()?.token === f.token) stack.pop();
      save(stack);
      active = null;
      removeChip();
    }
    function closeLayer() {
      if (!activeLayer) return;
      const a = activeLayer;
      activeLayer = null;
      save(stack);
      clearInterval(a.timer);
      clearTimeout(a.fallback);
      a.dialog.close();
      a.dialog.remove();
      document.documentElement.classList.remove('ks-lock');
      removeChip();
    }
    async function restore(f) {
      if (!f || busy || signal.aborted || f.from.module !== host.moduleId) return;
      epoch++;
      busy = true;
      try {
        if (!await ui.verify()) return;
        ui.reset();
        window.ZZKnowledgePreview?.clearSpotlight();
        const keep = f === live;
        closeLayer();
        await geometry(f.from,keep);
        if (!keep) pop(f);
        else live = null;
        locked = last = null;
        stamp({ksFrom:null,ksTo:f.parent || null});
        if (f.parent && topFrame()?.token === f.parent) showChip(topFrame());
      } catch { notice('原位置暂不可用'); release(); }
      finally { busy = returning = false; }
    }
    async function goBack(f) {
      if (returning || busy || !await ui.verify() || signal.aborted || returning) return;
      if (f !== live && !validFrame(f,host.owner)) {
        pop(f);
        notice('返回记录已失效');
        return;
      }
      returning = true;
      if (f !== live) {
        f.phase = 'returning';
        save(stack);
      }
      if (history.state?.ksTo === f.token && history.length > 1 && history.length === f.depth) {
        history.back();
      } else if (f === live || f.from.module === host.moduleId) await restore(f);
      else if (routes.has(f.from.module)) {
        const dest = new URL('/' + f.from.module,location.origin);
        dest.searchParams.set('kback',f.token);
        location.replace(dest);
      }
    }
    function showChip(f, root = document.body) {
      removeChip();
      active = f;
      last = locked = null;
      interacted = false;
      chip = el(root,'div','','ks-return');
      chip.dataset.ksUi = '';
      const label = /^(?:单选 T\d+|多选 T\d+|原题|原位置|原单元|筛选列表|试卷列表|错题 \d+|第 \d+ 题)$/.test(f.from.label) ? f.from.label : '原位置';
      const question = f.to.source === 'zhishiku' && f.from.anchor && /^(?:单选 T|多选 T|原题|错题 |第 )/.test(label);
      const back = button(chip,'← 返回 ' + (question ? '原题' : label),() => goBack(f),'ks-back');
      if (question) {
        back.title = '返回 ' + label;
        back.setAttribute('aria-label',back.title);
      }
      const x = button(chip,'×',() => {
        if (f === live) { removeChip(); return; }
        pop(f);
        stamp({ksTo:null});
        release();
      },'ks-dismiss');
      x.setAttribute('aria-label','收起返回提示');
    }
    function openReader(f, hit) {
      live = f;
      f.card = locked || anchor();
      const dialog = el(document.body,'dialog','','ks-layer');
      dialog.dataset.ksUi = '';
      dialog.setAttribute('aria-label','阅读原文');
      const bar = el(dialog,'div','','ks-line');
      button(bar,'← 退出阅读',() => goBack(f),'ks-exit');
      el(bar,'b',hit.source.title);
      const clock = el(bar,'span','','ks-clock');
      const iframe = el(dialog,'iframe');
      iframe.title = hit.source.title + '只读原文';
      iframe.referrerPolicy = 'no-referrer';
      const a = activeLayer = {dialog,iframe,token:f.token,to:f.to,match:f.match};
      // The session handle intentionally contains no owner, source or question.
      save([...stack,{v:1,liveHandle:f.token,phase:'arrived',expiresAt:f.expiresAt}]);
      function update() {
        const c = host.clock?.();
        if (!c || c.submitted) return;
        const s = Math.max(0,Math.ceil((c.countUp ? c.elapsedMs : c.limitMs - c.elapsedMs)/1000));
        clock.textContent = (c.paused ? '已暂停 ' : c.countUp ? '已用 ' : '剩余 ') +
          Math.floor(s/60) + ':' + String(s%60).padStart(2,'0');
      }
      update();
      a.timer = setInterval(update,500);
      dialog.oncancel = e => { e.preventDefault(); goBack(f); };
      document.documentElement.classList.add('ks-lock');
      dialog.showModal();
      showChip(f,dialog);
      function fallback() {
        if (activeLayer !== a || a.ready) return;
        a.ready = true;
        iframe.remove();
        const paper = el(dialog,'div','','ks-paper');
        el(paper,'small','原文页暂不可用，已保留完整知识块');
        ZZKnowledgePreview.render(paper,hit,false);
      }
      a.fallback = setTimeout(fallback,7000);
      iframe.onerror = fallback;
      try { iframe.contentWindow.location.replace(href(f.to,f.token)); } catch { fallback(); }
    }
    listen(window,'message',e => {
      const a = activeLayer;
      if (!a || e.origin !== location.origin || e.source !== a.iframe.contentWindow || e.data?.token !== a.token) return;
      if (e.data.ks === 'ready') { a.ready = true; clearTimeout(a.fallback); }
      if (e.data.ks === 'exit') goBack(live);
    });

    async function locate(target, match) {
      const token = ++epoch;
      try {
        const [idx, preview] = await Promise.all([ui.index(),ui.preview()]);
        const hit = await idx.resolve(target,match);
        if (signal.aborted || token !== epoch) return;
        if (!hit) { notice('内容已更新，未找到对应单元'); return; }
        const root = await host.locate(hit.target,hit.field,idx,preview);
        if (token !== epoch) return;
        if (!root || hit.stale) notice('内容已更新，已定位到所在单元或知识块');
        if (!signal.aborted) await preview.spotlight(root,hit,host);
        if (reader) parent.postMessage({ks:'ready',token:kt},location.origin);
      } catch { if (!signal.aborted) notice('原文暂不可用，请稍后重试'); }
    }
    async function jump(hit) {
      if (busy || reader || live) return;
      busy = true;
      try {
        const from = capture(), operation = epoch;
        if (!await ui.verify() || signal.aborted || operation !== epoch) return;
        ui.reset();
        document.querySelector('.bar-more[aria-expanded="true"]')?.setAttribute('aria-expanded','false');
        ZZKnowledgePreview.close(false);
        ZZKnowledgePreview.clearSpotlight();
        const reuse = active && !interacted && !host.live?.();
        const f = reuse ? active : { v:1,token:random(),owner:host.owner,from,parent:active?.token,
          expiresAt:Date.now()+7200000,depth:history.length+1 };
        Object.assign(f,{to:hit.target,match:hit.match,phase:'outbound'});
        const local = f.to.source === host.moduleId;
        const persist = host.owner != null && !host.live?.() && routes.has(host.moduleId) &&
          save(reuse ? stack : [...stack,f]);
        remember();
        if (!reuse) stamp({ksFrom:f.token});
        if (persist && !reuse) stack.push(f);
        if (persist && !local) {
          if (reuse) location.replace(href(f.to,f.token));
          else location.assign(href(f.to,f.token));
          return;
        }
        if (!reuse) history.pushState({...history.state,ksFrom:null,ksTo:f.token},'');
        f.depth = history.length;
        if (!persist) { openReader(f,hit); return; }
        f.phase = 'arrived';
        save(stack);
        showChip(f);
        busy = false;
        await locate(f.to,f.match);
      } finally { busy = false; }
    }
    async function resume(first) {
      if (reader) {
        await locate(reader.to,reader.match);
        return true;
      }
      const state = history.state || {};
      const f = live || topFrame();
      if (f && f.from.module === host.moduleId && (state.ksFrom === f.token ||
          (first && back === f.token && f.phase === 'returning'))) {
        await restore(f);
        return true;
      }
      if (!first || !host.locate) return false;
      const ticketed = f && f.to.source === host.moduleId &&
        (kt === f.token && sameTarget(f.to,incoming) || state.ksTo === f.token && !incoming);
      if (!ticketed && (!incoming || incoming.source !== host.moduleId)) return false;
      if (!await ui.verify() || signal.aborted) return false;
      if (ticketed) {
        f.phase = 'arrived';
        f.depth = history.length;
        stamp({ksTo:f.token,ksFrom:null});
        save(stack);
        showChip(f);
      }
      await locate(ticketed ? f.to : incoming,ticketed ? f.match : null);
      return true;
    }
    listen(window,'popstate',() => { clearLocal(); if (!busy) resume(false); });
    listen(window,'pageshow',e => {
      if (!e.persisted || reader) return;
      stack.splice(0,stack.length,...readStack(host.owner));
      active = null;
      resume(false);
    });
    listen(window,'pagehide',() => { clearLocal(); removeChip(); release(); });
    function dispose(forget) {
      epoch++;
      clearLocal();
      removeChip();
      closeLayer();
      release();
      if (forget) save([]);
    }
    function beforeSubmit() {
      epoch++;
      clearLocal();
      if (live) {
        closeLayer();
        live = active = null;
        stamp({ksTo:null});
        release();
      }
    }
    return {jump, start:() => resume(true), dispose, beforeSubmit};
  }
  window.ZZReturnAnchor = {mount,href,reader:!!reader,accept,showLocal,clearLocal};
})();
