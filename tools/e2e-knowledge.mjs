// End-to-end tests use a disposable database and a fresh headless Chrome profile.
// Run with Node 22+ and Chrome on PATH or set CHROME_PATH.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import '../public/assets/js/core/knowledge-index.js';

const root = resolve(import.meta.dirname,'..');
const temp = mkdtempSync(join(tmpdir(),'ks-headless-'));
const executable = [process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/google-chrome',
  '/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(n => n && existsSync(n));
const requests = [], errors = [], pending = new Map();
const identityChecks = new Map();
const restricted = path => /\/xingce(?:[/?]|$)/.test(path);
const newBookRequest = path => /\/(?:data|modules)\/zhishiku\//.test(path);
const publicIds = ['zhengzhi','gongji','zhishiku','moni','chongci','cuoti'];
const grantedIds = [...publicIds.slice(0,-1),'xingce','cuoti'];
let server, chrome, ws, base, serial = 0, phase;
function waitFor(child,stream,pattern) {
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(Error('startup timeout')),15000);
    const failed = code => { clearTimeout(timer); reject(Error('exit '+code)); };
    child.once('error',failed);
    child.once('exit',failed);
    let log = '';
    stream.on('data',chunk => {
      log += chunk;
      const match = pattern.exec(log);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
}
async function start() {
  assert(executable,'Set CHROME_PATH to a local Chrome executable');
  server = spawn(process.execPath,['server.mjs'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','inherit'],
    env:{...process.env,HOST:'127.0.0.1',PORT:'0',DATA_DIR:join(temp,'db')}});
  base = await waitFor(server,server.stdout,/listening on (http:\/\/127\.0\.0\.1:\d+) /);
  chrome = spawn(executable,['--headless=new','--disable-background-networking','--disable-component-update',
    '--no-first-run','--no-default-browser-check','--disable-sync','--disable-extensions','--disable-gpu',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--remote-debugging-port=0',
    '--user-data-dir='+join(temp,'chrome'),'about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
  const port = await waitFor(chrome,chrome.stderr,/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
  const pages = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await once(ws,'open');
  ws.onmessage = e => {
    const {id,error,result,method,params:p} = JSON.parse(e.data);
    if (id && pending.has(id)) {
      const finish = pending.get(id);
      pending.delete(id);
      finish(error,result);
    }
    if (method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
    if (method === 'Runtime.consoleAPICalled' && p.type === 'error') errors.push(p.args.map(a => a.value || a.description).join(' '));
    if (method === 'Network.requestWillBeSent') {
      const u = new URL(p.request.url);
      if (u.protocol.startsWith('http')) {
        if (u.origin !== base) errors.push('external request');
        if (u.pathname === '/api/me') identityChecks.set(p.requestId,p.loaderId);
        requests.push(p.request.method + ' ' + u.pathname);
      }
    }
    if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') identityChecks.delete(p.requestId);
  };
  for (const domain of ['Page','Network','Runtime']) await send(domain+'.enable');
}
function send(method,params = {}) {
  const id = ++serial;
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => {pending.delete(id);reject(Error('CDP timeout '+method));},15000);
    pending.set(id,(err,result) => {clearTimeout(timer);err ? reject(Error(err.message)) : resolve(result);});
    ws.send(JSON.stringify({id,method,params}));
  });
}
async function evaluate(fn,...args) {
  const r = await send('Runtime.evaluate',{expression:`(${fn})(${args.map(v => JSON.stringify(v)).join(',')})`,
    awaitPromise:true,returnByValue:true,userGesture:true});
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function until(fn,...args) {
  const end = Date.now()+12000;
  while (Date.now()<end) {
    try {
      const r = await evaluate(fn,...args);
      if (r) return r;
    } catch (err) {
      if (!/context|navigation|Inspected target navigated|destroyed|Cannot read properties of null/i.test(err.message)) throw err;
    }
    await delay(40);
  }
  throw Error('Timeout '+fn.toString().slice(0,180)+' '+args.join(' '));
}
const has = sel => until(s => !!document.querySelector(s),sel);
const click = sel => evaluate(s => {
  const n = document.querySelector(s);
  if (!n) throw Error(s);
  n.click();
},sel);
const press = async (key,modifiers=0) => {
  for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{type,key,code:key === 'n' ? 'KeyN' : key,modifiers,
    windowsVirtualKeyCode:{Tab:9,Enter:13,Escape:27,ArrowUp:38,ArrowDown:40,ArrowRight:39,ArrowLeft:37,n:78}[key]});
};
const size = (width,height) => send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<500});
async function go(path) {
  phase = path;
  const before = requests.length;
  const url = path.startsWith('file:') ? path : base+path;
  await send('Page.navigate',{url});
  await until(path => location.pathname === path && document.readyState === 'complete' &&
    !!document.querySelector('input[role=combobox]:not(:disabled)'),new URL(url).pathname);
  const loaded = requests.slice(before);
  if (!path.startsWith('/zhishiku')) {
    assert(!loaded.some(x => x.includes('knowledge-index') || x.includes('knowledge-preview')));
    assert.deepEqual(loaded.filter(newBookRequest),[],path);
  }
  if (!path.startsWith('/gongji') && !path.startsWith('/cuoti')) assert(!loaded.some(x => x.includes('/data/gongji/')));
  if (!path.startsWith('/zhengzhi')) assert(!loaded.some(x => x.includes('/data/zhengzhi/')));
  assert.deepEqual(errors,[]);
}
const type = value => evaluate(value => {
  const input = document.querySelector('input[role=combobox]');
  if (!input.getClientRects().length) document.querySelector('.bar-more')?.click();
  input.focus({preventScroll:true});
  input.value = value;
  input.dispatchEvent(new Event('input',{bubbles:true}));
},value);
async function search(value) {
  await type(value);
  await until(() => document.querySelector('.ks-panel:not([hidden]) .ks-list')?.childElementCount &&
    !document.querySelector('.ks-tabs small').textContent.includes('检索中'));
}
const card = '[data-gj-mcq-card="gj-q-bs-254"]';
const position = s => evaluate(s => {
  const n = document.querySelector(s);
  return {y:scrollY,top:n.getBoundingClientRect().top,text:n.innerText,url:location.href};
},s);
const center = (sel,i=0) => evaluate((s,i) => document.querySelectorAll(s)[i].scrollIntoView({block:'center',behavior:'instant'}),sel,i);
const spot = () => until(() => document.querySelector('.ks-word')?.textContent ||
  [...(CSS.highlights.get('ks-word') || [])].map(r => r.toString()).join(''));
const compare = async (s,prior) => {
  await has(s + '.ks-arrived');
  await delay(540);
  const after = await position(s);
  assert.equal(after.text,prior.text);
  assert.equal(after.url,prior.url);
  const error = Math.abs(after.top-prior.top);
  assert(error<=4,'return drift '+error);
  assert(await evaluate(() => !document.querySelector('.ks-return,.ks-panel:not([hidden])')));
  return error;
};
async function toolbarGeometry() {
  const widths = [1440,1280,1024,860,768,390,320];
  const baseline = new Map();
  for (const id of grantedIds) {
    await size(1440,900);
    await go('/'+id);
    await has('.auth-area .user-pill');
    await has('.shell-draw-toggle');
    for (const width of widths) {
      await size(width,840);
      const result = await evaluate(async () => {
        const q = s => document.querySelector(s);
        const rect = s => {
          const {x,y,width,height} = q(s).getBoundingClientRect();
          return [x,y,width,height];
        };
        const frame = () => new Promise(r => requestAnimationFrame(r));
        await document.fonts.ready;
        await frame(); await frame();
        const header = q('header.module-bar'), button = q('.bar-more'), mobile = innerWidth < 768;
        const selectors = ['header.module-bar','.shell-clock','.shell-draw-toggle','.auth-area','.user-pill'];
        if (mobile) selectors.push('.bar-more');
        const boxes = selectors.map(rect);
        if (mobile) button.click();
        const input = '.bar-actions input[role=combobox]';
        const search = rect(input);
        q(input).focus({preventScroll:true});
        const focused = rect(input);
        const clear = document.documentElement.scrollWidth <= innerWidth && header.scrollWidth <= header.clientWidth &&
          [...selectors,input,'.bar-actions',...Array.from(q('.bar-actions').querySelectorAll('.chip'),n=>'#'+n.id)]
            .every(s => { const [x,,w,h] = rect(s); return w > 0 && h > 0 && x >= 0 && x + w <= innerWidth; });
        const min = getComputedStyle(header).minHeight;
        const gap = mobile ? 0 : boxes[1][0] - search[0] - search[2];
        const wanted = mobile ? 0 : parseFloat(getComputedStyle(header).getPropertyValue('--gap'));
        q(input).blur();
        if (mobile) button.click();
        return {boxes,search,focused,clear,min,gap,wanted};
      });
      const where = id + ' @' + width;
      assert(result.clear,where+' overflow or hidden control');
      assert.equal(result.boxes[0][3],56,where);
      assert.equal(result.min,'56px',where);
      assert.equal(result.search[3],32,where);
      assert.equal(result.gap,result.wanted,where);
      assert.deepEqual(result.focused,result.search,where+' focus');
      if (!baseline.has(width)) baseline.set(width,result);
      assert.deepEqual(result,baseline.get(width),where+' alignment');
    }
  }
  await size(1280,800);
  console.log('PASS 7 headers, clocks, pens, auth, search, focus and mobile triggers, max delta 0px, no overflow',
    widths.map(w=>w+'='+baseline.get(w).search.join('/')).join(' '));
}

// The top three are shared across books. Exercise old targets by their stable
// coordinates even when a new, higher priority book fills those three rows.
const oldRow = 'gj-sq-u01-b100-r101';
async function chooseHit(source,key,action = 'view') {
  const selected = await evaluate((source,key,action) => {
    const tab = document.getElementById('ks-tab-1');
    if (tab.getAttribute('aria-selected') !== 'true') tab.click();
    const hit = [...document.querySelectorAll('.ks-hit')].find(n => {
      const [book,,,,id] = JSON.parse(n.dataset.key);
      return book === source && id === key;
    });
    if (!hit) return false;
    const button = hit.querySelector(action === 'jump' ? '.ks-jump' : '.ks-view');
    button.focus({preventScroll:true});
    if (action !== 'focus') button.click();
    return true;
  },source,key,action);
  assert(selected,source+' '+key);
}

const referenceCases = {
  '尔雅':['k-4-1-06-02-b02','k-4-1-06-02-b02:i7','《尔雅》','常识'],
  '年内施行日':['','k-2-6-02-01','年内施行日','时事政治'],
  '图5-16':['k-5-2-03-03-b03','k-5-2-03-03-b03:title','图5-16','公文'],
  '治安计时':['k-a-1-04-05-b01-r07','k-a-1-04-05-b01-r07:c0','治安计时','全书高频速查总表']
};
async function appendixLinks(preview) {
  const row = preview ? '.ks-dialog .ks-match' : '[data-zsk-row="k-a-1-04-05-b01-r07"]';
  const tag = preview ? 'data-ks-to' : 'data-zsk-to';
  const targets = ['k-4-5-10-03','k-4-5-10-05'];
  assert.deepEqual(await evaluate((row,tag) =>
    [...document.querySelectorAll(row+' a')].map(n => n.getAttribute(tag)),row,tag),targets);
  const origin = () => evaluate((row,preview) => {
    const tr = document.querySelector(row), scroller = tr.closest('.ks-scroll,.zsk-scroll');
    scroller.scrollLeft = scroller.scrollWidth;
    return [tr.getBoundingClientRect().top,scroller.scrollLeft,preview ? location.href : history.state.ksTo];
  },row,preview);
  for (const id of targets) {
    const before = await origin();
    if (await evaluate(() => innerWidth === 320)) assert(before[1] > 0,'expected a horizontally scrolled table');
    await click(row+' a['+tag+'="'+id+'"]');
    if (preview) {
      await has('.ks-paper [data-ks-slot="'+id+'"]');
      assert.equal(await evaluate(() => location.href),before[2]);
      await click('.ks-origin');
    } else {
      await until(id => location.hash === '#'+id && !document.querySelector('#zskBack').hidden &&
        !!document.querySelector('.ks-back'),id);
      assert.equal(await evaluate(() => history.state.ksTo),before[2]);
      await click('#zskBack');
    }
    await has(row);
    await until((sel,[y,left]) => {
      const tr = document.querySelector(sel);
      return Math.abs(tr.getBoundingClientRect().top-y) <= 4 && tr.closest('.ks-scroll,.zsk-scroll').scrollLeft === left;
    },row,before);
  }
}
async function referenceTrip(module,sel,term,live = false) {
  phase = module+' → zhishiku '+term;
  await has(sel);
  await center(sel);
  await click(sel);
  await delay(150);
  const prior = await position(sel);
  const [id,slot,word,volume] = referenceCases[term];
  await search(term);
  const inspect = async () => {
    await has('.ks-dialog .ks-mark');
    assert(await evaluate((slot,word) => {
      const paper = document.querySelector('.ks-dialog .ks-paper'), mark = paper.querySelector('mark');
      return mark.closest('[data-ks-slot]').dataset.ksSlot === slot && mark.textContent === word &&
        !document.querySelector('.ks-dialog :is(.ks-tools,.ks-answer,.ks-blank,input,.ks-note)') &&
        !document.querySelector('.ks-dialog').innerText.includes('挖空已展开') && !!paper.querySelector('.ks-level-4');
    },slot,word));
  };
  assert.deepEqual(await evaluate(() => {
    const n = document.querySelector('.ks-hit'), [source,,,,id] = JSON.parse(n.dataset.key);
    return [source,id,n.querySelector('.ks-tag').textContent];
  }),['zhishiku',id,'公基知识大全 · '+volume]);
  await click('.ks-view');
  await inspect();
  await delay(70);
  if (term === '治安计时') await appendixLinks(true);
  if (term === '图5-16') assert(await evaluate(() => {
    const code = document.querySelector('.ks-dialog figcaption mark').closest('figure').querySelector('pre code');
    return code.textContent.includes('\n\n') && getComputedStyle(code).whiteSpace === 'pre';
  }));
  await click('.ks-exit');
  await chooseHit('zhishiku',id);
  await inspect();
  const start = requests.length;
  await click('.ks-primary');
  await has('.ks-back');
  assert.equal(await evaluate(() => document.querySelector('.ks-back').textContent),'← 返回 原题');
  if (sel === card) assert(await evaluate(() => document.querySelector('.ks-back').title.includes('T254')));
  if (live) {
    await until((slot,word) => {
      const win = document.querySelector('.ks-layer iframe')?.contentWindow;
      if (!win?.ZZReturnAnchor?.reader || !win.CSS.highlights.has('ks-word')) return false;
      const ranges = [...win.CSS.highlights.get('ks-word')];
      return ranges[0].startContainer.parentElement.closest('[data-ks-slot]').dataset.ksSlot === slot &&
        ranges.map(r => r.toString()).join('') === word;
    },slot,word);
    assert(await evaluate(() => {
      const w = document.querySelector('.ks-layer iframe').contentWindow;
      return !w.document.querySelector('.shell-clock,.shell-draw-toggle,.ta-note,.ta-hl,.ta-pop,.mn-layer,.mn-plus,.zsk-star,#zskContent a') &&
        !w.ZZMarginNotes && !w.ZZApi && !w.ZZAuth && !w.ZZShell && !/xingce|xc-[wl]-/i.test(sessionStorage.getItem('zz.ks.return.v1'));
    }));
    assert(!requests.slice(start).some(p => /^PUT |\/api\/modules\/zhishiku\//.test(p)));
  } else {
    await until(() => location.pathname === '/zhishiku' && location.search === '?book=zhishiku');
    assert.equal(await spot(),word);
    assert.equal(await evaluate(() => [...CSS.highlights.get('ks-word')][0].startContainer.parentElement
      .closest('[data-ks-slot]').dataset.ksSlot),slot);
    if (term === '治安计时') await appendixLinks(false);
    if (module === 'gongji' && term === '尔雅') {
      await delay(1800);
      assert(await evaluate(() => CSS.highlights.has('ks-word')));
      await delay(800);
      assert(!await evaluate(() => CSS.highlights.has('ks-word')));
    }
  }
  await click('.ks-back');
  const drift = await compare(sel,prior);
  if (sel === card) assert.equal(drift,0,'T254 reference trip');
  console.log('PASS',phase,live ? 'safe reader' : 'page','return drift',drift);
}

async function singleColumn(module) {
  await until(() => !!document.querySelector('.qz-opt,.mcq-opt,.gj-mcq-opt'));
  const result = await evaluate(() => {
    const groups = [...document.querySelectorAll('.gj-mcq-options,.mcq-options,.qz-opts')]
      .filter(g => g.getClientRects().length);
    let delta = 0;
    for (const g of groups) {
      const rows = [...g.querySelectorAll('.gj-mcq-opt,.mcq-opt,.qz-opt')].map(n => n.getBoundingClientRect());
      if (rows.length !== 4 || rows.some((r,i) => !r.height || (i && rows[i-1].bottom > r.top))) return null;
      for (const row of rows) delta = Math.max(delta,Math.abs(row.left - rows[0].left),Math.abs(row.width - rows[0].width));
    }
    return groups.length && { count:groups.length, delta };
  });
  assert(result?.count > 0 && result.delta === 0,module + ' options: ' + JSON.stringify(result));
  console.log('PASS',module,result.count,'four rows, option delta 0px');
}


async function golden(width,height) {
  await size(width,height);
  await go('/gongji?section=shengqing');
  await click('[data-gj-view="quiz"]');
  await has(card);
  await singleColumn('gongji');
  await center(card);
  if (!await evaluate(s => !!document.querySelector(s+' .gj-mcq-exp'),card)) await click('[data-gj-mcq-opt="gj-q-bs-254|C"]');
  await click(card+' .gj-mcq-stem');
  await has(card+' .gj-mcq-exp');
  await center(card);
  await delay(250);
  const before = await position(card);
  const count = requests.length;
  await type('《》');
  await delay(220);
  assert(!requests.slice(count).some(x => x.includes('knowledge-index')));
  await evaluate(() => {
    const n = document.querySelector('[role=combobox]');
    n.dispatchEvent(new CompositionEvent('compositionstart'));
    n.value = '尔';
    n.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
  });
  await press('Enter');
  await delay(200);
  assert(!requests.slice(count).some(x => x.includes('knowledge-index')));
  await evaluate(() => document.querySelector('[role=combobox]').dispatchEvent(new CompositionEvent('compositionend')));
  await search('《尔雅》');
  await delay(1000);
  assert.deepEqual(await position(card),before);
  const result = await evaluate(() => [...document.querySelectorAll('.ks-hit')].map(n => n.innerText));
  assert(result.length>=4 && result[0].includes('公基知识大全 · 常识') &&
    result.some(s => s.includes('省情概述')) && result.some(s => s.includes('排坑')),result.join(' '));
  assert(result.some(s => /T251.*题干/.test(s)) && result.some(s => /T263.*解析/.test(s)));
  assert(!requests.slice(count).some(x => x.includes('knowledge-preview')));
  await click('#ks-tab-1');
  assert.deepEqual(await evaluate(() => [...document.querySelectorAll('.ks-hit')].map(n =>
    JSON.parse(n.dataset.key)[0])),['zhishiku','zhishiku','gongji','gongji']);
  await chooseHit('gongji',oldRow);
  await has('.ks-dialog[open]');
  assert.deepEqual(await evaluate(() => {
    const q = s => document.querySelectorAll('.ks-dialog '+s).length;
    return [q('thead th'),q('tbody tr'),q('.ks-answer'),document.querySelector('.ks-paper mark').textContent];
  }),[2,13,0,'《尔雅》']);
  assert(await evaluate(() => document.querySelector('.ks-tools').hidden && !document.querySelector('.ks-tools').getClientRects().length));
  await press('Escape');
  await until(() => !document.querySelector('.ks-dialog'));
  assert.deepEqual(await position(card),before);
  assert(!requests.slice(count).some(x => x.startsWith('PUT ')));
  await chooseHit('gongji',oldRow);
  await has('.ks-dialog');
  await click('.ks-exit');
  await has('.ks-panel:not([hidden])');
  if (width===1440) {
    await chooseHit('gongji',oldRow);
    await has('.ks-primary');
    await click('.ks-primary');
  } else {
    await chooseHit('gongji',oldRow,'jump');
  }
  await has('.ks-back');
  assert.equal(await spot(),'《尔雅》');
  assert.equal(await evaluate(() => document.querySelector('.ks-back').textContent),'← 返回 单选 T254');
  const pulse = () => evaluate(() => {
    const r = CSS.highlights.get('ks-word').values().next().value.getBoundingClientRect();
    const b = document.querySelector('[data-gj-slot="gj-sq-u01-b100-r101:c1"]').getBoundingClientRect();
    return [r.top>0 && r.bottom<innerHeight && r.bottom>b.top && r.top<b.bottom,CSS.highlights.has('ks-glow')];
  });
  const a = await pulse();
  await until(prior => CSS.highlights.has('ks-glow') !== prior,a[1]);
  const b = await pulse();
  assert(a[0] && b[0]);
  assert.notEqual(a[1],b[1]);
  await delay(2200);
  assert(await evaluate(() => !document.querySelector('.ks-word') && !CSS.highlights.has('ks-word')));
  await click('.ks-back');
  const drift = await compare(card,before);
  assert.equal(drift,0,'T254 lecture trip');
  assert(!requests.slice(count).some(restricted));
  console.log('PASS T254',width,height,'13 rows, no preset blanks, pulse, return drift',drift);
  await referenceTrip('gongji',card,width === 1440 ? '治安计时' : '尔雅');
}
const xh = '中央经济工作会议';
const quiz = 'article[data-qz-qid]';
const returned = () => until(() => !!document.querySelector('input[role=combobox]') && !document.querySelector('.ks-layer,.ks-return'));
async function cross() {
  await size(1280,800);
  await go('/gongji?section=shengqing');
  await click('[data-gj-view="quiz"]');
  await has(card);
  await center(card);
  await click(card+' .gj-mcq-stem');
  const prior = await position(card);
  await search(xh);
  await chooseHit('zhengzhi','u-23-b-1','jump');
  await until(() => location.pathname === '/zhengzhi' && document.querySelector('.ks-back')?.textContent);
  assert.equal(await spot(),xh);
  assert(await evaluate(() => CSS.highlights.get('ks-word').values().next().value.startContainer.parentElement.closest('[data-xh-block]').dataset.xhBlock==='u-23-b-1'));
  await click('.ks-back');
  const drift = await compare(card,prior);
  await go('/zhengzhi');
  await click('#chipXh');
  await click('#chipWrong');
  const mcq = '[data-mcq-card="mcq-1-1"]';
  await center(mcq);
  await singleColumn('zhengzhi');
  await click(mcq);
  const p = await position(mcq);
  await search('尔雅');
  await chooseHit('gongji',oldRow,'focus');
  await press('Enter');
  await has('.ks-dialog');
  await press('Escape');
  await press('Escape');
  await search('尔雅');
  await chooseHit('gongji',oldRow,'focus');
  await press('ArrowDown');
  await press('ArrowUp');
  await press('Enter',8);
  await until(() => location.pathname === '/gongji' && !!document.querySelector('.ks-back'));
  assert.equal(await spot(),'《尔雅》');
  await evaluate(() => history.back());
  const d2 = await compare(mcq,p);
  assert(await evaluate(() => document.body.matches('.hide-xh.wrong-only')));
  console.log('PASS public books, keyboard, browser back, drift',drift,d2);
  await referenceTrip('zhengzhi',mcq,'年内施行日');
}
async function normal(module,sel,term='尔雅') {
  await go('/'+module);
  await has(sel);
  await center(sel);
  await click(sel);
  const before = await position(sel);
  const start = requests.length;
  await search(term);
  if (term === xh) await chooseHit('zhengzhi','u-23-b-1','jump');
  else await chooseHit('gongji',oldRow,'jump');
  await has('.ks-back');
  const value = await spot();
  assert(value && !value.includes('undefined'));
  await click('.ks-back');
  const drift = await compare(sel,before);
  assert(!requests.slice(start).some(restricted));
  console.log('PASS',module,'return drift',drift);
  if (module === 'moni') await referenceTrip(module,sel,'尔雅');
}
// A blank in the header (outside the matched row) changes the entire table's preview.
async function previewBlanks() {
  const key = 'gongji_study_guest_blanks_v2';
  const previous = await evaluate(k => localStorage.getItem(k),key);
  await go('/gongji?section=shengqing');
  await click('[data-gj-view="unit"]');
  await click('#gjGlobalEditBtn');
  await createGongjiBlank('gj-sq-u01-b100-r100:c1','要点');
  await click('#gjGlobalEditBtn');
  await go('/moni');
  await has(quiz);
  await search('尔雅');
  await chooseHit('gongji',oldRow);
  await has('.ks-tools:not([hidden]) button');
  await click('.ks-tools button');
  await has('.ks-paper thead .ks-blank');
  console.log('PASS /moni → /gongji 13-row table toolbar on header-only private blank');
  await press('Escape');
  await press('Escape');
  await search('全部理论和实践的鲜明主题');
  await chooseHit('zhengzhi','u-1-b-0');
  await has('.ks-tools:not([hidden]) button');
  await click('.ks-tools button');
  await has('.ks-blank');
  console.log('PASS /moni → /zhengzhi original tool and presets');
  await press('Escape');
  await evaluate((k,v) => v == null ? localStorage.removeItem(k) : localStorage.setItem(k,v),key,previous);
}

async function practiceTrips() {
  for (const [term,id,sel] of [
    ['天下名丘有五','gj-sq-pk31','[data-gj-pk-card="gj-sq-pk31"]'],
    ['地域称呼早于唐代','gj-sq-pk31','[data-gj-pk-card="gj-sq-pk31"] .gj-pk-search'],
    ['贞观时期设置河北道','gj-q-bs-251','[data-gj-mcq-card="gj-q-bs-251"]'],
  ]) {
    await go('/moni');
    await has(quiz);
    await center(quiz);
    await click(quiz);
    const before = await position(quiz);
    await search(term);
    await chooseHit('gongji',id,'jump');
    await has('.ks-back');
    assert.equal(await spot(),term);
    assert(await evaluate(s => document.querySelector(s)?.closest('.gj-practice')
      ?.querySelector('[aria-expanded=true]') != null,sel));
    await click('.ks-back');
    assert.equal(await compare(quiz,before),0);
  }
  console.log('PASS cross-book practice destinations, expanded panels and exact return');
}

// /moni → 排坑 → 讲义。两个返回入口分别回到自己的来源，不能互相消耗。
async function pitTrips() {
  const start = requests.length;
  await size(1440,900);
  await go('/moni');
  const gjState = await evaluate(() => localStorage.getItem('gongji_study_guest'));
  await has(quiz);
  await center(quiz);
  await click(quiz);
  const before = await position(quiz);
  await search('党的建设是中国共产党在中国革命中的三大法宝');
  await chooseHit('gongji','gj-zz-pk25','jump');
  await has('.ks-back');
  await spot();
  const pit = '[data-gj-pk-card="gj-zz-pk25"]';
  const link = pit+' [data-gj-jump-quote^="《论联合政府》"]';
  const panel = '[data-gj-practice-toggle="gj-zz-u01:pk"]';
  await has(pit);
  if (!await evaluate(s => !!document.querySelector(s),link)) await click('[data-gj-pk-judge-ok=gj-zz-pk25]');
  await has(link);
  await click(pit+' [data-tri="?"]');
  await selectText('gj-zz-u01-b02-r03:c2','《论联合政府》');
  await saveNote('amber','排坑跳转前的原文批注');
  await delay(250);
  const tap = async (s,dx=0) => {
    const [x,y,hit] = await evaluate(s => {
      const n = document.querySelector(s), r = n.getBoundingClientRect();
      const x = r.x+r.width/2, y = r.y+r.height/2;
      return [x,y,n.contains(document.elementFromPoint(x,y))];
    },s);
    assert(hit,'blocked '+s);
    await drag([x,y],[x+dx,y]);
  };
  const outer = () => evaluate(() => sessionStorage.getItem('zz.ks.return.v1'));
  const ticket = await outer();
  assert(ticket);
  const back = '.ks-local-back';
  const recall = async (s,prior,dx=0) => {
    await tap(back,dx);
    await has(s+'.gj-jump-flash');
    await delay(210);
    assert.deepEqual(await position(s),prior);
    assert(await evaluate(() => !document.querySelector('.ks-local-return') && !!document.querySelector('.ks-back')));
    assert.equal(await outer(),ticket);
  };
  for (const width of [1440,1280,900,390,320]) {
    await size(width,width<500 ? 844 : 900);
    const drawing = width === 900;
    if (drawing) await click('.shell-draw-toggle');
    await delay(200);
    await center(link);
    const prior = await position(pit);
    await tap(link,drawing ? 4.9 : 0);
    await until(() => {
      const n = document.querySelector('[data-gj-slot="gj-zz-u01-b02-r03:c2"] .gj-span-flash');
      const r = n?.getBoundingClientRect();
      return n?.textContent === '《论联合政府》（1945，三大优良作风）' && Math.abs(r.y+r.height/2-innerHeight/2)<2;
    });
    assert.equal((await position(back)).text,'← 返回排坑第 2 题');
    assert(await evaluate(() => {
      const boxes = ['.ks-local-return','.ks-return','#gjFabTop'].map(s=>document.querySelector(s).getBoundingClientRect());
      return document.documentElement.scrollWidth <= innerWidth && boxes.every((r,i) =>
        r.width && r.height && r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight &&
        boxes.slice(i+1).every(b=>r.bottom<=b.top || r.top>=b.bottom || r.right<=b.left || r.left>=b.right));
    }),'return controls overlap at '+width);
    await recall(pit,prior,drawing ? 4.9 : 0);
    await has(panel+'[aria-expanded=true]');
    await has(pit+' [data-tri="?"][aria-pressed=true]');
    if (drawing) {
      assert(await evaluate(() => document.body.classList.contains('shell-drawing') && !document.querySelector('.shell-draw-path')));
      await click('.shell-draw-toggle');
    }
  }
  await size(1440,900);
  await center(link);
  await click(link);
  await tap('.ks-local-dismiss');
  assert(!await evaluate(() => !!document.querySelector('.ks-local-return')));
  assert.equal(await outer(),ticket);

  // Repeated clicks reuse one chip. Rebuild the source after closing both panels and switching sections.
  const first = '[data-gj-pk-card="gj-zz-pk01"]';
  const firstLink = first+' [data-gj-jump-block]';
  if (!await evaluate(s => !!document.querySelector(s),firstLink)) await click('[data-gj-pk-reveal="gj-zz-pk01"]');
  await click(link);
  await click(link);
  await center(firstLink);
  const prior = await position(first);
  await click(firstLink);
  assert.equal(await evaluate(() => document.querySelectorAll('.ks-local-return').length),1);
  assert.equal((await position(back)).text,'← 返回排坑第 1 题');
  await click(panel);
  await click('[data-gj-unit-toggle="gj-zz-u01"]');
  await click('[data-gj-section="falv"]');
  await has('[data-gj-unit-toggle="gj-fl-u01"]');
  await recall(first,prior);
  await has(panel+'[aria-expanded=true]');

  await openNotes();
  await evaluate(() => {
    const row = [...document.querySelectorAll('.mn-row')].find(n => n.textContent.includes('排坑跳转前的原文批注'));
    row.querySelector('.mn-locate').click();
  });
  assert.equal((await position(back)).text,'← 返回原位');
  assert.notEqual((await position(first)).y,prior.y);
  await tap(back);
  assert.deepEqual(await position(first),prior);
  assert.equal(await outer(),ticket);

  // A reference from a different unit in the same continuous chapter.
  await evaluate(() => document.querySelector('[data-gj-unit-toggle="gj-zz-u03"][aria-expanded=false]')?.click());
  await click('[data-gj-practice-toggle="gj-zz-u06:pk"]');
  const other = '[data-gj-pk-card="gj-zz-pk36"]';
  await click('[data-gj-pk-judge-ok=gj-zz-pk36]');
  await delay(220);
  await center(other);
  const source = await position(other);
  await click(other+' [data-gj-jump-block]');
  await has('[data-gj-slot="gj-zz-u05-b100-r110:c1"] .gj-span-flash');
  await recall(other,source);
  await click(link);
  await click('[data-gj-view="quiz"]');
  assert(!await evaluate(() => !!document.querySelector('.ks-local-return')));
  await click('.ks-back');
  assert.equal(await compare(quiz,before),0);
  await evaluate(v => v == null ? localStorage.removeItem('gongji_study_guest') : localStorage.setItem('gongji_study_guest',v),gjState);
  assert(!requests.slice(start).some(restricted));
  console.log('PASS nested pit returns 1440/1280/900/390/320, pen, latest, close, cross-unit/section, quiz, drift 0');
}

async function mobile() {
  await size(390,844);
  await go('/gongji?section=shengqing');
  await click('[data-gj-view="quiz"]');
  await has(card);
  await center(card);
  await click(card);
  await search('尔雅');
  const inBounds = () => evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('.ks-panel:not([hidden]),.ks-dialog,.ks-return')].every(n =>
      n.getBoundingClientRect().left>=0 && n.getBoundingClientRect().right<=innerWidth));
  assert(await inBounds());
  await press('Tab');
  await press('ArrowRight');
  assert(await evaluate(() => document.getElementById('ks-tab-1').getAttribute('aria-selected')==='true'));
  await chooseHit('gongji',oldRow);
  await has('.ks-mark');
  assert(await inBounds());
  await click('.ks-primary');
  assert.equal(await spot(),'《尔雅》');
  assert(await inBounds());
  await click('.ks-back');
  await has(card+'.ks-arrived');
  await size(320,844);
  await referenceTrip('gongji',card,'治安计时');
  await size(1280,800);
  console.log('PASS mobile toolbar/preview/capsule and horizontally scrolled appendix links');
}

const openLayer = async (term='尔雅') => {
  await search(term);
  await click('.ks-jump');
  await has('.ks-layer[open] iframe');
  await until(() => {
    const frame = document.querySelector('.ks-layer iframe')?.contentWindow;
    return frame?.ZZReturnAnchor?.reader && (frame.document.querySelector('.ks-word') || frame.CSS.highlights.has('ks-word')) &&
      !frame.document.querySelector('.shell-clock');
  });
  assert(await evaluate(() => !document.querySelector('.ks-layer iframe').contentWindow.location.search.includes('kt=')));
};
const order = () => evaluate(() => [...document.querySelectorAll('article[data-qz-qid]')].map(n =>
  [n.dataset.qzQid,n.querySelector('[data-qz-opt][aria-pressed=true]')?.dataset.qzOpt,n.querySelector('.qz-flag-btn')?.getAttribute('aria-pressed')]));
const elapsed = () => evaluate(() => ZZShell.timer.get().elapsedMs);
async function liveExams() {
  await go('/chongci');
  await click('.cc-paper-actions button');
  await has(quiz);
  await singleColumn('chongci');
  await click(quiz+' [data-qz-opt="B"]');
  await click(quiz+' [data-qz-act="flag"]');
  const original = await order(), clock = await elapsed();
  await referenceTrip('chongci',quiz,'图5-16',true);
  assert.deepEqual(await order(),original);
  const count = requests.length;
  await openLayer();
  await delay(1150);
  assert(await evaluate(() => document.querySelector('.ks-clock').textContent.includes('剩余')));
  assert.equal(requests.slice(count).filter(x => /^PUT /.test(x)).length,0);
  await click('.ks-back');
  await returned();
  assert.deepEqual(await order(),original);
  assert((await elapsed()) - clock >= 1000);
  await evaluate(() => ZZShell.timer.pause());
  const pause = await elapsed();
  await openLayer(xh);
  assert.equal(await elapsed(),pause);
  await click('.ks-dismiss');
  assert(await evaluate(() => !!document.querySelector('.ks-layer')));
  await click('.ks-layer .ks-exit');
  await returned();
  assert.equal(await elapsed(),pause);
  await evaluate(() => ZZShell.timer.start());
  await openLayer();
  // Fast-forward only the disposable page's wall clock through the real timeout.
  await evaluate(() => { const now = Date.now; Date.now = () => now()+7200000; });
  await has('.score-dialog[open]');
  assert(await evaluate(() => !document.querySelector('.ks-layer') && document.querySelectorAll('.score-dialog').length===1));
  await click('.score-dialog-actions button');
  await openLayer();
  await click('.ks-back');
  await returned();
  assert(await evaluate(() => !!document.querySelector('.qz-report')));
  console.log('PASS exam running/paused/auto-submit/review',original.length,'questions');

  await evaluate(() => localStorage.setItem('moni_study_guest',JSON.stringify({mix:{plan:{falv:24},include:{},onlyUnfinished:true}})));
  await go('/moni?view=brush&from=mix');
  await has(quiz);
  const sel = await evaluate(() => {
    const q = document.querySelectorAll('article[data-qz-qid]')[17];
    return 'article[data-qz-qid="'+q.dataset.qzQid+'"]';
  });
  await center(sel);
  await click(sel+' [data-qz-opt="A"]');
  await click(sel+' [data-qz-act="flag"]');
  await center(sel);
  const initial = await order(), before = await position(sel);
  await openLayer();
  await evaluate(() => history.back());
  const drift = await compare(sel,before);
  assert.deepEqual(await order(),initial);
  console.log('PASS random paper #18, answer, flag, order and drift',drift);
}

const clean = async () => {
  const dirty = await evaluate(() => /北宋行测文理|xc-[wl]-\d+|\/xingce\b|data-value="xingce"/i
    .test(document.documentElement.outerHTML + location.href + sessionStorage.getItem('zz.ks.return.v1')));
  assert(!dirty,'protected content exposed');
};
async function wrongAnswers() {
  await go('/moni');
  const ids = await evaluate(() => [...document.querySelectorAll('article[data-qz-qid]')].slice(0,14).map(x => x.dataset.qzQid));
  assert(ids.length>11);
  await evaluate(ids => {
    const wrong = Object.fromEntries([...ids,'xc-w-110'].map((k,i) => [k,{n:1,l:200-i,f:100,cleared:false}]));
    localStorage.setItem('moni_study_guest',JSON.stringify({v:1,wrong}));
    localStorage.setItem('gongji_study_guest',JSON.stringify({mcqs:{'gj-q-bs-004':{ok:false,t:250}}}));
  },ids);
  await go('/cuoti?mode=list&src=xingce&q=xc-w-110&kback=bad&kt=bad');
  await clean();
  await click('#pager button:last-child');
  const second = await evaluate(() => 'section[data-review-key="'+document.querySelector('[data-review-key]').dataset.reviewKey+'"]');
  await delay(450);
  await center(second);
  await delay(150);
  await click(second);
  const before = await position(second);
  await search('尔雅');
  assert.deepEqual(await position(second),before);
  await chooseHit('gongji',oldRow,'jump');
  assert.equal(await spot(),'《尔雅》');
  await click('.ks-back');
  const drift = await compare(second,before);
  assert(await evaluate(() => document.querySelector('#pager').innerText.includes('2 /')));
  await referenceTrip('cuoti',second,'尔雅');
  await click('#single');
  await click('[data-value="gongji"]');
  await click('.qz-opts input');
  await singleColumn('cuoti');
  await openLayer();
  await click('.ks-back');
  await returned();
  assert(await evaluate(() => !!document.querySelector('.qz-opts input:checked')));
  await go('/moni?view=wrongbook');
  await click('[data-qz-act="wb-redo-all"]');
  await has('.qz-wb-redo');
  const old = await order();
  await openLayer();
  await click('.ks-back');
  await returned();
  assert.deepEqual(await order(),old);
  console.log('PASS review p2, half-selected multi, wrong redo and drift',drift);
}
async function api(path, body, cookie='', method='POST') {
  const res = await fetch(base+path,{method,headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert(res.ok,path+' '+res.status);
  return {data:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]};
}
async function auth(cookie) {
  await send('Network.clearBrowserCookies');
  if (cookie) await send('Network.setCookie',{url:base,name:'zz_sid',value:cookie.split('=')[1],httpOnly:true});
}
async function checkModules(cookie = '',granted = false) {
  const {data:{modules}} = await api('/api/modules',undefined,cookie,'GET');
  assert.deepEqual(modules.map(m => m.id),granted ? grantedIds : publicIds);
  const book = modules.find(m => m.id === 'zhishiku');
  assert.deepEqual([book.route,book.title,book.order,book.stats],['/zhishiku','公基知识大全',25,[]]);
}

const drag = async (from,to) => {
  const mouse = (type,p) => send('Input.dispatchMouseEvent',{type,x:p[0],y:p[1],button:'left',
    buttons:type === 'mouseReleased' ? 0 : 1,clickCount:1});
  await mouse('mousePressed',from);
  await mouse('mouseMoved',to);
  await mouse('mouseReleased',to);
};
async function bookshelf(member,password) {
  phase = 'bookshelf';
  await size(1440,960);
  const start = requests.length;
  const key = 'zz.hub.homeOrder'+(member ? '.'+member.data.user.id : '');
  const order = () => evaluate(() => [...document.querySelectorAll('#hubGrid .hub-card')].map(n=>n.dataset.moduleId));
  const overview = () => evaluate(() => document.querySelector('#hubOverview .hub-overview-head span').textContent);
  const load = async n => {
    await send('Page.navigate',{url:base+'/'});
    await until(n => location.pathname === '/' && document.readyState === 'complete' &&
      document.querySelectorAll('#hubGrid .hub-card').length === n,n);
    await evaluate(async () => { await document.fonts.ready; });
  };
  const ids = member ? grantedIds : publicIds, legacy = ids.filter(id => id !== 'zhishiku');
  if (member) await api('/api/prefs',{prefs:{homeOrder:legacy}},member.cookie,'PUT');
  // Obtain a real progress baseline with just the previous catalog. All state
  // and progress requests still go to the disposable server.
  const {identifier} = await send('Page.addScriptToEvaluateOnNewDocument',{source:
    '('+function () {
      const get = window.fetch;
      window.fetch = async (url,...args) => {
        const r = await get.call(window,url,...args);
        if (url !== '/api/modules') return r;
        const data = await r.json();
        data.modules = data.modules.filter(m => m.id !== 'zhishiku');
        return Response.json(data);
      };
    }+')()'});
  await load(legacy.length);
  const prior = await overview();
  await send('Page.removeScriptToEvaluateOnNewDocument',{identifier});
  if (!member) await evaluate((k,previous) => localStorage.setItem(k,JSON.stringify(previous)),key,legacy);
  await load(ids.length);
  const before = [...legacy,'zhishiku'];
  assert.deepEqual(await order(),before);
  assert.equal(await overview(),prior);
  const card = '[data-module-id="zhishiku"]';
  assert(await evaluate(s => {
    const n = document.querySelector(s);
    return n.classList.contains('is-book') && n.querySelector('a.face.book')?.getAttribute('href') === '/zhishiku' &&
      n.querySelector('.hub-reading').textContent === '6 卷 · 844 词条' &&
      !n.querySelector('.hub-retry,.hub-meter,.hub-detail *,progress') && !window.ZZModuleProgress.zhishiku;
  },card));
  await evaluate(s => document.querySelector(s+' .hub-card-grip').focus(),card);
  await press('ArrowLeft',1);
  const moved = [...legacy.slice(0,-1),'zhishiku',legacy.at(-1)];
  assert.deepEqual(await order(),moved);
  await delay(200);
  const [grip,other] = await evaluate(s => {
    const mid = el => {
      const r = el.getBoundingClientRect();
      return [r.left+r.width/2,r.top+r.height/2];
    };
    const n = document.querySelector(s);
    n.scrollIntoView({block:'center',behavior:'instant'});
    return [mid(n.querySelector('.hub-card-grip')),mid(n.previousElementSibling.querySelector('.face'))];
  },card);
  await drag(grip,other);
  const expected = [...legacy.slice(0,-2),'zhishiku',...legacy.slice(-2)];
  assert.deepEqual(await order(),expected);
  assert.deepEqual(await evaluate(k => JSON.parse(localStorage.getItem(k)),key),expected);
  if (member) {
    await until(async expected => {
      const {prefs} = await (await fetch('/api/prefs')).json();
      return JSON.stringify(prefs.homeOrder) === JSON.stringify(expected);
    },expected);
    await evaluate(k => localStorage.removeItem(k),key);
    const fresh = await api('/api/login',{username:member.data.user.username,password});
    await auth(fresh.cookie);
  }
  await load(ids.length);
  assert.deepEqual(await order(),expected);
  assert.equal(await overview(),prior);
  assert.deepEqual(requests.slice(start).filter(newBookRequest),[]);
  console.log('PASS',member ? 'member new session' : 'guest','book cover, drag, keyboard, stored order, no reference requests, unchanged',prior);
}
async function idleSearch(ids) {
  for (const id of ids) {
    const start = requests.length;
    await go('/'+id);
    await type('……《》');
    await evaluate(() => {
      const n = document.querySelector('input[role=combobox]');
      n.dispatchEvent(new CompositionEvent('compositionstart'));
      n.value = '尔';
      n.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
    });
    await delay(190);
    assert.deepEqual(requests.slice(start).filter(newBookRequest),[],id);
    assert(!await evaluate(() => !!window.ZZKnowledgeIndex));
  }
  console.log('PASS idle, punctuation and IME, zero reference requests',ids.join(','));
}

const volumeRequests = from => requests.slice(from).filter(s => s.includes('/data/zhishiku/')).map(s => s.split('/').at(-1));
async function browseBook() {
  await size(1280,800);
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  const start = requests.length;
  await go('/zhishiku?book=zhishiku&ks=1&ku=k-a-1-04-05&kb=k-a-1-04-05-b01&kr=k-a-1-04-05-b01-r07&kc=0');
  const row = '[data-zsk-row="k-a-1-04-05-b01-r07"]';
  await has(row);
  assert.deepEqual(volumeRequests(start),['manifest.json','vol06.json']);
  await click(row+' [data-zsk-to="k-4-5-10-03"]');
  await until(() => location.hash === '#k-4-5-10-03');
  assert.deepEqual(volumeRequests(start),['manifest.json','vol06.json','vol04.json']);
  await click('#zskBack');
  await until(() => document.querySelector('#zskBack').hidden);
  assert.deepEqual(volumeRequests(start),['manifest.json','vol06.json','vol04.json']);
  await evaluate(() => { location.hash = 'k-5'; });
  await has('#k-5');
  for (const id of ['k-5-4','k-5-1-02']) {
    await until(id => !!document.querySelector('#zskContent [data-zsk-to="'+id+'"]'),id);
    await click('#zskContent [data-zsk-to="'+id+'"]');
    await until(id => location.hash === '#'+id && document.getElementById(id)?.getBoundingClientRect().top > 0 &&
      document.getElementById(id).getBoundingClientRect().top < 100,id);
    await click('#zskBack');
    await until(() => document.querySelector('#zskBack').hidden);
  }
  assert.deepEqual(volumeRequests(start),['manifest.json','vol06.json','vol04.json','vol05.json']);
  const catalog = (await api('/data/zhishiku/manifest.json',undefined,'','GET')).data;
  const headings = catalog.sections.flatMap(s => s.toc);
  const chapters = headings.filter(h => h.level === 3).map(h => h.id);
  const files = await Promise.all(catalog.sections.map(s => api('/data/zhishiku/'+s.file,undefined,'','GET')));
  const expected = files.flatMap(f => f.data.units.flatMap(u => [...u.lead,u].flatMap(n => n.blocks)));
  const index = globalThis.ZZKnowledgeIndex, texts = new Map();
  for (const [i,{data}] of files.entries()) for (const unit of data.units) {
    const entries = index.project(index.source('zhishiku'),catalog.sections[i],unit);
    for (const e of entries) for (const f of e.fields) texts.set(f.slot,f.plain);
  }
  await go('/zhishiku#k-1');
  await has('#k-1');
  const all = [];
  for (let i=0;i<chapters.length;i+=18) {
    const group = await evaluate(async chapters => {
      const result = [], page = document.querySelector('#zskContent');
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      for (const id of chapters) {
        for (let n=0;page.dataset.zskChapter!==id && n<90;n++) await frame();
        if (page.dataset.zskChapter !== id) throw Error('Missing chapter '+id);
        await frame(); await frame();
        const select = q => [...page.querySelectorAll(q)];
        if (document.documentElement.scrollWidth>innerWidth || page.querySelector('input,textarea,.gj-mcq,.gj-blank,.gj-paikeng,.qz-card')) {
          throw Error('Unexpected control or overflow '+id);
        }
        const slots = select('[data-ks-slot]');
        if (slots.some(n => /(?:[A-Z]|\d+)(?:\.\d+){2,}|^来源|\{\{|\]\(|\*\*|(?:单选|多选|选择|填空)题/.test(n.textContent))) {
          throw Error('Unexpected markup or question '+id);
        }
        result.push({
          ids:select('[id]:not(figure)').map(n => n.id),
          figures:select('figure').map(n => n.id),
          units:select('article').length,rows:select('tbody tr').length,tables:select('table').length,
          groups:select('ol').length,items:select('ol > li').length,notes:select('aside.zsk-note').length,
          codes:select('figure pre code').map(n => n.textContent),
          links:select('a[data-zsk-to]').map(n => n.getAttribute('href').slice(1)),
          cites:select('a[href^="http"]').length,
          slots:slots.map(n => [n.dataset.ksSlot,n.textContent])
        });
        page.querySelector('.zsk-next')?.click();
      }
      return result;
    },chapters.slice(i,i+18));
    all.push(...group);
  }
  const sum = name => all.reduce((n,chapter) => n+chapter[name],0);
  const ids = all.flatMap(c => c.ids), links = all.flatMap(c => c.links), codes = all.flatMap(c => c.codes);
  assert.deepEqual(ids,headings.map(h => h.id));
  assert.deepEqual(all.flatMap(c => c.figures),expected.filter(b => b.type === 'figure').map(b => b.anchor));
  assert.deepEqual(codes,expected.filter(b => b.type === 'figure').map(b => b.text));
  assert.deepEqual(links,expected.flatMap(b => Object.values(b.deco || {}).flatMap(d =>
    (d.links || []).filter(l => l.to).map(l => l.to))));
  const targets = new Set(ids);
  assert(links.every(id => targets.has(id)));
  assert.equal(texts.size,13290);
  for (const [slot,value] of all.flatMap(c => c.slots)) {
    assert.equal(value,texts.get(slot),slot+' search/DOM mismatch');
    texts.delete(slot);
  }
  assert.equal(texts.size,0);
  assert.deepEqual([all.length,sum('units'),sum('tables'),sum('rows'),sum('groups'),sum('items'),sum('notes'),
    codes.length,links.length,sum('cites')],[131,844,316,1742,537,2765,182,19,716,0]);
  await clean();
  await checkV2Layout();
  await send('Emulation.setEmulatedMedia',{features:[]});
  console.log('PASS reference 06 → 04, 131 chapters, 844 units, 316 tables, 537 lists, 2765 items, 19 exact figures, 716 resolved links');
}

async function checkV2Layout() {
  const measure = [];
  for (const width of [1366,1048,390,320]) {
    await size(width,width > 960 ? 768 : 844);
    await go('/zhishiku#k-1-1-01-05');
    await has('article#k-1-1-01-05');
    const {heights,sidebar} = await evaluate(async () => {
      await document.fonts.ready;
      const page = document.querySelector('#zskContent');
      if (getComputedStyle(page).backgroundColor !== 'rgb(255, 255, 255)' ||
          getComputedStyle(page.querySelector('h2')).backgroundColor !== 'rgb(219, 221, 220)' ||
          document.documentElement.scrollWidth > innerWidth) throw Error('Paper or width');
      const heights = ['十个明确','十四个坚持'].map((name,i) => {
        const article = document.getElementById('k-1-1-01-0'+(i+5));
        const h = article.querySelector('h4'), list = article.querySelector('ol');
        if (!h.textContent.endsWith(name) || getComputedStyle(h).textAlign !== 'center' ||
            list.children.length !== [10,14][i] || list.scrollWidth > list.clientWidth) throw Error(name);
        return Math.ceil(list.getBoundingClientRect().bottom-h.getBoundingClientRect().top);
      });
      return {heights,sidebar:document.getElementById('zskSidebar').offsetWidth};
    });
    assert.equal(sidebar,width > 960 ? 288 : 0);
    assert(heights.every(h => h > 0 && h <= (width > 960 ? 520 : 760)),width+' '+heights);
    measure.push([width,...heights]);
  }
  await click('#zskToggleToc');
  await has('#zskSidebar:not([hidden]) [data-zsk-go="k-1-1-01-05"][aria-current]');
  await press('Escape');
  await has('#zskSidebar[hidden]');
  await size(1366,768);
  await go('/zhishiku#fig-5-01');
  await until(() => Math.abs(document.getElementById('fig-5-01')?.getBoundingClientRect().top-70) < 1);
  const edges = await evaluate(() => {
    const rows = new Map();
    for (const n of document.querySelectorAll('#fig-5-01 code > span')) {
      const {x,width,y} = n.getBoundingClientRect();
      rows.set(Math.round(y),x+width);
    }
    return [...rows.values()];
  });
  assert.equal(edges.length,10);
  assert.equal(new Set(edges).size,1,'diagram right edges');
  for (const [id,term] of [['k-2-3-02-01','做强做优做大实体经济》分十五则'],['k-2-1-01-02','执政考验'],
    ['k-1-1-03-p01','民主集中制的含义与运用'],['k-2-3-02-p01','产业升级与产业转移的时空统筹']]) {
    await evaluate(id => { location.hash = id; },id);
    await until((id,term) => document.getElementById(id)?.textContent.includes(term) &&
      Math.abs(document.getElementById(id).getBoundingClientRect().top-70) < 1 &&
      document.querySelector('#zskTree [aria-current]')?.dataset.zskGo === id,id,term);
  }
  await go('/zhishiku#k-5-1-02');
  await has('#k-5-1-02');
  assert.equal(await evaluate(() => document.querySelectorAll('li a.zsk-link > strong').length),15);
  await clean();
  console.log('PASS V2 titles, new points, figure anchor, dense group heights [width,10,14]',measure);
}

const studyUnit = 'k-4-1-06-02', studyPara = studyUnit+'-b01', studyCell = 'k-4-1-06-04-b02-r01:c1';
const star = '[data-zsk-star="'+studyUnit+'"]';
const studyKey = user => 'zhishiku_study_'+(user ? 'user_'+user.id : 'guest');
const stateOf = key => evaluate(k => JSON.parse(localStorage.getItem(k)),key);
async function bookReturn() {
  await go('/zhishiku#'+studyUnit);
  const origin = 'article[data-zsk-unit="'+studyUnit+'"]';
  await has(origin);
  await center(origin);
  await click(origin);
  await delay(250);
  const before = await position(origin);
  await search('尔雅');
  assert(await evaluate(() => {
    const hits = [...document.querySelectorAll('.ks-hit')].map(n => n.dataset.key);
    return !document.querySelector('.ks-filters') && hits.length === new Set(hits).size &&
      hits.filter(k => JSON.parse(k)[0] === 'zhishiku').length === 2 &&
      document.querySelector('.ks-list').innerText.includes('本模块 · 2');
  }));
  await chooseHit('gongji',oldRow,'jump');
  assert.equal(await spot(),'《尔雅》');
  assert.equal(await evaluate(() => document.querySelector('.ks-back').textContent),'← 返回 原位置');
  await click('.ks-back');
  const outward = await compare(origin,before);
  await search('图5-16');
  await click('.ks-jump');
  assert.equal(await spot(),'图5-16');
  await click('.ks-back');
  console.log('PASS reference as search host, unique results, cross-book and local return drift',outward,await compare(origin,before));
}

async function legacyStudy() {
  const key = studyKey(), from = studyUnit+'-b02-r07:c1', to = studyUnit+'-b02:i7';
  const prefix = 'zhishiku:k-4-1-06:';
  await evaluate((key,state) => localStorage.setItem(key,JSON.stringify(state)),key,{
    v:1,bookmarks:{[studyUnit]:{on:true,t:123}},
    marks:{[from]:[
      {id:'old-note',t:123,kind:'note',start:0,end:4,q:'《尔雅》',note:'旧表批注'},
      {id:'ambiguous',t:124,kind:'hl',c:0,start:16,end:22,q:'《说文解字》'}
    ]},
    drawings:{[prefix+from]:[{id:'old-ink',v:2,anchor:'R',t:123,pts:[[.02,6],[.05,7]]}]},
    inkAnchors:{'old-ink':{slot:from,at:1,width:600,height:25,x:24,y:12,w:16,h:16}}
  });
  await go('/zhishiku?book=zhishiku#'+studyUnit);
  await has(star+'[aria-pressed="true"]');
  await has('[data-zsk-ink="'+to+'"] .shell-draw-path');
  await noteAt(to,'《尔雅》','旧表批注');
  await click(star);
  const saved = await stateOf(key);
  assert.deepEqual(saved.marks[from].map(m => m.id),['ambiguous']);
  assert.deepEqual(saved.marks[to].map(m => [m.id,m.start,m.note]),[['old-note',3,'旧表批注']]);
  assert.equal(saved.drawings[prefix+to][0].id,'old-ink');
  assert.equal(saved.inkAnchors['old-ink'].at,4);
  assert(!await evaluate(() => !!document.querySelector('[data-mark-id="ambiguous"]')));
  console.log('PASS legacy bookmark, quote and ink from old table to list, ambiguous quote preserved');
}

// No chapter in this release uses the optional level. Inject it only into
// this document's two fetch responses and leave the shipped content intact.
async function optionalSection() {
  const {identifier} = await send('Page.addScriptToEvaluateOnNewDocument',{source:
    '('+function () {
      const get = window.fetch;
      const section = {id:'k-1-1-01-s01',parent:'k-1-1-01',title:'第一节　专题导读',kind:'section',level:4};
      window.fetch = async function (url,...args) {
        const res = await get.call(this,url,...args);
        if (!/^\/data\/zhishiku\/(manifest|vol01)\.json$/.test(url)) return res;
        const data = await res.json();
        if (data.sections) {
          const toc = data.sections[0].toc;
          for (const h of toc) if (h.parent === section.parent) Object.assign(h,{parent:section.id,level:5});
          toc.splice(toc.findIndex(h => h.id === section.parent)+1,0,section);
        } else {
          data.units[0].lead.push({...section,blocks:[]});
          for (const u of data.units) if (u.id.startsWith(section.parent+'-')) u.sectionTitle = section.title;
        }
        return Response.json(data);
      };
    }+')()'});
  await go('/zhishiku#k-1-1-01-s01');
  await send('Page.removeScriptToEvaluateOnNewDocument',{identifier});
  await has('h4#k-1-1-01-s01');
  await has('details.zsk-level-4[open] a[data-zsk-go="k-1-1-01-01"][aria-current]');
  assert.equal(await evaluate(() => document.querySelectorAll('#zskContent article h5').length),8);
  await search('专题导读');
  await click('.ks-view');
  await has('.ks-dialog .ks-level-4 mark');
  assert(await evaluate(() => document.querySelector('.ks-dialog .ks-level-5').textContent.includes('时代主题') &&
    document.querySelector('.ks-dialog .ks-head').textContent.includes('第一节　专题导读')));
  await click('.ks-exit');
  console.log('PASS optional section branch, H5 positions, breadcrumb and preview');
}

async function createGongjiBlank(slot, quote) {
  const sel = '[data-gj-be-slot="' + slot + '"]';
  await has(sel);
  await evaluate((s,text) => {
    const node = document.querySelector(s);
    const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let t; (t = w.nextNode());) {
      const i = t.data.indexOf(text);
      if (i < 0) continue;
      const range = new Range();
      range.setStart(t,i);
      range.setEnd(t,i + text.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      t.parentElement.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
      return;
    }
    throw Error('Missing blank selection ' + s);
  },sel,quote);
  return until(s => document.querySelector(s + ' [data-gj-be-remove]')?.dataset.gjBeRemove.split('|')[1],sel);
}

async function selectText(slot,quote) {
  await evaluate((slot,quote) => {
    const el = document.querySelector('[data-gj-slot="'+slot+'"]');
    el.scrollIntoView({block:'center',behavior:'instant'});
    const walker = document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
      const i = n.data.indexOf(quote);
      if (i < 0 || n.parentElement.closest('.ta-note')) continue;
      const range = new Range();
      range.setStart(n,i); range.setEnd(n,i+quote.length);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
      return;
    }
    throw Error(slot+' missing '+quote);
  },slot,quote);
  await has('.ta-pop.show[data-variant="lecture"]');
  assert(!await evaluate(() => !!document.querySelector('.ta-pop [data-err]')));
}
async function saveNote(color,note) {
  await click('.ta-pop [data-color="'+color+'"]');
  await evaluate(text => {
    const n = document.querySelector('.ta-pop textarea');
    n.value = text;
    n.dispatchEvent(new Event('input',{bubbles:true}));
  },note);
  await click('.ta-pop [data-save]');
  await until(() => !document.querySelector('.ta-pop.show'));
  await evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
}
async function openNotes() {
  await has('.mn-layer[data-layout]');
  assert(!await evaluate(() => !!document.querySelector('.mn-all')));
  await press('n',1);
  await has('.mn-drawer:not([hidden])');
}
// Projected notes never split the slot. Check the physical selection and the
// projected record together, including on a narrow screen with no card rail.
async function noteAt(id, quote, body, tone = 'amber', edit = false) {
  const selector = '[data-gj-slot="'+id+'"]';
  await center(selector);
  await until((selector,quote) => {
    const slot = document.querySelector(selector), box = slot.getBoundingClientRect();
    return [...document.querySelectorAll('.mn-badge:not([hidden])')].some(n => n.title.endsWith('，'+quote)) &&
      [...document.querySelectorAll('.mn-line:not([hidden])')].some(n => {
        const r = n.getBoundingClientRect();
        return r.bottom > box.top && r.top < box.bottom && r.left >= box.left-1 && r.right <= box.right+1;
      });
  }, selector, quote);
  assert(!await evaluate(() => !!document.querySelector('main :is(.ta-note,.gj-nt,.ta-line,.gj-nm)')));
  await openNotes();
  const found = await until((q,b,t,edit) => {
    const entries = [...document.querySelectorAll('.mn-row[data-state=located] .mn-entry')];
    const entry = entries.find(n => n.dataset.tone === t && n.querySelector('.mn-snippet').textContent === q &&
      n.querySelector('.mn-body').textContent === b);
    if (entry && edit) entry.click();
    return !!entry;
  },quote,body,tone,edit);
  assert(found, id+' / '+quote);
  if (edit) await has('.ta-pop.show');
  else await click('.mn-drawer .mn-icon');
}
async function noteBodies() {
  await openNotes();
  const bodies = await evaluate(() => [...document.querySelectorAll('.mn-row[data-state=located] .mn-body')].map(n => n.textContent));
  await click('.mn-drawer .mn-icon');
  return bodies;
}

// Regressions involving scroll anchoring require actual text layout in Chrome.
async function studyPositions() {
  await size(900,900);
  await go('/gongji?section=makesi');
  for (const uid of ['gj-mk-u02','gj-mk-u03','gj-mk-u04']) {
    const toggle = '[data-gj-unit-toggle="'+uid+'"]';
    await has(toggle);
    await evaluate(s => document.querySelector(s+'[aria-expanded=false]')?.click(),toggle);
  }
  const geometry = () => evaluate(() => {
    const slot = key => document.querySelector('[data-gj-slot="'+key+'"]');
    const table = slot('gj-mk-u02-b01-r01:c0').closest('table');
    return [table, ...table.querySelectorAll('th,td'), ...['gj-mk-u03-b101','gj-mk-u03-b100','gj-mk-u04-b100:text'].map(slot)]
      .map(n => [n.offsetHeight, n.getBoundingClientRect().width, n.textContent]);
  });
  const beforeNotes = await geometry();
  const long = 'https://example.org/' + 'abcdefgh'.repeat(12);
  for (const [row,quote] of [[1,'第一方面'],[2,'第二方面']]) {
    const key = 'gj-mk-u02-b01-r0'+row+':c0';
    await selectText(key,quote);
    await saveNote('amber',long);
    await noteAt(key,quote,long);
    assert.deepEqual(await geometry(),beforeNotes);
  }
  assert(!await evaluate(() => !!document.querySelector('.gj-table-block > .ta-note')));
  const key = 'gj-mk-u03-b101';
  for (const quote of ['具有一维性','白首方悔','具有三维性']) {
    await selectText(key,quote);
    await saveNote('amber',quote === '具有三维性' ? '重要途径' : long);
  }
  await noteAt(key,'白首方悔',long);
  await noteAt(key,'具有三维性','重要途径');
  assert.deepEqual((await noteBodies()).slice(-3),[long,long,'重要途径']);
  assert.deepEqual(await geometry(),beforeNotes);
  await selectText('gj-mk-u03-b100','运动');
  await saveNote('amber','无条件的 绝对的 永恒的');
  await noteAt('gj-mk-u03-b100','运动','无条件的 绝对的 永恒的');
  assert.deepEqual(await geometry(),beforeNotes);

  // Every in-flow note above this table used to add its height to scrollY.
  await selectText('gj-mk-u04-b100:text','联系');
  await saveNote('amber','事物之间的联系是客观存在的，不能以人的意志为转移。');
  await noteAt('gj-mk-u04-b100:text','联系','事物之间的联系是客观存在的，不能以人的意志为转移。');
  assert.deepEqual(await geometry(),beforeNotes);
  await click('#gjGlobalEditBtn');
  const blank = await createGongjiBlank('gj-mk-u04-b03-r02:c1','形式和状态');
  const nextBlank = await createGongjiBlank('gj-mk-u04-b03-r03:c1','方向和道路');
  const finalBlank = await createGongjiBlank('gj-mk-u04-b110','内容决定形式');
  await click('#gjGlobalEditBtn');
  const slot = '[data-gj-slot="gj-mk-u04-b03-r02:c1"]';
  for (const width of [1440,900]) {
    await size(width,900);
    await center(slot);
    await delay(200);
    const position = () => evaluate(s => [scrollY,document.querySelector(s).getBoundingClientRect().top],slot);
    const before = await position();
    for (const btn of ['[data-gj-blank-peek="'+blank+'"]','[data-gj-blank-reedit="'+blank+'"]',
      '#gjGlobalEditBtn','#gjGlobalEditBtn']) {
      await click(btn);
      await delay(120);
      assert.deepEqual(await position(),before,btn+' at '+width);
    }
  }

  async function grade(id,answer,expectedFocus,wrong = false) {
    const wrap = '['+(id.startsWith('gj-') ? 'data-gj-blank-wrap' : 'data-blank-wrap')+'="'+id+'"]';
    await center(wrap);
    await evaluate(s => document.querySelector(s+' input').focus({preventScroll:true}),wrap);
    await send('Input.insertText',{text:answer});
    const y = await evaluate(() => scrollY);
    await press('Enter');
    await has(wrap+(wrong ? ' .is-err' : ' .is-ok'));
    await delay(100);
    assert.deepEqual(await evaluate(() => {
      const d = document.activeElement.dataset;
      return [d.gjBlankInput || d.blankId || null,scrollY];
    }),[expectedFocus,y],id);
  }
  await grade(blank,'形式和状态',nextBlank);
  await grade(nextBlank,'错误答案',null,true);
  await grade(finalBlank,'内容决定形式',null);

  const cell = '[data-gj-slot="gj-mk-u04-b03-r03:c0"]';
  await click('.shell-draw-toggle');
  await center(cell);
  await delay(200);
  const [x,y,sy] = await evaluate(s => {
    const r = document.querySelector(s).getBoundingClientRect();
    return [r.x+12,r.y+6,scrollY];
  },cell);
  for (let i=0;i<10;i++) {
    await drag([x+7*i,y],[x+7*i+3,y+18]);
    await delay(80);
    assert.deepEqual(await evaluate(() => [scrollY,document.querySelectorAll('.shell-draw-path').length]),[sy,i+1]);
  }
  await click('.shell-draw-toggle');
  await clean();

  await go('/zhengzhi');
  await has('[data-blank-id="b-3"]');
  await grade('b-3','十九大','b-4');
  await grade('b-9','国际地位',null);
  await clean();
  await evaluate(() => {
    localStorage.removeItem('gongji_study_guest');
    localStorage.removeItem('gongji_study_guest_blanks_v2');
    localStorage.removeItem('zhengzhi_lilun_study_guest');
  });
  console.log('PASS source row, stationary peek, edit mode and ink, forward-only Enter');
}

async function answerPositions() {
  await size(1360,850);
  await go('/moni');
  await has(quiz);
  await singleColumn('moni');
  // Seed earlier answers with visible notes. With no annotations this bug is silent.
  await evaluate(sel => {
    const ans = {}, expMarks = {};
    for (const card of [...document.querySelectorAll(sel)].slice(0,6)) {
      const id = card.dataset.qzQid;
      ans[id] = {t:Date.now(),n:1,c:'A',ok:1};
      const q = ZZQuizHighlight.parseBold(ZZQuizData.getQuestion('moni',id).explain).text.slice(0,2);
      expMarks[id] = [{id:'a',kind:'note',start:0,end:2,note:'解析笔记\n第二行',q,t:Date.now()}];
    }
    localStorage.setItem('moni_study_guest',JSON.stringify({ans,expMarks}));
  },quiz);
  await go('/moni');
  await has('.qz-exp [data-ta-exp]');
  assert.deepEqual(await noteBodies(), Array(6).fill('解析笔记\n第二行'));
  await center('.qz-exp');
  await until(() => !!document.querySelector('.mn-line:not([hidden])'));
  assert(!await evaluate(() => !!document.querySelector('main :is(.ta-line,.ta-note)')));
  const cards = await order();
  for (const no of [46,47,48]) {
    const card = 'article[data-qz-qid="'+cards[no-1][0]+'"]';
    const opt = card+' [data-qz-opt="B"]';
    await center(opt);
    const position = () => evaluate(s => [scrollY,document.querySelector(s).getBoundingClientRect().top],card);
    const before = await position();
    const point = await evaluate(s => {
      const r = document.querySelector(s).getBoundingClientRect();
      return [r.x+r.width/2,r.y+r.height/2];
    },opt);
    await drag(point,point);
    await has(card+' .qz-exp');
    await delay(150);
    assert.deepEqual(await position(),before,'question '+no);
  }
  await clean();
  await evaluate(() => localStorage.removeItem('moni_study_guest'));
  console.log('PASS explanation note on selected line and stable question tops #46–48');
}

async function studyTools(user) {
  const key = studyKey(user), note = user ? '云端词条批注' : '游客词条批注';
  phase = 'study tools '+key;
  await size(1280,800);
  await go('/zhishiku#'+studyUnit);
  await has(star);
  assert(await evaluate(s => document.querySelector(s).textContent === '☆' &&
    !document.querySelector('#zskContent :is(.ta-note,.ta-hl,.shell-draw-path)'),star));
  await click(star);
  await has('#zskStars a');
  for (const [i,q] of ['编年','通史','断代史'].entries()) {
    await selectText(studyPara,q);
    await click('.ta-pop [data-hl="'+i+'"]');
  }
  assert.deepEqual(await evaluate(() => [...document.querySelectorAll('#zskContent .ta-hl')].map(n => n.dataset.hl)),['0','1','2']);
  await selectText(studyPara,'国别');
  await saveNote('amber',note);
  await noteAt(studyPara,'国别',note,'amber',true);
  await saveNote('clay',note+'修改');
  await noteAt(studyPara,'国别',note+'修改','clay',true);
  await click('.ta-pop [data-delete]');
  await click('.ta-pop [data-delete="confirm"]');
  await until(() => !document.querySelector('.mn-badge,.mn-card,.mn-recovery'));
  assert.deepEqual(await noteBodies(),[]);
  await selectText(studyPara,'纪传');
  await saveNote('amber',note);
  await noteAt(studyPara,'纪传',note);
  await selectText(studyPara,'人物');
  await saveNote('amber',note.repeat(5));
  await noteAt(studyPara,'人物',note.repeat(5));
  assert.deepEqual(await noteBodies(),[note,note.repeat(5)]);
  await selectText(studyCell,'《短歌行》');
  await saveNote('clay',note+'长注'.repeat(120));
  await noteAt(studyCell,'《短歌行》',note+'长注'.repeat(120),'clay');
  await openNotes();
  await click('.mn-mode[data-mode=badge]');
  await click('.mn-drawer .mn-icon');
  await until(() => document.querySelector('.mn-layer').dataset.layout === 'badge');
  const badge = await evaluate(() => {
    const r = document.querySelector('.mn-badge:not([hidden])[data-tone=clay]').getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2};
  });
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...badge});
  await has('.mn-pop:not([hidden])');
  assert.equal(await evaluate(() => document.querySelector('.mn-pop .mn-preview').textContent),note+'长注'.repeat(120));
  await press('Escape');
  await openNotes();
  await click('.mn-mode[data-mode=auto]');
  await click('.mn-drawer .mn-icon');
  const layer = '[data-zsk-ink="'+studyPara+'"]';
  await click('.shell-draw-toggle');
  await center(layer);
  await delay(130);
  const [x,y] = await evaluate(s => {
    const r = document.querySelector(s).getBoundingClientRect();
    return [r.x+20,r.y+15];
  },layer);
  const paths = () => evaluate(s => [...document.querySelectorAll(s+' .shell-draw-path')].map(p => p.getAttribute('stroke')),layer);
  for (const [i,c] of ['black','blue','red'].entries()) {
    await click('[data-draw="color"][value="'+c+'"]');
    await drag([x+60*i,y],[x+60*i+34,y+2]);
  }
  assert.deepEqual(await paths(),['#1C1917','#2563EB','#C24D3C']);
  await click('.shell-draw-bar [data-undo]');
  assert.deepEqual(await paths(),['#1C1917','#2563EB']);
  await click('[data-draw="tool"][value="eraser"]');
  await drag([x,y],[x+34,y+2]);
  assert.deepEqual(await paths(),['#2563EB']);
  await click('.shell-draw-bar [data-undo]');
  await until(s => document.querySelectorAll(s+' .shell-draw-path').length===2,layer);
  await click('.shell-draw-bar [data-clear]');
  await click('.shell-draw-bar [data-clear]');
  assert.deepEqual(await paths(),[]);
  await click('.shell-draw-bar [data-undo]');
  await click('.shell-draw-toggle');
  await center(layer);
  await delay(450);
  const saved = await stateOf(key);
  assert(saved.bookmarks[studyUnit].on);
  assert.equal(saved.marks[studyPara].length,5);
  assert.equal(saved.marks[studyCell].length,1);
  assert.equal(Object.keys(saved.inkAnchors).length,2);
  assert.equal(saved.position.chapter,'k-4-1-06');
  const locationSlot = '[data-ks-slot="'+saved.position.slot+'"]';
  const prior = await position(locationSlot);
  if (user) await until(k => !localStorage.getItem(k+'_pending'),key);
  await send('Page.reload');
  await until(() => performance.getEntriesByType('navigation')[0].type === 'reload' && !document.querySelector('#zskSearch').disabled);
  await has(star+'[aria-pressed="true"]');
  assert((await noteBodies()).includes(note+'长注'.repeat(120)));
  assert.deepEqual(await paths(),['#1C1917','#2563EB']);
  assert(Math.abs((await position(locationSlot)).top-prior.top)<=4,'reading position drift');
  await search(note);
  assert(!await evaluate(() => !!document.querySelector('.ks-view')));
  await press('Escape');
  console.log('PASS',key,'three highlights, two note colors, edit, delete, long table note, ink, erase, clear, undo, bookmark, resume and private search');
}

