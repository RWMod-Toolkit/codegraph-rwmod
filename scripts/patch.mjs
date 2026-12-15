import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codegraphRoot, option, readJson, run, sha256 } from "./shared.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const root = codegraphRoot(scriptDirectory);
const upstream = resolve(option("--upstream", join(root, "upstream")));
const baseline = await readJson(join(root, "baseline.json"));
const manifest = await readJson(join(root, "patch-manifest.json"));
const requestedOutput = resolve(option("--output", join(root, "patches")));
const outputPath = extname(requestedOutput).toLowerCase() === ".patch"
  ? requestedOutput
  : join(requestedOutput, `0001-codegraph-${baseline.tag}-rwmod.patch`);
const temporaryRoot = await mkdtemp(join(tmpdir(), "rwmod-codegraph-patch-"));

try {
  const head = String(run("git", ["rev-parse", "HEAD"], { cwd: upstream })).trim();
  if (head !== baseline.commit) {
    throw new Error(`CodeGraph 基线不匹配：期望 ${baseline.commit}，实际 ${head}`);
  }

  for (const relativePath of manifest.files) {
    const path = join(upstream, relativePath);
    const bytes = await readFile(path);
    if (bytes.includes(0)) continue;
    const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    const source = new TextDecoder("utf-8", { fatal: true }).decode(hasBom ? bytes.subarray(3) : bytes);
    const normalized = source.replace(/\r\n?/gu, "\n");
    if (normalized !== source) {
      const normalizedBytes = Buffer.from(normalized, "utf8");
      await writeFile(path, hasBom ? Buffer.concat([bytes.subarray(0, 3), normalizedBytes]) : normalizedBytes);
    }
  }

  const status = String(run(
    "git",
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    { cwd: upstream },
  ));
  const changedFiles = status
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3).replaceAll("\\", "/"))
    .sort((left, right) => left.localeCompare(right, "en"));
  const allowed = new Set(manifest.files);
  const unexpected = changedFiles.filter((path) => !allowed.has(path));
  const missing = manifest.files.filter((path) => !changedFiles.includes(path));
  if (unexpected.length > 0 || missing.length > 0) {
    throw new Error(`补丁清单不匹配：额外=${JSON.stringify(unexpected)}，缺失=${JSON.stringify(missing)}`);
  }

  const indexPath = join(temporaryRoot, "index");
  const indexEnvironment = { GIT_INDEX_FILE: indexPath };
  run("git", ["read-tree", "HEAD"], { cwd: upstream, env: indexEnvironment });
  run("git", ["add", "-A", "--", ...manifest.files], { cwd: upstream, env: indexEnvironment });
  const rawPatch = run(
    "git",
    ["diff", "--cached", "--binary", "--full-index", "--no-ext-diff"],
    { cwd: upstream, env: indexEnvironment, encoding: "buffer" },
  );
  const rawPatchPath = join(temporaryRoot, "working.patch");
  await writeFile(rawPatchPath, rawPatch);

  const cloneRoot = join(temporaryRoot, "clone");
  run("git", ["-c", "core.autocrlf=false", "clone", "--quiet", "--no-hardlinks", upstream, cloneRoot]);
  run("git", ["config", "core.autocrlf", "false"], { cwd: cloneRoot });
  run("git", ["checkout", "--quiet", "--detach", baseline.commit], { cwd: cloneRoot });
  run("git", ["apply", "--binary", rawPatchPath], { cwd: cloneRoot });
  run("git", ["add", "-A"], { cwd: cloneRoot });
  run("git", ["config", "user.name", "CodeGraph RWMod"], { cwd: cloneRoot });
  run("git", ["config", "user.email", "codegraph-rwmod@localhost"], { cwd: cloneRoot });
  const fixedDate = "2026-07-28T00:00:00+08:00";
  run("git", ["commit", "--quiet", "-m", "新增 RWMod 原生语言支持"], {
    cwd: cloneRoot,
    env: { GIT_AUTHOR_DATE: fixedDate, GIT_COMMITTER_DATE: fixedDate },
  });
  const formatted = run(
    "git",
    ["format-patch", "-1", "--stdout", "--binary", "--full-index", "--zero-commit", "--signature=codegraph-rwmod"],
    { cwd: cloneRoot, encoding: "buffer" },
  );
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, formatted);

  const verifyRoot = join(temporaryRoot, "verify");
  run("git", ["-c", "core.autocrlf=false", "clone", "--quiet", "--no-hardlinks", upstream, verifyRoot]);
  run("git", ["config", "core.autocrlf", "false"], { cwd: verifyRoot });
  run("git", ["checkout", "--quiet", "--detach", baseline.commit], { cwd: verifyRoot });
  run("git", ["apply", "--check", "--whitespace=error-all", outputPath], { cwd: verifyRoot });

  const bytes = await readFile(outputPath);
  const result = {
    schemaVersion: "1.0.0",
    baseline: baseline.commit,
    outputPath,
    files: manifest.files.length,
    bytes: (await stat(outputPath)).size,
    sha256: sha256(bytes),
    applyCheck: true,
    upstreamCommitted: false,
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} finally {
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 3 });
}
