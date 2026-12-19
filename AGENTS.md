# AGENTS.md

`nbs-fractal-web` 的知识库：把 NBS 歌曲转成 Minecraft litematic / TEC-NBS 的 Web 服务（Rust/axum 后端 + Alpine 静态前端，静态资源在编译期内嵌进单一二进制）。本文件只记录能支撑判断的硬知识，不逐条复述可从代码读到的细节。

## 1. 项目结构与技术栈

| 路径 | 说明 | 入库 |
|---|---|---|
| `src/lib.rs` | 库根：只声明模块（`pub mod server` / `pub mod terminal` / `pub mod textures`） | 是 |
| `src/server.rs` | 领域逻辑：handler、multipart 解析、步骤管线构建、流式输出、内嵌静态资源 | 是 |
| `src/textures.rs` | 本机 Minecraft 纹理库：定位版本 jar、解析 blockstates/models、按方块返回 PNG | 是 |
| `src/main.rs` | 二进制入口：终端重开、axum 路由与 layer 装配、监听与浏览器唤起 | 是 |
| `src/terminal.rs` | 独立模块：无控制终端时把自己放进终端窗口重开；只依赖 `std` | 是 |
| `Cargo.toml` | 依赖与 release profile | 是 |
| `assets/` | 全部静态资源，`include_dir!` 编译期内嵌；**有目录结构**（`css/`、`js/`、`img/`），不平摊 | 是 |
| `assets/index.html` | 首页：选择「生成结构 / 导出 TEC」入口 | 是 |
| `assets/structure.html` | 生成结构独立页（步骤轨道 + 单步舞台） | 是 |
| `assets/tec.html` | 导出 TEC 独立页 | 是 |
| `assets/css/app.css` | 手写 CSS，outro 设计语言 | 是 |
| `assets/css/catppuccin.css` | vendored 调色板（`@catppuccin/palette` 1.8.0） | 是 |
| `assets/js/app.js` | Alpine 状态与逻辑（`function app()`，按 `body[data-page]` 分页） | 是 |
| `assets/js/litematic.js` | 浏览器端解析 litematic（NBT + 位流调色板） | 是 |
| `assets/js/atlas.js` | 按用到的方块请求纹理并拼图集 | 是 |
| `assets/js/viewer.js` | WebGL2 实例化体素预览 | 是 |
| `assets/js/skeleton-data.js` | 由真实 NBS 结构提取的布局骨架方块数据（生成物） | 是 |
| `assets/js/alpine.min.js` | Alpine 运行时，vendored | 是 |
| `assets/img/favicon.svg`、`assets/robots.txt` | 静态 | 是 |
| `LICENSE` | AGPL-3.0-only | 是 |

`.gitignore`：`/target`。

后端 `axum` + `tokio`（`sync` feature）+ `tokio-stream` + `tower-http` + `include_dir` + `mime_guess` + `tracing` + `serde` / `serde_json` + `zip`（仅 deflate，用于读客户端 jar）；转换核心是上游 crate `nbs-fractal`（git 依赖）与 `rsnbs`（crates.io）。**没有** `rustmatica` / `mcdata` / `tempfile`（上游 `0.1.2` 起改用 crates.io 的 `litematica` 0.2.0 流式 writer 直出网络）。前端无构建步骤、无打包器。

## 2. 上游依赖（关键）

上游仓库在 workspace 根**之外**，工具读不到，须走终端 `git -C ../nbs-fractal …` / `git -C ../rsnbs …`（**不要 `cd`**）。

- `../nbs-fractal`：`Cargo.toml` 里是 **git 依赖**（`{ git = "https://github.com/omninbs/nbs-fractal" }`，无 rev 锁；实际锁定 rev 见 `Cargo.lock`）。本地 checkout 在分支 `main`，CLI 在 `src/bin/cli.rs`。当前对应 `32f3d44`（v0.1.4-alpha）。
- `../rsnbs`：**crates.io 依赖**（`rsnbs = "0.1.7"`，已解析到 `0.1.8`），分支 `main`。当前 `58f3c73`（tag `v0.1.8`）。

