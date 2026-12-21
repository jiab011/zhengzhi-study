// One input owner per page. Knowledge suggestions never commit a host filter.
(() => {
  'use strict';
  const root = new URL('.',document.currentScript.src);
  const offline = location.protocol === 'file:';
  const scripts = new Map();
  function script(name, symbol) {
    if (window[symbol]) return Promise.resolve(window[symbol]);
    if (!scripts.has(name)) scripts.set(name,new Promise((resolve,reject) => {
      const s = document.createElement('script');
      s.src = new URL(name,root);
      s.onerror = () => { scripts.delete(name); s.remove(); reject(Error('资源暂不可用')); };
      s.onload = () => window[symbol] ? resolve(window[symbol]) : s.onerror();
      document.head.append(s);
    }));
    return scripts.get(name);
  }
  function el(root,tag,text,cls) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    root.append(n);
    return n;
  }
  // The book's text diagrams use a two-cell CJK grid. Font fallback can
  // otherwise make ± wider than a digit and shift a whole border.
  function diagramText(root,text) {
    for (const ch of text) {
      if (ch === '\n') root.append(ch);
      else el(root,'span',ch,/[\x20-\x7e±]/.test(ch) ? 'ks-half' : 'ks-full');
    }
  }
  function button(root,text,click,cls) {
    const b = el(root,'button',text,cls);
    b.type = 'button';
    b.onclick = click;
    return b;
  }
  function notice(text) {
    const n = el(document.querySelector('.ks-layer[open]') || document.body,'div',text,'ks-notice');
    n.setAttribute('role','status');
    setTimeout(() => n.remove(),3600);
  }
  const ownerOf = user => user?.id != null ? String(user.id) : 'guest';
  const channel = !offline && window.BroadcastChannel && new BroadcastChannel('zz.ks.access');
  function accessChanged() { channel?.postMessage?.('invalidate'); }
  let current;
  function mount(host) {
    current?.dispose();
    const { input, clear } = host;
    const ctrl = new AbortController(), {signal} = ctrl;
    const listen = (obj,type,fn,extra) => obj?.addEventListener(type,fn,{...extra,signal});
    host.offline = offline;
    host.sticky ||= () => Math.max(0,...[...document.querySelectorAll('header.topbar,#subbar,.qz-exam-bar')]
      .map(n => n.getBoundingClientRect().bottom).filter(y => y < innerHeight/2));
    let index, seq = 0, timer, composing, busy, positioning, term = '', local = [], hits = [], failures, loading;
    let tab = 0, category = '', limit = 20, selection = '', selectedAction, checked, epoch = 0;
    const panel = host.panel || el(document.body,'div');
    panel.id ||= 'ks-results';
    panel.className = 'ks-panel';
    panel.setAttribute('role','dialog');
    panel.setAttribute('aria-label','搜索结果');
    panel.dataset.ksUi = input.dataset.ksUi = '';
    input.setAttribute('role','combobox');
    input.setAttribute('aria-label','搜索本模块与公开知识库');
    input.setAttribute('aria-haspopup','dialog');
    input.setAttribute('aria-expanded','false');
    input.setAttribute('aria-controls',panel.id);
    input.autocomplete = 'off';
    input.maxLength = 160;
    panel.hidden = true;
    const tabs = el(panel,'div','','ks-tabs');
    tabs.setAttribute('role','tablist');
    const choices = ['本模块','全部知识库'].map((name,i) => {
      const b = button(tabs,name,() => switchTab(i));
      b.setAttribute('role','tab');
      b.id = 'ks-tab-' + i;
      b.setAttribute('aria-controls','ks-list');
      return b;
    });
    const status = el(tabs,'small');
    status.setAttribute('role','status');
    const list = el(panel,'div','','ks-list');
    list.id = 'ks-list';
    list.setAttribute('role','tabpanel');
    el(panel,'div','↑ ↓ 选择　 Enter 查看　 Shift + Enter 跳转　 Esc 收起','ks-help');
    const committed = () => host.committed?.() || '';
    const clearUI = () => clear?.classList.toggle('show',!!input.value);
    const preview = () => script('knowledge-preview.js','ZZKnowledgePreview');
    async function getIndex() {
      const K = await script('knowledge-index.js','ZZKnowledgeIndex');
      if (signal.aborted) throw Error('已取消');
      const {moduleId,owner,manifest,gongji,zhengzhi,overlay,blanks} = host;
      return index ||= K.create({moduleId,owner,manifest,gongji,zhengzhi,overlay,blanks,offline,verify});
    }
    async function verify() {
      if (signal.aborted) return false;
      if (offline || ZZReturnAnchor.reader || host.owner == null) return true;
      if (checked) return checked;
      const guarded = !!host.protected?.();
      if (guarded) {
        input.readOnly = true;
        panel.inert = true;
        panel.setAttribute('aria-busy','true');
      }
      checked = (async () => {
        try {
          if (host.recheck) return !!await host.recheck() && !signal.aborted;
          const r = await fetch('/api/me',{cache:'no-store',redirect:'error',signal});
          const data = r.ok && await r.json();
          if (data && ownerOf(data.user) === host.owner) return true;
          if (data && host.owner != null) { dispose(true); location.reload(); }
        } catch {}
        return false;
      })().finally(() => {
        checked = null;
        if (guarded) {
          input.readOnly = false;
          panel.inert = false;
          panel.removeAttribute('aria-busy');
        }
      });
      return checked;
    }
    function position() {
      const r = input.getBoundingClientRect(), v = window.visualViewport;
      const height = v?.height || innerHeight, width = Math.min(648,(v?.width || innerWidth)-24);
      const top = Math.max(8,Math.min(r.bottom+8,height-120));
      Object.assign(panel.style,{ top:top+'px',left:Math.max(12,Math.min(innerWidth-width-12,r.right-width))+'px',
        width:width+'px',maxHeight:Math.min(640,height-top-10)+'px' });
    }
    function open() {
      if (!panel.hidden) return;
      panel.hidden = false;
      input.setAttribute('aria-expanded','true');
      positioning = new AbortController();
      const options = {signal:positioning.signal,passive:true};
      for (const obj of [window,window.visualViewport]) {
        obj?.addEventListener('resize',position,options);
        obj?.addEventListener('scroll',position,options);
      }
      position();
    }
    function reset(restore = true) {
      clearTimeout(timer);
      seq++;
      positioning?.abort();
      panel.hidden = true;
      list.replaceChildren();
      input.setAttribute('aria-expanded','false');
      if (restore) input.value = committed();
      term = selection = category = '';
      tab = 0;
      hits = local = [];
      status.textContent = '';
      clearUI();
    }
    const nav = ZZReturnAnchor.mount(host,{signal,reset,index:getIndex,preview,verify});
    function invalidate() {
      epoch++;
      reset();
      window.ZZKnowledgePreview?.close(false);
      window.ZZKnowledgePreview?.clearSpotlight();
      index?.invalidate();
    }
    function dispose(forget = false) {
      if (signal.aborted) return;
      ctrl.abort();
      invalidate();
      nav.dispose(forget);
      index?.dispose();
      panel.remove();
      if (current === api) current = null;
    }
    function switchTab(i) {
      tab = i;
      category = selection = '';
      limit = 20;
      list.scrollTop = 0;
      render();
    }
    async function act(item,jump) {
      if (busy || signal.aborted || composing) return;
      busy = true;
      const version = seq;
      try {
        if (!await verify()) { invalidate(); notice('来源暂不可用'); return; }
        if (version !== seq || signal.aborted) return;
        if (item.coords && index) {
          const resolved = await index.resolve(item.coords);
          if (!resolved || version !== seq || signal.aborted) return;
          item = resolved;
        }
        if (!item.target) {
          const q = term;
          if (await host.commitLocal(item,q) !== false) reset();
          return;
        }
        const viewer = await preview();
        if (version !== seq || signal.aborted) return;
        if (jump) await nav.jump(item);
        else viewer.open(item,index,offline ? null : h => act(h,true));
      } catch { notice('暂不可用，请重试'); }
      finally { busy = false; }
    }
    function emphasize(parent,s) {
      const K = window.ZZKnowledgeIndex;
      if (!K) { parent.textContent = s; return; }
      const {compact,offsetMap} = K.normalize(s), q = K.normalize(term,false).compact;
      const i = compact.indexOf(q);
      if (i < 0 || !q) { parent.textContent = s; return; }
      const start = offsetMap[i].start, end = offsetMap[i+q.length-1].end;
      parent.append(s.slice(0,start));
      el(parent,'mark',s.slice(start,end));
      parent.append(s.slice(end));
    }
    function row(item) {
      const knowledge = !!item.target || !!(item.coords && index);
      const line = el(list,'div','','ks-hit');
      line.dataset.key = item.key;
      if (item.target) line.dataset.ksRows = item.rows || 0;
      const itemBtn = button(line,'',() => act(item,false),'ks-summary');
      const title = el(itemBtn,'strong');
      const badge = item.source?.id === 'zhishiku' ? item.source.title + ' · ' + item.breadcrumb[1] :
        item.source?.title || item.badge;
      if (badge) el(title,'span',badge,'ks-tag');
      title.append((item.block ? item.block.type + ' · ' : '') + item.title);
      if (item.rows > 1) title.append(' · 命中 ' + item.rows + ' 行');
      const path = item.breadcrumb?.slice(1).join(' / ') || '';
      const note = el(itemBtn,'small');
      if (path) {
        const tail = item.breadcrumb.at(-1);
        const short = /^P\d+/.test(tail) ? item.breadcrumb[1] + ' · ' + tail : item.breadcrumb.at(-2);
        el(note,'span',(short || tail).slice(0,14) + '  /  ','ks-path');
      }
      emphasize(el(note,'span'),item.snippet || '');
      itemBtn.title = [path,item.title,item.snippet].filter(Boolean).join(' · ');
      if (knowledge) {
        itemBtn.tabIndex = -1;
        button(line,'查看',() => act(item,false),'ks-view').setAttribute('aria-label','查看 ' + item.title);
        if (!offline) button(line,'跳转',() => act(item,true),'ks-jump').setAttribute('aria-label','跳转 ' + item.title);
      }
      line.onpointermove = () => select(line);
      line.addEventListener('focusin',e => { selectedAction = e.target.className; select(line); });
    }
    function rows() { return [...list.querySelectorAll('.ks-hit')]; }
    function select(n) {
      if (!n) return;
      list.querySelector('.ks-selected')?.classList.remove('ks-selected');
      selection = n.dataset.key;
      n.classList.add('ks-selected');
    }
    function render(partial = false) {
      if (panel.hidden) return;
      const focus = list.contains(document.activeElement);
      const scroll = list.scrollTop;
      // During a cold search only the order, new hits and merged row counts
      // change. Keep existing result controls until the final full refresh.
      const prior = partial && new Map(rows().map(n => [n.dataset.key,n]));
      function show(item) {
        const old = prior && prior.get(item.key);
        if (!old || !item.target || +old.dataset.ksRows !== (item.rows || 0)) return row(item);
        old.classList.remove('ks-selected');
        list.append(old);
      }
      choices.forEach((b,i) => { b.setAttribute('aria-selected',i === tab); b.tabIndex = i === tab ? 0 : -1; });
      list.setAttribute('aria-labelledby',choices[tab].id);
      list.replaceChildren();
      const group = text => el(list,'div',text,'ks-group');
      const K = window.ZZKnowledgeIndex;
      const pinned = K ? K.direct(hits) : [];
      status.textContent = loading ? '检索中…' : tab ? new Set(hits.map(h => h.source.id)).size + ' 本 · ' + hits.length + ' 条' : '';
      if (offline) group('离线阅读 · 仅检索本书');
      if (failures) button(group('部分讲义暂不可用　'),'重试',schedule);
      if (tab) {
        const groups = [...new Set(hits.map(h => h.source))].sort((a,b) => b.priority-a.priority);
        for (const source of groups) {
          const matches = hits.filter(h => h.source === source);
          group(source.title + ' · ' + matches.length);
          matches.slice(0,limit).forEach(show);
          if (matches.length > limit) more();
        }
        if (!hits.length && !loading && !failures) group('未找到相关知识');
      } else {
        if (!category && pinned.length) {
          group('📚 知识库直达');
          pinned.forEach(show);
        }
        const gj = host.moduleId === 'gongji';
        let items = host.moduleId === 'zhishiku' ? hits.filter(h => h.source.id === 'zhishiku') : local;
        if (gj && K) {
          const projected = hits.filter(h => h.target.source === 'gongji')
            .map(h => ({...h,category:h.target.pk ? 'paikeng' : 'knowledge'}));
          const keys = new Set(projected.map(h => h.key));
          // Keep the host's loose matching, note and question-number rules
          // without mixing their scores or snippets into the public results.
          items = local.filter(h => {
            const c = h.coords;
            if (!c) return true;
            const key = JSON.stringify([c.source,c.section,c.unit,c.kind,c.pk || c.row || c.block || '']);
            return (failures || h.fuzzy) && !keys.has(key);
          }).concat(projected);
        }
        const header = group('本模块 · ' + items.length);
        if (host.all && items.length) button(header,host.all(items.length),() => act({all:true}));
        if (gj) {
          const filters = el(list,'div','','ks-filters');
          for (const [k,name] of [['','全部'],['mcq','选择题'],['knowledge','知识点'],['paikeng','排坑']]) {
            const count = k ? items.filter(i => i.category === k).length : items.length;
            button(filters,name+' '+count,() => { category = k; selection = ''; render(); }).setAttribute('aria-pressed',k === category);
          }
        }
        const visible = items.filter(i => category ? i.category === category : !pinned.some(h => h.key === i.key));
        if (!category && items.length > visible.length) group('另有 ' + (items.length-visible.length) + ' 项已置顶');
        visible.slice(0,gj ? 50 : limit).forEach(show);
        if (!gj && visible.length > limit) more();
        if (!items.length && !loading) group('本模块暂无匹配结果');
      }
      function more() { button(list,'显示更多',() => { limit += 20; render(); },'ks-more'); }
      const lines = rows();
      const next = lines.find(n => n.dataset.key === selection) || lines[0];
      next?.classList.add('ks-selected');
      list.scrollTop = scroll;
      if (focus && next) (next.querySelector('.' + (selectedAction || 'ks-view')) || next.querySelector('button')).focus({preventScroll:true});
    }

    async function run() {
      const version = ++seq, authorization = epoch;
      const valid = () => !signal.aborted && seq === version && epoch === authorization;
      if (!await verify()) {
        if (valid()) { invalidate(); notice('来源暂不可用'); }
        return;
      }
      if (!valid()) return;
      local = host.suggestLocal(term);
      open();
      render();
      try {
        const idx = await getIndex();
        if (!valid()) return;
        const result = await idx.query(term,partial => {
          if (valid()) { hits = partial; render(true); }
        },valid);
        if (!valid()) return;
        hits = result.hits;
        failures = result.failures;
        if (host.moduleId === 'gongji') local = host.suggestLocal(term);
      } catch { if (valid()) failures = 1; }
      if (!valid()) return;
      loading = false;
      render();
    }
    async function schedule() {
      if (composing) return;
      window.ZZKnowledgePreview?.clearSpotlight();
      const previous = term;
      reset(false);
      term = input.value.trim();
      if (!term) {
        if (previous) { input.value = committed(); clearUI(); }
        else if (committed() && await verify()) { host.commitLocal({clear:true},''); clearUI(); }
        return;
      }
      if (!term.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'')) return;
      limit = 20;
      loading = true;
      failures = 0;
      timer = setTimeout(() => run().catch(() => {
        if (!signal.aborted) { reset(); notice('本模块暂不可用，请重试'); }
      }),140);
    }
    listen(panel,'click',e => e.stopPropagation());
    listen(input,'input',e => { if (!e.isComposing) schedule(); });
    listen(input,'compositionstart',() => { composing = true; reset(false); });
    listen(input,'compositionend',() => { composing = false; schedule(); });
    listen(clear,'click',() => { input.value = ''; schedule(); input.focus({preventScroll:true}); });
    listen(document,'pointerdown',e => {
      if (!panel.hidden && e.target !== input && e.target !== clear && !e.target.closest('[data-ks-ui]')) reset();
    },{capture:true});
    listen(document,'keydown',e => {
      if (e.target.closest?.('dialog[data-ks-ui]')) { if (e.key === 'Escape') e.stopPropagation(); return; }
      if (!panel.contains(e.target) && e.target !== input) return;
      if (composing || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && (term || !panel.hidden)) {
        e.stopImmediatePropagation();
        e.preventDefault();
        reset();
        input.focus({preventScroll:true});
        return;
      }
      if (panel.hidden) return;
      if (e.key === 'Tab' && choices.includes(e.target) && e.shiftKey) {
        e.preventDefault();
        input.focus({preventScroll:true});
        return;
      }
      if (e.key === 'Tab' && e.target === input && !e.shiftKey) {
        e.preventDefault();
        choices[tab].focus();
        return;
      }
      const lines = rows(), line = e.target.closest('.ks-hit') || list.querySelector('.ks-selected');
      if (choices.includes(e.target) && ['ArrowRight','ArrowLeft'].includes(e.key)) {
        switchTab(1-tab);
        choices[tab].focus();
      } else if (['ArrowDown','ArrowUp'].includes(e.key) && lines.length) {
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const next = lines[(lines.indexOf(line) + delta + lines.length) % lines.length];
        select(next);
        const r = next.getBoundingClientRect(), box = list.getBoundingClientRect();
        if (r.top < box.top) list.scrollTop -= box.top - r.top;
        if (r.bottom > box.bottom) list.scrollTop += r.bottom - box.bottom;
        (next.querySelector('.ks-view') || next.querySelector('button')).focus({preventScroll:true});
      } else if (e.key === 'Enter' && (e.target === input || e.target.closest('.ks-hit'))) {
        if (!e.repeat) (line?.querySelector(e.shiftKey || e.target.matches('.ks-jump') ? '.ks-jump' : '.ks-view') ||
          line?.querySelector('button'))?.click();
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },{capture:true});
    function refresh() {
      if (signal.aborted || document.hidden || ZZReturnAnchor.reader) return;
      if (!index && !term && !host.recheck && !document.querySelector('.ks-return')) return;
      verify().then(ok => {
        if (!ok && !signal.aborted) { invalidate(); nav.dispose(true); }
        else if (ok && panel.hidden) index?.invalidate();
      });
    }
    listen(document,'visibilitychange',refresh);
    listen(window,'focus',refresh);
    listen(window,'storage',e => {
      if (e.key?.startsWith('gongji_study_') || e.key?.includes('blank_overrides')) {
        index?.invalidate();
        if (!panel.hidden && !document.querySelector('.ks-dialog')) schedule();
      }
    });
    if (channel) listen(channel,'message',refresh);
    listen(window,'pagehide',() => invalidate());
    const api = current = {reset,invalidate,dispose,beforeSubmit() { invalidate(); nav.beforeSubmit(); },
      async readManifest() { return (await getIndex()).readManifest(); },
      async readVolume(sectionId) { return (await getIndex()).readVolume(sectionId); },
      ready:nav.start().catch(() => { notice('原位置暂不可用'); return false; })};
    clearUI();
    return api;
  }
  // Optional public bookshelf entry. Registration and a static shell are the
  // only pieces a new book needs outside the shared modules.
  async function mountBook(container,input = document.createElement('input')) {
    const K = await script('knowledge-index.js','ZZKnowledgeIndex');
    const source = K.source(new URL(location.href).searchParams.get('book'));
    if (source?.format !== 'book-v1' || location.pathname !== source.route) return;
    const response = await fetch('/api/me',{cache:'no-store',redirect:'error'});
    if (!response.ok) return;
    const owner = ownerOf((await response.json()).user);
    return mount({
      moduleId:source.id,owner,input,suggestLocal:() => [],
      async locate(t,f,index,preview) {
        const entries = await index.unit(source.id,t.unit);
        container.replaceChildren();
        container.classList.add('ks-paper');
        if (entries[0]?.article) preview.render(container,entries[0],false);
        else for (const entry of entries) {
          if (entry.target.row) continue;
          if (entry.target.kind === 'unit') {
            el(container,'h2',entry.title).dataset.ksSlot = t.unit;
          } else {
            preview.render(container,{...entry,block:{...entry.block,children:null}},false);
          }
        }
        const slot = f?.slot || entries.find(e => e.target.block === t.block && e.target.pk === t.pk &&
          e.target.row === t.row)?.fields[0]?.slot;
        return slot && container.querySelector('[data-ks-slot="' + CSS.escape(slot) + '"]') || container;
      }
    });
  }
  window.ZZKnowledge = {el,button,diagramText,notice,mount,mountBook,accessChanged,ownerOf,beforeSubmit:() => current?.beforeSubmit()};
})();
