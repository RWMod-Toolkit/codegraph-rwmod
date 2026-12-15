const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve, sep } = require("node:path");

const root = resolve(__dirname, "..");
const manifestPath = resolve(root, "generated-checksums.json");
const trackedFiles = [
  "grammar.js",
  "src/grammar.json",
  "src/node-types.json",
  "src/parser.c",
  "src/tree_sitter/alloc.h",
  "src/tree_sitter/array.h",
  "src/tree_sitter/parser.h",
  "tree-sitter-rwmod.wasm",
];

const packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));

function digest(relativePath) {
  const absolutePath = resolve(root, relativePath);
  assert.ok(absolutePath.startsWith(`${root}${sep}`), `生成物路径越界：${relativePath}`);
  const bytes = readFileSync(absolutePath);
  return {
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

const actual = {
  schemaVersion: 1,
  toolchain: {
    treeSitterCli: packageJson.devDependencies["tree-sitter-cli"],
    webTreeSitter: packageJson.devDependencies["web-tree-sitter"],
    emscripten: packageJson.rwmodToolchain.emscripten,
  },
  files: Object.fromEntries(trackedFiles.map((relativePath) => [relativePath, digest(relativePath)])),
};

if (process.argv.includes("--write")) {
  writeFileSync(manifestPath, `${JSON.stringify(actual, null, 2)}\n`, "utf8");
  process.stdout.write(`已更新 ${manifestPath}\n`);
} else {
  const expected = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.deepEqual(actual, expected, "受控 C/WASM 生成物与哈希清单不一致，请显式重建或刷新清单");
  process.stdout.write(`已验证 ${trackedFiles.length} 个受控生成物\n`);
}
