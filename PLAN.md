# zhengzhi-study 多模块平台演进与单文件瘦身 · 架构规划

> 只读调研结论 + 可直接执行的切片。调研日期 2026-12-18，分支 `jiab011/multi-module-foundation`。
> 本文所有行号/字节数均来自对当前 `public/index.html`（3405 行，712,774 字节）与 `server.mjs`（413 行）的实测扫描。

---

## 0. 现状事实（已实测，勿再重复扫描）

### 0.1 `public/index.html` 体积分布

| 区块 | 行号 | 原始字节 | gzip |
|---|---|---|---|
| `<head>` 头部 | 1–6 | 248 | — |
| `<style>` 全部样式 | 7–1477 | 37,854 | 7,073 |
| `<body>` 骨架标记（顶栏 / 壳层 / 3 个浮层 / 登录弹窗） | 1479–1584 | 5,349 | — |
| **`<script id="appData" type="application/json">` 题库数据（单行）** | **1585** | **595,962**（其中 JSON 595,907） | **115,524** |
| `<script>` 应用逻辑（IIFE，`'use strict'`） | 1586–3403 | 73,344 | 18,856 |
| 结尾 | 3404–3405 | 17 | — |
| 合计 | 3405 | 712,774 | 144,282 |

结论：**83.6% 的体积是第 1585 行的单行 JSON**。代码部分只有约 116.5 KB（样式 37.9 KB + 逻辑 73.3 KB + 标记 5.3 KB）。拆分后 AI 改动只需读小文件，收益极大。

### 0.2 题库 JSON 结构（`DATA`，唯一解析点：第 1595 行 `JSON.parse(document.getElementById('appData').textContent)`）

```
meta { title, subtitle, stats{ units:60, blanks:836, pkItems:519, mcqs:200 } }
parts[3] { id:"part-N", num, title, chapters[] }
  chapters[7] { id:"ch-N-M", title, units[] }            // part-2 的 ch-2-1 title 为空串
    units[60] { id:"u-N", partNum, partTitle, chapterTitle, domainTitle, badge, title,
                paikengGroups[], mcqs[], blocks[] }      // 三者每个 unit 都存在且非空
      blocks[729] { kind: para| h4| h5| h3| callout, segments[] }
                  callout 无 segments，只有 { kind, label, text }（共 11 个）
        segments[2359] { type:"blank", id:"b-N", answer, underscores } | { type:"text", text }
      paikengGroups[] { pkIdx, title, items[] }
        items[519] { num, text, isCorrect, ansRaw, spans[{start,end,text}], corrections[], isConceptual }
      mcqs[200] { id:"mcq-P-N", part, num, qType, stem, statements[], options{A..}, answer, explanation }
```

实测校验（当前数据全部通过）：

- 60 units / **836 个 blank（id 唯一、无重复）** / **519 个排坑 item** / **200 道选择题（id 唯一，`answer` 均在 `options` 中）**。
- 排坑 item 中 198 条 `isCorrect:true`（无 `spans`、无 `corrections`，即"正确句"），321 条 `isCorrect:false`；`spans` 共 365 处，**`text.slice(start,end) === span.text` 365/365 全部吻合**。
- `JSON.stringify(JSON.parse(payload)) === payload`（往返恒等），无整数型 key，无 `</script>`、`<!--`、U+2028/2029。
- 原始 payload 的 SHA-256：`90307808cfecd276feca4b029c24e606f5f5cd7ef420fda8ca274622cdab9e8b`（拆分脚本的黄金指纹）。
- `DATA` 在脚本中**只被引用两处**：第 1683 行（构建 `unitMap/blankMap/pkMap/mcqMap`）与第 2184 行（`renderAll`）。

各章节体量（用于将来按章节懒加载的评估）：

| part / chapter | units | 字节 | 挖空 | 排坑 | 选择 |
|---|---|---|---|---|---|
| part-1 / ch-1-1 总论 | 4 | 37,946 | 109 | 27 | 7 |
| part-1 / ch-1-2 分论 | 12 | 115,857 | 244 | 110 | 33 |
| part-2 / ch-2-1（无标题） | 6 | 58,670 | 89 | 40 | 25 |
| part-3 / ch-3-1 重要会议 | 5 | 94,892 | 120 | 97 | 31 |
| part-3 / ch-3-2 重要讲话 | 14 | 136,434 | 123 | 113 | 49 |
| part-3 / ch-3-3 重要指示 | 10 | 54,099 | 35 | 65 | 16 |
| part-3 / ch-3-4 重要文件 | 9 | 97,504 | 116 | 67 | 39 |

### 0.3 进度状态 key 的生成规则（**零回归的核心约束**）

