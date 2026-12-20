# 扩容总规划：模块 3/4/5 + 隐藏模块权限体系

> 状态：**规划稿（只读调研后产出，未改动任何已有代码）**。分支 `jiab011/mock-xingce-expansion`。
> 依据：`server.mjs`（717 行）、`public/assets/js/hub.js`（342 行）、`public/assets/js/core/auth.js`（631 行）、`public/index.html`（98 行）、`docs/ADDING-A-MODULE.md`、`public/modules/*/module.json`、`public/data/gongji/manifest.json`。**未读取任何 PDF/DOCX 与 `public/data/**` 大 JSON。**
> 规模基线：模块 3 = 34 套 × 50 题 = **1,700 道四选一**（公基 1–30 / 行测 31–50），图文题仅约 20–40 道；模块 5 文 = **594 道纯文字四选一**（无答案无解析）；模块 5 理 = **152 页纯扫描图**（无答案无解析）。

---

## 1. 五大模块总览与主页卡片架构

| order | id | route | 标题 | 数据目录 | 可见性 |
|---|---|---|---|---|---|
| 10 | `zhengzhi` | `/zhengzhi` | 政治理论 | `public/data/zhengzhi/` | public（不动） |
| 20 | `gongji` | `/gongji` | 公共基础知识 | `public/data/gongji/` | public（不动） |
| 30 | `moni` | `/moni` | **开刷模拟题** | `public/data/moni/` | public |
| 40 | `chongci` | `/chongci` | **全真模考冲刺** | `public/data/chongci/` | public |
| 50 | `xingce` | `/xingce` | **北宋行测文理** | `public/data/xingce/` | **authorized（受控）** |

**模块 4 命名**：主推 **「全真模考冲刺」/ `chongci`**。理由：①「全真」对应"整卷原序限时自测"这一核心卖点；②「模考」覆盖 20 号后各家各期模拟卷；③「冲刺」承接终极押题卷的时间节点感；④ 名字不含"押题/保过"等夸张词，route 短且与 `moni`/`xingce` 无歧义。备选：「冲刺模考营」`/mochao`（若主人偏好"营"的陪伴感可一键替换，仅改 `module.json` 与目录名）。

### 1.1 主页 `/` 卡片升级（零破坏方案）

现状：`hub.js` 的 `renderGrid()` 对所有模块走**同一条默认渲染路径**（icon + 标题 + `sum.parts` 进度条 + 底部一个「进入学习」按钮），数据来自 `GET /api/modules`（服务端只暴露 `id/route/title/subtitle/icon/stats`）与 `progress.js` 的 `{done,total,parts}`。

升级原则：**默认路径一行不改，只加一个按 `card.type` 分派的可选扩展**。

1. `module.json` 新增可选字段 `"card": { "type": "default" | "quiz" }`；服务端白名单**追加暴露 `card`**（只透传 `type`，不透传其它内部字段）。`zhengzhi`/`gongji` 不写该字段 → 走默认路径，行为完全不变。
2. `progress.js` 返回值允许附加**可选**字段，缺省时 `hub.js` 走旧逻辑：
   ```js
   return {
     done, total,
     parts: [
       { key: 'brushed', label: '已刷题量', done: 412, total: 1700 },
       { key: 'wrong',   label: '错题本',   done: 37,  total: null, href: '/moni?view=wrongbook' }
     ],
     actions: [
       { key: 'mix', label: '调配', kind: 'button' },
       { key: 'go',  label: '开刷', kind: 'primary', href: '/moni' }
     ]
   };
   ```
3. `hub.js` 改动面（约 25 行）：
   - `renderGrid` 内：`part.href` 存在 → 该进度条整行渲染为 `<a class="hub-stat-row is-link">`（**整条可点击直接进错题本**）；否则保持现状。
   - `sum.actions` 存在 → 底部渲染按钮组；否则保持单个「进入学习 →」。
   - 新增 `public/assets/js/hub-mix.js`（仅当存在 `card.type==='quiz'` 模块时按需加载）：负责「调配」弹窗，提交时读取当前 `moni` state → 合并 `mix.plan/include` → `ZZApi.putModuleState('moni', …, keepalive)` → `location.href = '/moni?view=brush&from=mix'`。
