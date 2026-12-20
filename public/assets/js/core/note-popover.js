// 两本讲义与模拟题解析共用的划词浮窗。长笔记、手动拉高或缩放视口后重新校正边界。
(function (global) {
  'use strict';
  const anchors = new Map();

  function place(el, rect) {
    if (!el.classList.contains('show')) return;
    const viewport = global.visualViewport;
    const x = viewport?.offsetLeft || 0;
    const y = viewport?.offsetTop || 0;
    const w = viewport?.width || document.documentElement.clientWidth;
    const h = viewport?.height || global.innerHeight;
    const edge = 16;
    el.style.maxWidth = Math.max(0, w - 2 * edge) + 'px';
    el.style.maxHeight = Math.max(0, h - 2 * edge) + 'px';
    const width = el.offsetWidth, height = el.offsetHeight;
    const left = rect.left + rect.width / 2 - width / 2;
    const gap = el.classList.contains('ta-pop') ? 8 : 10;
    const above = rect.top - height - gap;
    const top = above >= y + 64 ? above : rect.bottom + gap;
    el.style.left = Math.max(x + edge, Math.min(x + w - width - edge, left)) + 'px';
    el.style.top = Math.max(y + edge, Math.min(y + h - height - edge, top)) + 'px';
  }

  const observer = global.ResizeObserver && new ResizeObserver(entries => {
    for (const { target } of entries) place(target, anchors.get(target));
  });
  const reposition = () => anchors.forEach((rect, el) => place(el, rect));
  global.addEventListener('resize', reposition);
  global.visualViewport?.addEventListener('resize', reposition);
  global.visualViewport?.addEventListener('scroll', reposition);

  global.ZZPositionPopover = function (el, rect) {
    if (!anchors.has(el)) observer?.observe(el);
    anchors.set(el, rect);
    el.classList.add('show');
    place(el, rect);
  };
})(window);
