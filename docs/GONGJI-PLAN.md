# `/gongji` 公共基础知识模块 · 架构设计

> 状态：设计定稿（只读调研后产出）。本文件是 A1/A2/B 三组任务的唯一设计依据。
> 铁律：**`public/modules/zhengzhi/**`、`public/data/zhengzhi/**`、`/api/state`、`server.mjs` 默认零改动**。

## 0. 调研结论（已核实 / 未核实）

已核实（本设计的事实依据）：

- `docs/ADDING-A-MODULE.md`：声明式注册，新增模块 = 加目录 + `module.json` + 静态资源，不改服务端与主页。
- `server.mjs:140-158`：启动时扫描 `public/modules/*/module.json`，`enabled: true` 即进 `moduleIds`；`id` 须匹配 `^[a-z0-9_-]+$`，`route` 须为 `/<id>` 且不与保留路由冲突。
- `server.mjs:181-188`（StaticStore.serve）：`group === 'assets' || (['modules','data'].includes(group) && moduleIds.has(id))` ⇒ **只要 `gongji` 注册成功，`/modules/gongji/**` 与 `/data/gongji/*.json` 原生放行，`server.mjs` 零改动**。
- `server.mjs:167`（`load`）：`module.json` 永不对外（404）；扩展名须在白名单（`json` ✓）；`Cache-Control: no-cache` + 内容 SHA-256 弱 ETag（304），**无需手工做版本号缓存穿透**。
- `server.mjs:123-137`（`publicFile`）：路径段不得以 `.` 开头、不得以 `.`/空格结尾、不得含 `\ : %` 与控制字符、不得是符号链接 ⇒ 数据文件名只用 `[a-z0-9-]+\.json`。
- `server.mjs:550-571`：`GET/PUT /api/modules/<id>/state` 对任意已注册模块生效；非 `zhengzhi` 的 state **不做服务端清洗**（原样入库），上限 `MAX_STATE_BYTES = 2 MB`（超限 413）；未登录返回 401 ⇒ 游客态只能落 localStorage。
- `server.mjs:573-598`：`/api/modules/<id>/blank-overrides` 对任意模块可用（512 KB，共享）。v1 **不使用**，留作以后「全局挖空编辑」的可选扩展。
- `public/modules/zhengzhi/module.json` + `progress.js`：主页只消费 `stats[{key,label,total}]`；进度判定为 `blanks[id].graded && ok`、`pk[id].mode==='graded' && status==='ok'`、`mcqs[id].ok`；`progress.js` 签名 `(state, moduleMeta)`，纯函数。

未核实（**A1 / B3 必须自行阅读后再实现**，本设计不臆断）：

- `public/modules/zhengzhi/zhengzhi.js`（113 KB）：排坑「划词纠错」与 `xhHighlights` 的**具体交互与 state 形状**。本文件只约定 `gongji` 的数据侧 `spans` 形状与进度判定字段，交互须对齐老模块体验。
- `public/assets/js/core/api.js`、`auth.js`：`ZZApi` / `ZZAuth` 的实际方法名与游客→登录迁移方式。
- `tools/e2e.mjs`、`tools/verify-data.mjs` 的运行方式与断言结构。
- 两本 PDF 的一切细节（按红线未读）；下文页码均为**印页**，PDF 实际页序号可能偏移 1–2 页。

## 1. 板块划分（7 个一级 Tab）与数据文件

| # | sectionId | Tab 名 | 讲义来源（印页） | 刷题册题源 | 题数 |
|---|---|---|---|---|---|
| 1 | `falv` | 法律 | 第一编 民法 P1-11、第二编 刑法 P12-19 | 一章 T1-50 + 四章 T99 + 六章 T29 | 52 |
| 2 | `makesi` | 马哲 | 第三编 P20-26 | 二章 T51-100 | 50 |
| 3 | `zhengzhi` | 政治理论 | 第四编 P27-35（毛思想/中特/习思想） | 三章 T101-150 + 五章 T16 + 六章 T7 | 52 |
| 4 | `wenshi` | 文史 | 第五编 历史 P36-44、第六编 人文 P45-61 | 四章 T1-100 除去 T92/T96/T99 | 97 |
| 5 | `shengqing` | 省情地理 | 第七编 河北省情 P62-65、第八编 科技地理 P66-69 | 五章 T1-60 除去 T16 + 四章 T92/T96 + 六章 T55-60 | 67 |
| 6 | `jingji` | 经济 | 第九编 1-6 节（P70-76 内） | 六章 T1-30 除去 T7/T29 | 28 |
| 7 | `gongwen` | 公文 | 第九编 7-8 节（P70-76 内） | 六章 T31-54 | 24 |