`nbs-fractal` 的模块分工：`analysis`（把音符面分解成平移等价类）、`layout`（布局与通用组合子，上游 `copper` 已删除，`conveyor` 已正式合入）。`Metadata` 由 `layout` 直接重导出（`nbs_fractal::layout::Metadata`），组合子在 `layout::compose`（如 `WithFloorCombinator`、`SpreadCombinator`）；`BlockPos` / `BlockState` 由 crate 根重导出，来自 `litematica::knowledge::mc`。web 接 `compact` / `conveyor` / `linear` / `fishbone` / `cascade` / `torrent` / `tapped`；tapped 的 `--playing conveyor` 未接（固定默认 `SpreadCompactLayout` 播放单元）。

`Layout` 是完整的查询与输出接口：`block_at` / `size` 是同一盒子的两个视图，`as_litematic(metadata, sink)` 是**流式**写（当前唯一出口）。查询不再传上下文（`LayoutExt`、`*_with` 与组合子的尾参 `ctx` 均已删除），共享内容由节点用 `Arc` 持有。布局统一吃 `Playable::new(notes, &song.layers)`：它在读取时按层折叠增益，并丢掉音符盒发不出的项（禁用层、零音量、生物头/自定义乐器、`f#3-f#5` 之外），web 必须传 `song.layers` 才能与 CLI 一致。当前签名：`TorrentLayout::new(notes, tracks, omit_empty)`、`TappedLayout<L = SpreadCompactLayout>::new(tecs, wrap, gap, max_gain, full_floor, balanced)`（另有 `try_new` 返回播放单元折叠错误）、`MultiConveyorLayout::try_new(tracks, wrap, gap, full_floor)`（`tracks` 流元素为 `(RedStoneTick, Tone)`，错误 `ConveyorError`）；tapped 的 scatter 间距下限为 4 rt。`Layout::obeys_coarse(coarse)` 为上游新增的规范检查方法，web 未调用。

## 3. HTTP 接口

- 监听 `127.0.0.1:3021`；静态资源**内嵌**（`include_dir!`），`static_handler` 按 url 镜像路径直查 `ASSETS.get_file(path)`（`/` → `index.html`）。**改 `assets/` 后必须重新 `cargo build -r`**，否则跑的还是旧二进制。
- 桌面双击即用：没有控制终端时先用本机终端模拟器重开自己（`relaunch_in_terminal`），随后用 `open` crate 拉起系统默认浏览器；无头环境（无 `DISPLAY` / `WAYLAND_DISPLAY`）不重开、不打开浏览器，照常后台服务。生命周期由终端掌握（关窗口 / Ctrl+C）。
- `POST /api/generate`（`multipart/form-data`）：

| 字段 | 含义 | 默认 |
|---|---|---|
| `file` | 输入 `.nbs`（`.tec.nbs` 同一个后缀，可直接喂 `tapped`） | 必填 |
| `steps` | 管线，按顺序，逗号/空白分隔：`decompose` / `match` / `tapped` / `compact` / `conveyor` / `linear` / `fishbone` / `cascade` / `torrent` | 无（必填） |
| `mode` | **旧字段**，仅在 `steps` 缺失时当单步管线 | `compact` |
| `coarse` | compact 重复器延迟粗糙度 1-4（0 = 不限） | 0 |
| `wrap` | 每行最大列数，0 = 不换行 | linear 0，tapped 18，其余 16 |
| `gap` | 相邻行/轨间距，0 = 交错 | 0 |
| `max_gain` | tapped 单个抽头最长增益（链格），空 = 不限 | 空 |
| `floor` | `none` / `full` / `gravity` | none |
| `layers` | decompose 层数预算（TEC 数），0 = 不限 | 3 |
| `rules` | match 偏移规则，每行一条，按非数字切分 | 空 |
| `ticks` | torrent 只保留此前红石刻数的音符，空 = 不限 | 空 |
| `tracks` | torrent 轨道位置，每行一个 `x,y`，按「非数字且非 `-`」切分；相对轴，东为负 x、上为正 y | 空（用内置轨道集） |
| `all_tracks` | torrent 是否加载所有轨道（含从不发声的） | 关 |
| `halves` / `breaks` / `no_breaks` | 拆分开关 | 关 |
| `no_balance` | tapped 是否关闭播放行对齐（true = 每行保持基准音高） | 关 |

