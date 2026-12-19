# /gongji 手账笔记 · 原地紧贴 · 自适应设计稿

> 交付对象：实现者（Gemini 4 Neon）。本稿只定视觉与交互，**不改数据结构之外的东西**；所有 Hex/px 可直接照抄。
> 依据：`public/assets/css/tokens.css`（暖纸底 `--bg #F6F3EC`）、`gongji.css` 中 `.gj-main / .gj-table / .gj-hl / .gj-blank-input / .gj-note-card` 现状（只读探针，未读 JS 与 `public/data/**`）。

## 1. 结论先行（三句话）

1. **删掉右侧手账栏与表格底部通栏大卡片**，恢复 `.gj-main` 单栏居中（`max-width:1020px; margin:0 auto`）。
2. 笔记改为 **「原词标记 + 紧随其后的行内便签胶囊」**：4 个字就是一枚小胶囊，40 个字自动换行展开，全部发生在**同一句/同一单元格内**。
3. 配色不用暖黄，改用 **墨蓝（默认）/ 苔绿 / 灰紫 / 陶土** 四款低饱和色，与暖纸底互补且远离三色荧光与判对绿。

## 2. 形态方案（选型与理由）

| 候选 | 结论 |
|---|---|
| 右侧手账栏 | ❌ 挤走居中版面、视线跳跃大 |
| 表格/段落底部通栏卡片 | ❌ 离被标字太远，4 个字撑出巨型黄框 |
| 悬停/点击浮卡 | ❌ 需要额外一次操作，长笔记遮挡上下文 |
| **行内便签胶囊（本稿主方案）** | ✅ 零视线跳跃、宽度自适应、天然不撑行 |

**核心机制**：便签是 `inline-block` + `max-width:100%`。shrink-to-fit 让短笔记只有内容那么宽并留在**被标字右边同一行**；长笔记自动取满可用宽度并**在胶囊内部换行**——短则小巧、长则展开，不需要任何 JS 测量。

### 2.1 被标记文字（`.gj-nm`）——必须与荧光/挖空一眼可分

| 元素 | 视觉 | 语义 |
|---|---|---|
| 纯荧光高亮 `.gj-hl` | 饱和实底色块（黄/粉/天蓝） | 「这是重点」 |
| 挖空输入框 `.gj-blank-input` | 浅底 + 1.8px 深灰下边线 + 可输入 | 「这里要填」 |
| **笔记标记 `.gj-nm`** | **10% 淡底 + 1.5px 虚线下划线 + 右上角 ✎ 小角标** | 「这里有我的批注」 |

规则：**不铺实色块**（避免和荧光撞车），靠「虚线 + ✎」两个形状信号区分；允许与荧光叠加（底色以荧光为准，虚线与 ✎ 照常显示）。✎ 用 `::after` 伪元素，`font-size:.68em; vertical-align:super`，不撑行高。

### 2.2 便签胶囊（`.gj-nt`）自适应四档

| 笔记长度 | 表现 | 实现 |
|---|---|---|
| 短（≤ ~18 字） | 与被标字同行、紧贴右侧，一枚小胶囊，高约 22px | 默认 inline-block，无额外类 |
| 中（19–60 字） | 胶囊内换行 1–2 行，宽不超过单元格/段落，限制 `max-width:min(100%,22em)` 保持「便签感」 | 同上，靠 shrink-to-fit 自然达成 |
| 长（> 60 字或多行） | **默认只显示 2 行**，行尾省略；末尾紧跟 `展开 ▾ / 收起 ▴` 文字按钮（不是图标） | `.is-long` 上 `-webkit-line-clamp:2` |
| 同一处多条 | 第 2 条起 `.is-stack` → 强制 `display:block`，与上一条同宽左对齐，间距 3px | 类名切换 |

排版细节：字体 `var(--font-note)`（楷体手写感）12.5px / 1.55；左边 2.5px 强调色竖条；圆角 `3px 7px 7px 3px`（左直右圆，像贴上去的小纸条）；文字左对齐；**不设最小宽度**（4 个字就是 4 个字的宽度）。

### 2.3 表格与窄屏

- 胶囊永不 `position:absolute/fixed`（只有编辑浮层是 fixed），因此**不会重叠、不产生横向滚动**；`.gj-table` 的 `min-width:460px` 与 `.gj-table-scroll` 保持不变。
- 行高只增加胶囊自身高度（单行 ≈ 22–24px），5 行大表格不再被整块撑开。
- **< 720px**：胶囊统一 `display:block; margin:4px 0 0; max-width:100%`，即每个单元格内「文字在上、便签紧跟其下一行」，仍是原地、仍不横向溢出；操作按钮热区 ≥ 28px。

