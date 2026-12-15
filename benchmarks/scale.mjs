import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const codegraphDirectory = resolve(scriptDirectory, "..");

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

function integerOption(name, fallback) {
  const value = Number(option(name, String(fallback)));
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} 必须是正整数`);
  return value;
}

async function inBatches(count, size, operation) {
  for (let start = 0; start < count; start += size) {
    const end = Math.min(count, start + size);
    await Promise.all(Array.from({ length: end - start }, (_, offset) => operation(start + offset)));
  }
}

function percentile95(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
}

const codegraphRoot = resolve(option("--codegraph-root", join(codegraphDirectory, "upstream")));
const configCount = integerOption("--configs", 2_000);
const assetCount = integerOption("--assets", 20_000);
const queryCount = integerOption("--queries", 100);
const keep = process.argv.includes("--keep");
const temporaryRoot = await mkdtemp(join(tmpdir(), "rwmod-codegraph-scale-"));
const modRoot = join(temporaryRoot, "mod");
const unitsRoot = join(modRoot, "units");
const assetsRoot = join(modRoot, "assets");
let graph;

try {
  await mkdir(unitsRoot, { recursive: true });
  await mkdir(assetsRoot, { recursive: true });
  const config = {
    schemaVersion: "1.0.0",
    projectId: "codegraph-rwmod-scale",
    projectType: "mod",
    target: { primary: { version: "1.15", channel: "stable" }, compatibility: [] },
    modRoot: "mod",
    configExtensions: [".ini", ".template"],
    customExtensions: [],
    assetExtensions: [".png"],
    permissions: { write: false },
    packing: {
      include: ["**/*"],
      exclude: [".rwmod/**", ".git/**", "**/*.bak"],
      fixedTimestamp: "1980-01-01T00:00:00.000Z",
      outputName: "codegraph-rwmod-scale.zip",
    },
  };
  await writeFile(join(temporaryRoot, "rwmod.config.json"), `${JSON.stringify(config, null, 2)}\n`, "utf8");
  await writeFile(join(modRoot, "base.template"), "[core]\nname: BenchmarkBase\nmaxHp: 100\n", "utf8");

  await inBatches(assetCount, 256, async (index) => {
    const name = `asset-${String(index).padStart(5, "0")}.png`;
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, index & 0xff, (index >>> 8) & 0xff]);
    await writeFile(join(assetsRoot, name), bytes);
  });
  await inBatches(configCount, 128, async (index) => {
    const unit = String(index).padStart(4, "0");
    const asset = String(index % assetCount).padStart(5, "0");
    const source = `[core]\nname: Unit${unit}\ncopyFrom: ROOT:base.template\nimage: ROOT:assets/asset-${asset}.png\nmaxHp: ${100 + index}\n`;
    await writeFile(join(unitsRoot, `unit-${unit}.ini`), source, "utf8");
  });

  const modulePath = pathToFileURL(join(codegraphRoot, "dist", "index.js")).href;
  const { CodeGraph } = await import(modulePath);
  let peakRssBytes = process.memoryUsage.rss();
  const sampler = setInterval(() => {
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage.rss());
  }, 20);
  sampler.unref();

  const coldStart = performance.now();
  graph = await CodeGraph.init(temporaryRoot, { index: true });
  const coldIndexMs = performance.now() - coldStart;
  peakRssBytes = Math.max(peakRssBytes, process.memoryUsage.rss());

  const changedPath = join(unitsRoot, "unit-0000.ini");
  await writeFile(
    changedPath,
    "[core]\nname: Unit0000\ncopyFrom: ROOT:base.template\nimage: ROOT:assets/asset-00000.png\nmaxHp: 999\nbenchmarkMarker: true\n",
    "utf8",
  );
  const incrementalStart = performance.now();
  const syncResult = await graph.sync({ paths: ["mod/units/unit-0000.ini"] });
  const singleFileIncrementalMs = performance.now() - incrementalStart;

  graph.searchNodes("Unit0000", { limit: 10 });
  const queryDurations = [];
  for (let index = 0; index < queryCount; index += 1) {
    const queryStart = performance.now();
    graph.searchNodes(`Unit${String(index % configCount).padStart(4, "0")}`, { limit: 10 });
    queryDurations.push(performance.now() - queryStart);
  }
  clearInterval(sampler);
  peakRssBytes = Math.max(peakRssBytes, process.memoryUsage.rss());

  const stats = graph.getStats();
  const queryP95Ms = percentile95(queryDurations);
  const peakRssMiB = peakRssBytes / 1024 / 1024;
  const thresholds = {
    coldIndexMs: 45_000,
    singleFileIncrementalMs: 3_000,
    queryP95Ms: 500,
    peakRssMiB: 1.5 * 1024,
  };
  const checks = {
    fileCount: stats.fileCount === configCount + assetCount + 1,
    coldIndex: coldIndexMs <= thresholds.coldIndexMs,
    singleFileIncremental: singleFileIncrementalMs <= thresholds.singleFileIncrementalMs,
    queryP95: queryP95Ms <= thresholds.queryP95Ms,
    peakMemory: peakRssMiB <= thresholds.peakRssMiB,
    changedOneFile:
      syncResult.filesAdded === 0 && syncResult.filesModified === 1 && syncResult.filesRemoved === 0,
  };
  const result = {
    schemaVersion: "1.0.0",
    generated: { configFiles: configCount, assets: assetCount, totalFiles: configCount + assetCount + 1 },
    measurements: {
      coldIndexMs,
      singleFileIncrementalMs,
      queryP95Ms,
      peakRssMiB,
      indexedFiles: stats.fileCount,
      nodes: stats.nodeCount,
      edges: stats.edgeCount,
    },
    thresholds,
    checks,
    passed: Object.values(checks).every(Boolean),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
  };
  const rendered = `${JSON.stringify(result, null, 2)}\n`;
  const outputPath = option("--output", undefined);
  if (outputPath) await writeFile(resolve(outputPath), rendered, "utf8");
  process.stdout.write(rendered);
  if (!result.passed) process.exitCode = 1;
} finally {
  graph?.close();
  if (keep) {
    process.stderr.write(`保留基准目录：${temporaryRoot}\n`);
  } else {
    await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 3 });
  }
}