4. 模块 3 卡片最终形态：顶部标题区不变 → 中间两条（已刷 `X / 1700`、错题本 `N 题` 整条可点）→ 底部右侧 `[调配] [开刷]`。
5. 顶部「全部模块总完成率」`renderOverview()` 逻辑不变（按各模块 `sum.done/total` 汇总）。
6. 模块 5 受控隐藏：**`hub.js` 无需任何改动**，服务端 `GET /api/modules` 过滤后前端天然不渲染；被授权用户刷新即出现。
7. `file://` 离线：`FALLBACK_MODULES` 保持只含 `zhengzhi`；新模块与 `gongji` 一样要求 HTTP 访问。

### 1.2 共享刷题核心（减少重复代码的关键）

模块 3/4/5 共用同一套前端核心，放在 `public/assets/js/core/`（全部 `qz-` 前缀）：

| 文件 | 职责 |
|---|---|
| `quiz-cats.js` | 11 大类 + 细分类字典（唯一真源，三模块共用） |
| `quiz-data.js` | `manifest.json` 读取、分片懒加载、别名（去重）映射、图片路径解析 |
| `quiz-state.js` | state 读写 / 游客→登录合并 / 体积裁剪 / 节流同步（复用 `api.js`） |
| `quiz-engine.js` | 渲染材料 + 题干 + 选项 + 解析（`**关键词**` 加粗）、判分、错题本钩子 |
| `quiz-highlight.js` | 极简划过即高亮（**无弹窗**） |
| `quiz-mix.js` | 调配组卷抽题算法 |
| `quiz.css` | 共享样式 |

模块各自只保留：外壳 HTML、视图切换（分类/套卷/书序）、模块特有 CSS。**禁止在三个模块里各写一份判分/高亮/同步逻辑。**

---

## 2. 统一分类标准字典

**展示规则**：所有界面**不区分、不展示题目出自哪家机构**；分类内按题库内部稳定序号排序。题目保留 `src.paper`（匿名编号 `P01`–`P34` / `C01`–… / `BS-W` / `BS-L`）**仅供质检与溯源**，前端不渲染。

### 2.1 公基 7 类（ID 与 `gongji` 的 section id 完全一致）

`falv` 法律 · `makesi` 马哲 · `zhengzhi` 政治理论 · `wenshi` 文史 · `shengqing` 省情地理 · `jingji` 经济 · `gongwen` 公文

### 2.2 行测 4 大类 + 细分类

| 大类 | 细分类 ID | 中文名 | 判定要点 |
|---|---|---|---|
| `yanyu` 言语理解 | `yanyu.pianduan` | 片段阅读 | 主旨/意图/标题/下文推断 |
| | `yanyu.tiankong` | 逻辑填空 | 实词成语辨析、语境呼应 |
| | `yanyu.paixu` | 语句排序/衔接 | 排序、句子填空、接语选择 |
| | `yanyu.xijie` | 细节判断 | 细节理解、信息核对（与主旨题区分：问"下列说法正确/错误"） |
| `luoji` 逻辑判断 | `luoji.dingyi` | 定义判断 | 主体/客体/方式/目的要件比对 |
| | `luoji.leibi` | 类比推理 | 语义/逻辑/语法关系 |
| | `luoji.xingshi` | 形式逻辑 | 翻译推理、真假推理、集合推理 |
| | `luoji.lunzheng` | 论证逻辑 | 加强/削弱/前提/解释/评价 |
| `ziliao` 资料分析 | `ziliao.liang` | 增长量 | 增减量、增量比较 |
| | `ziliao.lv` | 增长率 | 同比、环比、年均与混合增速 |
| | `ziliao.jiqi` | 基期与现期 | 基期还原、现期和差与综合读数 |
| | `ziliao.bili` | 比重与比值 | 部分与整体、两期比重、比值趋势 |
| | `ziliao.pingjun` | 平均数与倍数 | 人均、平均数变化与倍数 |
| `shuliang` 数量关系 | `shuliang.gongcheng` | 工程问题 | 效率与合作 |
| | `shuliang.xingcheng` | 行程问题 | 相遇与追及 |
| | `shuliang.jingji` | 经济利润与浓度 | 折扣、计价、溶液 |
| | `shuliang.jihe` | 几何问题 | 面积、体积与相似 |
| | `shuliang.pailie` | 排列组合与概率 | 排列、组合与概率 |
| | `shuliang.fangcheng` | 方程与基础计算 | 方程、年龄、数列与周期 |
| | `shuliang.zuiyou` | 最值与容斥 | 最值、统筹与集合 |

