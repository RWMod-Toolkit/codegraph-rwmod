import assert from "node:assert/strict";
import { cp, mkdir, rename, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const codegraphDirectory = resolve(scriptDirectory, "..");

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

function edgeKey(edge) {
  return [
    edge.sourcePath,
    edge.sourceKind,
    edge.sourceName,
    edge.kind,
    edge.targetPath,
    edge.targetKind,
    edge.targetName,
    edge.originalKey,
  ].join("\0");
}

function sortEdges(edges) {
  return [...edges].sort((left, right) => edgeKey(left).localeCompare(edgeKey(right), "en"));
}

const codegraphRoot = resolve(option("--codegraph-root", join(codegraphDirectory, "upstream")));
const fixtureRoot = resolve(option("--fixture", resolve(codegraphDirectory, "fixtures", "golden")));
const expected = JSON.parse(await readFile(join(fixtureRoot, "expected.json"), "utf8"));
const temporaryRoot = await mkdtemp(join(tmpdir(), "rwmod-codegraph-quality-"));
let graph;

try {
  await cp(join(fixtureRoot, "project"), temporaryRoot, { recursive: true });
  if (expected.inheritance) {
    for (const name of [".rwmod", ".release"]) {
      await mkdir(join(temporaryRoot, "mod", name), { recursive: true });
      await writeFile(join(temporaryRoot, "mod", name, "copy.ini"), "[core]\nname: ignored\n");
    }
    for (const file of ["old.ini.bak","table.xlsx","table.xls"]) {
      await writeFile(join(temporaryRoot,"mod",file), "[core]\nname: ignored\n");
    }
    await writeFile(join(temporaryRoot,"outside.ini"), "[core]\nname: outsideRoot\n");
  }
  const modulePath = pathToFileURL(join(codegraphRoot, "dist", "index.js")).href;
  const { CodeGraph } = await import(modulePath);
  graph = await CodeGraph.init(temporaryRoot, { index: true });

  const nodeKinds = [
    "file",
    "section",
    "unit",
    "turret",
    "projectile",
    "action",
    "effect",
    "leg",
    "arm",
    "animation",
    "memory",
    "tag",
    "asset",
    "decal",
    "resource",
    "attachment",
  ];
  const semanticKinds = new Set(["inherits", "references", "reads", "writes", "uses_tag", "uses_asset"]);
  const nodes = nodeKinds.flatMap((kind) => graph.getNodesByKind(kind));
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const predictedByKey = new Map();

  for (const source of nodes) {
    if (source.language !== "rwmod") continue;
    for (const edge of graph.getOutgoingEdges(source.id)) {
      if (!semanticKinds.has(edge.kind)) continue;
      const target = nodeById.get(edge.target);
      if (!target || target.language !== "rwmod") continue;
      const descriptor = {
        sourcePath: source.filePath.replaceAll("\\", "/"),
        sourceKind: source.kind,
        sourceName: source.name,
        kind: edge.kind,
        targetPath: target.filePath.replaceAll("\\", "/"),
        targetKind: target.kind,
        targetName: target.name,
        originalKey: typeof edge.metadata?.originalKey === "string" ? edge.metadata.originalKey : "",
      };
      predictedByKey.set(edgeKey(descriptor), descriptor);
    }
  }

  const expectedByKey = new Map(expected.edges.map((edge) => [edgeKey(edge), edge]));
  const matched = [...predictedByKey.keys()].filter((key) => expectedByKey.has(key));
  const unexpected = [...predictedByKey.entries()].filter(([key]) => !expectedByKey.has(key)).map(([, edge]) => edge);
  const missing = [...expectedByKey.entries()].filter(([key]) => !predictedByKey.has(key)).map(([, edge]) => edge);
  const precision = predictedByKey.size === 0 ? 0 : matched.length / predictedByKey.size;
  const recall = expectedByKey.size === 0 ? 1 : matched.length / expectedByKey.size;
  const passed = precision >= expected.thresholds.precision && recall >= expected.thresholds.recall;
  if (expected.inheritance) await checkInheritance(graph, temporaryRoot, CodeGraph);
  const result = {
    schemaVersion: "1.0.0",
    fixture: "fixtures/golden/project",
    counts: {
      expected: expectedByKey.size,
      predicted: predictedByKey.size,
      matched: matched.length,
    },
    precision,
    recall,
    thresholds: expected.thresholds,
    passed,
    missing: sortEdges(missing),
    unexpected: sortEdges(unexpected),
  };
  const rendered = `${JSON.stringify(result, null, 2)}\n`;
  const outputPath = option("--output", undefined);
  if (outputPath) await writeFile(resolve(outputPath), rendered, "utf8");
  process.stdout.write(rendered);
  if (!passed) process.exitCode = 1;
} finally {
  graph?.close();
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 3 });
}

