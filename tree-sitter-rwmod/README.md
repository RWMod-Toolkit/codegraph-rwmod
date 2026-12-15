# tree-sitter-rwmod

独立的 RWMod 机器语言文法，显示别名为 Luke 语。它面向外层 `baseline.json` 指定的 CodeGraph，不依赖 `packages`、CLI、MCP 或 Skill。

文法识别 `.ini`、`.template` 及由项目配置映射到 `rwmod` 的自定义扩展。电子表格不是语言输入，不能交给本解析器或 CodeGraph 文件扫描器。

## 节点约定

- `section`：节名及字节范围。
- `property`：原始键、冒号/等号分隔符和值。
- `inheritance_key`：`copyFrom`。
- `reference_key`：Unit、Turret、Projectile 等引用属性。
- `memory_key`、`message_key`、`tag_key`、`asset_key`：词法分类提示；提取器还会按代码表类型处理 `updateUnitMemory`、`shrinkArrays`、资源、动画和其他引用键。
- `logic_boolean`：以 `if` 开头的条件值；完整运行语义由规范知识和运行证据解释，文法不推测。

tree-sitter 的原生 CST 使用源码字节范围。运行时可能在进入文法前消费 BOM，因此编辑器必须始终以原始字节为基底，从而保留 BOM、换行、注释、空白、分隔符和节顺序。破损行产生 `ERROR` 节点，解析会继续到后续节或属性。

当前值节点支持单行值和三引号多行值。CodeGraph 提取器另行等长屏蔽注释，并为多行 Memory 定义、读取和写入提供语义回归。

## 开发

```powershell
pnpm typecheck
pnpm test
pnpm build
```

这些命令只验证已提交的 C/WASM、哈希和运行行为，不会调用 clang，也不会静默改写生成物。仅在 `grammar.js` 发生变化且确实需要发布新文法时，安装 Emscripten 4.0.10 后运行 `pnpm build:wasm`；它会调用 clang、占用较多 CPU 和内存，并刷新受控生成物清单。

`tree-sitter-cli` 与 `web-tree-sitter` 固定为 0.25.10，以复现已提交的 ABI 15 文法；扩展维护者负责同步更新两者并重建、核验全部 C/WASM 生成物。

`grammar.js`、生成的 `src/parser.c`/头文件和 `tree-sitter-rwmod.wasm` 是严格 TypeScript 仓库中的受控语言工具链例外。