| 状态桶 | key 规则 | 代码位置 | 风险 |
|---|---|---|---|
| `state.blanks` | `seg.id`（`b-1`…`b-836`） | 1691、1856 | id 稳定即可 |
| `state.pk` | `u.id + '-pk-' + gi + '-' + ii` | 1699、1981 | **位置依赖**：unit 顺序、组顺序、条顺序 |
| `state.mcqs` / `state.mcqMarks` | `m.id` | 2069、2107、2145 | id 稳定即可 |
| `state.notes` | `u.id + '-b-' + bi` | 2210、2224 | **位置依赖**：unit 顺序、block 顺序 |

> 因此拆分**必须逐字节保序**，任何"顺手排序/去重/重排"都会让老账号的排坑与笔记记录错位。校验脚本必须比对"状态 key 全序列指纹"（见 §2.4）。

### 0.4 本地存储 key（保持原样，不要改名）

`zhengzhi_lilun_study_guest`、`zhengzhi_lilun_study_v2` / `_v1`（legacy 迁移）、`zhengzhi_lilun_study_user_<id>`、`zhengzhi_lilun_local_users_v1`、`zhengzhi_lilun_local_cur_user_v1`（第 1590–1593 行）。已天然带 `zhengzhi_lilun_` 模块前缀，多模块下**无需改动**。

### 0.5 启动时序（拆分时必须重排）

脚本是单个 IIFE：1595 解析 DATA → 1636 读本地 state → 1677–1708 建索引 Map → 2386 起绑定事件（`contentRoot` 委托、三个浮层）→ **3377 `renderAll()` → 3378 `initSession()`**（`initSession` 内 `fetch('/api/me')` 成功后 `applyLoggedInUser` 会再次 `renderAll`）。数据改为异步加载后，1677 之后的所有顶层代码必须包进 `async function boot()` 并在数据就绪后执行。

### 0.6 服务端现状

- 零依赖：`node:http/fs/path/crypto/zlib` + `node:sqlite`（`DatabaseSync`）。本机 Node v26.14.0；README 声明 22.13+/24+。
- 表：`users`、`sessions`、`user_states(user_id PK, state_json, updated_at)`。
- `/api/state`（PUT）对 state 做**白名单清洗**，只保留 `blanks/pk/mcqs/mcqMarks/notes`，其余 key 被丢弃；单用户上限 2 MB。
- 只有 `/` 与 `/index.html` 返回 HTML，且**启动时整文件预读 + 预 gzip + ETag**（`loadHtmlBundle`）；其余路径一律 404 JSON。
- Cookie `zz_sid`，`Path=/`、`HttpOnly`、`SameSite=Lax`；前端 API 全部写绝对路径 `/api/...`，**所以页面挪到 `/zhengzhi` 不影响任何 API 调用**。

### 0.7 环境事实

- `.gitignore` 第 5 行 `data/` 会匹配**任意层级**的 `data` 目录 —— 已用 `git check-ignore` 验证 `public/data/zhengzhi/zhengzhi.json` 被忽略。**拆分前必须先加例外，否则题库 JSON 永远提交不上去。**
- 样式中无外链资源（无 `url()`、无外部字体），`:root` 暖纸色变量在第 8–58 行；3 个媒体查询断点 1080 / 860 / 720px。
- 本机存在 Edge 与 Chrome（可用于 headless 冒烟测试）。

---

## 1. 目标目录与路由架构

### 1.1 目录布局

```
public/
  index.html                    # 新：总主页（轻量，< 25 KB）
  assets/
    css/tokens.css              # :root 暖纸色变量 + 基础排版（原 8–58 行）
    css/shell.css               # 顶栏 / 弹窗 / 按钮 / 账号区（共享壳层）
    css/hub.css                 # 主页专用，类名一律 hub- 前缀
    js/core/auth.js             # 共享账号客户端：me/login/register/logout
    js/core/api.js              # fetch 封装、错误文案
    js/hub.js                   # 主页逻辑：渲染模块卡片 + 进度总览
  modules/
    zhengzhi/
      index.html                # 仅骨架标记（原 1479–1584，约 5 KB）
      zhengzhi.css              # 模块样式（原 7–1477）
      zhengzhi.js               # 模块逻辑（原 1586–3403）
      module.json               # 模块注册清单（见 1.3）
      progress.js               # 纯函数 summarize(state) → {done,total,parts}
  data/
    zhengzhi/
      zhengzhi.json             # 唯一数据源（可读 pretty 版）
      zhengzhi.data.js          # file:// 兜底：`window.__ZZ_DATA__=<原 payload 逐字节>;`
tools/
  split-data.mjs                # 一次性无损拆分脚本（可重复执行，幂等）
  verify-data.mjs               # 数据完整性 / 状态 key 指纹校验
  e2e.mjs                       # 端到端路由 + 账号 + 老数据兼容验证
```