合计 **370 题**（单选 366、多选 4：一章 T4/T5/T6、六章 T2）。

归类决策说明：

- 第八编「科技地理」**整体并入 `shengqing`**，不单独开 Tab：其 4 页内容（四大发明、数学、天文历法节气、地理、大江大河、地理之最）与 6 道科技题、2 道文史混入科技题同属一个知识簇；`shengqing` 内设「河北省情 / 科技常识 / 地理常识」三个单元组，避免零散。
- 第四编 + 刷题册三章合为「政治理论」（比「政治补充」更准确：9 页讲义 + 50 道新思想题是主体）。
- 第九编按节标题切成 `jingji`（1-6 节）与 `gongwen`（7-8 节），精确页码由 A2 回填。
- **错章题按真实学科归位**：`sourceNotes` 保留原章题号仅供溯源与复核，**界面不展示原书错章出处**。
- 讲义缺宪法/行政法，但一章含行政法/知产题：此类题 `unitId: null`，归入板块「通用题组」。

### 刷题册题号 → 稳定 ID

ID 与归位**解耦**：题号取原册**全局题号**（章内题号 + 章偏移），板块只是可变字段 `sectionId`。
理由：若 ID 里含板块码，B1 复核时把某题改归别板块就会换 ID，直接打断用户进度。

| 章 | 章内题号 | 全局题号（`gj-q-bs-NNN`） |
|---|---|---|
| 一 法律 | T1-50 | 001-050 |
| 二 马哲 | T1-50 | 051-100 |
| 三 新思想 | T1-50 | 101-150 |
| 四 文史 | T1-100 | 151-250 |
| 五 省情地理 | T1-60 | 251-310 |
| 六 经济公文科技 | T1-60 | 311-370 |

第五章章内题号 T_k 的全局题号为 `250 + k`，即 T8 = 258、T16 = 266、T20 = 270。

错章题落点（**唯一归属，别的批次跳过**）：

| 原题 | 全局题号 | 归入 | 写入批次 |
|---|---|---|---|
| 四章 T92（科技） | 242 | `shengqing` | A2-4 |
| 四章 T96（科技） | 246 | `shengqing` | A2-4 |
| 四章 T99（民法） | 249 | `falv` | A2-1 |
| 五章 T16（十五五内需） | 266 | `zhengzhi` | A2-2 |
| 六章 T7（政治） | 317 | `zhengzhi` | A2-2 |
| 六章 T29（刑法） | 339 | `falv` | A2-1 |
| 六章 T55-60（科技） | 365-370 | `shengqing` | A2-4 |

### 白洋淀重题（五章 T8 / T20）

两题均考「白洋淀为河北最大淡水湖」。处理：**全量保留两题**（370 题量不变），各自独立 ID（258 / 270），T20 打 `dupOf: "gj-q-bs-258"`；前端整章刷题默认折叠 `dupOf` 非空的题（提供「显示重复题」开关）。两题进度各自独立记账，互不覆盖。
⚠️ 该表述与「衡水湖」存在常见争议，B1 必须复核并在解析中说明口径；有分歧则 `needsVerify: true`。

### 文件布局

```text
public/data/gongji/
  manifest.json      # 板块清单 + 统计（生成物）
  falv.json  makesi.json  zhengzhi.json  wenshi.json  shengqing.json  jingji.json  gongwen.json
public/modules/gongji/
  module.json  index.html  gongji.css  gongji.js  progress.js
```

不做 `gongji.data.js`（离线 `file://` 放弃，页面检测到 `file:` 时显示「请通过 HTTP 服务访问」提示），避免维护冗余副本。

## 2. JSON Schema

### 2.1 `manifest.json`（由脚本生成，勿手改）

```json
{
  "schemaVersion": 1,
  "moduleId": "gongji",
  "placeholder": false,
  "sections": [
    { "id": "falv", "title": "法律", "file": "falv.json", "bookRef": "讲义 P1-19",
      "stats": { "units": 14, "blocks": 90, "blanks": 210, "paikeng": 46, "mcqs": 52 } }
  ],
  "totals": { "units": 0, "blocks": 0, "blanks": 0, "paikeng": 0, "mcqs": 370 }
}
```

