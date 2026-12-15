import assert from "node:assert/strict";
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codegraphRoot, option, parseJsonOutput, readJson, run } from "./shared.mjs";

const root = codegraphRoot(dirname(fileURLToPath(import.meta.url)));
const toolkit = resolve(option("--toolkit-root", join(root, "..", "rwmod-toolkit")));
const toolkitEntry = resolve(option("--toolkit-cli", join(toolkit, "packages", "cli", "dist", "bin.js")));
const extension = resolve(option("--extension-root", root));
const baseline = await readJson(join(root, "baseline.json"));
const legacy = option("--legacy-codegraph-root", undefined);
const temporaryRoot = await mkdtemp(join(tmpdir(), "rwmod-codegraph-toolkit-"));
let project = join(temporaryRoot, "project with spaces");
const env = { RWMOD_CODEGRAPH_HOME: extension, RWMOD_AUTO_INSTALL_SKILLS: "0", CODEGRAPH_TELEMETRY: "0" };

function toolkitCommand(...args) {
  const response = parseJsonOutput(run(process.execPath, [toolkitEntry, "project", ...args, "--project", project, "--json"], { env }), "工具包 CLI");
  assert.equal(response.ok, true);
  return response.data;
}

try {
  await access(toolkitEntry);
  await cp(join(root, "fixtures", "golden", "project"), project, { recursive: true });
  const before = toolkitCommand("graph-status");
  assert.equal(before.available, true);
  assert.equal(before.reason, "not_initialized");
  assert.equal(before.capability.baselineCommit, baseline.commit);
  assert.equal(before.capability.codegraphVersion, baseline.tag.slice(1));
  const entry = before.capability.entryPath;
  const cg = (...args) => run(process.execPath, [entry, ...args], { env });
  const initialEntry = legacy ? join(resolve(legacy), "dist", "bin", "codegraph.js") : entry;
  run(process.execPath, [initialEntry, "init", project], { env });
  // 旧索引先原地迁移 schema，再显式重建语义；重复 index 验证升级可重试。
  if (legacy) {
    cg("sync", project);
    const migrated = parseJsonOutput(cg("query", "Tank", "--kind", "unit", "--path", project, "--json"), "迁移后查询");
    assert.equal(migrated[0].node.metadata.properties.name[0].value, "Tank");
    assert.equal(toolkitCommand("graph-status").reindexRecommended, true);
    cg("index", project);
    cg("index", project);
  }

  const status = toolkitCommand("graph-status");
  assert.equal(status.ready, true);
  assert.equal(status.indexState, "complete");
  assert.deepEqual(status.languages, ["rwmod"]);
  const query = toolkitCommand("graph-query", "Tank", "--kind", "unit");
  assert.equal(query.status.synced, true);
  assert.equal(query.result[0].node.filePath, "mod/tank.ini");
  assert.equal(query.result[0].node.metadata.properties.name[0].value, "Tank");
  assert.match(toolkitCommand("graph-read", "--file", "tank.ini").text, /name: Tank/u);

  const bridges = [];
  for (const [name, file] of [["Tank", "tank.ini"], ["\u{1f47e}+2", "emoji.ini"]]) {
    const bridge = toolkitCommand("graph-bridge", name, "--kind", "unit", "--spec-id", "rwmod:core.name", "--original-key", "name");
    assert.deepEqual(bridge.skipped, []);
    const evidence = bridge.evidence.find((item) => item.path === file);
    assert.ok(evidence, `GraphBridge 未返回 ${file}`);
    assert.equal(evidence.baselineCommit, baseline.commit);
    assert.equal(evidence.graphLanguage, "rwmod");
    assert.equal(evidence.specId, "rwmod:core.name");
    const bytes = await readFile(join(project, "mod", file));
    assert.ok(evidence.range.endByte <= bytes.length);
    assert.ok(bytes.subarray(evidence.range.startByte, evidence.range.endByte).toString("utf8").includes(name));
    bridges.push({ name, path: evidence.path, range: evidence.range });
  }

  const editedSource = '# \u4e2d\u6587\u{1f47e}\n[core]\nname: Tank\nmaxHp: 321\n';
  await writeFile(join(project, "mod", "tank.ini"), editedSource, "utf8");
  const edited = toolkitCommand("graph-query", "Tank", "--kind", "unit");
  assert.equal(edited.result[0].node.metadata.properties.maxHp[0].value, "321");
  assert.equal(edited.result[0].node.metadata.properties.maxHp[0].range.startByte,
    Buffer.byteLength(editedSource.slice(0, editedSource.indexOf("maxHp"))));
  assert.equal(toolkitCommand("graph-status").ready, true);
  assert.deepEqual(toolkitCommand("graph-query", "Tank", "--kind", "unit").result, edited.result);

  // 上层索引含大量同名节点，且外部目录包含同一模组名；查询必须先限定目录再截断。
  const workspace = join(temporaryRoot, "workspace");
  const modName = "mod with spaces _%[1]";
  project = join(workspace, modName);
  await cp(join(root, "fixtures", "golden", "project"), project, { recursive: true });
  await writeFile(join(workspace, "rwmod.config.json"), JSON.stringify({ modRoot: ".", assetExtensions: [".svg"] }), "utf8");
  const noise = join(workspace, "a", modName, "mod");
  await mkdir(noise, { recursive: true });
  for (let index = 0; index < 300; index++) {
    await writeFile(join(noise, `tank-${index}.ini`), "[core]\nname: Tank\n", "utf8");
  }
  cg("init", workspace);
  const scoped = toolkitCommand("graph-query", "Tank", "--kind", "unit", "--limit", "1");
  assert.equal(scoped.result.length, 1);
  assert.equal(scoped.result[0].node.filePath, `${modName}/mod/tank.ini`);
  assert.equal(scoped.status.projectRoot, resolve(workspace));
  const result = {
    schemaVersion: "1.0.0",
    baseline: baseline.commit,
    codegraphVersion: status.capability.codegraphVersion,
    toolkitVersion: (await readJson(join(toolkit, "package.json"))).version,
    provenance: status.capability.provenance,
    legacyMigration: Boolean(legacy),
    checks: ["discovery", "status", "query", "read", "graph-bridge", "utf8-ranges", "sync-after-edit", "repeated-sync", "nested-root-before-limit"],
    bridges,
    passed: true,
  };
  const rendered = `${JSON.stringify(result, null, 2)}\n`;
  const output = option("--output", undefined);
  if (output) await writeFile(resolve(output), rendered, "utf8");
  process.stdout.write(rendered);
} finally {
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 3 });
}