> 数据放 `public/data/<moduleId>/`（对应任务要求的 `/data/zhengzhi/*.json` URL），而不是模块目录内，以便将来对所有学科统一做校验与缓存策略。**第一步必须同时改 `.gitignore`**：
> ```
> !/public/data/
> !/public/data/**
> ```
> 备选：把数据放 `public/modules/zhengzhi/data/` 并用 `!/public/modules/*/data/` 放行 —— 两种都行，但只能选一种；本文按 `public/data/` 写。

### 1.2 路由表

| 方法 | 路径 | 行为 |
|---|---|---|
| GET/HEAD | `/` | 总主页 `public/index.html` |
| GET | `/index.html` | **302 → `/zhengzhi`**（老书签 / 老链接兼容；用 302 便于将来回切） |
| GET/HEAD | `/zhengzhi`、`/zhengzhi/`、`/zhengzhi/index.html` | 政治理论模块 `public/modules/zhengzhi/index.html` |
| GET/HEAD | `/data/zhengzhi/zhengzhi.json` | 题库 JSON（ETag + gzip，`Cache-Control: no-cache`） |
| GET/HEAD | `/data/zhengzhi/zhengzhi.data.js` | file:// 兜底脚本 |
| GET/HEAD | `/assets/**`、`/modules/<id>/**` | 静态资源（白名单扩展名） |
| GET | `/api/modules` | 已注册模块清单（供主页渲染） |
| GET/PUT | `/api/modules/:id/state` | 按模块读写进度（新增，见 §3） |
| 原有 | `/healthz`、`/api/me`、`/api/register`、`/api/login`、`/api/logout`、`/api/state` | **路径、语义、返回体全部保持不变** |

兼容策略要点：

1. API 路径一个都不改（前端本来就是绝对路径 `/api/...`，Cookie `Path=/`）。
2. 唯一的行为变化是 `/` 从"政治理论页"变成"总主页"。补偿：老书签 `/index.html` 302 到 `/zhengzhi`；主页首屏第一张大卡片就是"继续学习 · 政治理论"，并显示该账号在政治模块的进度。
3. 离线双击打开（`file://`）继续可用：`public/modules/zhengzhi/index.html` 走相对路径 `../../data/zhengzhi/zhengzhi.data.js`。

### 1.3 模块注册清单约定（`module.json`）

服务端启动时 `fs.readdirSync('public/modules')` 读取每个目录下的 `module.json`（缺文件 = 目录不是模块，跳过并打印警告），构建内存注册表。**新增一个学科模块 = 新建一个目录 + 一个 `module.json` + 静态文件，零服务端代码改动、零主页代码改动。**

```json
{
  "id": "zhengzhi",                       // 与目录名一致；正则 ^[a-z][a-z0-9-]{1,31}$
  "route": "/zhengzhi",                   // 固定为 "/" + id
  "title": "政治理论",
  "subtitle": "消化清单 · 排坑手册 · 讲义选择题",
  "icon": "政",                            // 单字徽标，缺省取 title 首字
  "order": 10,                            // 主页卡片排序，越小越靠前
  "enabled": true,
  "entry": "index.html",
  "data": { "url": "/data/zhengzhi/zhengzhi.json", "fallback": "/data/zhengzhi/zhengzhi.data.js",
            "global": "__ZZ_DATA__", "sha256Minified": "90307808…" },
  "stats": [                              // 主页卡片上的进度条
    { "key": "blanks", "label": "挖空", "total": 836 },
    { "key": "pk",     "label": "排坑", "total": 519 },
    { "key": "mcqs",   "label": "选择", "total": 200 }
  ]
}
```

新模块接入规范（写进 `docs/ADDING-A-MODULE.md`，A 组在第二步产出）：

1. 目录 `public/modules/<id>/`，必须含 `module.json` 与 `entry` 指向的 HTML。
2. 数据放 `public/data/<id>/`，在 `module.json.data` 声明；不得在 HTML 里内联超过 50 KB 的数据。
3. 样式类名加模块前缀（`zhengzhi-*` 现有类名**不改名**，避免回归；新模块从一开始就带前缀）。
4. 进度状态走 `GET/PUT /api/modules/<id>/state`，本地 key 用 `<id>_study_guest` / `<id>_study_user_<uid>`。
5. 进度统计提供 `progress.js`：`window.ZZModuleProgress['<id>'] = function (state) { return { done, total, parts:[{label,done,total}] }; };`（纯函数、无副作用、无 DOM）。
6. 账号登录统一用 `assets/js/core/auth.js`，不要自带登录弹窗。
7. 页面顶部保留"返回总主页"入口（`<a href="/">← 全部模块</a>`，样式用共享壳层）。