`module.json` 的 `stats`（`blanks` / `pk` / `mcqs` 三项，与 `/zhengzhi` 同 key）与 `progress.js` 的 `DEFAULT_TOTALS` 必须与 `totals` 一致，由校验脚本强制。

### 2.2 板块 JSON

```json
{
  "schemaVersion": 1,
  "sectionId": "falv",
  "title": "法律",
  "placeholder": false,
  "sources": ["北宋"],
  "stats": { "units": 14, "blocks": 90, "blanks": 210, "paikeng": 46, "mcqs": 52 },
  "units": [
    {
      "id": "gj-fl-u01",
      "sectionId": "falv",
      "title": "民法概述与民事法律关系",
      "bookRef": "P1-2",
      "sources": ["北宋"],
      "sourceNotes": "北宋公基串讲讲义 第一编第一节",
      "blocks": [
        { "id": "gj-fl-u01-b01", "type": "para",
          "text": "民法调整{{平等主体}}之间的人身关系和财产关系。",
          "blanks": [ { "id": "gj-fl-u01-b01-k01", "answer": "平等主体", "alts": [] } ] },
        { "id": "gj-fl-u01-b02", "type": "table", "caption": "民事行为能力对比",
          "columns": ["类型", "年龄", "效果"],
          "rows": [ { "id": "gj-fl-u01-b02-r01",
                      "cells": ["完全民事行为能力人", "{{18周岁以上}}", "可独立实施民事法律行为"] } ],
          "blanks": [ { "id": "gj-fl-u01-b02-k01", "answer": "18周岁以上", "alts": ["18周岁"] } ] },
        { "id": "gj-fl-u01-b03", "type": "tip", "tipKind": "易错点",
          "title": "限制民事行为能力人的年龄界限", "text": "8 周岁以上，不含本数以外的情形。" }
      ],
      "paikengGroups": [
        { "id": "gj-fl-u01-g01", "title": "民法易错点",
          "items": [ { "id": "gj-fl-pk01",
                       "wrong": "8 周岁以下的未成年人为限制民事行为能力人",
                       "right": "8 周岁以上的未成年人为限制民事行为能力人",
                       "note": "不满 8 周岁为无民事行为能力人",
                       "spans": [ { "blockId": "gj-fl-u01-b01", "quote": "平等主体" } ],
                       "sources": ["北宋"] } ] }
      ],
      "mcqIds": ["gj-q-bs-001", "gj-q-bs-002"]
    }
  ],
  "mcqs": [
    { "id": "gj-q-bs-001", "sectionId": "falv", "unitId": "gj-fl-u01",
      "qType": "单选",
      "stem": "下列关于民事法律关系的表述，正确的是（ ）。",
      "options": [ { "key": "A", "text": "…" }, { "key": "B", "text": "…" },
                   { "key": "C", "text": "…" }, { "key": "D", "text": "…" } ],
      "answer": "A",
      "explanation": "A 正确：……；B 错在……；C 错在……；D 错在……。",
      "sources": ["北宋"],
      "sourceNotes": "北宋公基专项刷题册 一章 T1",
      "needsVerify": false }
  ]
}
```

字段约定：

- `blocks[].type`：`para`（句段挖空）| `table`（对比表格挖空）| `tip`（`tipKind` ∈ `口诀 | 易错点 | 做题方法 | 公式`；tip 不挖空）。
- 挖空：正文/单元格内用 `{{答案}}` 标记，槽位定义统一收在同 block 的 `blanks[]`（按出现顺序一一对应），槽位 ID = `<blockId>-k<NN>`。
- `spans`：**只存 `blockId` + `quote`，不存字符偏移**（挖空标记或文案微调不会打乱偏移）。校验脚本断言 `quote` 在该 block「挖空还原后的纯文本」中**恰好出现一次**；运行时用 `indexOf` 定位并高亮。
- `mcqs[].qType`：`"单选" | "多选"`；`answer` 单选为大写字母（如 `"A"`），多选**按字母升序无分隔**（如 `"BD"`），判分按集合比较。
- `statements?`：仅 `①②③④` 组合/计数题填写，数组按序号排列；其余题省略该字段。
- `unitId`：可为 `null`（讲义未覆盖的宪法/行政法/知产等），此时归入板块通用题组。
- `needsVerify`（布尔，默认 `false`）+ `verifyNote`（≤ 20 字）：2025-2026 时政、河北地方最新表述、或双模型有分歧时置 `true`，界面显示「⚠️ 待核对课上答案」。
- `dupOf`：重复题指向主题目 ID（仅 T20）。
- `sourceNotes`：原书章节/题号，仅溯源，**界面不展示**。

