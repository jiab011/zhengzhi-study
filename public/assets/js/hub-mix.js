// Loaded on demand by the homepage. Only store quotas here; the quiz engine draws the paper.
(function () {
  'use strict';

  function amount(item) {
    const value = item?.count ?? item?.total ?? item?.questionCount ?? item?.questions ?? item?.stats?.questions;
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  async function manifest(bank) {
    const result = await ZZApi.requestJson('/data/' + bank + '/manifest.json');
    if (!result.ok || !Array.isArray(result.data?.categories)) throw new Error('题库清单暂不可用，请稍后重试');
    return result.data;
  }

  async function categories(bank, data) {
    return Promise.all(data.categories.map(async cat => {
      const subs = cat.subs || [];
      let counts;
      if (subs.some(s => amount(s) == null) || (!subs.length && amount(cat) == null)) {
        // Older manifests may only provide totals for the entire shard.
        const file = cat.file || cat.id + '.json';
        const res = await ZZApi.requestJson('/data/' + bank + '/' + file);
        if (!res.ok || !Array.isArray(res.data?.questions)) throw new Error('无法读取分类题量，请稍后重试');
        counts = new Map([[cat.id, res.data.questions.length]]);
        for (const q of res.data.questions) {
          if (q.sub) counts.set(q.sub, (counts.get(q.sub) || 0) + 1);
        }
      }
      const leaf = item => ({
        id: item.id, title: item.title || item.name || item.id,
        count: amount(item) ?? counts.get(item.id) ?? 0, extra: 0, value: 0,
      });
      if (!subs.length) return leaf(cat);
      return { id: cat.id, title: cat.title || cat.name || cat.id, subs: subs.map(leaf) };
    }));
  }

  function mergePool(cats, pool) {
    for (const extra of pool) {
      const cat = cats.find(c => c.id === extra.id);
      if (!cat) continue;
      for (const item of extra.subs || [extra]) {
        const target = cat.subs ? cat.subs.find(s => s.id === item.id) : cat;
        if (target) target.extra += item.count;
        else cat.subs.push({ ...item, count: 0, extra: item.count });
      }
    }
  }

  async function save(user, mix) {
    const session = await ZZAuth.me();
    if (!session.ok || session.user?.id !== user?.id) throw new Error('登录状态已变化，请刷新主页');
    if (mix.include.xingce && !(await ZZApi.getModules()).data?.some(m => m.id === 'xingce')) {
      throw new Error('题库权限已变化，请刷新主页');
    }
    if (user) {
      const latest = await ZZApi.getModuleState('moni');
      if (!latest.ok || !latest.data?.state) throw new Error(latest.error || '读取学习进度失败');
      const result = await ZZApi.putModuleState('moni', { v: 1, ...latest.data.state, mix });
      if (!result.ok) throw new Error(result.error || '组卷保存失败');
    } else {
      const key = 'moni_study_guest';
      const latest = JSON.parse(localStorage.getItem(key) || '{}');
      localStorage.setItem(key, JSON.stringify({ v: 1, ...latest, mix }));
    }
  }

  async function open(mod, state, user) {
    if (document.querySelector('.hub-mix')) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'hub-mix';
    dialog.setAttribute('aria-labelledby', 'mix-title');
    dialog.innerHTML = `
      <header><h2 id="mix-title">调配组卷</h2><button aria-label="关闭" class="hub-secondary">✕</button></header>
      <section>正在读取题库…</section>
      <footer><strong aria-live="polite"></strong><button class="hub-enter-btn" disabled>开始组卷开刷</button></footer>`;
    const body = dialog.querySelector('section');
    const close = dialog.querySelector('header button');
    const submit = dialog.querySelector('footer button');
    const total = dialog.querySelector('strong');
    close.onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();

    let cats, pool, politics;
    try {
      const data = await manifest('moni');
      cats = await categories('moni', data);
      politics = amount(data.pools?.zhengzhi) ?? 200;
      if (!dialog.open) return;
      const visible = await ZZApi.getModules();
      if (!dialog.open) return;
      if (visible.ok && visible.data.some(m => m.id === 'xingce')) {
        pool = await manifest('xingce').then(data => categories('xingce', data)).catch(() => null);
        if (pool) mergePool(cats, pool);
      }
    } catch (err) {
      body.textContent = err.message;
      return;
    }
    if (!dialog.open) return;
    body.innerHTML = `
      <div class="mix-presets">
        <button class="hub-secondary" data-size="0">清空</button>
        <button class="hub-secondary" data-size="30">均衡小练 · 30题</button>
        <button class="hub-secondary" data-size="50">标准模拟 · 50题</button>
      </div>
      <div class="mix-list"></div>
      <div class="mix-pools">
        <label><input type="checkbox" name="zhengzhi"> 纳入「小黑政治理论」模块 ${politics} 道选择题</label>
        ${pool ? '<label><input type="checkbox" name="xingce"> 纳入「北宋行测文理」题库</label>' : ''}
        <label><input type="checkbox" name="prefer" checked> 优先抽未做/未掌握题</label>
      </div>
      <div role="alert"></div>`;
    const list = body.querySelector('.mix-list');
    const error = body.querySelector('[role="alert"]');
    const checked = name => !!body.querySelector('[name="' + name + '"]')?.checked;
    const leaves = cats.flatMap(cat => cat.subs || [cat]);
    const sum = (items, fn) => items.reduce((n, item) => n + fn(item), 0);
    const value = item => item.subs ? sum(item.subs, value) : item.value;
    function limit(item) {
      if (item.subs) return sum(item.subs, limit);
      return item.count + (checked('xingce') ? item.extra : 0) +
        (item.id === 'zhengzhi' && checked('zhengzhi') ? politics : 0);
    }

    // Keep only leaf quotas to avoid double-counting parent and child requests.
    function set(item, requested) {
      const n = Math.max(0, Math.min(limit(item), Math.trunc(requested) || 0));
      if (!item.subs) {
        item.value = n;
        return;
      }
      let diff = n - value(item);
      while (diff) {
        const step = Math.sign(diff);
        const choices = item.subs.filter(s => step > 0 ? value(s) < limit(s) : value(s) > 0);
        const next = choices.sort((a, b) => step * (value(a) - value(b)))[0];
        set(next, value(next) + step);
        diff -= step;
      }
    }

    function refresh() {
      error.textContent = '';
      for (const item of leaves) set(item, item.value);
      for (const item of [...new Set([...cats, ...leaves])]) {
        const n = value(item);
        const max = limit(item);
        item.input.max = max;
        if (item.input !== document.activeElement || (item.input.value && item.input.valueAsNumber !== n)) {
          item.input.value = n;
        }
        item.available.textContent = '可用 ' + max;
        item.minus.disabled = !n;
        item.plus.disabled = n >= max;
      }
      const n = sum(cats, value);
      total.textContent = '已调配 ' + n + ' 题';
      submit.disabled = !n;
    }

    function row(item, parent) {
      const line = document.createElement('div');
      line.className = 'mix-row';
      line.innerHTML = `<span></span><small></small><div class="mix-step">
        <button>−</button><input type="number" min="0" inputmode="numeric"><button>+</button></div>`;
      const title = line.firstElementChild;
      title.textContent = item.title;
      if (item.subs) {
        const toggle = document.createElement('button');
        toggle.textContent = item.title;
        toggle.setAttribute('aria-expanded', 'false');
        title.replaceChildren(toggle);
        const children = document.createElement('div');
        children.className = 'mix-subs';
        children.hidden = true;
        parent.append(line, children);
        toggle.onclick = () => {
          children.hidden = !children.hidden;
          toggle.setAttribute('aria-expanded', String(!children.hidden));
        };
        item.subs.forEach(s => row(s, children));
      } else parent.append(line);
      item.available = line.querySelector('small');
      item.input = line.querySelector('input');
      item.input.setAttribute('aria-label', item.title + '题数');
      item.input.oninput = () => { set(item, item.input.valueAsNumber); refresh(); };
      item.input.onblur = () => { item.input.value = value(item); };
      item.input.onfocus = () => item.input.select();
      [item.minus, item.plus] = line.querySelectorAll('.mix-step button');
      for (const [button, step] of [[item.minus, -1], [item.plus, 1]]) {
        button.setAttribute('aria-label', item.title + (step > 0 ? '加一题' : '减一题'));
        button.onclick = () => { set(item, value(item) + step); refresh(); };
      }
    }

    cats.forEach(cat => row(cat, list));
    const previous = state?.mix?.plan || {};
    for (const item of leaves) set(item, previous[item.id]);
    for (const cat of cats) {
      if (cat.subs && previous[cat.id]) set(cat, previous[cat.id]);
    }
    body.querySelector('.mix-pools').onchange = refresh;
    for (const button of body.querySelectorAll('[data-size]')) {
      button.onclick = () => {
        leaves.forEach(item => { item.value = 0; });
        const size = Number(button.dataset.size);
        if (size === 50) {
          // Standard paper: 30 general knowledge and 20 aptitude questions.
          set({ subs: cats.filter(cat => !cat.subs) }, 30);
          set({ subs: cats.filter(cat => cat.subs) }, 20);
        }
        set({ subs: cats }, size);
        refresh();
      };
    }
    refresh();
    submit.onclick = async () => {
      const plan = Object.fromEntries(leaves.filter(item => item.value).map(item => [item.id, item.value]));
      const include = { zhengzhi: checked('zhengzhi'), xingce: checked('xingce') };
      submit.disabled = close.disabled = body.inert = true;
      dialog.oncancel = event => event.preventDefault();
      try {
        await save(user, { plan, include, preferUnseen: checked('prefer') });
        location.href = '/moni?view=brush&from=mix';
      } catch (err) {
        submit.disabled = close.disabled = body.inert = false;
        dialog.oncancel = null;
        error.textContent = err.message || '保存失败，请重试';
        error.scrollIntoView({ block: 'nearest' });
      }
    };
  }

  window.ZZHubMix = { open };
})();
