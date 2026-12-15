const { rmSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
for (const path of ["build", "tree-sitter-rwmod.wasm"]) {
  rmSync(join(root, path), { recursive: true, force: true });
}