async function studyAccounts(member,admin) {
  await studyTools();
  await auth(member.cookie);
  await go('/moni');
  await studyTools(member.data.user);
  const key = studyKey(member.data.user), url = '/api/modules/zhishiku/state';
  const cloud = async () => (await api(url,undefined,member.cookie,'GET')).data.state;
  const initial = await cloud();
  assert(initial.bookmarks[studyUnit]?.on && initial.marks[studyCell][0].note.includes('云端词条批注'));
  assert(!JSON.stringify(initial).includes('游客词条批注'));
  assert.equal(Object.values(initial.drawings).flat().length,2);
  const {identifier} = await send('Page.addScriptToEvaluateOnNewDocument',{source:
    '('+function () {
      const get = window.fetch;
      let offline = true;
      window.fetch = function (url,opts) {
        if (offline && url === '/api/modules/zhishiku/state' && (opts?.method || 'GET') === 'GET') {
          offline = false;
          return Promise.resolve(new Response('',{status:503}));
        }
        return get.call(this,url,opts);
      };
    }+')()'});
  const start = requests.length;
  await send('Page.reload');
  await has('#zskSync button');
  await send('Page.removeScriptToEvaluateOnNewDocument',{identifier});
  const other = 'k-4-1-06-03';
  await has('[data-zsk-star="'+other+'"]');
  await click('[data-zsk-star="'+other+'"]');
  await delay(900);
  assert(!requests.slice(start).includes('PUT '+url));
  assert(!(await cloud()).bookmarks[other]);
  assert((await stateOf(key)).bookmarks[other].on);
  await click('#zskSync button');
  await until(k => !localStorage.getItem(k+'_pending') && !document.querySelector('#zskSync button'),key);
  assert((await cloud()).bookmarks[other].on);
  async function switchTo(session) {
    // Alt+N can give headless Chrome focus and trigger a session recheck.
    // Finish that request before replacing its cookie and simulating the next tab switch.
    const deadline = Date.now() + 12000;
    // Aborted navigations can omit loadingFailed. Only the live document can still apply an identity response.
    const {frameTree} = await send('Page.getFrameTree');
    const pendingIdentity = () => [...identityChecks.values()].filter(id => !id || id === frameTree.frame.loaderId).length;
    while (pendingIdentity() && Date.now() < deadline) await delay(20);
    assert.equal(pendingIdentity(),0,'pending identity check');
    await auth(session?.cookie);
    await evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await until(name => document.querySelector('#authArea').innerText.includes(name) &&
      !document.querySelector('#zskSearch').disabled,session?.data.user.username || '登录');
  }
  await switchTo(admin);
  assert(await evaluate(() => document.querySelector('#zskCount').textContent === '0' &&
    !document.querySelector('.ta-hl,.ta-note,.mn-badge,.shell-draw-path') && !document.body.innerText.includes('词条批注')));
  await switchTo(member);
  await has(star+'[aria-pressed="true"]');
  assert.deepEqual(await noteBodies(),['云端词条批注','云端词条批注'.repeat(5),'云端词条批注'+'长注'.repeat(120)]);
  await switchTo(null);
  await has(star+'[aria-pressed="true"]');
  assert.deepEqual(await noteBodies(),['游客词条批注','游客词条批注'.repeat(5),'游客词条批注'+'长注'.repeat(120)]);
  console.log('PASS authenticated cloud, offline GET keeps local changes without overwriting, retry, account and guest isolation');
}