### 1.4 主页（`/`）设计要点

- 暖纸手账风：复用 `tokens.css` 的 `--bg #F6F3EC` 等变量，字体走现有 `--font-sans / --font-serif / --font-note` 变量，不引入外链字体。
- 顶部：站点标题 + 统一账号区（未登录显示"登录 / 注册"，登录后显示用户名 + 退出）。
- 模块卡片网格（每卡：徽标、标题、副标题、每个 `stats` 项一条进度条 + `done/total`、按钮"进入"）。
- 进度总览条：各模块完成率汇总；未登录时显示"登录后同步进度"提示，不显示 0%。
- 响应式复用 1080 / 720 两个断点。

---

## 2. 693 KB 单文件安全拆分方案

### 2.1 切分点（精确）

| 步骤 | 从 `public/index.html` 取出 | 去向 | 剩余 HTML |
|---|---|---|---|
| **1a 数据** | 第 **1585** 行整行 | `public/data/zhengzhi/zhengzhi.json` + `zhengzhi.data.js` | ≈ 116.8 KB |
| **1b 样式** | 第 **7–1477** 行 `<style>…</style>` 内容 | `public/modules/zhengzhi/zhengzhi.css`（8–58 行变量另存 `assets/css/tokens.css` 并由其 `@import`） | ≈ 78.9 KB |
| **1c 逻辑** | 第 **1586–3403** 行 `<script>…</script>` 内容 | `public/modules/zhengzhi/zhengzhi.js` | ≈ 5.5 KB |

**执行顺序必须是 1a → 1b → 1c，每步单独提交、单独跑校验与 E2E。** 1a 是收益最大、风险最低的一步（单行删除 + 一处解析替换）；先做 1a 就能立刻把 AI 改动成本降 84%。

### 2.2 数据加载方式

目标：首屏与现在一样"一次拿全、一次渲染"，不引入分片懒加载（位置依赖 key + 同步 `renderAll` 决定了懒加载要重写渲染流程，风险远大于收益；列为第三步可选优化）。

模块 HTML 中：

```html
<!-- 原第 1585 行删除，改为： -->
<script src="../../data/zhengzhi/zhengzhi.data.js" id="zzDataFallback" defer></script>  <!-- 仅 file:// 需要，见下 -->
<script src="zhengzhi.js" defer></script>
```

`zhengzhi.js` 的数据引导（替换第 1595 行）：

```js
async function loadData() {
  if (location.protocol === 'file:') {              // 离线双击：同步脚本已注入 window.__ZZ_DATA__
    return window.__ZZ_DATA__;
  }
  const r = await fetch('/data/zhengzhi/zhengzhi.json', { credentials: 'same-origin' });
  if (!r.ok) throw new Error('题库加载失败：HTTP ' + r.status);
  return r.json();
}
```

- `file://` 分支：`zhengzhi.data.js` 内容为 `window.__ZZ_DATA__=` + **原始 payload 逐字节** + `;`，因此 file:// 路径拿到的数据与今天**完全同字节**。该脚本由拆分脚本生成，不手工编辑。
- HTTP 分支：只请求 JSON；服务端预 gzip（level 6，与现状一致）+ ETag + `Cache-Control: no-cache`，浏览器二次访问走 304。
- **JSON 采用可 diff 的 pretty 格式**（自定义稳定格式化器：叶子对象压成一行、数组每项一行、无 key 重排）。实测：953,872 字节 / 16,304 行 / 最长行 722 字节 / gzip 128,306 字节（比 minified 多 12.8 KB，约 11%），换来的是 AI 与 git 都能按行读写。体积代价可接受，服务端可在 gzip 时用 level 9 追回一部分。
- 弱网体验：数据请求与 `zhengzhi.css` / `zhengzhi.js` 并行；HTML 内联一个极简骨架（"正在加载题库…"），`boot()` 完成后替换。失败时显示可读错误 + 重试按钮，而不是白屏。

### 2.3 逻辑改造要点（1c 阶段）