- **成功响应是流**：`application/octet-stream`、`Transfer-Encoding: chunked`、**无** `Content-Length`，边生成边发。下载名由**最后一步**决定：`generated_<layout>.litematic` / `generated_tapped.litematic`，或 `generated_decompose.tec.nbs`、`generated_match.tec.nbs`（分解作终点）。
- **任务日志**：`task received`（steps、file、input_bytes 及全部参数）、`task finished`（output_bytes、elapsed_ms）、`task failed`（带 error）；缺文件 / 管线非法记 `task rejected`，客户端断流记 `debug`。不记录乐谱内容。
- 失败：参数缺失在开流前返回纯文本 400；**生成中途失败只能中断连接**（流已开始，状态码改不了），错误走 `tracing::error!`。
- 请求体上限 100 MiB（`RequestBodyLimitLayer`）。
- `GET /api/texture?block=<id>`：返回该方块的 16×16 PNG（`image/png`，缓存 1 天）。纹理库按 `NBSP_MC_DIR` / `MINECRAFT_DIR` / `%APPDATA%\.minecraft` / `D:\MC游戏目录\MC` 找客户端 jar，优先版本名含 `1.21.11`；解析 `blockstates → models（parent 继承）→ textures`，失败按别名与常见面名兜底；未知方块 404。**只有前端预览请求**，页面初始化不加载纹理。

## 4. 步骤管线与上游 CLI 对齐

上游 CLI 的各子命令作为**步骤**一一对应，语义完全一致（tapped 的 `--playing conveyor` 暂未接）；web 允许把它们串成管线（`plan_pipeline` 校验，非法管线在开流前返回 400）。

| 步骤 | 输出 | 专属参数 |
|---|---|---|
| `compact` | litematic | `coarse` |
| `conveyor` | litematic | `coarse` / `wrap` / `gap` / `halves` / `breaks` |
| `linear` | litematic | |
| `fishbone` | litematic | `gap`（原生刻度，不 retick） |
| `cascade` | litematic | |
| `torrent` | litematic | `ticks` / `tracks` / `all_tracks` |
| `decompose` | **NBS** | `layers` |
| `match` | **NBS** | `rules` |
| `tapped` | litematic | `max_gain` / `no_balance` |

允许的管线形状只有四种：`[布局]`、`[decompose]` / `[match]`（导出中间 `.tec.nbs`）、`[decompose|match, tapped]`、`[tapped]`（输入已是分组 NBS）。

`wrap` / `gap` / `floor` 只在出图的步骤上出现（`floor.gravity` 仅 `linear` / `fishbone`；`cascade` 只给 none / full），前端由 `catalog[].fields` 按**步骤实例**声明显隐。

串联时中间段**不落盘**：`grouped_nbs` 把分组写进 `Vec<u8>` 再 `Song::parse` 回来。刻意不做「直接传 TEC 分组」的优化——`split_by_layer_gaps` 与逐组 rescale 的顺序是正确性关键（见下）。

管线分两段：

```text
# 第一段：decompose / match  →  中间 NBS（分组）
NBS ──(按原始文件刻度匹配)──► TEC 分组
     ──(pack_layers + concat：每组独立层，组间留 1 空层)──► NBS

# 第二段：tapped  →  litematic
分组 NBS ──(split_by_layer_gaps：先在原生刻度上切回分组)──►
          ──(逐组 rescale_to_redstone_tick 成 (Tick,Event) 流 + BoundedTec::restore)──► 还原共享 scatter 的 TEC
          ──(TappedLayout + Floor)──► litematic
```

匹配在**原始文件刻度**上进行，红石刻换算推迟到 tapped 阶段。第二段**必须**先切组再逐组 rescale：若先整体 rescale 再 `collect` 成 `Notes`，会按位置折叠，丢掉落在同一红石刻上的多重性（`K (+) S` 因子）。

### 4.1 刻意偏离：scatter < 4 rt 兜底

上游 `layout/tapped.rs` 要求 TEC 的 scatter 最小间距 ≥ 4 rt（`TapTemplate::row` 与 `TappedLayout::new` 都会 **panic**）。web 侧仅把 `min_gap()` 为 `Some(gap)` 且 `gap < 4` 的分组**逐组**退回无偏移 TEC，避免整单失败；`min_gap() == None`（无 scatter）是合法情形，不触发。上游 CLI 在同输入下会 panic，行为不同是预期内的。