async function privacy() {
  assert(!requests.some(restricted),'guest made restricted request');
  await evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  const password = 'test-demo-129';
  const credentials = {password,confirmPassword:password};
  const admin = await api('/api/register',{username:'jiabao',...credentials});
  const member = await api('/api/register',{username:'普通学员',adminUsername:'jiabao',adminPassword:password,...credentials});
  await checkModules(admin.cookie,true);
  await checkModules(member.cookie);
  await studyAccounts(member,admin);
  const grant = modules => api('/api/admin/users/'+member.data.user.id+'/grants',{modules},admin.cookie,'PUT');
  const statePath = '/api/modules/gongji/state';
  const privateWord = '松泉私改甲';
  const slot = 'gj-sq-u01-b100-r101:c1';
  const privateState = async state => {
    const {data:{ownerId,revision}} = await api(statePath,undefined,member.cookie,'GET');
    return api(statePath,{ownerId,revision,state:{contentVersion:2,...state}},member.cookie,'PUT');
  };
  const personalEdits = {[slot]:{text:'《**'+privateWord+'**》<img onerror=alert()>',updatedAt:99}};
  await privateState({lectureView:'personal',personalEdits,textEdits:personalEdits});
  await auth(member.cookie);
  await send('Page.navigate',{url:base+'/'});
  await until(() => location.pathname === '/' && document.querySelectorAll('#hubGrid .hub-card').length === 6);
  await clean();
  await go('/gongji?section=shengqing');
  await search(privateWord);
  assert(await evaluate(() => !!document.querySelector('.ks-view')));
  await go('/moni');
  await search(privateWord);
  await click('.ks-view');
  await has('.ks-dialog');
  assert(await evaluate(() => !document.querySelector('.ks-dialog img')));
  await click('.ks-primary');
  assert.equal(await spot(),'《'+privateWord+'》');
  await click('.ks-back');
  await returned();
  await auth(admin.cookie);
  await go('/zhengzhi');
  await search(privateWord);
  assert(!await evaluate(() => !!document.querySelector('.ks-view')));
  await auth('');
  await go('/moni');
  await search(privateWord);
  assert(!await evaluate(() => !!document.querySelector('.ks-view')));
  await auth(member.cookie);
  await privateState({lectureView:'official'});
  await go('/cuoti?q=xc-w-110&src=xingce');
  await search(privateWord);
  assert(!await evaluate(() => !!document.querySelector('.ks-view')));
  await clean();
  const denied = async () => {
    for (const path of ['/xingce','/data/xingce/manifest.json','/api/modules/xingce/state','/api/modules/xingce/blank-overrides']) {
      const response = await fetch(base+path,{headers:{cookie:member.cookie}});
      assert.equal(response.status,404);
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.match(response.headers.get('vary'),/\bCookie\b/i);
    }
  };
  await denied();
  assert(!requests.some(restricted),'unauthorized request');
  await grant(['xingce']);
  await checkModules(member.cookie,true);
  await bookshelf(member,password);
  await idleSearch(grantedIds.filter(id => id !== 'zhishiku'));
  await toolbarGeometry();
  await futureBook();
  await go('/xingce');
  await click('#modes button:last-child');
  await has('.xc-chapters');
  await singleColumn('xingce');
  const chapter = await evaluate(() => document.querySelector('.xc-chapters [aria-pressed=true]').textContent);
  const prior = await order();
  await referenceTrip('xingce',quiz,'尔雅',true);
  await openLayer(xh);
  assert(await evaluate(() => !/xingce|xc-/i.test(sessionStorage.getItem('zz.ks.return.v1'))));
  await click('.ks-back');
  await returned();
  assert.deepEqual(await order(),prior);
  assert.equal(await evaluate(() => document.querySelector('.xc-chapters [aria-pressed=true]').textContent),chapter);
  await openLayer();
  await grant([]);
  await checkModules(member.cookie);
  const start = requests.length;
  await click('.ks-back');
  await until(() => location.pathname==='/' && document.querySelectorAll('#hubGrid .hub-card').length === 6);
  await clean();
  await go('/cuoti?src=xingce&ks=1&ku=xc-w-110&kt=x&kback=x');
  await search('尔雅');
  await clean();
  assert(await evaluate(() => ZZKnowledgeIndex.source('xingce') === undefined));
  await denied();
  assert(!requests.slice(start).some(restricted),'revoked request');
  console.log('PASS private edits A/B/guest/cloud deletion, guest/member/revoked restricted requests 0, 404 boundaries, authorized reader');
}

