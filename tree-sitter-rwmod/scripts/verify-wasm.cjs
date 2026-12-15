const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const TreeSitter = require("web-tree-sitter");

const root = resolve(__dirname, "..");

function descendants(rootNode, type) {
  return rootNode.descendantsOfType(type).filter(Boolean);
}

async function main() {
  const wasmPath = resolve(root, "tree-sitter-rwmod.wasm");
  const wasmBytes = readFileSync(wasmPath);
  assert.deepEqual([...wasmBytes.subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d], "WASM 魔数无效");

  const wasmModule = await WebAssembly.compile(wasmBytes);
  const exports = new Set(WebAssembly.Module.exports(wasmModule).map((item) => item.name));
  const imports = new Set(
    WebAssembly.Module.imports(wasmModule).map((item) => `${item.module}.${item.name}:${item.kind}`),
  );
  assert.ok(exports.has("tree_sitter_rwmod"), "WASM 未导出 tree_sitter_rwmod");
  assert.ok(exports.has("__wasm_apply_data_relocs"), "WASM 不是可重定位 side module");
  assert.ok(imports.has("env.memory:memory"), "WASM 未导入宿主内存");
  assert.ok(imports.has("env.__indirect_function_table:table"), "WASM 未导入宿主函数表");
  assert.ok(WebAssembly.Module.customSections(wasmModule, "dylink.0").length > 0, "WASM 缺少 dylink.0");

  await TreeSitter.Parser.init();
  const language = await TreeSitter.Language.load(wasmPath);
  assert.equal(language.name, "rwmod", "WASM 语言 ID 必须为 rwmod");
  assert.ok(
    language.abiVersion >= TreeSitter.MIN_COMPATIBLE_VERSION &&
      language.abiVersion <= TreeSitter.LANGUAGE_VERSION,
    `WASM ABI ${language.abiVersion} 不在 ${TreeSitter.MIN_COMPATIBLE_VERSION}-${TreeSitter.LANGUAGE_VERSION} 内`,
  );

  const requiredNodeTypes = [
    "source_file",
    "section",
    "property",
    "inheritance_key",
    "reference_key",
    "memory_key",
    "message_key",
    "tag_key",
    "asset_key",
    "logic_boolean",
  ];
  for (const nodeType of requiredNodeTypes) {
    assert.notEqual(language.idForNodeType(nodeType, true), null, `WASM 缺少节点类型 ${nodeType}`);
  }

  const parser = new TreeSitter.Parser();
  parser.setLanguage(language);

  const completeSource = readFileSync(resolve(root, "test/fixtures/complete.ini"), "utf8");
  const completeTree = parser.parse(completeSource);
  assert.ok(completeTree, "完整夹具未返回语法树");
  assert.equal(completeTree.rootNode.type, "source_file");
  assert.equal(completeTree.rootNode.hasError, false, "完整夹具出现意外解析错误");
  assert.ok(Buffer.byteLength(completeSource) > completeSource.length, "完整夹具必须覆盖多字节 UTF-8 文本");
  assert.equal(completeTree.rootNode.endIndex, completeSource.length, "WASM 未覆盖完整 JavaScript 文本范围");
  for (const nodeType of requiredNodeTypes.slice(1)) {
    assert.ok(descendants(completeTree.rootNode, nodeType).length > 0, `完整夹具未覆盖 ${nodeType}`);
  }
  assert.match(descendants(completeTree.rootNode, "logic_boolean")[0].text.trim(), /^if\s/i);

  const bomSource = "\uFEFF[core]\r\nname: 中文单位\r\n";
  const bomTree = parser.parse(bomSource);
  assert.ok(bomTree, "BOM/CRLF 夹具未返回语法树");
  assert.equal(bomTree.rootNode.hasError, false, "BOM/CRLF 夹具出现解析错误");
  assert.equal(bomSource.charCodeAt(0), 0xfeff, "BOM/CRLF 夹具缺少 BOM");
  assert.equal(bomTree.rootNode.startIndex, 1, "运行时除 BOM 外跳过了其他文本");
  assert.equal(bomTree.rootNode.endIndex, bomSource.length, "中文 JavaScript 文本范围错误");

  const recoverySource = readFileSync(resolve(root, "test/fixtures/recovery.ini"), "utf8");
  const recoveryTree = parser.parse(recoverySource);
  assert.ok(recoveryTree, "错误恢复夹具未返回语法树");
  assert.equal(recoveryTree.rootNode.hasError, true, "错误恢复夹具应包含 ERROR");
  const errors = descendants(recoveryTree.rootNode, "ERROR");
  const recoveredValues = descendants(recoveryTree.rootNode, "raw_value").filter(
    (node) => node.text.trim() === "Recovered",
  );
  assert.ok(errors.length > 0, "错误恢复夹具缺少 ERROR 节点");
  assert.equal(recoveredValues.length, 1, "解析器未恢复到后续有效属性");
  assert.ok(errors.at(-1).endIndex < recoveredValues[0].startIndex, "后续有效属性仍被吞入 ERROR");

  completeTree.delete();
  bomTree.delete();
  recoveryTree.delete();
  parser.delete();

  process.stdout.write(
    `${JSON.stringify({ language: language.name, abi: language.abiVersion, completeErrors: 0, recoveredErrors: errors.length })}\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error.message}\n`);
  process.exitCode = 1;
});