## 3. 配色（四款低饱和手账色）

| 名称 | 强调/下划线 `--nm-accent` | 标记淡底 `--nm-tint` | 便签底 `--nm-bg` | 便签边框 `--nm-bd` | 便签文字 `--nm-ink` |
|---|---|---|---|---|---|
| **红陶 `clay`（默认推荐）** | `#C24D3C` | `rgba(194,77,60,.13)` | `#FDF0ED` | `#E7B9AF` | `#7A271B` |
| 墨蓝 `ink` | `#4A6FA5` | `rgba(74,111,165,.10)` | `#EEF2F7` | `#C9D5E3` | `#2F4763` |
| 苔绿 `moss` | `#5F7F6A` | `rgba(95,127,106,.12)` | `#EFF3EE` | `#C7D6CB` | `#334A3C` |
| 灰紫 `wis` | `#7C6A9C` | `rgba(124,106,156,.11)` | `#F2EFF7` | `#D5CCE4` | `#463A5C` |

**为什么默认红陶 `clay`**：在暖纸底 `#F6F3EC` 上兼具温润手账感与清晰醒目度，一眼可识别又不刺眼；与三色荧光（`#FEF08A / #FECDD3 / #BAE6FD`）和判对绿 `#15803D` 明确区隔；同时提供墨蓝、苔绿、灰紫三款备选色，支持按需切换并记忆上次选色。

规则：胶囊底色比纸面略冷/略深一档即可，**不加渐变、不加纹理、不加投影**（仅 hover 时 `0 1px 4px rgba(24,24,27,.08)`）；一处笔记一个颜色，同一段落内最多两种。

## 4. 交互与编辑流

**划词浮层（一步到位，单行 36px）**

```
[重点 ● ● ●]  |  [✎ 记笔记  ● ● ● ●]
```
点「记笔记」→ 浮层就地展开为编辑态（宽 300px）：自动增高 textarea（3 行起，最多 6 行）+ 4 个色点 + 左下「删除」/ 右下「取消 · 保存」。`Ctrl/⌘+Enter` 保存，`Esc` 取消，点外部关闭。已存在笔记的原词被划选或点击时，**直接进编辑态**并回填文字与颜色。

**悬停联动**：鼠标移入 `.gj-nm` 或 `.gj-nt` 任一方，两者同时加 `.is-hot`（淡底加深到 ~16%、胶囊描边换成强调色），120ms 过渡，**不弹浮卡**。触屏无悬停，直接点击。

**点击编辑**：点原词或胶囊都打开同一个编辑浮层，锚在被标字上方（空间不足则翻到下方，左右夹在视口内）。浮层 `position:fixed; z-index:220`，与现有 `.gj-hl-popover` 一致。

**删除**：仅在编辑浮层内，「删除」需二次点击确认——第一次点击后按钮文案变「确认删除？」并保持 3 秒，3 秒内再点才删；不用 `confirm()`。删除后原词的 `.gj-nm` 标记一并消失（该词若同时有荧光则保留荧光）。

**与「调挖空」模式防冲突**：该模式下①划词不弹笔记浮层（只保留挖空操作）；②`.gj-nm`/`.gj-nt` 保持可见但 `pointer-events:none`、去掉 hover 反馈；③胶囊内文字 `user-select:text` 允许复制但不触发浮层。

**与表格滚动防冲突**：胶囊不参与定位计算；浮层在打开时计算一次坐标并 `position:fixed`，滚动时跟随关闭（监听 `scroll` 一次即关，避免悬空）。

## 5. CSS 关键规则（直接落地，36 行）