**分类口径（重要）**：
- 按**解题核心方法**归类，不按材料外观归类（材料是文字/表格/图形只作为 `material.type` 标签）。
- 按模拟、冲刺、文理的顺序，资料分析分别为 77、12、160 题，数量关系分别为 81、12、80 题。按上表顺序，资料分析五类共 249 题（33、48、53、52、63），数量关系七类共 173 题（20、21、32、17、41、26、16）。
- 定稿依据为全量 rawTopic、章节与标签。综合读数并入基期与现期，平均数的变化仍归平均数，利润最优化按主要解法区分计价与最值。
- 一题只归一个细分类（取主要考点）；多考点题附 `tags` 便于检索。
- 模块 5「按分类刷」只含 `yanyu/luoji/ziliao/shuliang` 四棵树，公基 7 类在模块 5 中不出现。

### 2.3 「一材料多问」处理规范（资料分析 & 未来综合题）

1. **数据层**：材料独立成实体 `materials[]`，题目用 `materialId` 引用；一个材料下的题在 `questions[]` 中**物理相邻**且按原题号升序。
2. **分类浏览 / 错题本**：同材料题**成组连续呈现**，材料只在组首渲染一次并 sticky（长材料可折叠，默认展开）；组内出现"仅 1 题"时材料仍显示（附「本材料共 N 问」提示）。
3. **调配组卷**：抽到某材料任一题 → **整组一并抽出**（不拆组）。按材料组计数：若剩余配额放不下整组，则整组不进（优先保证不拆组），并把该类实际抽题数回显在弹窗确认区。
4. **错题本**：材料组内任一题答错即整组带材料进入错题本；重做时**整组一起重做**（答对即移出，答错即计数+1）。组内全部移出后材料一并消失。
5. **套卷模式**：保持试卷原顺序，材料按原位置出现。
6. **高亮**：材料高亮以 `materialId` 为 slotKey 独立存储（`hl[materialId].mat`），与题目高亮分开。

---

## 3. 统一题库 Schema 与静态分片布局

### 3.1 分片布局

```text
public/data/moni/
  manifest.json            # 分类树 + 每片文件/题量/材料量 + 别名表 + 构建指纹
  falv.json makesi.json …  # 11 个大类各一片（懒加载，与 gongji 同思路）
  pool-zhengzhi.json       # 由模块 1 抽取的可选题池（构建期生成，不改动模块 1）
  aliases.json             # 重复题归并映射 { aliasId: canonicalId }
  img/                     # 统计图裁切（WebP，≤120 KB/张）
public/data/chongci/       # 同结构；papers/index.json 为套卷清单（热插拔入口）
public/data/xingce/        # 同结构；books/index.json 为书籍章节清单
```

预估体积：1,700 题 × 约 1.2 KB ≈ **2.0–2.5 MB 总量**，分 11 片后单片 150–400 KB，gzip 后更小，前端按大类懒加载。

### 3.2 题目 Schema（`schemaVersion: 1`，三模块统一）

```jsonc
{
  "schemaVersion": 1,
  "moduleId": "moni",
  "categories": [ { "id": "ziliao", "title": "资料分析", "subs": [ { "id": "ziliao.liang", "title": "增长量" } ] } ],
  "materials": [
    { "id": "moni.ziliao.M001", "type": "text|table|image|mixed", "title": "2023年某省…",
      "text": "…", "table": { "headers": ["指标","2022","2023"], "rows": [["…","…","…"]], "note": "单位：亿元" },
      "images": [ { "src": "/data/moni/img/M001-1.webp", "w": 960, "h": 420, "alt": "柱状图", "srcRef": { "page": 12, "bbox": [x, y, w, h] } } ] }
  ],
  "questions": [
    { "id": "moni.ziliao.M001.q1",          // 永久稳定 ID，分类调整不变
      "bank": "moni",                        // moni | chongci | xingce | zhengzhi-pool
      "cat": "ziliao", "sub": "ziliao.liang",
      "type": "single",                      // 全库仅四选一
      "stem": "2023年该省…",
      "options": ["…", "…", "…", "…"],       // 不含 "A." 前缀，前端渲染编号
      "answer": "B",                         // "A"|"B"|"C"|"D"
      "explain": "逐项析，**关键词**加粗…",     // 允许 **bold**，前端安全渲染
      "explainSrc": "orig|augmented|rewritten",
      "materialId": "moni.ziliao.M001",      // 无材料为 null
      "tags": ["增长量比较"],
      "src": { "paper": "P07", "no": 34 },   // 内部溯源，不展示
      "verify": { "ans": "calc|dual|human", "explain": "codex", "at": 1763600000000 },
      "images": [] }
  ]
}
```

