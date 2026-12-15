import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codegraphRoot, option, parseJsonOutput, run } from "./shared.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const root = codegraphRoot(scriptDirectory);
const upstream = join(root, "upstream");
const qualityArguments = [join(root, "benchmarks", "quality.mjs"), "--codegraph-root", upstream];
const fixture = option("--fixture", undefined);
if (fixture) qualityArguments.push("--fixture", resolve(fixture));
const scaleArguments = [
  join(root, "benchmarks", "scale.mjs"),
  "--codegraph-root",
  upstream,
  "--configs",
  process.env.RWMOD_BENCH_CONFIGS ?? "2000",
  "--assets",
  process.env.RWMOD_BENCH_ASSETS ?? "20000",
  "--queries",
  process.env.RWMOD_BENCH_QUERIES ?? "100",
];

const quality = parseJsonOutput(run(process.execPath, qualityArguments), "质量基准");
const scale = parseJsonOutput(run(process.execPath, scaleArguments), "规模基准");
const result = {
  schemaVersion: "1.0.0",
  quality,
  scale,
  passed: quality.passed === true && scale.passed === true,
};
const rendered = `${JSON.stringify(result, null, 2)}\n`;
const outputPath = option("--output", undefined);
if (outputPath) await writeFile(resolve(outputPath), rendered, "utf8");
process.stdout.write(rendered);
if (!result.passed) process.exitCode = 1;