async function coldReference() {
  await go('/moni');
  const start = requests.length;
  await evaluate(() => {
    const get = window.fetch;
    let fail = true;
    window.fetch = async function (url,opts) {
      const result = await get.call(this,url,opts);
      if (url === '/data/zhishiku/vol04.json' && fail) {
        fail = false;
        const shard = await result.json();
        shard.units.reverse();
        return Response.json(shard);
      }
      if (url === '/data/zhishiku/vol06.json') await new Promise(resolve => setTimeout(resolve,450));
      return result;
    };
    const record = window.coldTimes = {long:[]};
    new PerformanceObserver(list => {
      record.long.push(...list.getEntries().map(e => Math.round(e.duration)));
    }).observe({type:'longtask'});
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.ks-hit[data-key*="zhishiku"]')) return;
      const t = Math.round(performance.now()-record.start);
      record.first ??= t;
      if (!document.querySelector('.ks-tabs small').textContent.includes('检索中')) {
        record.done = t;
        observer.disconnect();
      }
    });
    observer.observe(document.querySelector('.ks-list'),{childList:true});
    record.start = performance.now();
  });
  await type('年内施行日');
  await until(() => window.coldTimes.done);
  const {first,done,long} = await evaluate(() => window.coldTimes);
  assert(first < done,'no streamed results while final volume is slow');
  assert(await evaluate(() => document.querySelector('.ks-list').innerText.includes('部分讲义暂不可用') &&
    JSON.parse(document.querySelector('.ks-hit').dataset.key)[2] === 'k-2-6-02-01'));
  const files = volumeRequests(start);
  assert.equal(files.length,7);
  assert.deepEqual(files.slice(0,2),['manifest.json','vol02.json']);
  const retry = requests.length;
  await click('.ks-group button');
  await until(() => document.querySelector('.ks-view') && !document.querySelector('.ks-tabs small').textContent.includes('检索中'));
  assert.deepEqual(volumeRequests(retry),['vol04.json']);
  assert(!await evaluate(() => document.querySelector('.ks-list').innerText.includes('部分讲义暂不可用')));
  await search('尔雅');
  assert.equal(await evaluate(() => JSON.parse(document.querySelector('.ks-hit').dataset.key)[4]),'k-4-1-06-02-b02');
  assert.deepEqual(volumeRequests(retry),['vol04.json']);
  console.log('PASS cold reference first/complete ms (includes 140ms debounce and 450ms delayed last volume)',
    first,done,'long tasks ms',long,'bad volume retried alone');
}