async function checkInheritance(graph, root, CodeGraph) {
  const a = "mod/nested/a.ini";
  const b = "mod/nested/b.ini";
  const directory = "mod/nested/all-units.template";
  const parent = "mod/公共.template";
  const field = (view, path, section, key) =>
    view.inspect(path, section).properties.find((p) => p.key === key);
  const edges = (g, file) => {
    const unit = g.getNodesInFile(file).find((n) => n.kind === "unit");
    return g.getOutgoingEdges(unit.id).filter(e => e.metadata?.rwmodInheritance).map(e => e.metadata);
  };
  const view = graph.rwmodInheritance();
  const original = await readFile(join(root, a));
  const range = field(view, a, "hiddenAction_start", "autoTriggerOnEvent").range;
  assert.equal(range.startByte, original.indexOf("autoTriggerOnEvent"));
  assert.equal(original.subarray(range.startByte, range.endByte).toString().trim(), "autoTriggerOnEvent: transportingNewUnit");
  const unexpected = graph.getFiles().filter(f => /(?:^|\/)(?:\.rwmod|\.release|skip)\//.test(f.path) || /\.(?:bak|xlsx?)$/i.test(f.path));
  assert.deepEqual(unexpected, []);
  assert.ok(graph.getFiles().every(f=>f.path.startsWith("mod/")));
  const targetNames = (file) => graph.getNodesInFile(file).flatMap(n =>
    graph.getOutgoingEdges(n.id).filter(e => e.metadata?.rwmodInheritance).map(e => e.metadata.targetSection));
  assert.deepEqual(targetNames(parent).sort(), ["hiddenAction_start","leg_1"]);
  assert.equal(view.inspect("mod/unit.ini", "core").properties.find(p => p.key === "maxHp").value, "180");
  assert.deepEqual(view.inspect(directory).consumers, [a, b]);
  assert.equal(view.inspect("mod/nested/silent.ini").loadable, false);
  assert.equal(view.inspect("mod/nested/invalid.ini").issues.length, 3);
  await graph.indexFiles(["mod/skip/maintenance.ini","outside.ini"]);
  assert.equal(graph.getNodesInFile("mod/skip/maintenance.ini").length, 0);
  assert.equal(graph.getNodesInFile("outside.ini").length, 0);
  assert.equal(view.inspect(a).links.find(e => e.kind === "directory").targetPath, directory);
  assert.equal(field(view, a, "core", "image_turret"), undefined);
  assert.equal(field(view, a, "core", "color").value, "#AABBCC");
  assert.equal(field(view, a, "core", "description").value, "甲;乙 https://example.com");
  assert.equal(field(view, a, "core", "mass").value, "7");
  assert.equal(field(view, a, "core", "maxHp").value, "100");
  assert.equal(field(view, a, "core", "maxHp").overridden[0].sourcePath, parent);
  assert.equal(field(view, a, "hiddenAction_child", "autoTriggerOnEvent").sourcePath, a);
  assert.equal(field(view, a, "hiddenAction_child", "text").value, "child");
  assert.equal(field(view, b, "hiddenAction_child", "autoTriggerOnEvent"), undefined);
  assert.equal(view.inspect(b).skipped[0].blockedBy, b);
  const direct = edges(graph, a).filter(e => e.kind === "file");
  assert.deepEqual(direct.map(e => e.targetPath), [parent, "mod/base.template"]);
  const bytes = Buffer.from("ROOT:/公共.template, ../base.template");
  for (const [index, e] of direct.entries()) {
    assert.equal(e.ordinal, index);
    assert.equal(bytes.subarray(e.start, e.end).toString(), e.name);
  }
  const path = join(root, a);
  const text = await readFile(path, "utf8");
  await writeFile(path, text.replace(bytes.toString(), "../base.template, ROOT:/公共.template"));
  await graph.sync();
  assert.equal(field(graph.rwmodInheritance(), a, "core", "maxHp").value, "70");
  assert.deepEqual(edges(graph, a).filter(e => e.kind === "file").map(e => e.targetPath), ["mod/base.template", parent]);

  const moved = "mod/nested/old.template";
  const outside = edges(graph, "mod/tank.ini");
  await rename(join(root, directory), join(root, moved));
  await graph.sync();
  assert.equal(field(graph.rwmodInheritance(), b, "core", "mass").value, "42");
  assert.equal(edges(graph, a).find(e => e.kind === "directory").targetPath, "mod/all-units.template");
  await rename(join(root, moved), join(root, directory));
  await graph.sync();
  assert.equal(edges(graph, a).find(e => e.kind === "directory").targetPath, directory);
  assert.deepEqual(edges(graph, "mod/tank.ini"), outside);

  await writeFile(join(root, "mod/nested/multi.ini"), "[core]\nname: multi\ncopyFrom: ../base.template\ncopyFrom: ROOT:公共.template, ROOT:公共.template\n[hiddenAction_test]\n@copyFromSection: action_start,hiddenAction_start\n");
  await graph.sync();
  const multi = graph.rwmodInheritance().inspect("mod/nested/multi.ini");
  assert.equal(multi.properties.find(p => p.key === "maxHp").value, "70");
  assert.equal(multi.properties.find(p => p.section === "hiddenAction_test" && p.key === "text").value, "default");
  assert.deepEqual(edges(graph,"mod/nested/multi.ini").filter(e=>e.kind==="file").map(e=>e.ordinal), [0,0,1]);
  assert.deepEqual(targetNames("mod/nested/multi.ini").filter(s=>s!=="core"), ["action_start","hiddenAction_start"]);
  // 两个同级模板定义相同节。消费者各自解析，声明图不能任选其中一个。
  for (const id of ["x","y"]) {
    await writeFile(join(root,"mod",id+".template"), "[core]\nname: "+id+"\n[action_target]\ntext: "+id+"\n");
    await writeFile(join(root,"mod",id+".ini"), "[core]\nname: use"+id+"\ncopyFrom: bridge.template,"+id+".template\n");
  }
  await writeFile(join(root,"mod/bridge.template"), "[core]\nname: bridge\n[action_link]\n@copyFromSection: action_target\n");
  await graph.sync();
  assert.deepEqual(targetNames("mod/bridge.template"), []);
  const split = graph.rwmodInheritance();
  for (const id of ["x","y"]) {
    assert.equal(field(split,"mod/"+id+".ini","action_link","text").value, id);
  }
  await writeFile(join(root, "mod/cycle.ini"), "[core]\nname: loop\ncopyFrom: cycle.ini\n[action_a]\n@copyFromSection: action_b\n[action_b]\n@copyFromSection: action_a\n");
  await graph.sync();
  assert.ok(graph.rwmodInheritance().inspect("mod/cycle.ini").issues.length >= 2);
  await rm(join(root, "mod/all-units.template"));
  await graph.sync();
  assert.equal(edges(graph, "mod/tank.ini").length, 0);
  assert.equal(edges(graph, b).find(e => e.kind === "directory").targetPath, directory);
  assert.throws(() => graph.rwmodInheritance().inspect("../outside.ini"));
  const mirror = await mkdtemp(join(tmpdir(), "rwmod-rebuild-"));
  let rebuilt;
  try {
    await cp(join(root, "mod"), join(mirror, "mod"), { recursive: true });
    await cp(join(root, "rwmod.config.json"), join(mirror, "rwmod.config.json"));
    rebuilt = await CodeGraph.init(mirror, { index: true });
    const snapshot = g => g.getFiles().flatMap(f => g.getNodesInFile(f.path).flatMap(n =>
      g.getOutgoingEdges(n.id).filter(e => e.metadata?.rwmodInheritance).map(e => JSON.stringify(e.metadata)))).sort();
    assert.deepEqual(snapshot(graph), snapshot(rebuilt));
    assert.deepEqual(graph.rwmodInheritance().inspect(a), rebuilt.rwmodInheritance().inspect(a));
  } finally {
    rebuilt?.close();
    await rm(mirror, { recursive: true, force: true, maxRetries: 3 });
  }
}