1. 把 1677 行之后的全部顶层代码包进 `async function boot(data)`，末尾 `boot(await loadData()).catch(showFatal)`；`state = loadStateFromStorage(GUEST_KEY)`（1636）保持在 boot 之前即可。
2. 事件绑定（2386 起）全部挂在已存在的 DOM 节点上，顺序不变；`renderAll()` / `initSession()` 移入 `boot` 末尾，保持"先 `renderAll` 再 `initSession`"的原顺序。
3. 统计总数仍由运行时计算（`blankMap.size` 等，2343–2347 行），不改成读 `meta.stats`，避免两套真相。
4. **不做**任何"顺手优化"：不改类名、不改 state key、不重排数组、不合并函数。

### 2.4 数据完整性校验脚本（`tools/verify-data.mjs`）

基准来源：`git show HEAD:public/index.html`（或拆分前的 tag），不把 712 KB 旧文件留在仓库里。

必检项（任一失败即中止拆分）：

1. **黄金指纹**：`sha256(原始 payload) === 90307808cfecd276feca4b029c24e606f5f5cd7ef420fda8ca274622cdab9e8b`。
2. **往返恒等**：`JSON.stringify(JSON.parse(newJsonText)) === originalPayload`（证明只改了空白，没改内容、没改顺序）。
3. **计数**：`units 60 / blanks 836 / pkItems 519 / mcqs 200`，与 `meta.stats` 四项逐一相等。
4. **状态 key 全序列指纹**（最重要）：按当前遍历顺序生成有序数组
   `['blank:'+seg.id …] + ['pk:'+u.id+'-pk-'+gi+'-'+ii …] + ['mcq:'+m.id …] + ['note:'+u.id+'-b-'+bi …]`，对旧 payload 与新 JSON 各算一次 SHA-256，**必须相同**。这一条直接证明老账号的每一条记录都还能落到原来的题目上。
5. **语义不变量**（防止以后改数据时静默损坏）：blank id 唯一；mcq id 唯一且 `answer ∈ options`；每个 `span` 满足 `text.slice(start,end) === span.text`；`isCorrect:true` 的 item 无 spans；unit 的 `blocks/paikengGroups/mcqs` 三个字段都存在。
6. **兜底脚本一致性**：`zhengzhi.data.js` 去掉前缀后缀后与原始 payload 逐字节相同。
7. 输出 `public/data/zhengzhi/CHECKSUMS.txt`（payload sha256 + key 指纹 + 计数），供 CI 与人工核对。

### 2.5 视觉 / 功能零回归验证

- **headless 冒烟**（Chrome/Edge `--headless --dump-dom --virtual-time-budget=15000`）分别对 `http://127.0.0.1:PORT/zhengzhi` 与 `file://…/public/modules/zhengzhi/index.html` 断言 DOM 计数：`.unit-card` = 60、`.blank-input` = 836、`.pk-item` = 519、`.mcq-card` = 200、`.xh-block-wrap` 数与 block 数一致、三个浮层与登录弹窗节点存在。
- **与旧版逐像素对比**：同一 Chrome headless 对旧版 `/` 与新版 `/zhengzhi` 截图（1440×900 与 390×844），人工或脚本比对；至少确认顶栏、目录、单元卡、挖空输入框、选择题卡片的布局与配色一致。
- **交互冒烟**（可用 `--remote-debugging-port` 或 Playwright-free 的 CDP 脚本，零依赖）：挖空输入回车 → 出现 `.is-ok/.is-err`；排坑划词 → 浮层出现并可提交；选择题点选项 → 判定 + 解析可见；登录弹窗可切换登录/注册。

---

## 3. 服务端与 SQLite 兼容性设计

### 3.1 静态托管升级

- 把 `loadHtmlBundle()` 泛化为 `StaticStore`：按规范化后的路径缓存 `{ raw, gzip, etag, mtime }`，请求时 `stat` 比对 mtime（开发时改文件即生效，无需重启），命中缓存直接发预 gzip 字节；未命中则读盘并压缩。
- 保留 `/` 与 `/zhengzhi` 两个入口的**启动预热**（沿用现有预读 + 预 gzip + ETag 的快路径）。
- 安全规则（必须实现，B 组负责核查）：
  - 仅 `GET` / `HEAD`；其余 405。
  - `decodeURIComponent` 包 try/catch；拒绝含 `\0` 的路径。
  - `path.resolve(PUBLIC_ROOT, rel)` 后必须 `startsWith(PUBLIC_ROOT + path.sep)`，否则 404（防 `..` 与 `%2e%2e`）。
  - 扩展名白名单：`html css js mjs json svg png jpg jpeg webp woff2 ico txt`；`.md`、`module.json` 不在白名单即不可通过 URL 访问（`module.json` 只由服务端读取）。
  - 拒绝任何以 `.` 开头的路径段。
  - 目录路径（`/zhengzhi/`）显式映射到 `index.html`，不做目录遍历。