async function performanceChecks() {
  await size(1280,800);
  const start = requests.length;
  await go('/moni');
  await evaluate(() => {
    const get = window.fetch;
    let failed = false;
    window.fetch = function(path,...rest) {
      if (path === '/data/gongji/shengqing.json' && !failed) {
        failed = true;
        return Promise.resolve(new Response('',{status:404}));
      }
      return get.call(this,path,...rest);
    };
  });
  await search('尔雅');
  assert(await evaluate(() => document.querySelector('.ks-list').innerText.includes('部分讲义暂不可用')));
  await click('.ks-group button');
  await has('.ks-view');
  await until(() => !document.querySelector('.ks-tabs small').textContent.includes('检索中'));
  const data = requests.slice(start).filter(r => /\/data\/(gongji|zhengzhi)\//.test(r));
  assert.equal(data.length,9);
  assert.equal(new Set(data).size,9);
  assert.equal(volumeRequests(start).length,7);
  assert.equal(new Set(volumeRequests(start)).size,7);
  const timings = await evaluate(async () => {
    const out = [], input = document.querySelector('input[role=combobox]');
    for (let i=0;i<30;i++) {
      const value = ['尔雅','泥河湾','民事权利能力','河北','会议'][i%5];
      const first = new Promise(resolve => {
        const observer = new MutationObserver(() => {
          if (document.querySelector('.ks-view')) { observer.disconnect(); resolve(performance.now()); }
        });
        observer.observe(document.querySelector('.ks-list'),{childList:true});
      });
      input.value = value;
      const start = performance.now();
      input.dispatchEvent(new Event('input',{bubbles:true}));
      out.push(Math.round((await first)-start-140));
    }
    return out;
  });
  assert.equal(requests.slice(start).filter(r => /\/data\/(gongji|zhengzhi)\//.test(r)).length,9);
  assert.equal(volumeRequests(start).length,7);
  const p95 = timings.toSorted((a,b)=>a-b)[28];
  console.log('PASS single-flight, 404 retry, warm input ms after debounce',timings,'p95',p95);
  assert(p95<=100);
  await type('尔雅');
  await type('无此测试词甲');
  await delay(350);
  assert(!await evaluate(() => !!document.querySelector('.ks-view')));
  await search('法律');
  await click('.ks-group button');
  await has('.qz-search-nav');
  const searchView = await evaluate(() => document.querySelector('.qz-search-counter').textContent);
  await type('尔雅');
  await press('Escape');
  assert.equal(await evaluate(() => document.querySelector('.qz-search-counter').textContent),searchView);
  await openLayer();
  await click('.ks-back');
  await returned();
  assert.equal(await evaluate(() => document.querySelector('.qz-search-counter').textContent),searchView);
  await click('#searchClear');
  await until(() => !document.querySelector('.qz-search-nav'));
}
async function detailed() {
  await go('/gongji?section=shengqing');
  await click('[data-gj-view="unit"]');
  await click('#gjGlobalEditBtn');
  const blankId = await createGongjiBlank(oldRow + ':c1','《尔雅》');
  await click('#gjGlobalEditBtn');
  const blank = '[data-gj-blank-input="'+blankId+'"]';
  await has(blank);
  await evaluate(s => {
    const input = document.querySelector(s);
    input.value = '错误';
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  },blank);
  const prior = await evaluate(() => JSON.parse(localStorage.getItem('gongji_study_guest')).blanks);
  await search('尔雅');
  await chooseHit('gongji',oldRow);
  await has('.ks-tools:not([hidden]) button');
  await click('.ks-tools button');
  await has('.ks-blank');
  assert(await evaluate(() => !document.querySelector('.ks-paper').textContent.includes('尔雅')));
  await click('.ks-tools button');
  await has('.ks-answer');
  await click('.ks-exit');
  await chooseHit('gongji',oldRow,'focus');
  await press('Enter');
  await has('.ks-dialog');
  await send('Input.dispatchMouseEvent',{type:'mousePressed',x:2,y:2,button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:2,y:2,button:'left',clickCount:1});
  await until(() => !document.querySelector('.ks-dialog'));
  await chooseHit('gongji',oldRow,'jump');
  assert.equal(await spot(),'《尔雅》');
  assert.deepEqual(await evaluate(() => JSON.parse(localStorage.getItem('gongji_study_guest')).blanks),prior);
  await click('.ks-back');
  await returned();
  await delay(550);
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  for (const [term,row] of [['泥河湾','102'],['1968年','106']]) {
    await search(term);
    await chooseHit('gongji','gj-sq-u01-b100-r'+row,'jump');
    assert.equal(await spot(),term);
    assert(await evaluate(s => {
      const b = document.querySelector(s).getBoundingClientRect(), word = CSS.highlights.get('ks-word').values().next().value;
      const r = word.getBoundingClientRect();
      return !CSS.highlights.has('ks-glow') && b.top<r.bottom && b.bottom>r.top;
    },'[data-gj-row="gj-sq-u01-b100-r'+row+'"]'));
  }
  assert.equal(await evaluate(() => JSON.parse(sessionStorage.getItem('zz.ks.return.v1')).length),1);
  await click('.ks-dismiss');
  assert(await evaluate(() => !document.querySelector('.ks-return') && !sessionStorage.getItem('zz.ks.return.v1')));
  await send('Emulation.setEmulatedMedia',{features:[]});
  await search('天下名丘有五');
  await chooseHit('gongji','gj-sq-pk31');
  await has('.ks-note');
  await click('.ks-primary');
  assert.equal(await spot(),'天下名丘有五');
  await click('.ks-back');
  await returned();
  await delay(550);
  await search('尔雅');
  await chooseHit('gongji',oldRow,'jump');
  await spot();
  await send('Page.reload');
  await has('.ks-back');
  assert.equal(await spot(),'《尔雅》');
  await click('.ks-back');
  await returned();
  await delay(600);
  await evaluate(() => history.forward());
  await delay(300);
  assert(!await evaluate(() => !!document.querySelector('.ks-return')));
  await evaluate(() => sessionStorage.setItem('zz.ks.return.v1','{bad'));
  await go('/gongji?section=shengqing&ks=1&ku=bad&ku=evil&kp=bad&kb=bad&kt=forged');
  assert(await evaluate(() => !location.search.includes('ku=') && !sessionStorage.getItem('zz.ks.return.v1') && !document.querySelector('.ks-return')));
  await evaluate(() => void Object.defineProperty(window,'sessionStorage',{get(){throw Error('blocked');}}));
  await openLayer();
  await click('.ks-back');
  await returned();
  console.log('PASS wrong blank, outside click, rows 2/6, reduced motion, multi-hop/dismiss, pit note, reload/history, bad URL and storage fallback');
}
async function offline() {
  await go(pathToFileURL(join(root,'public/modules/zhengzhi/index.html')).href);
  const count = requests.length;
  await search(xh);
  await click('.ks-view');
  await has('.ks-dialog');
  assert(!await evaluate(() => !!document.querySelector('.ks-jump')));
  await click('.ks-exit');
  await click('.ks-group button');
  assert(await evaluate(() => !!document.querySelector('.hidden-by-search')));
  assert.equal(requests.length,count);
  console.log('PASS offline book and explicit unit filtering');
}

async function futureBook() {
  // Simulate the future static module and one configuration entry entirely in
  // CDP. No filesystem fixtures, production routes or host edits are needed.
  const book = {schemaVersion:1,id:'classics',title:'典籍速查',sections:[{id:'dictionary',title:'辞书',
    units:[{id:'ancient',title:'古代辞书',blocks:[{id:'erya',type:'para',title:'《尔雅》',text:'**《尔雅》** 中有《释丘》一篇。'}]}]}]};
  const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><link rel="stylesheet" href="/assets/css/knowledge.css">
    <script src="/assets/js/core/return-anchor.js"></script><script src="/assets/js/core/knowledge-search.js"></script>
    <body><main></main><script>ZZKnowledge.mountBook(document.querySelector('main'))</script></body></html>`;
  const {identifier} = await send('Page.addScriptToEvaluateOnNewDocument',{source:`document.addEventListener('load',e=>{
    if (e.target.src?.endsWith('/knowledge-index.js')) {
      const K = window.ZZKnowledgeIndex;
      K.register(K.publicBook({id:'classics',title:'典籍速查',priority:101,route:'/zhishiku',data:'/data/zhishiku/classics.json'}));
    }
  },true)`});
  const intercept = e => {
    const {method,params} = JSON.parse(e.data);
    if (method!=='Fetch.requestPaused') return;
    const json = params.request.url.includes('/data/');
    send('Fetch.fulfillRequest',{requestId:params.requestId,responseCode:200,
      responseHeaders:[{name:'Content-Type',value:json?'application/json':'text/html;charset=utf-8'}],
      body:Buffer.from(json?JSON.stringify(book):html).toString('base64')}).catch(err => errors.push(err.message));
  };
  ws.addEventListener('message',intercept);
  await send('Fetch.enable',{patterns:[{urlPattern:base+'/zhishiku?book=classics*'},{urlPattern:base+'/data/zhishiku/classics.json'}]});
  for (const module of ['gongji','zhengzhi','moni','cuoti','chongci','xingce']) {
    await go('/'+module);
    await search('尔雅');
    assert(await evaluate(() => document.querySelector('.ks-hit .ks-tag')?.textContent === '典籍速查'));
    await click('.ks-view');
    await has('.ks-dialog');
    assert(await evaluate(() => document.querySelector('.ks-paper').innerText.includes('《释丘》')));
    await click('.ks-primary');
    if (['xingce','cuoti','moni'].includes(module)) {
      await until(() => document.querySelector('.ks-layer iframe')?.contentDocument?.querySelector('main')?.innerText.includes('《释丘》'));
    } else {
      await until(() => location.pathname === '/zhishiku' && location.search === '?book=classics' &&
        !!document.querySelector('.ks-return'));
      assert.equal(await spot(),'《尔雅》');
    }
    await click('.ks-back');
    await until(module => location.pathname==='/'+module && document.querySelector('input[role=combobox]') &&
      !document.querySelector('.ks-layer,.ks-return'),module);
    await delay(100);
  }
  ws.removeEventListener('message',intercept);
  await send('Fetch.disable');
  await send('Page.removeScriptToEvaluateOnNewDocument',{identifier});
  console.log('PASS registered book-v1, all six hosts, view/jump/return');
}

async function readerFailure() {
  await go('/chongci');
  await click('.cc-paper-actions button');
  await has(quiz);
  const prior = await order();
  const intercept = e => {
    const {method,params} = JSON.parse(e.data);
    if (method !== 'Fetch.requestPaused') return;
    send('Fetch.fulfillRequest',{requestId:params.requestId,responseCode:200,
      responseHeaders:[{name:'Content-Type',value:'text/html'}],body:Buffer.from('<!doctype html><p>Unavailable</p>').toString('base64')})
      .catch(err => errors.push(err.message));
  };
  ws.addEventListener('message',intercept);
  await send('Fetch.enable',{patterns:['/gongji?*','/zhishiku?book=zhishiku*'].map(path =>
    ({urlPattern:base+path,resourceType:'Document'}))});
  await search('尔雅');
  await chooseHit('gongji',oldRow,'jump');
  await has('.ks-layer .ks-paper');
  assert.equal(await evaluate(() => document.querySelectorAll('.ks-layer tbody tr').length),13);
  await click('.ks-layer .ks-exit');
  await returned();
  assert.deepEqual(await order(),prior);
  await search('图5-16');
  await click('.ks-jump');
  await has('.ks-layer .ks-paper figure');
  assert(await evaluate(() => document.querySelector('.ks-layer pre code').textContent.includes('\n\n') &&
    !document.querySelector('.ks-layer :is(.ks-tools,a,input)')));
  await click('.ks-layer .ks-exit');
  await returned();
  assert.deepEqual(await order(),prior);
  ws.removeEventListener('message',intercept);
  await send('Fetch.disable');
  console.log('PASS failed reader handshakes, full table and figure fallback, unchanged exam');
}
async function localEdit() {
  await go('/gongji?section=shengqing');
  await click('[data-gj-view="unit"]');
  const key = 'gj-sq-u01-b100-r101:c1';
  await has('[data-gj-slot="'+key+'"]');
  await click('#gjGlobalEditBtn');
  await click('[data-gj-text-edit="'+key+'"]');
  await evaluate(() => {document.querySelector('[data-gj-text-editor-input]').value = '**临时私改甲**与旧文';});
  await search('临时私改甲');
  assert(!await evaluate(() => !!document.querySelector('.ks-view')));
  await press('Escape');
  await click('[data-gj-text-save]');
  await search('临时私改甲');
  await click('.ks-view');
  await has('.ks-mark');
  assert.equal(await evaluate(() => document.querySelector('.ks-mark').textContent),'临时私改甲');
  await click('.ks-exit');
  await press('Escape');
  await click('[data-gj-text-edit="'+key+'"]');
  await click('[data-gj-text-restore]');
  await search('临时私改甲');
  assert(!await evaluate(() => !!document.querySelector('.ks-view')));
  await press('Escape');
  await click('#gjGlobalEditBtn');
  await search('T254');
  await click('.ks-filters button:nth-child(2)');
  assert(await evaluate(() => document.querySelector('.ks-hit').textContent.includes('T254')));
  console.log('PASS editable slot saved/restored, editor draft ignored, local T254');
}
async function deniedOnFailure() {
  await go('/cuoti');
  await evaluate(() => {
    const get = window.fetch;
    window.fetch = function(url,...args) {
      if (url === '/api/modules' || url === '/api/me') return Promise.resolve(new Response('',{status:503}));
      return get.call(this,url,...args);
    };
  });
  await type('尔雅');
  await until(() => performance.getEntriesByType('navigation')[0]?.type === 'reload' && !!document.querySelector('[role=combobox]'));
  await clean();
  assert(!await evaluate(() => !!document.querySelector('.ks-hit')));
  console.log('PASS failed authorization recheck clears review and results');
}

try {
  await start();
  await checkModules();
  await bookshelf();
  await idleSearch(publicIds.filter(id => id !== 'zhishiku'));
  await studyPositions();
  await answerPositions();
  await golden(1440,900);
  await golden(1280,720);
  await cross();
  await mobile();
  await normal('moni',quiz);
  await previewBlanks();
  await practiceTrips();
  await pitTrips();
  await normal('chongci','.cc-paper-card',xh);
  await liveExams();
  await coldReference();
  await performanceChecks();
  await detailed();
  await offline();
  await size(1280,800);
  await localEdit();
  await readerFailure();
  await deniedOnFailure();
  await wrongAnswers();
  await browseBook();
  await bookReturn();
  await legacyStudy();
  await optionalSection();
  await go('/moni');
  await privacy();
  assert.deepEqual(errors,[]);
  console.log('PASS no console/page errors, requests',requests.length);
} catch (err) {
  console.error('FAILED',phase,errors,requests.slice(-8));
  if (ws?.readyState === WebSocket.OPEN) {
    console.error(await evaluate(() => [location.pathname,document.querySelector('.ks-panel')?.innerText?.slice(0,300),
      document.querySelector('.ks-layer')?.innerText?.slice(0,160),document.body.innerText.slice(0,380)]).catch(()=>null));
    const snap = await send('Page.captureScreenshot').catch(()=>null);
    if (snap) writeFileSync(join(temp,'failure.png'),Buffer.from(snap.data,'base64'));
    console.error('Temporary snapshot',temp);
  }
  throw err;
} finally {
  if (ws?.readyState === WebSocket.OPEN) {
    await send('Browser.close').catch(()=>{});
    ws.close();
  }
  for (const proc of [chrome,server]) {
    if (proc && proc.exitCode == null && !proc.signalCode) {
      const ended = once(proc,'exit');
      if (proc === server) proc.kill();
      await Promise.race([ended,delay(2500,null,{ref:false})]);
      if (proc.exitCode == null && !proc.signalCode) proc.kill();
    }
  }
  for (const child of ['db','chrome']) rmSync(join(temp,child),{recursive:true,force:true,maxRetries:8,retryDelay:120});
  if (!existsSync(join(temp,'failure.png'))) rmSync(temp,{recursive:true,force:true});
}
