import {
  access,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codegraphRoot, option, parseJsonOutput, readJson, run, sha256 } from "./shared.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const root = codegraphRoot(scriptDirectory);
const upstream = join(root, "upstream");
const baseline = await readJson(join(root, "baseline.json"));
const manifest = await readJson(join(root, "patch-manifest.json"));
const patchPath = join(root, "patches", `0001-codegraph-${baseline.tag}-rwmod.patch`);
const temporaryRoot = await mkdtemp(join(tmpdir(), "rwmod-codegraph-check-"));

try {
  await access(patchPath);
  const head = String(run("git", ["rev-parse", "HEAD"], { cwd: upstream })).trim();
  if (head !== baseline.commit) throw new Error(`CodeGraph 基线不匹配：${head}`);
  const changed = String(run("git", ["diff", "HEAD", "--name-only", "-z"], { cwd: upstream }))
    + String(run("git", ["ls-files", "--others", "--exclude-standard", "-z"], { cwd: upstream }));
  const changedFiles = new Set(changed.split("\0").filter(Boolean));
  const unexpected = [...changedFiles].filter((file) => !manifest.files.includes(file));
  const missing = manifest.files.filter((file) => !changedFiles.has(file));
  if (unexpected.length || missing.length) throw new Error(`补丁清单不匹配：额外=${unexpected.join("、")}，缺失=${missing.join("、")}`);
  const verifyRoot = join(temporaryRoot, "verify");
  run("git", ["-c", "core.autocrlf=false", "clone", "--quiet", "--no-hardlinks", upstream, verifyRoot]);
  run("git", ["config", "core.autocrlf", "false"], { cwd: verifyRoot });
  run("git", ["checkout", "--quiet", "--detach", baseline.commit], { cwd: verifyRoot });
  run("git", ["apply", "--check", "--whitespace=error-all", patchPath], { cwd: verifyRoot });
  run("git", ["apply", "--binary", patchPath], { cwd: verifyRoot });
  run("git", ["diff", "--check"], { cwd: verifyRoot });
  for (const file of manifest.files) {
    if (!(await readFile(join(upstream, file))).equals(await readFile(join(verifyRoot, file)))) {
      throw new Error(`上游源码与交付补丁不一致，请先运行 pnpm run patch：${file}`);
    }
  }

  const grammarSource = await readFile(join(verifyRoot, "src", "extraction", "grammars.ts"), "utf8");
  const projectSource = await readFile(join(verifyRoot, "src", "rwmod-project.ts"), "utf8");
  const spreadsheetExcluded = !/['"]\.xls[xmb]?['"]\s*:\s*['"]rwmod['"]/u.test(grammarSource)
    && projectSource.includes("'.xls'")
    && projectSource.includes("'.xlsx'")
    && projectSource.includes("'.xlsm'")
    && projectSource.includes("'.xlsb'");
  if (!spreadsheetExcluded) throw new Error("电子表格扩展隔离检查失败");

  run("npm", ["run", "build"], { cwd: upstream, shell: process.platform === "win32" });
  run(
    process.execPath,
    [join(upstream, "node_modules", "vitest", "vitest.mjs"), "run",
      "__tests__/foundation.test.ts", "__tests__/kernel-scaffold.test.ts",
      "__tests__/search-query-parser.test.ts", "__tests__/cli-query-command.test.ts",
      "--maxWorkers=2"],
    { cwd: upstream },
  );
  const quality = parseJsonOutput(
    run(process.execPath, [join(root, "benchmarks", "quality.mjs"), "--codegraph-root", upstream]),
    "质量基准",
  );
  const patchBytes = await readFile(patchPath);
  const result = {
    schemaVersion: "1.0.0",
    baseline: baseline.commit,
    patchPath: relative(root, patchPath).replaceAll("\\", "/"),
    patchSha256: sha256(patchBytes),
    applyCheck: true,
    diffCheck: true,
    sourceMatchesPatch: true,
    spreadsheetExcluded,
    build: true,
    upstreamTests: true,
    quality,
    passed: quality.passed === true,
  };
  const rendered = `${JSON.stringify(result, null, 2)}\n`;
  const outputPath = option("--output", undefined);
  if (outputPath) await writeFile(resolve(outputPath), rendered, "utf8");
  process.stdout.write(rendered);
  if (!result.passed) process.exitCode = 1;
} finally {
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 3 });
}