- 响应头：`ETag` + `Vary: Accept-Encoding` + `Cache-Control: no-cache`（HTML 与 JSON 一致，保证内容更新立即生效）；`If-None-Match` → 304；`HEAD` 不发 body。
- 路由解析顺序：`/healthz` → `/api/*` → `/index.html`（302）→ 静态。未匹配一律 404 JSON（保持现状）。

### 3.2 SQLite 扩展（纯增量，零破坏性迁移）

**不修改、不删除现有三张表，不做任何 `ALTER TABLE`。** 新增一张表：

```sql
CREATE TABLE IF NOT EXISTS module_states (
  user_id    INTEGER NOT NULL,
  module_id  TEXT    NOT NULL,
  state_json TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, module_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
```

老账号兼容策略（**双写 + 惰性回填**，保证随时可回滚到旧版服务端）：

1. `PUT /api/state`（旧接口，语义不变）→ 写入 `user_states`（与今天完全相同），**同时镜像**写入 `module_states(user, 'zhengzhi')`，两份 `state_json` 逐字节相同。
2. `GET /api/me`（旧接口）→ 仍从 `user_states` 读，返回体字段不变。老前端、已登录的旧标签页、任何依赖它的脚本都不受影响。
3. 新接口 `GET /api/modules/zhengzhi/state`：
   - 若 `module_states` 有行 → 返回它；
   - 否则若 `user_states` 有行 → **把 `state_json` 原样复制**进 `module_states`（回填，只写一次、幂等），返回；
   - 都没有 → 返回空 state（`{blanks:{},pk:{},mcqs:{},mcqMarks:{},notes:{}}`），`updatedAt: 0`。
4. 新接口 `PUT /api/modules/zhengzhi/state` → 写 `module_states`，并对 `zhengzhi` **镜像回写** `user_states`（保持旧接口/回滚路径看到最新数据）。
5. `zhengzhi` 模块的清洗规则保持现有白名单（`blanks/pk/mcqs/mcqMarks/notes`）与 2 MB 上限；**其他模块**的 state 不做字段白名单（各模块自描述），仅校验 `typeof state === 'object'`、JSON 可序列化、≤ 2 MB，且 `module_id` 必须在注册表中存在（否则 404）。
6. 注册流程不变：仍向 `user_states` 写 `emptyStudyState()`；`module_states` 行在首次写入时再创建。

回滚安全性：因为 `user_states` 始终是最新（双写），任何时刻把服务端退回旧版本，老账号状态 **100% 原样可用**；`module_states` 只是被忽略的额外表。这是本设计的关键属性，E2E 必须验证（见 §4 B 组）。

### 3.3 主页所需接口

- `GET /api/modules`：返回注册表中 `enabled` 的模块，按 `order` 排序，字段取 `id/route/title/subtitle/icon/stats`（**不含** `data.sha256` 等内部字段）。
- 进度总览：主页登录后调用 `GET /api/me`（拿账号）+ `GET /api/modules/:id/state`（每个启用模块一次，可 `Promise.all`），再在浏览器端用各模块的 `progress.js` 计算 `done/total`。服务端**不执行**模块 JS、不理解模块语义，保持零耦合。模块数量到几十个之前，这个方案足够；若将来状态体量变大，再加 `GET /api/progress` 聚合接口（预留，不在本次实现）。

---

## 4. 三模型执行切片

### A 组 · Gemini 4 Neon（数据、样式/壳层、主页与前端切换）

**A0（前置，1 步）**：`.gitignore` 加 `!/public/data/` 与 `!/public/data/**`；`git check-ignore` 确认 `public/data/zhengzhi/zhengzhi.json` **不再**被忽略。

**A1（拆分脚本，核心）**：`tools/split-data.mjs` + `tools/verify-data.mjs`。
- 读取 `public/index.html`，用 `/<script id="appData" type="application\/json">([\s\S]*?)<\/script>/` 定位（断言恰好 1 处命中）。
- 写出 `public/data/zhengzhi/zhengzhi.json`（pretty 稳定格式）、`zhengzhi.data.js`（原 payload 逐字节包裹）、`CHECKSUMS.txt`。
- 生成不含第 1585 行的模块 HTML（1a 阶段先只做这一步，CSS/JS 仍内联）。
- 脚本幂等：重复执行结果一致；输入文件已拆分时直接退出并提示。

**A2（数据加载改造）**：`zhengzhi.js` 引导改为 `loadData()` + `boot(data)`；HTML 加骨架与错误态。

