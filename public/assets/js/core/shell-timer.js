/* Shared clock. Exam time and drafts remain owned by the quiz session. */
(function (global) {
  'use strict';
  const shell = global.ZZShell ||= {};
  const key = 'zz.shell.timer';
  const minute = 60000;
  const presets = [30, 45, 60, 90, 120];
  let free = { mode: 'up', running: false, elapsedMs: 0, limitMs: 60 * minute };
  let since = Date.now();
  let exam = null;
  let label = '';
  let expired = false;
  let clock, panel, trigger, input;

  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved && ['up', 'down'].includes(saved.mode) && Number.isFinite(saved.elapsedMs) &&
        saved.elapsedMs >= 0 && saved.limitMs >= minute && saved.limitMs <= 180 * minute) {
      free = { mode: saved.mode, running: !!saved.running, elapsedMs: saved.elapsedMs, limitMs: Number(saved.limitMs) };
      if (Number.isFinite(saved.since)) since = saved.since;
    }
  } catch { /* Storage may be unavailable in private browsing. */ }

  function persist() {
    try { localStorage.setItem(key, JSON.stringify({ ...free, since: exam ? null : since })); } catch {}
  }

  function get() {
    if (exam) {
      const s = exam.get();
      return { mode: s.countUp ? 'up' : 'down', running: s.running && !s.paused && !s.submitted,
        elapsedMs: s.elapsedMs, limitMs: s.limitMs, bound: true, label };
    }
    const ms = free.elapsedMs + (free.running ? Math.max(0, Date.now() - since) : 0);
    return { ...free, elapsedMs: free.mode === 'down' ? Math.min(ms, free.limitMs) : ms, bound: false, label: '自由计时' };
  }

  function format(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
  }

  function refresh() {
    let s = get();
    if (s.mode === 'down' && s.elapsedMs >= s.limitMs) {
      if (exam && !expired && !exam.get().submitted) {
        expired = true;
        exam.expire();
      } else if (!exam && free.running) {
        free.running = false;
        free.elapsedMs = free.limitMs;
        persist();
      }
      s = get();
    }
    if (clock) {
      const done = !!exam?.get().submitted;
      const down = s.mode === 'down' && !done;
      const ms = down ? s.limitMs - s.elapsedMs : s.elapsedMs;
      const title = s.label + ' · ' + (done ? '已交卷' : down ? '倒计时' : '正计时');
      trigger.title = title;
      trigger.classList.toggle('is-low', down && ms < 5 * minute);
      trigger.classList.toggle('is-running', s.running);
      clock.textContent = format(down ? Math.ceil(ms / 1000) * 1000 : ms);
      panel.querySelector('strong').textContent = title;
      panel.querySelector('[data-clock="toggle"]').textContent = s.running ? '暂停' : done ? '已结束' : s.elapsedMs && ms ? '继续' : '开始';
      panel.querySelector('[data-clock="mode"]').textContent = down ? '改为正计时' : '改为倒计时';
      panel.querySelector('[data-clock="reset"]').hidden = s.bound;
      panel.querySelector('fieldset').disabled = done;
      panel.querySelector('form').hidden = exam?.get().allowDurationAdjust === false;
      if (document.activeElement !== input) input.value = Math.round(s.limitMs / minute);
    }
    document.dispatchEvent(new CustomEvent('zz:timer', { detail: s }));
  }

  function update(changes) {
    free.elapsedMs = get().elapsedMs;
    since = Date.now();
    Object.assign(free, changes);
    persist();
    refresh();
  }

  function run(running) {
    const s = get();
    if (s.running === running) return;
    if (exam) {
      if (!exam.get().submitted) exam.togglePause();
      refresh();
    } else {
      update({ running, elapsedMs: running && s.mode === 'down' && s.elapsedMs >= s.limitMs ? 0 : s.elapsedMs });
    }
  }

  function setMode(mode) {
    if (!['up', 'down'].includes(mode)) return;
    if (!exam) return update({ mode });
    if (!exam.get().submitted) exam.setCountUp(mode === 'up');
    refresh();
  }

  function setMinutes(n) {
    const m = Math.round(Number(n));
    if (!(m >= 1 && m <= 180)) return;
    if (!exam) return update({ mode: 'down', limitMs: m * minute, elapsedMs: 0 });
    if (!exam.get().submitted && exam.get().allowDurationAdjust !== false) exam.setMinutes(m);
    refresh();
  }

  function bindExam(adapter, meta) {
    if (!exam) free.elapsedMs = get().elapsedMs;
    exam = adapter;
    label = meta?.title || '模考';
    expired = false;
    persist();
    refresh();
  }

  function unbindExam(owner) {
    if (!exam || (owner && owner !== exam)) return;
    exam = null;
    since = Date.now();
    persist();
    refresh();
  }

  function toolsFor(topbar) {
    let tools = topbar.querySelector('.topbar-tools');
    if (!tools) {
      tools = document.createElement('div');
      tools.className = 'topbar-tools';
      topbar.insertBefore(tools, topbar.querySelector('.topbar-controls'));
    }
    return tools;
  }

  function mount(topbar = document.querySelector('header.topbar')) {
    if (!topbar || clock) return;
    const tools = toolsFor(topbar);
    const wrap = document.createElement('div');
    wrap.className = 'shell-timer';
    wrap.innerHTML = `
      <button type="button" class="shell-clock" aria-expanded="false" aria-controls="shellClockPanel">
        <svg aria-hidden="true" viewBox="0 0 20 20"><circle cx="10" cy="11" r="7"/><path d="M8 1h4M10 1v3M10 7v4l3 1M15 6l2-2"/></svg><span role="timer">00:00</span>
      </button>
      <div class="shell-clock-panel" id="shellClockPanel" hidden>
        <strong></strong>
        <fieldset>
          <button type="button" data-clock="toggle"></button>
          <button type="button" data-clock="mode"></button>
          <button type="button" data-clock="reset">重置</button>
          <form>
            <div>${presets.map(m => '<button type="button" data-minutes="' + m + '">' + m + ' 分</button>').join('')}</div>
            <input type="number" required min="1" max="180" aria-label="自定义倒计时分钟数"> 分钟
            <button type="submit">设置倒计时</button>
          </form>
        </fieldset>
      </div>`;
    tools.prepend(wrap);
    trigger = wrap.querySelector('button');
    clock = trigger.querySelector('[role=timer]');
    panel = wrap.querySelector('.shell-clock-panel');
    input = panel.querySelector('input');
    function open(value) {
      panel.hidden = !value;
      document.body.classList.toggle('clock-open', value);
      trigger.setAttribute('aria-expanded', String(value));
      if (value) {
        panel.style.left = '0px';
        const bounds = panel.getBoundingClientRect();
        panel.style.left = Math.min(0, global.innerWidth - bounds.right - 8) + 'px';
      }
    }
    trigger.onclick = () => open(panel.hidden);
    panel.onclick = e => {
      const { clock, minutes } = e.target.dataset;
      if (minutes) setMinutes(minutes);
      if (clock === 'toggle') timer.toggle();
      if (clock === 'reset') timer.reset();
      if (clock === 'mode') setMode(get().mode === 'down' ? 'up' : 'down');
    };
    panel.querySelector('form').onsubmit = e => {
      e.preventDefault();
      setMinutes(input.value);
      trigger.focus();
      open(false);
    };
    const more = topbar.querySelector('.bar-more');
    function menu(show) {
      more?.setAttribute('aria-expanded', String(show));
    }
    if (more) more.onclick = () => menu(more.getAttribute('aria-expanded') !== 'true');
    document.addEventListener('click', e => {
      if (!e.target.closest('.bar-more,.bar-actions,.gj-search-dropdown')) menu(false);
      if (!panel.hidden && !wrap.contains(e.target)) {
        open(false);
        if (document.activeElement === document.body || panel.contains(document.activeElement)) trigger.focus({ preventScroll: true });
      }
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (!panel.hidden) { e.stopImmediatePropagation(); open(false); trigger.focus(); }
      else if (more?.getAttribute('aria-expanded') === 'true') { menu(false); more.focus(); }
    });
    // Keep sticky offsets in sync even when the module is embedded.
    function measure() {
      document.documentElement.style.setProperty('--topbar-h', topbar.offsetHeight + 'px');
      if (!panel.hidden) open(true);
    }
    if (global.ResizeObserver) new ResizeObserver(measure).observe(topbar);
    measure();
    refresh();
    global.setInterval(refresh, 1000);
  }

  const timer = shell.timer = {
    mount, get, start: () => run(true), pause: () => run(false), toggle: () => run(!get().running),
    reset: () => { if (!exam) update({ elapsedMs: 0, running: false }); },
    setMode, setMinutes, bindExam, unbindExam,
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => mount());
  else mount();
})(window);