上游 `decompose` 的粒度预算是 `redstone_step(&song, 8)`：先把它换算成**原始刻度**下的 `min_step`，再传给 `reuse_flow` / `plan_to_tecs`（上游 `89d44b6`）。web 的 `decompose_tecs` 已按同一逻辑跟进。tapped 侧的兜底仍保留，因为任意上传的 NBS 不经过这层过滤。

`restore` 的组合爆炸由上游 `9b90457` 修复：不再枚举子集，而是先取所有 head 支撑集的**全局交集**，再尝试删除单个刻度，均不成立则取 `{0}`。复杂度降为多项式，web 侧原有的 `check_restore` 预判已移除，tapped 直接调用 `BoundedTec::restore`。注意该算法的解不再是严格「最宽」，可能比旧版窄。

### 4.2 `panic = "abort"` 不可开

tapped 路径依赖 `spawn_blocking` 隔离上游 panic；开 abort 会杀掉整个进程。

### 4.3 后端函数地图（`src/server.rs`；入口 `main` 在 `src/main.rs`）

| 函数 | 作用 |
|---|---|
| `main` | 入口：终端重开 → 路由与 layer 装配（body limit + 压缩）→ 打开浏览器 → `axum::serve` |
| `static_handler` | 内嵌资源按 url 镜像路径直查 |
| `generate` | multipart 解析 → `plan_pipeline` 校验 → `BuildArgs` → `spawn_blocking` 跑管线流式生成 |
| `plan_pipeline` / `stage_of` / `stage_name` / `output_name` | 步骤串 → `Vec<Stage>` 并校验形状；下载名按末步定 |
| `run_pipeline` | 依次执行：前段经 `grouped_nbs` 转 `Vec<u8>` 再解析回来，末段直接写 sink |
| `grouped_nbs` | 分解结果编码成内存 `.tec.nbs` 字节 |
| `parse_params` / `parse_num` / `parse_bool` / `parse_floor` / `parse_rules` / `parse_tracks` | 文本参数解析 |
| `build_compact` / `build_conveyor` / `build_linear` / `build_fishbone` / `build_cascade` / `build_torrent` | 用 `Playable` 包住 `song.layers` 后直接构造布局，不经 TEC；`build_conveyor` 还要把流映射到 `(RedStoneTick, Tone)` 并处理 `ConveyorError` |
| `decompose_tecs` | `redstone_step` 换算 `min_step` → `reuse_flow` → `plan_to_tecs`（吸收低于粒度的层回残差），返回分组 |
| `match_tecs` | 按 `rules` 抽取得 TEC 分组 |
| `build_decompose` / `build_match` | 取分组后写 NBS（末步为它们时，产物即 `.tec.nbs`） |
| `write_tec_groups` | `concat` 打包到独立层、重置 `song.layers`，写 NBS 到 sink |
| `build_tapped_mode` / `tapped_from_grouped` | tapped 核心：`split_by_layer_gaps` → 逐组 rescale → `restore` → `scatter < 4 rt` 兜底 → `TappedLayout`（`max_gain`、`balanced = !no_balance`） |
| `build_schematic` | 按 `Floor` 包裹布局，`as_litematic` 流式写进 sink |
| `terminal::relaunch_in_terminal` / `terminal::wait_for_enter` | 无终端时用本机终端模拟器重开自己；出错时在终端里暂停（`src/terminal.rs`） |
| `ChannelWriter` / `stream_response` | 同步 writer → 有界 channel → HTTP 流 |
| `tec_notes` / `compact_lines` / `split_halves` | 展开与拆轨辅助 |

### 4.4 流式输出（网络流）

生成结果不落内存缓冲、不落临时文件，一路推到网络：

```text
spawn_blocking ─► Layout::as_litematic(metadata, sink)
              ─► layout 内部适配器交给 litematica::task::writer 写 gzip
              ─► sink = ChannelWriter（攒够 CHUNK_SIZE 就 send）
              ─► mpsc channel（容量 4）
              ─► Body::from_stream(ReceiverStream)
```