**A3（样式与壳层抽取）**：`tokens.css`（原 8–58 行）、`shell.css`（顶栏 / 账号区 / 弹窗 / 按钮）、`zhengzhi.css`（其余）。注意：共享壳层只包含**主页也要用**的部分，模块专有样式留在模块内，避免主页被 38 KB 样式拖累。

**A4（主页）**：`public/index.html` + `hub.css` + `hub.js` + `core/auth.js` + `core/api.js`。模块列表优先取 `/api/modules`，`file://` 或请求失败时回退到 `hub.js` 内置的静态清单（保证离线也能看到卡片）。卡片进度用 `progress.js`。

**A5（模块清单与文档）**：`public/modules/zhengzhi/module.json`、`progress.js`（挖空：`graded && ok`；排坑：`mode==='graded' && status==='ok'`；选择：`ok`）、`docs/ADDING-A-MODULE.md`。

**A6（模块页"返回主页"入口）**：顶栏左侧加 `← 全部模块`，不改动原有任何按钮与 id。

估算：**6 个子步骤，约 12–18 次工具调用；产出代码约 1,500 行（其中主页 ~450 行、脚本 ~250 行，其余为搬移）**。A1/A2 是高风险点，其余为机械搬移。

### B 组 · Codex 6.3 Astra（effort=medium）（服务端、边界核查、E2E）

**B1（静态托管）**：`StaticStore` + 白名单 + 路径穿越防护 + `/`、`/zhengzhi`、`/index.html` 302 路由；保留预热与 ETag/304/gzip/HEAD 行为。

**B2（SQLite 扩展）**：建 `module_states`；`/api/modules`、`/api/modules/:id/state`（GET/PUT）；`/api/state` 与 `user_states` 的双写镜像；惰性回填。不改老接口返回体。

**B3（E2E 脚本）**：`tools/e2e.mjs`，零依赖（Node 内置 `fetch` + `child_process`），用临时 `DATA_DIR` 启动服务后逐项断言：
- 路由：`/` 200（HTML）、`/index.html` 302 → `/zhengzhi`、`/zhengzhi` 与 `/zhengzhi/` 200、`/data/zhengzhi/zhengzhi.json` 200 且 gzip 后体积 < 140 KB、`/assets/**` 200、`/healthz` 200（GET+HEAD）。
- 安全：`/../server.mjs`、`/%2e%2e/server.mjs`、`/data/../server.mjs`、`/modules/zhengzhi/module.json`、`/.gitignore`、超长路径 → 全部 404；`POST /assets/x.css` → 405。
- 缓存：同一资源带 `If-None-Match` → 304；`Accept-Encoding: gzip` → `Content-Encoding: gzip` + `Vary`。
- 账号：注册 → 201 + `Set-Cookie`；重复注册 409；错误密码 401；`/api/me` 未登录 `{user:null}`；登录后返回 state。
- **老数据兼容（关键）**：先在 `user_states` 直接插入一条"老格式"记录（用 `node:sqlite` 直写，含 blanks/pk/mcqs/mcqMarks/notes 五个桶），再用 `GET /api/modules/zhengzhi/state` 读取 → 断言与写入的 JSON **深度相等**；`PUT /api/modules/zhengzhi/state` 后再 `GET /api/me` → 仍是最新值（镜像生效）；`PUT /api/state` 后 `GET /api/modules/zhengzhi/state` → 同样一致。
- 清洗：向 `/api/state` 传带未知 key 的 state → 返回的仍是五桶结构（与旧行为一致）。
- 数据校验：调用 `tools/verify-data.mjs`，全绿才继续。
- 输出 PASS/FAIL 清单与失败详情，退出码非 0 即阻断。

**B4（边界核查）**：复核 A 组产物的这些点并出具结论 —— ① `boot()` 前后 `renderAll`/`initSession` 顺序未变；② `state` key 生成规则未变（对照 §0.3 四条）；③ CSS 抽取后选择器未被意外改写、`@media` 断点齐全；④ JSON 请求失败时页面有可读错误；⑤ `file://` 路径仍可用。

估算：**4 个子步骤，约 10–14 次工具调用；产出代码约 600 行（server.mjs 增量 ~250 行，e2e ~350 行）**。

### 依赖关系

```
A0 → A1 → A2 ──┬────────────→ A3 → A4/A5 → A6
               └→ B1 → B2 → B3(含 B4 核查) → 全绿后合并
```
A1/A2 完成即可让 B 组开始 B1/B2（互不阻塞）；B3 在 A2 与 B2 都完成后做最终验收。

---

## 5. 风险清单与验收标准

### 5.1 风险