### 2.3 稳定 ID 规范（永久、只增不改）

| 实体 | 格式 | 示例 |
|---|---|---|
| 板块 | `gj-<sec>`（sec ∈ fl/mk/zz/ws/sq/jj/gw） | `gj-fl` |
| 单元 | `gj-<sec>-u<NN>` | `gj-fl-u01` |
| 块 / 表格行 | `gj-<sec>-u<NN>-b<NN>` / `-r<NN>` | `gj-fl-u01-b02` |
| 挖空槽 | `<blockId>-k<NN>` | `gj-fl-u01-b02-k01` |
| 排坑组 / 条目 | `gj-<sec>-u<NN>-g<NN>` / `gj-<sec>-pk<NN>` | `gj-fl-pk01` |
| 选择题 | `gj-q-<src>-<NNN>`（src ∈ bs/js/oc，NNN 为原册全局题号） | `gj-q-bs-001` |

硬规则：**任何用户进度 state key 都不得使用数组下标**；ID 一经发布不复用、不重编号、不因改归板块而变更；下架用 `deprecated: true`（界面隐藏、state 保留）。`/zhengzhi` 老的 `u-1-b-0` 式 key 在 `gongji` 中禁止出现。

### 2.4 跨机构增量合并协议（为津仕 / 欧创预埋）

- 每个 unit / 排坑条 / 选择题都带非空 `sources: ["北宋"]`（以后可为 `["北宋","津仕"]`），可选 `sourceNotes`。
- 合并 = **只追加**：津仕内容以自身机构码新建 ID（`gj-js-fl-u01`、`gj-q-js-001`），绝不改写或重排北宋条目；数组顺序仅影响展示，不参与 state key。
- 与北宋重复的题/知识点：两条都保留，用 `dupOf`（题）或 `relatedIds`（单元）关联，前端折叠重复项；**各自进度独立**，老用户刷题进度、错题、高亮 100% 不错位。
- 新增板块文件只需在 `manifest.json` 追加一节并重跑统计脚本，不动已有文件。

## 3. 前端模块设计（`public/modules/gongji/`）

- `module.json`：`id: "gongji"`, `route: "/gongji"`, `title: "公共基础知识"`, `subtitle: "消化清单 · 排坑手册 · 专项刷题"`, `icon: "公"`, `order: 20`, `enabled: true`, `entry: "index.html"`, `stats: [blanks/pk/mcqs]`, `data: { "manifest": "/data/gongji/manifest.json" }`。
- `index.html`（< 10 KB）：引入 `/assets/css/tokens.css`、`/assets/css/shell.css`、`gongji.css`；`/assets/js/core/api.js`、`auth.js`、`progress.js`、`gongji.js`；保留 `<a class="topbar-back" id="hubBackLink" href="/">← 全部模块</a>`。
- `gongji.css`：全部类名 `.gj-` 前缀，暖纸手账风变量取自 `tokens.css`。
- `gongji.js` / `progress.js`：见下。

核心交互：

1. **板块 Tab**（7 个，吸顶）+ 懒加载：首屏只取 `manifest.json`（用于进度条与题量），切换板块时 `fetch('/data/gongji/<id>.json')`，内存 Map 缓存，失败可重试。
2. **双视图**：
   - 「按单元学」：单元手风琴 → 每单元三段：**消化清单**（para 挖空 + 表格挖空，表格响应式横向滚动）、**排坑手册**（先自测判定再展开纠错）、**配套选择题**（`mcqIds`）。
   - 「本板块刷题」：按 ID 顺序列出该板块全部题；筛选器：全部 / 未做 / 错题 / ⚠️待核对 / 多选 /（重复题开关）。
   - 两视图共用同一题 ID，进度互通。
3. **多选题**：复选框勾选 → 「提交」后按集合判分 → 展开解析。
4. **划词重点高亮**：在 block 内选中文本 → 浮层「标重点」→ 按 `blockId` 存 `{ q: 选中文本, c: 色号 }`，对齐 `/zhengzhi` 的 `xhHighlights` 体验；渲染时 `indexOf` 定位，找不到则静默丢弃。
5. **挖空自测**：点击槽位输入 → 提交判分（trim、全半角归一、接受 `alts`）→ 可「看答案」。
6. **本地/云同步**：游客 `localStorage['gongji_study_guest']`；登录 `gongji_study_user_<userId>` 并 `GET/PUT /api/modules/gongji/state`（请求体 `{ state }`）；登录时把游客态按键合并到用户态（冲突以用户态为准）。