- 上游 `Layout::as_litematic` 是**同步** `Write`，且刻意不引异步依赖；async 适配（channel + 阻塞 writer）是 web 侧的职责，别要求上游改成 `Read`/`Stream`。
- `CHUNK_SIZE = 64 KiB`：**按字节**攒块，在途内存上界 ≈ `channel 容量 × CHUNK_SIZE`（≈ 256 KiB），而非不可控的压缩块数（压缩块大小无定数、也无语义边界）。
- `ChannelWriter` 实现 `Write`：`write` 攒缓冲、满则 `blocking_send`；`Drop` 兜底发出不足一块的尾巴（少了它尾部字节会丢）。channel 满时生成线程阻塞 → 网络慢则自然反压节流。
- 生成放 `tokio::task::spawn_blocking`（CPU 密集 + 隔离上游 panic）。

## 5. 前端设计语言（outro）

来源 `/home/cmy/Desktop/outro`（preact + Tailwind v4 + `@catppuccin/tailwindcss`）。手写等价 CSS，**不要**引入 Tailwind 或任何构建步骤。

- **配色**：Catppuccin `Mocha`（深，默认）/ `Latte`（亮），走 `prefers-color-scheme`。调色板 vendored 为 `assets/css/catppuccin.css`（`@catppuccin/palette` 1.8.0，提供 `--ctp-*`）；`app.css` 的 `:root` 只做 `--ctp-*` → 语义变量（`--base`/`--text`/`--mauve`/`--red`/`--green`/`--yellow` …）映射，**不要**再手写十六进制。
- **分档**：`@media (max-width: 64rem)` 侧栏移到主面板下方；`(max-width: 52rem)` 顶栏换行、步骤条横滚、设置行堆叠。
- **版心**：工作台 `.workspace` 最大 `76rem`；首页 `.home` 最大 `68rem`；页脚同宽。
- **内容双栏**：主面板 + `17rem` 侧栏（当前配置 / 结构示意 / 提示）；窄档单列。
- **页脚**：单行 flex（brand : links），宽度跟随 `76rem`。
- **链接**：默认无下划线，hover 才有。
- **字号**：区间 `1rem ~ 1.5rem`。
- **图标**：内联 SVG（`stroke="currentColor"`），不用字体符号。
- **动效**：全站统一 `--motion`；只做淡入与 2px 以内的轻位移。
- **破折号**：界面文案禁用 em/en dash。
- `.note` 为通用提示基类，按语义着色（error 红 / info 蓝 / warn 黄 / success 绿）。

### 5.1 前端机制

