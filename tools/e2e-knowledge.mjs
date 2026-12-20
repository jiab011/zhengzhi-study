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

const root = resolve(import.meta.dirname,'..');
const temp = mkdtempSync(join(tmpdir(),'ks-headless-'));
const executable = [process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/google-chrome',
  '/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(n => n && existsSync(n));
const requests = [], errors = [], pending = new Map();
const restricted = path => /\/xingce(?:[/?]|$)/.test(path);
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
        requests.push(p.request.method + ' ' + u.pathname);
      }
    }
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
      if (!/context|navigation|destroyed|Cannot read properties of null/i.test(err.message)) throw err;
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
  for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{type,key,code:key,modifiers,
    windowsVirtualKeyCode:{Tab:9,Enter:13,Escape:27,ArrowUp:38,ArrowDown:40,ArrowRight:39,ArrowLeft:37}[key]});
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
  assert(!loaded.some(x => x.includes('knowledge-index') || x.includes('knowledge-preview')));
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
async function golden(width,height) {
  await size(width,height);
  await go('/gongji?section=shengqing');
  await click('[data-gj-view="quiz"]');
  await has(card);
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
  assert(result.length>=4 && result[0].includes('河北历史沿革') && result[1].includes('排坑'),result.join(' '));
  assert(result.some(s => /T251.*题干/.test(s)) && result.some(s => /T263.*解析/.test(s)));
  assert(!requests.slice(count).some(x => x.includes('knowledge-preview')));
  await click('#ks-tab-1');
  assert.equal(await evaluate(() => document.querySelectorAll('.ks-hit').length),2);
  await click('#ks-tab-0');
  await click('.ks-view');
  await has('.ks-dialog[open]');
  assert.deepEqual(await evaluate(() => {
    const q = s => document.querySelectorAll('.ks-dialog '+s).length;
    return [q('thead th'),q('tbody tr'),q('.ks-answer'),document.querySelector('.ks-paper mark').textContent];
  }),[2,5,5,'《尔雅》']);
  await click('.ks-tools button');
  await has('.ks-blank');
  assert(await evaluate(() => !document.querySelector('.ks-paper').textContent.includes('尔雅')));
  await click('.ks-tools button');
  await has('.ks-answer');
  await press('Escape');
  await until(() => !document.querySelector('.ks-dialog'));
  assert.deepEqual(await position(card),before);
  assert(!requests.slice(count).some(x => x.startsWith('PUT ')));
  await click('.ks-view');
  await has('.ks-dialog');
  await click('.ks-exit');
  await has('.ks-panel:not([hidden])');
  if (width===1440) {
    await click('.ks-view');
    await has('.ks-primary');
    await click('.ks-primary');
  } else {
    await click('.ks-jump');
  }
  await has('.ks-back');
  assert.equal(await spot(),'《尔雅》');
  assert.equal(await evaluate(() => document.querySelector('.ks-back').textContent),'← 返回 单选 T254');
  const pulse = () => evaluate(() => {
    const n = document.querySelector('.ks-word'),r = n.getBoundingClientRect();
    const b = document.querySelector('[data-gj-slot="gj-sq-u01-b01-r01:c1"] input').getBoundingClientRect();
    return [r.top>0 && r.bottom<innerHeight && r.bottom>b.top && r.top<b.bottom,getComputedStyle(n).backgroundColor];
  });
  const a = await pulse();
  await delay(380);
  const b = await pulse();
  assert(a[0] && b[0]);
  assert.notEqual(a[1],b[1]);
  await delay(2200);
  assert(await evaluate(() => !document.querySelector('.ks-word')));
  await click('.ks-back');
  const drift = await compare(card,before);
  assert(!requests.slice(count).some(restricted));
  console.log('PASS T254',width,height,'5 rows, 5 blanks, pulse, return drift',drift);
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
  await click('#ks-tab-1');
  const row = await evaluate(() => [...document.querySelectorAll('.ks-hit')].findIndex(n => n.dataset.key.includes('u-23-b-1')));
  assert(row>=0);
  await evaluate(i => document.querySelectorAll('.ks-jump')[i].click(),row);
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
  await click(mcq);
  const p = await position(mcq);
  await search('尔雅');
  await press('Enter');
  await has('.ks-dialog');
  await press('Escape');
  await press('Escape');
  await search('尔雅');
  await press('ArrowDown');
  await press('ArrowUp');
  await press('Enter',8);
  await until(() => location.pathname === '/gongji' && !!document.querySelector('.ks-back'));
  assert.equal(await spot(),'《尔雅》');
  await evaluate(() => history.back());
  const d2 = await compare(mcq,p);
  assert(await evaluate(() => document.body.matches('.hide-xh.wrong-only')));
  console.log('PASS public books, keyboard, browser back, drift',drift,d2);
}
async function normal(module,sel,term='尔雅') {
  await go('/'+module);
  await has(sel);
  await center(sel);
  await click(sel);
  const before = await position(sel);
  const start = requests.length;
  await search(term);
  await click('.ks-jump');
  await has('.ks-back');
  const value = await spot();
  assert(value && !value.includes('undefined'));
  await click('.ks-back');
  const drift = await compare(sel,before);
  assert(!requests.slice(start).some(restricted));
  console.log('PASS',module,'return drift',drift);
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
  await click('.ks-view');
  await has('.ks-mark');
  assert(await inBounds());
  await click('.ks-primary');
  assert.equal(await spot(),'《尔雅》');
  assert(await inBounds());
  await click('.ks-back');
  await has(card+'.ks-arrived');
  await size(1280,800);
  console.log('PASS 390x844, toolbar/preview/capsule in bounds');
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
  await click(quiz+' [data-qz-opt="B"]');
  await click(quiz+' [data-qz-act="flag"]');
  const original = await order(), clock = await elapsed();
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
  await click('.ks-jump');
  assert.equal(await spot(),'《尔雅》');
  await click('.ks-back');
  const drift = await compare(second,before);
  assert(await evaluate(() => document.querySelector('#pager').innerText.includes('2 /')));
  await click('#single');
  await click('[data-value="gongji"]');
  await click('.qz-opts input');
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
async function privacy() {
  assert(!requests.some(restricted),'guest made restricted request');
  await evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  const password = 'test-demo-129';
  const credentials = {password,confirmPassword:password};
  const admin = await api('/api/register',{username:'jiabao',...credentials});
  const member = await api('/api/register',{username:'普通学员',adminUsername:'jiabao',adminPassword:password,...credentials});
  const grant = modules => api('/api/admin/users/'+member.data.user.id+'/grants',{modules},admin.cookie,'PUT');
  const statePath = '/api/modules/gongji/state';
  const privateWord = '松泉私改甲';
  const slot = 'gj-sq-u01-b01-r01:c1';
  await api(statePath,{state:{textEdits:{[slot]:{text:'《**'+privateWord+'**》<img onerror=alert()>',updatedAt:99}}}},member.cookie,'PUT');
  await auth(member.cookie);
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
  await api(statePath,{state:{}},member.cookie,'PUT');
  await go('/cuoti?q=xc-w-110&src=xingce');
  await search(privateWord);
  assert(!await evaluate(() => !!document.querySelector('.ks-view')));
  await clean();
  const denied = async () => {
    for (const path of ['/xingce','/data/xingce/manifest.json','/api/modules/xingce/state','/api/modules/xingce/blank-overrides']) {
      const response = await fetch(base+path,{headers:{cookie:member.cookie}});
      assert.equal(response.status,404);
      assert.equal(response.headers.get('cache-control'),'no-store');
    }
  };
  await denied();
  assert(!requests.some(restricted),'unauthorized request');
  await grant(['xingce']);
  await futureBook();
  await go('/xingce');
  await click('#modes button:last-child');
  await has('.xc-chapters');
  const chapter = await evaluate(() => document.querySelector('.xc-chapters [aria-pressed=true]').textContent);
  const prior = await order();
  await openLayer(xh);
  assert(await evaluate(() => !/xingce|xc-/i.test(sessionStorage.getItem('zz.ks.return.v1'))));
  await click('.ks-back');
  await returned();
  assert.deepEqual(await order(),prior);
  assert.equal(await evaluate(() => document.querySelector('.xc-chapters [aria-pressed=true]').textContent),chapter);
  await openLayer();
  await grant([]);
  const start = requests.length;
  await click('.ks-back');
  await until(() => location.pathname==='/' && !!document.querySelector('#hubGrid'));
  await clean();
  await go('/cuoti?src=xingce&ks=1&ku=xc-w-110&kt=x&kback=x');
  await search('尔雅');
  await clean();
  await denied();
  assert(!requests.slice(start).some(restricted),'revoked request');
  console.log('PASS private edits A/B/guest/cloud deletion, guest/member/revoked restricted requests 0, 404 boundaries, authorized reader');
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
  const blank = '[data-gj-blank-input="gj-sq-u01-b01-k01"]';
  await has(blank);
  await evaluate(s => {
    const input = document.querySelector(s);
    input.value = '错误';
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  },blank);
  const prior = await evaluate(() => JSON.parse(localStorage.getItem('gongji_study_guest')).blanks);
  await search('尔雅');
  await press('Enter');
  await has('.ks-dialog');
  await send('Input.dispatchMouseEvent',{type:'mousePressed',x:2,y:2,button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:2,y:2,button:'left',clickCount:1});
  await until(() => !document.querySelector('.ks-dialog'));
  await click('.ks-jump');
  assert.equal(await spot(),'《尔雅》');
  assert.deepEqual(await evaluate(() => JSON.parse(localStorage.getItem('gongji_study_guest')).blanks),prior);
  await click('.ks-back');
  await returned();
  await delay(550);
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  for (const [term,row] of [['泥河湾','02'],['1968年','05']]) {
    await search(term);
    await click('.ks-jump');
    assert.equal(await spot(),term);
    assert(await evaluate(s => {
      const b = document.querySelector(s).getBoundingClientRect(), word = document.querySelector('.ks-word');
      const r = word.getBoundingClientRect();
      return getComputedStyle(word).animationName === 'none' && b.top<r.bottom && b.bottom>r.top;
    },'[data-gj-row="gj-sq-u01-b01-r'+row+'"]'));
  }
  assert.equal(await evaluate(() => JSON.parse(sessionStorage.getItem('zz.ks.return.v1')).length),1);
  await click('.ks-dismiss');
  assert(await evaluate(() => !document.querySelector('.ks-return') && !sessionStorage.getItem('zz.ks.return.v1')));
  await send('Emulation.setEmulatedMedia',{features:[]});
  await search('这里的河北指黄河以北');
  await click('.ks-view');
  await has('.ks-note');
  await click('.ks-primary');
  assert.equal(await spot(),'这里的河北指黄河以北');
  await click('.ks-back');
  await returned();
  await delay(550);
  await search('尔雅');
  await click('.ks-jump');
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
  console.log('PASS wrong blank, outside click, rows 2/5, reduced motion, multi-hop/dismiss, pit note, reload/history, bad URL and storage fallback');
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
      K.register(K.publicBook({id:'classics',title:'典籍速查',priority:100,route:'/zhishiku',data:'/data/zhishiku/classics.json'}));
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
  await send('Fetch.enable',{patterns:[{urlPattern:base+'/zhishiku*'},{urlPattern:base+'/data/zhishiku/*'}]});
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
  await send('Fetch.enable',{patterns:[{urlPattern:base+'/gongji?*',resourceType:'Document'}]});
  await search('尔雅');
  await click('.ks-jump');
  await has('.ks-layer .ks-paper');
  assert.equal(await evaluate(() => document.querySelectorAll('.ks-layer tbody tr').length),5);
  await click('.ks-layer .ks-exit');
  await returned();
  assert.deepEqual(await order(),prior);
  ws.removeEventListener('message',intercept);
  await send('Fetch.disable');
  console.log('PASS failed reader handshake, full table fallback and unchanged exam');
}
async function localEdit() {
  await go('/gongji?section=shengqing');
  await click('[data-gj-view="unit"]');
  const key = 'gj-sq-u01-b01-r01:c1';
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
  await golden(1440,900);
  await golden(1280,720);
  await cross();
  await mobile();
  await normal('moni',quiz);
  await normal('chongci','.cc-paper-card',xh);
  await liveExams();
  await performanceChecks();
  await detailed();
  await offline();
  await size(1280,800);
  await localEdit();
  await readerFailure();
  await deniedOnFailure();
  await wrongAnswers();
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