要点：
- **纯文字题**只有 `stem/options`；**结构化表格**走 `material.table`（前端渲染为真表格，可高亮、可复制）；**统计图**走 `images[]`（入库时裁切为独立 WebP，**禁止整页截图入库**）；公式图片（如北宋 `.docx` 数资解析里的公式图）转写为纯文本/HTML 片段写入 `explain`，实在无法转写的存 `explainImages[]`。
- **`**关键词**` 加粗**：解析由安全渲染器处理（先转义 HTML，再把 `**…**` 转 `<strong>`，禁止 `innerHTML` 直出）。
- `options` 存纯文本；选项内换行用 `\n`。
- **ID 稳定性**：`moni.<cat>.<序号>`，序号按入库顺序一次性分配，**后续重分类不得改 ID**；`xingce` 用 `xingce.wen.<chapter>.q<原书题号>` / `xingce.li.<chapter>.q<原书题号>`（绑定书与章节，便于「按书顺序」）。
- **去重**：模拟题保留 1,700 个原卷题号。规范化题干后比较选项顺序、答案与材料，跨机构完全相同的 3 个重复题号写入 `aliases.json`，合计 1,697 个主 ID。作答、高亮、错题和调配按主 ID 归一，进度按覆盖的来源题号计算。冲刺卷保留独立考试记录。

---

## 4. 状态设计：错题本 / 调配 / 高亮（含体积控制）

### 4.1 `moni` 的 state（走现有 `GET|PUT /api/modules/moni/state`，≤ 2 MB）

```jsonc
{
  "v": 1,
  "ans":   { "<qid>": { "c": "B", "ok": 0, "t": 1763600000000, "n": 1 } },   // 作答记录
  "wrong": { "<qid>": { "n": 2, "twice": true, "cleared": false, "f": 1763600000000, "l": 1763700000000 } },
  "hl":    { "<slotKey>": { "stem": [[12, 30]], "opt": [[0, 8]], "exp": [[40, 55]], "mat": [[3, 20]] } },
  "mix":   { "plan": { "falv": 20, "yanyu.pianduan": 10 }, "include": { "zhengzhi": false, "xingce": false } },
  "ui":    { "view": "brush", "cat": "falv", "sub": null, "paperMode": "cat" }
}
```

- **已刷题量** = `Object.keys(ans).length`（分母固定 **1700**，可选池不计入分母，避免勾选后进度条跳变）；**错题本 N** = `wrong` 中 `!cleared` 的条数。
- **二次错误机制**：
  1. 刷题 / 调配卷 / 套卷中答错 → `wrong[qid] = { n: 1, twice: false, cleared: false }`（已存在则 `n++`）。
  2. 错题本内重做**答对** → `cleared = true`（移出当前错题本，但保留记录）。
  3. 之后任意场景再次答错 → `n++`、`cleared = false`、**`twice = true`** → UI 显示醒目红色 `二次错误` 徽章 + `错误 ×N`；`n ≥ 3` 显示 `多次错误 ×N`。
  4. 错题本内重做又错同样 `n++` 并置 `twice`。
  5. `cleared` 且 `!twice` 的条目在 180 天后由裁剪器清除。
- **错题本自适应布局**：`!cleared` 条数 ≤ 12 → 单页清爽总览（题号 + 分类 + 错误次数 + 一键重做）；> 12 → 顶部自动出现大类/细分类筛选栏 + 排序（最近错误 / 错误次数 / 分类）。
- **调配组卷**：`mix.plan` 键为 `cat` 或 `sub` ID，值为题数；`mix.include.zhengzhi`（默认 `false`）勾选后才把模块 1 的 200 道选择题并入本次题池；`mix.include.xingce` 为**预留扩展位**（仅对被授权 `xingce` 的用户显示该勾选框；未授权用户前端不渲染，且 `/data/xingce/**` 服务端硬拦截，双保险）。确定后立即组卷并进入刷题（抽题算法：按 plan 各类配额随机抽；**已答对题优先排除**，"仅抽未做题"为默认开关；资料/综合题按 §2.3 整组不拆）。
- **极简划过即高亮**：`quiz-highlight.js` 监听 `mouseup`（触屏用 `selectionchange` 收敛），取选区所在 slot（`stem`/`opt[i]`/`exp`/`mat`）→ 归一化为 `[start, end]` 偏移 → 立即包 `<mark class="qz-hl">`；点击 `<mark>` 立即移除；**不弹任何浮层/工具条**。跨 slot 选区只保留起始 slot 内的部分；与已有高亮相交则合并区间；持久化到 `hl` 并走同一套节流同步。

