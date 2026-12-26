# codegraph-rwmod

为《铁锈战争》模组建立可以查询的代码图。可以从一个单位追踪它引用的模板和素材，从一条行动找到定义位置，或沿继承链查看属性被覆盖的顺序。支持命令行独立使用，也可通过 [RWMod Toolkit](https://github.com/RWMod-Toolkit/rwmod-toolkit) 的 CLI 与 MCP 查询。

## 在工具包中试用

从[发布页](https://github.com/RWMod-Toolkit/codegraph-rwmod/releases)下载兼容版本的 `install-ready.zip`，对照 `SHA256SUMS.txt` 校验后解压。将 `RWMOD_CODEGRAPH_HOME` 指向解压出的 `codegraph-rwmod/` 目录。工具包已内置本扩展时可直接运行以下命令。

```powershell
$project = ".\examples\tutorial-foundations"
node .\rwmod.mjs project graph-status --project $project --json
node .\rwmod.mjs project graph-query agent_foundations --project $project --json
node .\rwmod.mjs project graph-read --file units/agent_tutorial_host.ini --project $project --json
```

在工具包根目录运行。先用 `graph-status` 核对 `rwmod` 能力和补丁来源。查询会执行增量同步。从 v0.9.0 起，RWMod 入口在带 `rwmod.config.json` 或 `mod-info.txt` 的项目使用 `.codegraph-rwmod/` 专用目录，WSL 访问 Windows 盘时用 `.codegraph-rwmod-wsl/`。要确认宏展开后的值可用 `project effective`，要复现运行条件可用[模拟器](https://github.com/RWMod-Toolkit/rwmod-simulator)。

## 开发范围

本仓库维护机器语言 ID `rwmod` 的 tree-sitter 文法、CodeGraph 补丁、合成金样本和性能基准。运行时不依赖 `rwmod-toolkit` 的 `packages`、`skills` 或知识库；开发时核对工具包的语义键与桥接契约，但不会把代码表打包进补丁。

## 基线

- 上游 [colbymchenry/codegraph](https://github.com/colbymchenry/codegraph)
- 标签：`v1.6.7`
- 提交：`1dd70eb2f9987e2110f8962557f467f6107a94ae`
- 文法 ABI：15

`upstream/` 是被忽略的本地缓存。正式交付物位于 `patches/`，可在干净的基线仓库中使用 `git apply` 或 `git am` 应用。本仓库与 [`rwmod-toolkit`](https://github.com/RWMod-Toolkit/rwmod-toolkit) 分开构建和安装。

`baseline.json` 与 `patch-manifest.json` 记录可复现应用补丁的构建输入，由扩展维护者在上游正式发布后更新并重跑验收。开发工作区直接调用补丁产物 `node .\upstream\dist\bin\codegraph.js`。工具包用发布清单和补丁来源验证 RWMod 能力。

## 构建发布包

维护者在本仓库根目录运行下列命令完成补丁验收，并生成可由 npm 直接安装的补丁版 CodeGraph。项目与上游的许可说明见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。

```powershell
pnpm install --frozen-lockfile
pnpm release
```

发布同时生成 npm 包 `dist/codegraph-rwmod-<版本>-codegraph-1.6.7.tgz` 和 `dist/codegraph-rwmod-<版本>-install-ready.zip`，同目录的 `release.json` 以 artifact role 精确描述两者，`SHA256SUMS.txt` 覆盖全部产物。install-ready ZIP 已包含离线 runtime、生产依赖、provenance 和 npm 包，主工具包无需读取 `upstream/` 或补丁内部布局。

```powershell
$version = (Get-Content -LiteralPath .\package.json -Raw | ConvertFrom-Json).version
npm install --global --prefix F:\tools\codegraph-rwmod --cache F:\caches\npm ".\dist\codegraph-rwmod-$version-codegraph-1.6.7.tgz"
& F:\tools\codegraph-rwmod\codegraph.cmd version
```

发布脚本只打包上游声明的 npm 运行时文件，并拒绝源码测试、依赖缓存、Git 元数据和本机工作区路径进入成品。

## 开发

日常开发需要 Node.js 22.12 或更新的 22.x、pnpm、Git，以及 Node.js 附带的 npm：

```powershell
pnpm install --frozen-lockfile
pnpm install:codegraph
npm ci --prefix upstream
pnpm check
```

`pnpm install:codegraph` 对空目录安装，对同一完整补丁不重复写源码；基线升级、部分安装或源码有改动时，先验证新的隔离 checkout，再短暂切换目录。旧源码与用户暂存区完整保留在 `.cache/codegraph-rwmod-install/retained-*/upstream`，输出报告列出恢复路径；中断后可以重复执行。此入口不提交或推送上游，也不替用户合并本地修改。

修改 `upstream/` 中受控文件后，先使用 `pnpm run patch` 交付补丁，再运行安装或发布。跨基线迁移可用 `node scripts/patch.mjs --upstream <候选目录>`，不复制版本文件。`pnpm clean` 清理受管安装临时缓存、构建目录与测试缓存，保留恢复目录、源码、已安装依赖、受控 WASM 和非受管数据。Windows 上请把 npm、pnpm store、Corepack 缓存和 TEMP 配置到非系统盘。

## 升级已有索引

旧 `.codegraph/` 可继续由通用服务使用。工具包的 `project graph-status` 显示本次使用的 `indexPath`。旧目录仍在、专用目录尚未初始化时会返回 `index_incompatible`。先使用下列命令建立专用索引，保留通用目录和活动会话。

```powershell
node .\upstream\dist\bin\codegraph.js init "<项目根>"
```

已有专用库需要完整重建时使用 `index`。数据库版本为 19，语义提取版本为 33。

```powershell
node .\upstream\dist\bin\codegraph.js index "<项目根>"
node .\upstream\dist\bin\codegraph.js status --json "<项目根>"
```

确认 `index.state=complete`、无待同步变化且不再建议重建；中断后重新执行 `index`。这一步补齐旧边缺失的类型提示，不能以 `sync` 或工具包的 `ready=true` 代替。

工具包聚合发布仍只消费 `release/extensions.lock.json` 锁定的正式 Release。先发布本扩展，再更新工具包的 tag、commit 和产物摘要；本地 `dirty:true` 产物只用于验证，不可伪装成正式发布。

上述日常流程只检查 JavaScript/TypeScript、已提交的 `parser.c` 和现有 WASM，不会启动 clang 或 Emscripten。CI 另行运行 `pnpm --dir tree-sitter-rwmod test:native` 核对原生语料；只有修改 `tree-sitter-rwmod/grammar.js` 并需要发布新 WASM 时才运行 `pnpm --dir tree-sitter-rwmod build:wasm`。

## 合成验收

```powershell
node benchmarks/quality.mjs
node benchmarks/scale.mjs
```

`quality.mjs` 只复制 `fixtures/golden/project` 到临时目录，按固定预期边计算精确率和召回率。`scale.mjs` 默认在临时目录生成 2,000 个配置文件和 20,000 个素材，测量冷索引、单文件增量、查询 p95 和峰值 RSS。

两者可用 `--codegraph-root <path>` 指向已应用补丁并完成 `npm run build` 的任意 CodeGraph 仓库。

`pnpm check:codegraph` 核对实际源码与补丁逐字节一致、上游构建和金样本。完整上游测试用 Node.js 24 执行 `npm --prefix upstream test -- --maxWorkers=2`，与上游发布包的 SQLite 运行环境一致。native kernel 的专用用例需要先构建原生模块。

已构建工具包存在时，运行真实跨仓库 CLI 验收（不自动安装工具包或 Skill）：

```powershell
pnpm check:toolkit --toolkit-root ..\rwmod-toolkit
pnpm check:toolkit --toolkit-root ..\rwmod-toolkit --extension-root "<install-ready 解压后的 codegraph-rwmod>"
```

覆盖能力发现、状态、查询、源码读取、UTF-8 GraphBridge 证据、改动后自动同步与重复查询；上层索引额外放置 300 个同名外部节点，验证含空格与标点的嵌套模组仍能按 `limit=1` 查到目标。`--legacy-codegraph-root <旧版编译目录>` 额外验证真实旧索引迁移和重复重建。

工具包嵌套查询使用 `query --path-prefix <目录>`，目录相对于索引根，通过独立参数传递，不拼入搜索文本。前缀条件在 FTS、LIKE、模糊候选名及精确补充候选的限额之前生效；`mod-copy/` 和 `other/mod/` 不属于 `mod/`。该行为从本扩展 0.5.0 起提供。原生 `path:` 包含查询保留上游语义。

## 一次定位并读取多个目标

`rwmod-batch` 从标准输入读取一批请求，用同一个进程检查索引、执行一次增量同步，并按输入顺序返回 `results`。适合 Agent 同时查单位、引用目标和已知文件片段。项目需先完成建图。下面的例子从本仓库根目录运行。

```powershell
$project = (Resolve-Path ./fixtures/golden/project).Path
@{
  modRoot = (Join-Path $project mod)
  requests = @(
    @{ op = "query"; query = "Demo"; kind = "unit"; limit = 1 }
    @{ op = "read"; file = "unit.ini"; offset = 1; limit = 12 }
  )
} | ConvertTo-Json -Depth 5 -Compress |
    node ./upstream/dist/bin/codegraph.js rwmod-batch --path $project
```

每批支持 1 至 32 项。直接调用扩展时，`modRoot` 为绝对路径，文件相对该目录。每项都提供 `limit`，检索最多返回 50 项，读取最多 2,000 行。读取时 `offset` 从 1 起算，可用 `name` 指定符号。查询期间检测到未同步变化或某项失败时，整批返回错误。使用工具包接口时可省略 `limit`、`offset`，工具包会从项目配置解析模组目录。

## 查询 RWMod 继承

本节针对支持 `rwmod-inheritance` 的版本。建立或同步索引后，在本仓库根目录运行以下示例。文件路径相对于索引根，嵌套模组需包含 modRoot 路径段。查询只读取已建索引。

```powershell
node .\upstream\dist\bin\codegraph.js rwmod-inheritance mod/nested/a.ini --path ./fixtures/golden/project --section hiddenAction_child --json
```

库调用使用 `const snapshot = graph.rwmodInheritance()`，再用 `snapshot.inspect(file, section)` 读取指定节，省略 section 可展开整个文件。批量读取复用一次快照，每次 sync 后重新获取。没有匹配的文件会报错，缺少父项、循环和深度超限会进入 `issues`。查询结果各字段含义如下。

- `consumerPath`、`loadable`、`consumers` 区分配置入口、非加载模板及受影响的可加载入口。`directoryTemplate` 是最近的目录模板。嵌套模板遮蔽上层，目录模板只在具体 ini 入口合并。
- `links` 给出源码路径、完整节名、键、目标、声明行和列表内从零起算的 `ordinal`。`range` 是属性在原始文件中的范围，`start/end` 是目标在该属性值内的 UTF-8 字节区间。目录边没有源码行。文件父项按源码顺序显示，`inheritanceOrder` 按合并结果从低优先级到高优先级排列。
- `properties` 逐键列出继承后的原文、声明位置和 `overridden`。`skipped` 标记被跳过的父节和阻断来源。`@copyFromSection` 按消费对象解析，同一声明可对应不同的有效目标。专用节内 `copyFrom` 追踪目标，不模拟引擎内部复制。`macroEvaluated=false` 表示未求值静态宏和游戏表达式。
- `graph.getOutgoingEdges` 维持普通边次序，继承关系按原文顺序返回。过滤 `metadata.rwmodInheritance` 可以同时取到文件、目录、专用节复制与节引用，分别对应 `metadata.kind` 的 file、directory、local、section。保留原有 inherits 和 references 协议。父路径找不到时不再按全局短名猜测。消费者专有的有效关系在查询时展开，不为每个单位重复写入数据库。
- 有效配置的 `packing.exclude` 对 RWMod 配置和素材生效，按 modRoot 内相对路径匹配。其他语言的索引边界仍由 CodeGraph 设置控制。旧索引需按上文完整重建。

`benchmarks/quality.mjs` 还验证中文和表情所在行的字节范围、颜色与标点、同名异类节、顺序交换、模板移动及回退、缺失目标、同级模板歧义、循环和全量与增量结果一致。使用 `CODEGRAPH_KERNEL=0` 可对照 WASM 路径。

## 语法边界

当前 ABI 15 文法覆盖命名指令和三引号多行值，提取器隔离行内注释及 `comment_*` 正文；多行 Memory 定义、读取和写入有回归测试。语法图不等于游戏运行语义，也不替代工具包的有效继承计算。

建造关系同时覆盖 `[core]` 中的 `canBuild_1_name`/`canBuild_name` 属性和 `[canBuild_x] name` 节式动作。前者从 Unit、后者从完整命名的 Action 节点生成指向目标 Unit 的引用边。

## 格式边界

`.xls/.xlsx/.xlsm/.xlsb` 不是 RWMod 源码或素材，CodeGraph 即使在恶意配置中看到这些扩展也会拒绝索引。电子表格以后只能由知识语料适配器处理。

### 只查文件继承

想知道修改哪份模板会影响一个单位时，可以先用 `--compact` 读取文件关系。每行开头的编号对应一个文件，`copyFrom` 后的编号按声明顺序列出父文件，`@all-units.template` 指向入口的目录模板。同一路径只显示一次。需要查看节、属性覆盖和未解析项时，去掉 `--compact`。

```powershell
node .\upstream\dist\bin\codegraph.js rwmod-inheritance mod/nested/a.ini --path ./fixtures/golden/project --compact
```

批量查询时，复用一份文件关系快照。同步索引后重新获取快照。

```js
const files = graph.rwmodFileGraph()
const { text, links } = files.trace("mod/nested/a.ini")
console.log(text)
```

`text` 适合直接给 Agent 阅读。`links` 按文件列出 `file`、`key`、`target` 三个字段，保留重复声明和循环边。命令行同时传入 `--compact --json` 可获得这两个字段。这里追踪已解析的静态声明。需要判断重复键最终生效的值时，使用 `graph.rwmodInheritance().inspect(file, section)`。

### 反查别名与同名特效

单位引用优先匹配正式名称，找不到时再匹配可加载单位的唯一 `altNames` 别名。反查时，目标节点给出正式名称，边上的 `metadata.refName` 保留引用处使用的名称。

同名特效、弹体和炮台按引用文件和继承顺序查找。共享模板通过不同使用方指向不同目标时，保留未解析状态。修改别名或继承范围后运行 `sync`，工具会重新核对未改动文件中的相关引用。

从 v0.8.5 或更早版本升级时，按[升级已有索引](#升级已有索引)核对实际目录。`writer_locked` 表示正在重建或同步，等待写入结束后重试。`writer` 提供可识别的 PID 和角色，常驻 MCP 持有自动同步权时仍可查询。`empty_index` 表示已完成索引但没有文件，检查模组根和排除规则。