- **三张独立页面**：`index.html` 是入口（两张任务卡），`structure.html` 与 `tec.html` 各自是一套「顶栏 + 横向步骤条 + 主面板 / 侧栏」；页面通过 `body[data-page]` 告诉 `app.js` 当前是哪套流程。
- **步骤条**：`STRUCTURE_STEPS` / `TEC_STEPS` 定义步骤（`id` / `name` / `sub`）。结构页固定 5 步（歌曲 / 布局 / 参数 / 生成 / 检查），`tapped` 时在布局后插入第 3 步 TEC，共 6 步。`steps` getter 动态重建步骤条。
- **可见性**：每个步骤是 `.panel > .step`，模板用 `x-show="isStep('id')"`；`canGo()` 守卫跳转（后续步骤要先选文件，预览要先有结果），步骤按钮同步 `disabled`。
- **导航**：`go(id)` 切换步骤并写 `#<step id>`；`init()` 读取 hash 恢复步骤。上一步 / 下一步按钮都在各步骤的 `.actions` 里。
- **布局骨架图**：布局卡片和侧栏用 `skeleton-data.js` 里的真实结构数据（`window.LAYOUT_SKELETONS`）做等轴投影，输出内联 SVG（`x-html="skeleton(type)"`），卡片下方带四色图例。数据由 `examples/` 里的工具从实际 NBS 生成：`trim_nbs` 裁剪到 300 tick（torrent 用 6 tick + `all_tracks`），服务端生成各布局 litematic，`extract_skeletons` 解析并输出方块盒（`[x,y,z,w,d,h,type]`，不设上限）。红石粉按 `north/south/east/west` 生成 0.1 高的连接臂（`up` 带爬升片），中继器/比较器为 1×1×0.1 扁平块，火把为细柱，台阶/楼梯/栅栏等按近似形状绘制；barrier 作为 `t7` 隧道骨架只画顶面。litematic 常用 barrier 当隐形支撑，提取时给保留下来的功能方块补灰色支撑块，避免骨架悬浮。渲染为实心不透明（顶面提亮、右面压暗），按面深度排序，仅玻璃类 20% 不透明度；torrent 预览展示全量切片（6 tick + `all_tracks`，9 片），把 y 压到 0.7，且红石粉只画顶面，避免细碎侧面把轨道糊成噪点。颜色：`t0` 辅助灰、`t1` 音符盒绿、`t2` 红石粉红、`t3` 中继器等深红、`t4` 火把桃色、`t5` 铜灯黄、`t6` 玻璃天蓝、`t7` barrier 深灰。重新生成：`cargo run -r --example trim_nbs -- <in.nbs> <out.nbs> 300`，启动服务后 curl 生成 litematic，再 `cargo run -r --example extract_skeletons -- compact=... cascade=... > assets/js/skeleton-data.js`。
- **表单**：所有输入控件都带 `autocomplete="off"`（文本域再加 `data-form-type="other"` / `data-lpignore="true"`），避免浏览器自动填入。
- **目录与参数**：`LAYOUTS` 的 `fields` 声明该布局用到的参数，模板用 `x-show="hasField('字段')"`；`collect()` 按管线平铺提交，`split` 伪字段展开成 `breaks` / `halves`（compact / conveyor）或 `no_breaks`。目录含 `conveyor`（传送带布局）与 `cascade`（瀑布布局）、tapped 的 `max_gain`；tapped 默认 `wrap = 18`，其余布局 16（linear 变体 0）。
- **结构预览**：生成成功后自动 `go('preview')`，`parseLitematic` 解析 blobs → `buildBlockAtlas` 只为用到的方块请求 `/api/texture` → `VoxelViewer.setBlocks`；预览与下载共用同一份 blob。
- **TEC 页**：三步（歌曲 / 分割方式 / 导出），自动分解或手动匹配，导出 `.tec.nbs`；`tapped` 的结构流程会在内部自动串联 TEC，不需要下载再上传。
- 首屏：内联关键样式 + `.boot` 加载页（加载页样式**内联在 head**，不走 CSS，避免样式到达时闪烁），`x-cloak` 藏主界面，`init()` 里 `$nextTick` 后置 `ready` 触发淡入。
- generate 用 `fetch('./api/generate')` + `res.blob()`：前端仍把整个响应读进内存再生成下载链接（要真流式落盘需别的手段）。
- 各步骤 `desc` 取上游 `cli.rs` doc 注释首句**原文**，不要改写。

## 6. 协作约定

- 交流用中文，简洁，善用表格；先说明计划再执行。
- **回复必须短且结构化**：用户常常只看到最后一段，长篇大论等于没说。先给结论或结果，再给必要细节；能表格就别用段落，能一行就别用一节。
- **尽可能减少工具调用次数**：独立调用一次性集中（并行），先规划再动手；调用次数过多是主要性能瓶颈。
- 代码块带语言标记。
- commit message：单行 ≤ 50 字符、英文、祈使句、`<type>: <description>`、无结尾标点。
- 不要改上游 `nbs-fractal` / `rsnbs`。
- **划清界限（教训）**：只做被明确要求的事，不擅自扩大动作范围。
  - `commit`、`push`、及一切改写本地/远程历史的操作（`reset`、`revert`、`--force` 等）都**必须**先拿到用户的明确指令。
  - 「收拾一下」「整理一下」「清理一下」这类模糊措辞**不**授权 commit/push，只允许清理临时文件、整理工作区之类可逆的本地动作。
  - 推送是**不可逆**的对外发布：不确定就先问，宁可停下。

## 7. 同步上游流程

1. 取上游提交与差异，重点看 CLI 的选项 / doc 与 `layout` 模块的公开 API：
   ```sh
   git -C ../nbs-fractal fetch --all --prune
   git -C ../nbs-fractal --no-pager log --oneline -n 12
   git -C ../nbs-fractal --no-pager diff --stat <last>..origin/main
   ```