### 4.2 体积测算与硬闸

| 项 | 估算 |
|---|---|
| `ans`（1,700 题全刷） | ≈ 1,700 × 42 B ≈ **72 KB** |
| `wrong`（按 35% 错题 + 历史） | ≈ 600 × 78 B ≈ **47 KB** |
| `hl`（30% 题有高亮，均 2.5 段） | ≈ 510 × 70 B ≈ **36 KB** |
| `mix` + `ui` | < **2 KB** |
| **合计** | ≈ **160 KB** ≪ 2 MB 上限 |

硬闸：`quiz-state.js` 在 PUT 前 `JSON.stringify` 测长，> 1.6 MB 触发裁剪（按 `t` 淘汰最旧 `ans`，**永不裁剪 `wrong` 与 `hl`**），仍超限则提示并停止写入。`chongci` 额外含 `sessions`（套卷成绩单，只留最近 20 份 ≈ 12 KB）；`xingce` 同 `moni`。

**高亮偏移漂移防护**：每条高亮额外存 `q`（≤ 24 字的原文片段）与题目 `rev`（题干规范化指纹前 8 位）。渲染前校验：指纹不符 → 用 `q` 做一次精确/模糊回退定位；仍失败则丢弃该条高亮（宁可丢失，不可错位）。

---

## 5. 服务端隐藏模块鉴权与 SQLite 权限迁移

### 5.1 通用受控模块机制

`module.json` 新增 `"visibility": "public" | "authorized"`（缺省 `public`）。未来任何私密/付费模块只需加该字段即可复用整套机制，**无需再改服务端**。

### 5.2 `server.mjs` 精确最小改动面

| 位置 | 改动 |
|---|---|
| 模块扫描（约 L150–172） | 解析 `visibility`，构建 `controlledIds = new Set(visibility==='authorized' 的 id)`；`modules` 数组保留全部（含受控），另存 `allModules` |
| `GET /api/modules`（约 L485） | 改为先 `getAuthUser(req)`，过滤掉 `controlledIds` 中**当前用户未获授权**的模块；`Cache-Control: no-store` |
| `StaticStore.serve`（约 L186–226） | 增加 `user` 入参；在 `allowed`/`entries` 判定**之前**插入受控拦截（见下） |
| 请求分发（约 L700 `store.serve(req,res,pathname)`） | 传入已解析的 `user` |
| `/api/modules/:id/state`（约 L654）与 `blank-overrides`（约 L677） | `moduleIds.has(id)` 之外再判受控授权；未授权按 **404** 返回 |
| `GET /api/me` | 响应增加 `grants: string[]`（当前用户获授权的受控模块） |
| `GET /api/admin/users`（约 L522） | 每人增加 `grants: string[]`；仍只读、仍不含 `password_hash` |
| 新增 `PUT /api/admin/users/:id/grants` | body `{ "modules": ["xingce"] }`；仅 admin；校验每个 id ∈ `controlledIds`；写库并返回最新 `grants` |
| 新增 SQL/语句 | `module_grants` 表 + 4 条 prepared statement（见 5.3） |

**受控拦截规则（防猜 URL 绕过）**：

```js
// 在 serve() 内，取 group/id 之后、任何文件读取之前
if (['modules', 'data'].includes(group) && controlledIds.has(id) && !canAccessModule(user, id)) {
  return sendJson(res, 404, { error: 'Not found' }, { 'Cache-Control': 'no-store', Vary: 'Cookie' });
}
```

`canAccessModule(user, id) = !!user && (user.isAdmin || stmtHasGrant.get(user.id, id) !== undefined)`。

覆盖的路径（全部硬拦截，未登录 **与** 已登录未授权一律 **404**，不确认资源存在性）：
`/xingce`、`/xingce/`、`/xingce/index.html`、`/modules/xingce/**`、`/data/xingce/**`、`/api/modules/xingce/state`、`/api/modules/xingce/blank-overrides`。