### 3.1 `state` 结构与体积预算

```json
{
  "v": 1,
  "blanks": { "gj-fl-u01-b01-k01": { "graded": true, "ok": true } },
  "pk":     { "gj-fl-pk01": { "mode": "graded", "status": "ok" } },
  "mcqs":   { "gj-q-bs-001": { "ok": false, "picked": "B", "t": 1763500000000 } },
  "hl":     { "gj-fl-u01-b01": [ { "q": "平等主体", "c": 0 } ] },
  "ui":     { "section": "falv", "view": "unit", "unitId": "gj-fl-u01" }
}
```

体积上限（远低于 2 MB）：预计 blanks ≤ 2500 × ~70 B ≈ 175 KB、mcqs 370 × ~75 B ≈ 28 KB、pk ≤ 400 × ~60 B ≈ 24 KB、高亮硬上限 3000 条 × ~60 B ≈ 180 KB ⇒ **合计 < 450 KB**。前端写入前自检序列化字节数，超 1.5 MB 时按 `t` 淘汰最旧高亮并提示。

### 3.2 `progress.js` 规则

`window.ZZModuleProgress.gongji(state, moduleMeta)`，纯函数、无 DOM、容忍 `null`/`{}`：`blanks` 计 `graded && ok`（只认 `gj-` 前缀 key）、`pk` 计 `mode==='graded' && status==='ok'`、`mcqs` 计 `ok`；各维度 `Math.min(done, total)`，`total` 取 `moduleMeta.stats`、回退 `DEFAULT_TOTALS`；返回 `{ done, total, parts[3] }`，与主页卡片进度条无缝联动。

## 4. 任务切分（三模型并行 / 接力）

### A1 组（Gemini 4 Neon）· 前端闭环

- 产出 `public/modules/gongji/{module.json,index.html,gongji.css,gongji.js,progress.js}` + `public/data/gongji/manifest.json` + **占位样例** `public/data/gongji/falv.json`（2 单元 / 3 题，`"placeholder": true`，覆盖 para + table + tip + 排坑 + 单选 + 多选 + `needsVerify` 各一例）。
- 占位文件由 A2-1 **整体覆盖**，A2 任何批次都不得编辑 `manifest.json`。
- 交付前自测：注册成功、Tab 切换、懒加载、挖空/排坑/刷题/高亮、`PUT state` 持久化、主页进度条联动。
- **先读** `zhengzhi.js`（排坑与高亮交互）、`assets/js/core/{api,auth}.js`，对齐体验与接口。

### A2 组（Gemini 4 Neon）· 4 个互不冲突的数据批次

每个批次**只写自己负责的板块 JSON 文件**（整文件生成，不做局部合并），不得改前端与 `manifest.json`；`worker_done` 中回报本批次统计（units/blocks/blanks/paikeng/mcqs）。

| 批次 | 讲义印页 | 写入文件 | 负责题号（全局） | 跳过题号 |
|---|---|---|---|---|
| A2-1 | P1-19 民法、刑法 | `falv.json` | 001-050、249、339 | — |
| A2-2 | P20-35 马哲、政治理论 | `makesi.json`、`zhengzhi.json` | 051-150、266、317 | — |
| A2-3 | P36-61 历史、人文 | `wenshi.json` | 151-250 除 242/246/249 | 242、246、249 |
| A2-4 | P62-76 省情、科技地理、经济、公文 | `shengqing.json`、`jingji.json`、`gongwen.json` | 251-310 除 266、311-370 除 317/339、242、246 | 266、317、339 |

各批次共同标准：