2. 适配 `src/server.rs`（**导入路径**、函数签名、管线）与 `assets/js/app.js`（`modes[].desc`）+ `assets/index.html`（help 文本），保证选项与文档一致。纯 doc-comment 变更只影响 `modes[].desc`。
3. `cargo update -p nbs-fractal` 后 `cargo build -r` 验证。

### 7.1 端到端验证

上游两仓库都没有可用的 `.nbs` fixture。可用 `../nbs-fractal/out/` 的产物（`d.nbs`、`k.nbs` 等），或临时造一首（`rsnbs::Song` + `save_nbs`，用完即删）。

`tapped` 的输入必须是**已分组** NBS（每个 TEC 占一组连续层，组间空层）：先用本服务或上游 `decompose` / `match` 存出 `.nbs`，再上传选 `tapped`。普通 NBS 会整首并成一组。

起服务跑各模式（先 `pkill` 清端口），收尾 `pkill` 并删除临时文件。验证 litematic 用 `file` 看是否为 gzip、`gzip -t` 严格校验完整性（CRC/ISIZE 能抓出丢尾）。无头 Chromium 在 `/usr/bin/chromium`；**截图要直接输出到项目目录内**（`read_file` 读不到根外路径），看完删除。

## 8. 构建与部署

- **Linux**：`cargo build -r` → `target/release/nbs-fractal-web`。
- **Windows（交叉编译）**：`cargo build -r --target x86_64-pc-windows-gnu` → `target/x86_64-pc-windows-gnu/release/nbs-fractal-web.exe`（约 13 MB，gcc 运行库已静态链接，仅依赖系统 DLL，可单文件分发）。需 `x86_64-pc-windows-gnu` target 与 mingw；本机无 msvc 工具链。
- **网络**：本机 git 依赖直接走 Cargo 内置 libgit2 即可，**不要**默认加 `CARGO_NET_GIT_FETCH_WITH_CLI=true`（实测反而卡在 fetch）；只有 libgit2 报证书/凭据错误时才临时加上。
- **反代**（nginx）：前端全用相对路径，**Web 路径必须以 `/nbs/` 结尾**，否则基准退化到站点根：
  ```nginx
  location = /nbs { return 301 /nbs/; }
  location /nbs/ {
      proxy_pass http://127.0.0.1:3021/;   # 尾斜杠去掉前缀
      client_max_body_size 100m;
      proxy_read_timeout 600s;             # 默认 60s 会 502/504
      proxy_buffering off;                 # 保留流式，别被 nginx 攒起来
  }
  ```

## 9. 已知坑

- 端口固定 `3021`，**不做顺延**（反代依赖固定地址）；占用时打印错误并以非零码退出（终端里会等回车）。
- 上游 `decompose` 标注 **Experimental**，输出可能再变。
- **分支是 `main`**（不是 `master`），远程 `git@github.com:omninbs/nbs-fractal-web.git`。
- `CompressionLayer` 会二次压缩已是 gzip 的 litematic：其默认 predicate 只豁免 gRPC / 图片 / SSE（且 body ≥ 32 B），`application/octet-stream` 不在内；litematic 的 gzip 是文件格式内部的，`Content-Encoding` 为空，故照压（实测省约 3%，纯耗 CPU）。目前保留未处理。
- 资源**编译期内嵌**，改 `assets/` 必须重新 `cargo build -r`。
- Alpine `x-if` 的 `<template>` 只能单根元素；`x-transition` 对 `x-if` 无效，须配合 `x-cloak`。
- `container-type` 会让元素成为 `position:fixed` 的包含块：**勿**去掉 `.page`；容器查询也**不能**挂 `main`（有 `max-width`）。
- 内联首屏样式与 `<meta name="theme-color">` **保留裸十六进制**（须早于 CSS 到达、值须一致）——刻意设计，勿「优化」。
- `git status` 在沙箱易报 index.lock 冲突，加 `--no-optional-locks`。
- `git commit && git push` 连写时，若此前已 commit（工作区干净），`git add` 报 `nothing to commit` 使整条链失败、push 未执行；先确认 HEAD 与工作区状态，再单独 push。
- 终端 `rm -f` 组合命令曾被安全规则拦截；分步执行。