**安全边界与注意事项**：
- 返回 **404 而非 403**，避免暴露"该模块存在"。
- 受控响应必须 `Cache-Control: no-store` + `Vary: Cookie`，防止反代/CDN 把授权用户的 200 缓存给别人。
- 拦截发生在 `StaticStore.load()` 之前 → 缓存里不会因鉴权顺序出错而泄漏。
- `module.json` 本就不对外（`load()` 拒绝 basename 为 `module.json` 的文件），`visibility` 不会泄露。
- `jiabao` 走 `isAdmin` 短路，默认拥有全部受控模块。
- 写接口（`PUT …/grants`）除 `SameSite=Lax` 外，追加 **Origin 同源校验**（有 `Origin` 且 host 不符 → 403）与 `Content-Type: application/json` 要求。
- 撤销授权后，已加载页面的内存数据无法收回（属预期），刷新即失效；该用户 state 中残留的 `xingce` qid 不影响其它模块，也读不到题目内容。
- 老库平滑迁移：仅 `CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS`，**不 ALTER、不 DROP 任何既有表/列**；`users`/`sessions`/`module_states` 零改动。

### 5.3 SQLite 权限表

```sql
CREATE TABLE IF NOT EXISTS module_grants (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module_id  TEXT    NOT NULL,
  granted_by TEXT    NOT NULL,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, module_id)
);
CREATE INDEX IF NOT EXISTS idx_module_grants_module ON module_grants(module_id);
```

语句：`stmtHasGrant`（`SELECT 1 … WHERE user_id=? AND module_id=?`）、`stmtListGrantsForUser`、`stmtListAllGrants`、`stmtSetGrant`（`INSERT … ON CONFLICT DO UPDATE`）、`stmtRevokeGrant`（`DELETE`）。

### 5.4 前端改动面

- `core/api.js`：新增 `putUserGrants(userId, modules)`（约 8 行）。
- `core/auth.js`：管理员弹窗每行用户增加**受控模块勾选框组**（模块列表取自 `GET /api/modules`——管理员本就看到全部受控模块）；勾选变化 → `putUserGrants` → 成功后刷新列表并 toast；`jiabao` 行显示"超级管理员 · 全部可见"且禁用勾选。约 40 行。
- `hub.js`：**无需为隐藏改动**（服务端已过滤）。

---

## 6. 分期实施路线图（3 期，每期可独立验收上线）

> 并行安全铁律：**任何工人不得写入他人负责的路径**。数据工人一律先写 `staging/<worker>/…`，由合并脚本统一归并到 `public/data/<module>/`；前端工人只写自己的模块目录与 `core/` 下已约定的文件；服务端改动集中在 1 名工人。

### Phase 1 — 底座 + 权限 + 模块 3 全量 1,700 题 + 模块 4 双模式框架

| 工人 | 范围 | 产出 |
|---|---|---|
| **W1 服务端/底座**（先行，阻塞其余前端工作） | `server.mjs` 受控模块机制 + `module_grants` + 新接口；`auth.js` 管理员勾选；`api.js`；`hub.js` 卡片扩展；`core/quiz-*.js` 共享核心骨架 + `quiz.css` | 可合入的服务端/核心提交；`/api/modules` 过滤生效 |
| **W2 数据·北宋 9 套** | 450 题 → `staging/beisong/*.json` | 结构化题目 + 解析 |
| **W3 数据·启民 10 套** | 500 题（**全为纯字母零解析 → 全部重写**） | 同上 |
| **W4 数据·欧创 9 套** | 450 题（约 100 题纯字母需重写，其余补强） | 同上 |
| **W5 数据·津仕 6 套** | 300 题（解析最优，逐项析为主；卷 3 与答案 4/5 为**纯扫描图 → 视觉识别 + 复核**） | 同上 |
| **W6 前端·模块 3** | `/moni` 页面：分类刷题、调配弹窗、错题本（自适应 + 二次错误）、极简高亮 | `public/modules/moni/**` |
| **W7 前端·模块 4 框架** | `/chongci` 套卷模式（限时、答题卡、交卷成绩单）+ 分类模式 + 热插拔清单 | `public/modules/chongci/**`（可先用 1–2 套样本数据） |

