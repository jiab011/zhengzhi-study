(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const A = ZZWrongAgg, E = ZZQuizEngine, esc = E.esc;
  const params = new URLSearchParams(location.search);
  const search = $('search'), sort = $('sort'), twice = $('twice');
  const names = new Map(), sessions = [];
  let book, granted, src = '', cat = '', queue = [], page = 0;
  let knowledge, committed = '', checking;
  let mode = params.get('mode') === 'list' ? 'list' : 'single';
  const pageSize = () => mode === 'list' ? 10 : 1;
  const notice = message => { $('notice').textContent = message; };
  // Do not let an untrusted query become a drawing key before authorization.
  const restricted = s => /xingce|xc-/i.test(s);
  if (restricted([...params.values()].join(' '))) history.replaceState(history.state, '', location.pathname);
  const bar = document.querySelector('.topbar');
  window.ZZShell?.timer?.mount?.(bar);
  window.ZZShell?.draw?.mount?.(bar);
  let disposed = false, accessSeq = 0;
  function dispose() {
    if (disposed) return;
    disposed = true;
    accessSeq++;
    knowledge?.dispose();
    names.clear();
    queue = [];
    src = cat = '';
    granted = false;
    search.disabled = true;
    search.value = '';
    ZZQuizData.reset();
    book?.destroy();
    book = null;
    for (const id of ['list','single','sources','categories']) $(id).onclick = null;
    sort.onchange = twice.onchange = search.oninput = null;
    sessions.splice(0).forEach(s => s.destroy());
    for (const id of ['content', 'sources', 'progress', 'categories', 'pager']) $(id).replaceChildren();
    window.ZZShell?.draw?.setOn(false);
    window.ZZShell?.draw?.refresh();
  }
  function reloadForAccessChange() {
    knowledge?.dispose(true);
    book?.purge();
    dispose();
    history.replaceState(null, '', location.pathname);
    location.reload();
  }
  const auth = ZZAuth.mountAuthUI({
    authArea: $('authArea'), modal: $('authModal'), onAuthChange: () => { window.ZZKnowledge?.accessChanged(); reloadForAccessChange(); }
  });

  function guard(src) {
    if (src === 'xingce' && !granted) throw new Error('来源不可用');
  }

  function chip(id, title, selected, n) {
    return `<button type="button" data-value="${esc(id)}" aria-pressed="${selected === id}">${esc(title)}${n == null ? '' : ` <b>${n}</b>`}</button>`;
  }

  function counts() {
    if (disposed) return;
    const { total, twice, bySrc } = book.summary();
    $('progress').textContent = `共 ${total} 题 · 二次错题 ${twice} 题`;
    $('sources').innerHTML = chip('', '全部', src, total) + [...names].map(([id, name]) => {
      guard(id);
      return chip(id, name, src, bySrc[id]);
    }).join('');
    const cats = new Set(book.rows.filter(r => !r.w.cleared && (!src || src === r.src)).map(r => r.cat));
    if (cat) cats.add(cat);
    $('categories').innerHTML = chip('', '全部分类', cat) + [...cats].map(id => chip(id, ZZQuizCats.getLabel(id), cat)).join('');
  }

  function updateUrl() {
    const p = new URLSearchParams();
    if (src) p.set('src', src);
    if (cat) p.set('cat', cat);
    if (twice.checked) p.set('twice', '1');
    if (sort.value === 'recent') p.set('sort', 'recent');
    if (committed && !granted) p.set('q',committed);
    if (mode === 'list') p.set('mode', mode);
    history.replaceState(history.state, '', location.pathname + (p.size ? '?' + p : ''));
  }

  function selectRows(raw) {
    const term = raw.trim().toLowerCase();
    return book.rows.filter(row => {
      if (!granted && (row.src === 'xingce' || row.bank === 'xingce' || restricted(row.qid))) return false;
      if (row.w.cleared || (src && src !== row.src) || (cat && cat !== row.cat) || (twice.checked && !row.twice)) return false;
      if (!term) return true;
      const { q, material } = row;
      return [q.stem, ...q.options, window.ZZMcqFormat?.parse(q.explain).plain ?? q.explain, material?.text, material?.title, ZZQuizCats.labelOf(q.cat, q.sub)]
        .join('\n').toLowerCase().includes(term);
    }).sort((a, b) => (sort.value === 'twice' && b.twice - a.twice) || (b.w.l || 0) - (a.w.l || 0));
  }

  function resetQueue(key, fallback = 0) {
    if (disposed) return;
    counts();
    updateUrl();
    for (const id of ['single', 'list']) $(id).setAttribute('aria-pressed', mode === id);
    queue = selectRows(committed);
    const index = queue.findIndex(r => r.key === key);
    page = index < 0 ? Math.max(0,Math.min(fallback,Math.ceil(queue.length / pageSize())-1)) : Math.floor(index/pageSize());
    render();
  }

  function multi(host, row, cfg) {
    const { key } = row;
    const hl = window.ZZQuizHighlight;
    const ranges = part => hl.readRanges(cfg.getState(), key, part);
    const projection = () => window.ZZMcqFormat?.project(row.q, [], ranges('explain'), row.original);
    hl.attach(host, {
      projection: (_, part) => part === 'explain' ? projection() : null,
      getState: cfg.getState, persist: cfg.save,
      rerender(el, _, part) {
        el.innerHTML = part === 'explain' ? E.explainHtml(row.q.explain, ranges(part), projection()) : E.rich(hl.slotText(el), ranges(part));
      }
    });
    const detach = ZZTriMarks.bind(host, cfg.marks);
    sessions.push({ destroy: () => { detach(); hl.detach(host); } });
    host.addEventListener('click', event => {
      if (hl.wasDrag() || hl.isMarkTarget(event.target)) event.preventDefault();
    });
    function draw(previous = "") {
      const q = row.q;
      const badge = row.w.cleared ? '' : ZZQuizState.getWrongBadge(row.w);
      host.innerHTML = `<section class="qz-card" data-edit-card>
        <header class="qz-q-head"><span class="qz-q-type">多选</span>${esc(ZZQuizCats.labelOf(q.cat, q.sub))}
        <span class="qz-badge qz-badge-${row.twice ? 'twice' : 'once'}">${esc(badge)}</span></header>
        <div class="qz-q-stem"${hl.slotAttrs(key, 'stem')}>${E.rich(q.stem, ranges('stem'))}</div>
        <div class="qz-opts">${q.options.map((text, i) => {
          const k = String.fromCharCode(65 + i);
          return ZZTriMarks.row(cfg.getState(), key, k, `<label class="qz-opt"><input type="checkbox" value="${k}"><span class="qz-opt-key">${k}</span>` +
            `<span class="qz-opt-text"${hl.slotAttrs(key, 'opt' + k)}>${E.rich(text, ranges('opt' + k))}</span></label>`);
        }).join('')}</div>
        <div class="qz-q-foot"><button type="button" class="qz-btn qz-btn-primary" data-ct-submit disabled>提交答案</button>
          ${ZZMcqEditor.button(row.original, cfg.getEdit())}</div>
        <div class="ct-feedback" aria-live="polite"></div></section>`;
      const submit = host.querySelector('[data-ct-submit]');
      const edit = host.querySelector('[data-mcq-edit]');
      edit.onclick = () => ZZMcqEditor.open(edit, row.original, cfg.getEdit(), async draft => {
        await cfg.saveEdit(draft);
        draw(previous || cfg.lastPick());
      });
      host.onchange = event => {
        if (event.target.matches('.qz-opts input[type=checkbox]')) {
          event.target.closest('.qz-opt').classList.toggle('is-selected', event.target.checked);
          submit.disabled = !host.querySelector('.qz-opts :checked');
        }
      };
      submit.onclick = () => {
        const pick = A.normMcqAnswer([...host.querySelectorAll('.qz-opts :checked')].map(x => x.value));
        previous = pick;
        feedback(pick, cfg.record(key, pick, pick === q.answer));
      };
      if (previous) feedback(previous);
      function feedback(pick, result) {
        const ok = pick === q.answer;
        submit.disabled = false;
        for (const input of host.querySelectorAll('.qz-opts input')) {
          input.checked = pick.includes(input.value);
          input.disabled = true;
          const option = input.parentNode;
          option.classList.remove('is-selected');
          option.classList.add('is-locked');
          if (q.answer.includes(input.value)) {
            option.classList.add(input.checked ? 'is-correct' : 'is-missed');
            if (!input.checked) option.insertAdjacentHTML('beforeend', '<span class="mcq-missed">漏选</span>');
          } else if (input.checked) option.classList.add('is-wrong');
        }
        host.querySelector('.qz-badge').textContent = ok ? '已掌握' : ZZQuizState.getWrongBadge(row.w);
        const view = projection();
        const body = `<div class="qz-exp-body"${hl.slotAttrs(key, 'explain')}>${E.explainHtml(q.explain, ranges('explain'), view)}</div>`;
        host.querySelector('.ct-feedback').innerHTML =
          `<strong>${ok ? '回答正确，已移出错题本' : '回答错误'} · 你的选择 ${pick} · 正确答案 ${esc(q.answer)}</strong>` +
          E.explanationCard(q, row.original, cfg.getEdit(), body, view);
        window.ZZShell?.draw?.refresh();
        submit.textContent = '重做本题';
        submit.onclick = () => draw();
        if (ok && result?.prevWrong) {
          const undo = document.createElement('button');
          undo.className = 'qz-link';
          undo.textContent = '撤回移出';
          undo.onclick = () => { cfg.restore(key, result.prevWrong); draw(); };
          submit.after(undo);
        }
      };
    }
    draw();
  }

  function render() {
    sessions.splice(0).forEach(s => s.destroy());
    const root = $('reviewPage'), pager = $('pager');
    root.dataset.shellPage = queue.slice(page * pageSize(), (page + 1) * pageSize()).map(r => r.key).join(',') || 'empty';
    root.replaceChildren();
    pager.replaceChildren();
    if (!queue.length) {
      root.innerHTML = `<div class="ct-empty">${book.summary().total
        ? '没有符合条件的错题，试试其他分类或清空筛选。'
        : '暂无错题。继续练习，答错的题会自动收进这里。'}<br><a href="/">返回全部模块 →</a></div>`;
      return;
    }
    const size = pageSize(), start = page * size, pages = Math.ceil(queue.length / size);
    for (const [i, row] of queue.slice(start, start + size).entries()) {
      guard(row.src);
      guard(row.bank);
      const section = document.createElement('section');
      section.dataset.reviewKey = row.key;
      section.innerHTML = `<div class="ct-source">${esc(names.get(row.src))} · ${start + i + 1} / ${queue.length}</div><div></div>`;
      root.append(section);
      const host = section.lastElementChild;
      const cfg = book.practice(row);
      if (row.q.type === 'multi') multi(host, row, cfg);
      else {
        const session = E.createSession(host, cfg);
        session.setQuestions([{ ...row.q, id: row.src === 'gongji' || row.src === 'zhengzhi' ? row.key : row.qid }]);
        sessions.push(session);
      }
    }
    window.ZZShell?.draw?.refresh();
    const unit = mode === 'list' ? '页' : '题';
    pager.innerHTML = `<button ${page === 0 ? 'disabled' : ''}>上一${unit}</button>
      <span>${page + 1} / ${pages}</span><button>${page + 1 < pages ? '下一' + unit : '重新整理错题'}</button>`;
    function turn(delta) {
      if (page + delta >= pages) resetQueue();
      else { page += delta; render(); }
      root.scrollIntoView?.({ block: 'start' });
    }
    pager.firstElementChild.onclick = () => turn(-1);
    pager.lastElementChild.onclick = () => turn(1);
  }

  async function init() {
    const [modules, me] = await Promise.all([ZZApi.getModules(), ZZAuth.me()]);
    if (disposed) return;
    if (!modules.ok || !me.ok) throw Error('加载失败');
    window.ZZShell?.draw?.setUser?.(me.user);
    auth.setUser(me.user);
    const ids = A.visibleSources(modules.data.map(m => m.id));
    granted = ids.includes('xingce');
    if (window.ZZMcqFormat) ZZQuizData.setControlledAccess(!!me.user && granted);
    for (const id of ids) names.set(id, modules.data.find(m => m.id === id).title);
    src = names.has(params.get('src')) ? params.get('src') : '';
    book = await A.open(ids, me.user, notice, counts);
    if (disposed) { book.destroy(); return; }
    cat = book.rows.some(r => r.cat === params.get('cat')) ? params.get('cat') : '';
    search.value = committed = !granted && restricted(params.get('q')) ? '' : params.get('q') || '';
    twice.checked = params.get('twice') === '1';
    sort.value = params.get('sort') === 'recent' ? 'recent' : 'twice';
    search.disabled = false;
    $('filters').hidden = false;
    $('sources').onclick = e => {
      const btn = e.target.closest('button');
      if (btn) { src = btn.dataset.value; cat = ''; resetQueue(); }
    };
    $('categories').onclick = e => {
      const btn = e.target.closest('button');
      if (btn) { cat = btn.dataset.value; resetQueue(); }
    };
    for (const id of ['list', 'single']) $(id).onclick = () => { mode = id; resetQueue(); };
    sort.onchange = twice.onchange = resetQueue;
    resetQueue();
    async function recheck() {
      if (disposed) return false;
      if (checking) return checking;
      const seq = ++accessSeq;
      if (granted) $('reviewPage').inert = true;
      checking = Promise.all([ZZApi.getModules(),ZZAuth.me()]).then(([result,profile]) =>
        result.ok && profile.ok && granted === result.data.some(m => m.id === 'xingce') &&
        profile.user?.id === me.user?.id).catch(() => false);
      const ok = await checking;
      checking = null;
      if (seq !== accessSeq || disposed) return false;
      if (!ok) { reloadForAccessChange(); return false; }
      $('reviewPage').inert = false;
      return true;
    }
    knowledge = window.ZZKnowledge?.mount({
      moduleId:'cuoti', input:search,owner:ZZKnowledge.ownerOf(me.user),recheck,protected:() => granted,
      ...book.knowledge,
      card:'section[data-review-key]',committed:() => committed,
      suggestLocal:term => selectRows(term).map(r => ({
        key:r.key,badge:names.get(r.src),title:r.q.stem.slice(0,54),snippet:ZZQuizCats.labelOf(r.cat,r.sub)
      })),
      all:n => '筛选 ' + n + ' 道错题',
      commitLocal(item,term) {
        committed = term;
        resetQueue(item.key);
        const target = [...$('reviewPage').children].find(n => n.dataset.reviewKey === item.key);
        target?.scrollIntoView({block:'center'});
      },
      live:() => !!(granted || committed || queue.some(r => r.w.cleared) ||
        $('reviewPage').querySelector('input:checked,.mcq-editor,[data-qz-act="undo-clear"],.qz-exp')),
      label:key => key ? '错题 ' + (queue.findIndex(r => r.key === key)+1) : '筛选列表',
      capture:() => ({src,cat,twice:twice.checked,sort:sort.value,mode,page}),
      restore(s,key) {
        src = names.has(s.src) ? s.src : '';
        cat = book.rows.some(r => r.cat === s.cat) ? s.cat : '';
        twice.checked = !!s.twice;
        sort.value = s.sort === 'recent' ? 'recent' : 'twice';
        mode = s.mode === 'list' ? 'list' : 'single';
        resetQueue(key,s.page);
      }
    });
  }

  window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
  window.addEventListener('pagehide', e => { if (e.persisted) dispose(); });
  init().catch(() => {
    if (disposed) return;
    $('progress').textContent = '加载失败';
    $('content').innerHTML = '<div class="ct-empty">暂时无法打开错题本。<a href="/cuoti">重新加载</a></div>';
  });
})();