- **内容提取，不要原文层**：讲义提炼为结构化学习单元，不保留整页原文对照。
- **挖空**：只挖关键判别点（对比项、主体、期限、数字、原则名称、易混概念）；para 约每 25-40 字 1 空，table 只挖对比单元格（表头/行首不挖）且单表 ≤ 40% 单元格；答案 ≤ 12 字，同义写法进 `alts`；不得重叠、不得挖 tip 标题。
- **排坑**：34 处【易错点】+ 3 处【错误说法清单】逐条转写为 `wrong`（≤ 40 字）/ `right` / `note`，`spans.quote` 必须能在目标 block 唯一命中；4 处图片型易错点**转写为文字**，不引入图片资源。
- **答案与解析（370 题全做）**：解析 60-150 字，说明正确项依据与主要干扰项错因；组合题逐条判 `①②③④`；多选题逐项说明；不得出现「书中无答案」之类占位话术。2025-2026 时政（全球治理倡议、三中全会、十五五）、河北地方（雄安、十一次党代会、白洋淀）等题置 `needsVerify: true` + `verifyNote`；拿不准就标 `needsVerify`，不得臆造。
- **脏数据清洗（出现即处理）**：页眉 `北宋公考 微信 bs202407`、广告 `biguo368`、章末纸背透印镜像乱码（PDF p.27、p.64）、编尾空白残表、生僻字缺字与形近错字、伪双栏词条表（合并为单列表）、漏字与画线丢失（四章 T81「令堂」）、表项错位（p.68 四渎与长江、p.69 大运河误入河北文化）、2 处马政经公式图片（`m'=m/v`、`p'=m/(c+v)`，转为 `tip` 文本公式）。
- **ID**：严格按 §2.3；先按 §1 表格定 `sectionId`/`unitId`，再写 ID。

### B 组（Codex 6.3 Astra `medium`）

- **B1 答案复核**：对 4 批 JSON 中 370 题的 `answer` / `explanation` 做第二轮独立复核；修正错误答案与解析；补齐漏标的 `needsVerify`（尤其白洋淀 T8/T20、十五五、2025.9 全球治理倡议、河北最新表述）；确认多选答案已升序归一；产出 `docs/GONGJI-REVIEW.md`（仅列被改动的题 ID 与原因）。
- **B2 校验脚本**：新增 `tools/verify-gongji.mjs`（纯 Node，无新依赖）+ `tools/gongji-manifest.mjs`（由板块 JSON 生成 `manifest.json`，并同步 `module.json.stats` 与 `progress.js` 默认值）。校验项：Schema 必填字段与类型；题量 = 370、单选 366 / 多选 4、各板块题数与 §1 表一致；`answer` 合法（单选 1 字母、多选 ≥ 2 字母升序）；选项恰为 A/B/C/D 且不重复；无广告/页眉/镜像乱码/占位话术；`placeholder` 必须为 `false`；`spans.quote` 在目标 block 唯一命中；`{{}}` 与 `blanks[]` 数量一致且答案一致；全库 ID 唯一、格式合规、**无下标式 key**；`mcqIds` 与 `mcqs[].unitId` 双向一致；`sources` 非空；统计数三方一致；`needsVerify` 项必须有 `verifyNote`。
- **B3 前端审校 + 回归**：审 A1 代码（懒加载缓存、state 体积、游客迁移、多选判分、`file://` 提示）；**仅在实测需要时**对 `server.mjs` 打最小补丁（预期为零改动）；扩展并跑通 `tools/e2e.mjs`（加 `/gongji` 注册、静态放行、state 读写、`module.json` 404 用例）与 `tools/verify-data.mjs`；确认 `/zhengzhi` 零回归。

## 5. 验收标准

命令（均在本 worktree 根目录）：

1. `node tools/gongji-manifest.mjs && node tools/verify-gongji.mjs` → 退出码 0，无 warning。
2. `node tools/verify-data.mjs` → 通过（`/zhengzhi` 数据未受影响）。
3. `node tools/e2e.mjs` → 全绿，含新增 `/gongji` 用例。
4. `git status -- public/modules/zhengzhi public/data/zhengzhi server.mjs` → **空输出**；`git diff main -- server.mjs` 为空（除非 B3 记录了最小补丁及理由）。
5. 启动服务后：`GET /api/modules` 含 `gongji`（`order: 20`，排在 `zhengzhi` 之后）；`GET /gongji` 200；`GET /data/gongji/manifest.json` 与 7 个板块 JSON 均 200；`GET /modules/gongji/module.json` → 404。

页面检查（人工）：

6. 7 个 Tab 均可切换并懒加载，Network 中每板块 JSON 只请求一次；刷新后停留在上次板块。
7. 单元视图：para 挖空、表格挖空、tip 卡片、排坑自测、配套选择题均可交互；刷题视图筛选（未做/错题/⚠️待核对/多选）计数正确，T20 默认折叠。
8. 多选题勾选提交后判分正确，解析展开；错题可重做。
9. 划词高亮保存后刷新仍在；挖空/排坑/刷题进度刷新后仍在。
10. 登录后进度经 `/api/modules/gongji/state` 同步，返回 `/` 主页卡片进度条与模块内计数一致；state 序列化体积 < 450 KB。
11. `/zhengzhi` 页面功能与改动前一致（挖空、排坑、刷题、高亮、全局挖空编辑）。