- 解析策略（统一）：**原解析足够详尽则沿用、不足则补充、缺失则重写**；判定由 `tools/judge-explain.mjs` 给出（长度 < 40 字、或正文仅为 "A/B/C/D" 之类裸字母 → 判为需重写）；生成用 Gemini（强制 JSON schema 输出：题干校验 + 答案 + 逐项析 + 关键词加粗），复核用 Codex 6.3 Astra；**所有生成解析必须 `**关键词**` 加粗**。
- 合并：`tools/merge-quiz-banks.mjs` 归并 4 家分片 → `public/data/moni/*.json` + `manifest.json` + `aliases.json`。
- 质检脚本 `tools/verify-quiz.mjs`（三模块通用，CI 门禁）：
  1. 计数：每套 50 题、公基 30 + 行测 20，总计 1,700；
  2. `answer ∈ {A,B,C,D}`；`options` 恰 4 项且互不重复、非空；
  3. `cat/sub` 均在字典内；ID 全局唯一且符合命名规则；
  4. `materialId` 引用存在；同材料题物理相邻；
  5. `images[].src` 文件存在且 ≤ 150 KB；`explain` 非空且含 `**…**`；
  6. 重复题干报告（归并前后各一次）；
  7. `explainSrc`/`verify` 字段齐备；`status:'hold'` 的题不得进入正式分片。
- **Codex 审核门禁**：W1 的服务端 diff 必须过 Codex 6.3 Astra 审核（重点：鉴权绕过、缓存泄漏、迁移安全）后才合入；每期数据合并前对 `manifest.json` 摘要与计数再审一次。

**Phase 1 验收**：① 未授权用户访问 `/xingce*` 全部 404；② 管理员勾选后该用户刷新主页出现「北宋行测文理」卡片；③ `/moni` 1,700 题可按 11 大类刷、调配可勾选政治理论池、错题本二次错误徽章正确、划过即高亮且点击消失；④ `/chongci` 套卷可限时交卷出成绩单；⑤ `zhengzhi`/`gongji` 卡片与功能零回归。

### Phase 2 — 模块 5：北宋行测文 594 题 + 理专项 152 页扫描

| 工人 | 范围 |
|---|---|
| W1 | 文（594 题，纯文字）：PDF 文本提取 → 结构化 JSON → Gemini 批量生成答案+解析（每题**独立两次生成**，不一致即标冲突） |
| W2 | 文：Codex 复核全部冲突题 + 随机抽检 15%；产出 `verify` 字段 |
| W3 | 理：152 页本地抽图切包（300 dpi PNG）→ 分页任务包 |
| W4 | 理：视觉识别题干/选项 + 图表裁切（→ WebP）→ 结构化 JSON |
| W5 | 理：**Node 数学精确验算脚本**（工程/行程/利润/浓度/排列组合/概率/几何/资料分析五类公式求解器），与模型答案逐题比对，不一致全部挂 `hold` |
| W6 | 理 + 文：人工终审 `hold` 队列与无法验算题（复杂几何/纯图像题 100% 人工） |
| W7 | 前端 `/xingce`：双视图切换（按分类刷 / 按书顺序）、共用 qid/进度/错题本/高亮 |

- 防错机制核心：**Gemini 生成 → Node 数学验算（数量/资料）→ Codex 6.3 Astra 复核 → 人工终审**；任一环节不过即 `status:'hold'`，不上线。
- 理专项数据体积预算：图表裁切图约 60–90 张 × ≤120 KB ≈ **≤ 11 MB**；禁止整页图入库。
- 验收：594 + 理题全部有答案与加粗解析；验算脚本覆盖率达 100%（数量/资料），冲突题 100% 人工确认；`/xingce` 双视图进度互通；未授权用户仍全 404。

### Phase 3 — 模块 4 首批「20 号之后模拟卷 4 套」入库

| 工人 | 范围 |
|---|---|
| W1 | 4 套 PDF（题+答案，共 6 个文件）结构化 → `staging/chongci/` |
| W2 | 解析补强/重写 + 归类 + 质检 |
| W3 | `papers/index.json` 热插拔接入 + 套卷成绩单回归测试 |

- 后续新卷流程固定为：`node tools/add-paper.mjs <pdf>` → 产出 `papers/<id>.json` 并追加一行到 `papers/index.json` → **零改代码自动上线**。

---

## 7. 验收清单与风险防坑

### 7.1 全局验收清单