| # | 风险 | 等级 | 缓解 |
|---|---|---|---|
| R1 | 数组顺序被改动 → 老账号排坑 / 笔记记录错位（位置依赖 key） | **高** | `verify-data.mjs` 的"状态 key 全序列指纹"必须一致；拆分脚本禁止排序/去重 |
| R2 | 数据改异步加载后，顶层代码在数据就绪前执行 → 页面空白或 Map 缺项 | **高** | `boot(data)` 包裹 1677 行以后全部代码；headless 计数断言 60/836/519/200 |
| R3 | `.gitignore` 的 `data/` 吞掉 `public/data/` → 题库没进版本库、部署后 404 | **高** | A0 前置步骤 + `git check-ignore` 断言 + E2E 检查 `/data/...` 200 |
| R4 | `/` 从政治页变成主页 → 老书签 / 肌肉记忆失效 | 中 | `/index.html` 302 → `/zhengzhi`；主页首卡即政治理论并显示进度 |
| R5 | `zhengzhi.json` 与 `zhengzhi.data.js` 两份数据漂移 | 中 | 两者都由拆分脚本生成；校验脚本比对逐字节；`module.json` 记录 sha256 |
| R6 | 静态托管引入路径穿越 / 任意文件读取 | 中 | resolve + 前缀校验 + 扩展名白名单 + 拒绝点开头路径段；E2E 专项断言 |
| R7 | 状态迁移写坏老数据 | 中 | 只增表、双写镜像、从不 DELETE/UPDATE `user_states` 以外的内容；E2E 老数据往返断言；可随时回滚旧服务端 |
| R8 | 新模块 state 被 `/api/state` 白名单清洗掉 | 中 | 老接口保持白名单（不变）；新模块只走 `/api/modules/:id/state` |
| R9 | CSS 抽取后主页被 38 KB 模块样式拖累 / 类名冲突 | 低 | 只抽共享部分；主页类名 `hub-` 前缀；模块类名保持原样不改名 |
| R10 | pretty JSON 比 minified 大 12.8 KB gzip | 低 | 接受；服务端 gzip level 9；数据独立缓存，二次访问 304 |
| R11 | Node 版本差异（README 22.13+/24+，本机 v26） | 低 | 只用现有内置模块，不引入新 API；E2E 在 24 与本机各跑一次 |
| R12 | 拆分脚本被重复执行覆盖人工修改 | 低 | 脚本检测到输入已拆分即退出；JSON 与 `.data.js` 标注"生成物，勿手改" |

### 5.2 验收标准（逐条可勾）

**数据**
- [ ] `verify-data.mjs` 全绿：黄金指纹、往返恒等、计数 60/836/519/200、状态 key 指纹一致、语义不变量、兜底脚本逐字节一致。
- [ ] `git status` 显示 `public/data/zhengzhi/zhengzhi.json` 已被跟踪（未被忽略）。

**体积**
- [ ] `public/modules/zhengzhi/index.html` < 10 KB；`zhengzhi.js` ≈ 73 KB；`zhengzhi.css` ≈ 38 KB。
- [ ] `/zhengzhi` 首屏 gzip 传输量与现状（144 KB）相比不增加超过 15 KB。

**功能与视觉**
- [ ] headless 断言：`.unit-card` 60、`.blank-input` 836、`.pk-item` 519、`.mcq-card` 200。
- [ ] 三大功能冒烟通过：挖空回车批改、排坑划词替换、选择题作答 + 解析 + 个人标记；拓展笔记可新增 / 编辑 / 删除。
- [ ] 1440×900 与 390×844 截图与旧版对比无可见差异（顶栏、目录、卡片、配色、字体）。
- [ ] `file://` 直接打开模块页功能正常。

**服务端与兼容**
- [ ] `/`、`/zhengzhi`、`/zhengzhi/`、`/data/zhengzhi/zhengzhi.json`、`/healthz` 均 200；`/index.html` 302。
- [ ] 路径穿越与非法方法用例全部 404 / 405。
- [ ] 老账号记录（预先写入 `user_states`）经新接口读取深度相等；双写后两个接口读到的值一致。
- [ ] 旧接口 `/api/me`、`/api/state` 的返回体字段与旧版完全一致（字段集合与语义）。
- [ ] 用旧版 `server.mjs` + 同一 `study.db` 启动，老账号仍能登录并看到最新进度（回滚验证）。

**多模块底座**
- [ ] 新增一个最小示例模块（仅改目录 + `module.json` + 静态文件）后，主页自动出现卡片并可进入，服务端零代码改动。
- [ ] `docs/ADDING-A-MODULE.md` 存在且按它能走通上一步。

**边界**
- [ ] 未修改 `main` 分支，未 `git push`，未触碰远程服务器；除 `PLAN.md` 外本阶段未改任何业务代码。