```css
/* 1) 删除 .gj-notes-rail / .gj-notes-slot / .gj-note-card 全部规则；.gj-main 恢复 max-width:1020px;margin:0 auto */
.gj-nm, .gj-nt { --nm-accent:#C24D3C; --nm-tint:rgba(194,77,60,.13); --nm-bg:#FDF0ED; --nm-bd:#E7B9AF; --nm-ink:#7A271B; }
.gj-nm[data-c="ink"],  .gj-nt[data-c="ink"]  { --nm-accent:#4A6FA5; --nm-tint:rgba(74,111,165,.10); --nm-bg:#EEF2F7; --nm-bd:#C9D5E3; --nm-ink:#2F4763; }
.gj-nm[data-c="moss"], .gj-nt[data-c="moss"] { --nm-accent:#5F7F6A; --nm-tint:rgba(95,127,106,.12); --nm-bg:#EFF3EE; --nm-bd:#C7D6CB; --nm-ink:#334A3C; }
.gj-nm[data-c="wis"],  .gj-nt[data-c="wis"]  { --nm-accent:#7C6A9C; --nm-tint:rgba(124,106,156,.11); --nm-bg:#F2EFF7; --nm-bd:#D5CCE4; --nm-ink:#463A5C; }
/* 2) 被标记文字：淡底 + 虚线 + ✎ 角标，不铺实色 */
.gj-nm { padding:0 1px; border-radius:3px; background:var(--nm-tint); cursor:pointer;
  text-decoration:underline dashed var(--nm-accent); text-decoration-thickness:1.5px; text-underline-offset:3px;
  transition:background-color .12s; }
.gj-nm::after { content:"✎"; font-size:.68em; vertical-align:super; margin-left:1px; color:var(--nm-accent); opacity:.85; }
.gj-nm.is-hot { background:color-mix(in srgb, var(--nm-accent) 16%, transparent); }
/* 3) 便签胶囊：短则同行小胶囊，长则内部换行 */
.gj-nt { display:inline-block; max-width:min(100%, 22em); margin:0 0 0 6px; padding:1px 8px 1px 7px;
  font:500 12.5px/1.55 var(--font-note); color:var(--nm-ink); text-align:left;
  background:var(--nm-bg); border:1px solid var(--nm-bd); border-left:2.5px solid var(--nm-accent);
  border-radius:3px 7px 7px 3px; vertical-align:baseline; overflow-wrap:anywhere; cursor:pointer;
  user-select:text; transition:border-color .12s, box-shadow .12s; }
.gj-nt.is-hot { border-color:var(--nm-accent); box-shadow:0 1px 4px rgba(24,24,27,.08); }
.gj-nt.is-stack { display:block; margin:3px 0 0; }
/* 4) 长笔记默认两行 + 展开/收起 */
.gj-nt.is-long { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
.gj-nt-more { border:0; background:none; padding:0 2px; margin-left:4px; font:500 11.5px/1.4 var(--font-sans);
  color:var(--nm-accent); cursor:pointer; vertical-align:baseline; }
.gj-nt.is-long + .gj-nt-more { display:inline; }  /* 仅长笔记显示开关 */
/* 5) 窄屏：胶囊占满单元格、紧跟文字下一行 */
@media (max-width:720px) {
  .gj-nt { display:block; max-width:100%; margin:4px 0 0; font-size:13px; }
  .gj-nt.is-long { display:-webkit-box; }
}
/* 6) 调挖空模式：只读不可点 */
.gj-mode-blank .gj-nm, .gj-mode-blank .gj-nt { pointer-events:none; cursor:default; }
.gj-mode-blank .gj-nm.is-hot, .gj-mode-blank .gj-nt.is-hot { background:var(--nm-tint); box-shadow:none; }
```

DOM 约定：`<span class="gj-nm" data-c="clay">河北保定</span><span class="gj-nt" data-c="clay">近现代工业重镇</span>`；长笔记追加 `<button class="gj-nt-more">展开 ▾</button>`（切换 `.is-long` 并改文案为「收起 ▴」）；同处第 2 条起加 `.is-stack`。多行时胶囊自然掉到下一行并左对齐于单元格/段落左缘——不追求对齐到被标字正下方（inline 无法可靠做到，也不值得为此引入绝对定位）。

## 6. 数据字段清单（实现者核对现有结构后补齐）

| 字段 | 说明 |
|---|---|
| `id` | 笔记唯一 id（删除/编辑用） |
| `anchorText` | 被标记的原词（如 `河北保定`），用于在渲染时定位并包裹 `.gj-nm` |
| `anchorScope` | 定位范围：`para` / `cell`（含表格行索引与列索引）/ `table` |
| `color` | `ink`（默认）/ `moss` / `wis` / `clay` |
| `text` | 笔记正文；长度 > 60 字或含换行时渲染加 `.is-long` |
| `createdAt` / `updatedAt` | 时间戳 |

## 7. 验收清单

- [ ] 宽屏无右侧栏，页面居中单栏；表格/段落底部无通栏卡片。
- [ ] 4 字笔记是一枚小胶囊且与被标字同行；40 字笔记在胶囊内换行，不撑破表格、不横向滚动。
- [ ] 标记词有虚线 + ✎，与荧光实底、挖空输入框一眼可分。
- [ ] 四色可选，默认墨蓝；无渐变/纹理/重投影。
- [ ] 悬停原词与胶囊联动；点击二者都能编辑；删除需二次确认。
- [ ] 调挖空模式下笔记只读不干扰；720px 以下胶囊独占一行且仍贴在原文下方。