- [ ] `GET /api/modules` 对未登录/未授权用户**不含** `xingce`；授权后出现；`Cache-Control: no-store`。
- [ ] `/xingce`、`/xingce/`、`/xingce/index.html`、`/modules/xingce/**`、`/data/xingce/**`、`/api/modules/xingce/**` 未授权一律 404。
- [ ] 管理员弹窗可逐用户勾选/取消，刷新后持久化；`jiabao` 恒有全部权限。
- [ ] `zhengzhi` / `gongji` 卡片、进度条、划词笔记、数据校验脚本**零回归**（跑 `tools/verify-data.mjs`、`tools/verify-gongji.mjs`）。
- [ ] 主页模块 3 卡片：两条进度条 + 错题条整条可点 + 「调配」「开刷」双按钮。
- [ ] 11 大类/细分类字典在模块 3/4/5 三处完全一致（由 `quiz-cats.js` 单一来源保证）。
- [ ] 错题本：答错入册 → 重做答对移出 → 再次答错带 `二次错误` 与累计次数；≤12 题单页、>12 题出筛选栏。
- [ ] 划过即高亮：无任何弹窗；点击高亮即消失；刷新后仍在；跨设备同步。
- [ ] 调配：11 类可设题数；政治理论 200 题默认不勾、勾选才并入；确定后立即开刷；资料题不拆材料组。
- [ ] 模块 4：整卷限时 + 答题卡跳转 + 交卷成绩单（总分/用时/公基行测与各板块正确率）；分类模式进度互通；丢一个 JSON 即上线。
- [ ] 模块 5：双视图切换、共用 qid/进度/错题本/高亮。
- [ ] 单模块 state 远低于 2 MB（预期 < 300 KB），超 1.6 MB 自动裁剪且不丢 `wrong`/`hl`。
- [ ] `tools/verify-quiz.mjs` 全绿；Codex 审核意见全部关闭。

### 7.2 风险与防坑

1. **1,700 题解析质量分层**：启民 500 题零解析、欧创约 100 题纯字母 → 必须 100% 重写；津仕逐项析可直接沿用；北宋 `.docx` 数资部分含公式图片/缺解析 → 转写或重写。**禁止"有字就算解析"**，统一走 `judge-explain.mjs` 判定。
2. **答案正确性是第一红线**：四家 PDF 答案与解析可能自相矛盾 → 交叉校验（答案字母 vs 解析结论），矛盾即挂 `hold` 人工裁决；数量/资料题一律 Node 复算。
3. **594 题无答案**：两本讲义均无答案无解析 → 双次独立生成 + 冲突复核 + 15% 抽检；不得单次生成直接上线。
4. **152 页扫描图**：整页图禁止入库；识别后必须裁切到图表/公式最小框；OCR 数字错误是最大风险 → 图表题一律用验算脚本反推（材料数字与选项/答案不自洽即挂 `hold`）。
5. **去重**：34 套之间、20 号后卷与 34 套之间、与北宋讲义之间都可能撞题 → 规范化题干哈希归并；归并后**统计口径按主 ID**，避免"刷 1,700"虚高。
6. **可选政治理论池**：模块 1 的 200 道选择题中可能含多选/`statements` 集合判分等非标准四选一形态 → 抽取脚本只纳入 `type==='single'` 的子集，并在报告中写明**实际纳入题数**；抽取为**构建期只读** `zhengzhi.json` 生成 `pool-zhengzhi.json`，**绝不修改模块 1 任何文件**（其 `sha256Minified` 指纹必须保持不变）。
7. **图片体积**：全库仅约 20–40 题带图，但理专项 152 页图表密集 → 单图 ≤ 120 KB WebP，模块 5 图片总量控制在 12 MB 内；`images[].w/h` 必填以避免布局抖动。
8. **高亮偏移漂移**：题库后续修订会让偏移失效 → 必存 `rev` 指纹 + `q` 片段回退，失效即丢弃。
9. **权限绕过**：新增任何 `/api/**` 或静态路径时，必须确认受控拦截覆盖；`PUT /grants` 需同源校验；线上若挂反代，确认不缓存 `/api/modules`。
10. **并行冲突**：数据工人一律写 `staging/<worker>/`；合并脚本为唯一写入 `public/data/<module>/` 的入口；服务端文件（`server.mjs`/`auth.js`/`api.js`/`hub.js`）只由 W1 修改。
11. **离线 `file://`**：新模块与 `gongji` 一致要求 HTTP；不额外做 `.data.js` 兜底，避免双份数据漂移。
12. **不改主线**：本规划期与实施期均在 `jiab011/mock-xingce-expansion` 分支；未验收不合并 `main`，不触碰线上服务器。
