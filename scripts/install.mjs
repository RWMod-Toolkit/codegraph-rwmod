import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codegraphRoot, readJson, run, sha256 } from "./shared.mjs";

export const INSTALL_CACHE = ".cache/codegraph-rwmod-install";
const owner = "codegraph-rwmod-install";
const cacheFiles = ["state.json", "state.json.partial", "expected.index", "expected.index.lock"];

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function optionalJson(path) {
  try {
    return await readJson(path);
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

async function writeJson(path, value) {
  await writeFile(`${path}.partial`, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(`${path}.partial`, path);
}

function git(repository, args, index) {
  return String(run("git", ["-c", "core.autocrlf=false", ...args], {
    cwd: repository,
    ...(index === undefined ? {} : { env: { GIT_INDEX_FILE: index } }),
  }));
}

function gitSucceeds(repository, args, index) {
  try {
    git(repository, args, index);
    return true;
  } catch {
    return false;
  }
}

async function managedDirectories(cache, prefix) {
  if (!await exists(cache)) return [];
  const result = [];
  for (const entry of await readdir(cache, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const path = join(cache, entry.name);
    try {
      if (await readFile(join(path, ".owner"), "utf8") === owner) result.push(path);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return result.sort();
}

async function removeStages(cache, keep) {
  for (const path of await managedDirectories(cache, "stage-")) {
    if (path !== keep) await rm(path, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function preservedUpstreams(cache) {
  const result = [];
  for (const path of await managedDirectories(cache, "retained-")) {
    const source = join(path, "upstream");
    if (await exists(source)) result.push(source);
  }
  return result;
}

export async function clean(root) {
  const projectRoot = resolve(root);
  const cache = join(projectRoot, INSTALL_CACHE);
  const removed = await managedDirectories(cache, "stage-");
  await removeStages(cache);
  for (const name of cacheFiles) {
    const path = join(cache, name);
    if (await exists(path)) {
      await rm(path, { force: true });
      removed.push(path);
    }
  }
  for (const relativePath of ["dist", "build", "coverage", "tree-sitter-rwmod/build", "upstream/dist", "upstream/coverage", "upstream/node_modules/.vite"]) {
    const path = join(projectRoot, relativePath);
    if (await exists(path)) {
      await rm(path, { recursive: true, force: true, maxRetries: 3 });
      removed.push(path);
    }
  }
  return {
    schemaVersion: "1.0.0",
    removed,
    preserved: await preservedUpstreams(cache),
  };
}

function sameInput(state, input) {
  return state?.baseline === input.baseline && state.patchSha256 === input.patchSha256
    && JSON.stringify(state.files) === JSON.stringify(input.files)
    && typeof state.sourceTree === "string" && /^[a-f0-9]{40,64}$/u.test(state.sourceTree);
}

function stateFromIndex(repository, input, index) {
  const files = git(repository, ["diff", "--cached", "--name-only", "--no-renames", "-z", input.baseline], index)
    .split("\0").filter(Boolean).sort();
  if (JSON.stringify(files) !== JSON.stringify(input.files)) {
    throw new Error(`补丁清单与实际改动不一致：实际=${JSON.stringify(files)}，清单=${JSON.stringify(input.files)}`);
  }
  return { ...input, sourceTree: git(repository, ["write-tree"], index).trim() };
}

async function matches(repository, state, index) {
  if (!await exists(join(repository, ".git"))) return false;
  try {
    if (git(repository, ["rev-parse", "HEAD"]).trim() !== state.baseline) return false;
    if (!await exists(index) || !gitSucceeds(repository, ["diff", "--cached", "--quiet", state.sourceTree, "--"], index)) {
      git(repository, ["read-tree", state.sourceTree], index);
    }
    // 独立 index 只刷新内容比较缓存，不改变用户的暂存区或工作文件。
    gitSucceeds(repository, ["update-index", "--refresh"], index);
    if (!gitSucceeds(repository, ["diff", "--quiet", "--no-ext-diff", "--no-textconv", state.sourceTree, "--"], index)) return false;
    if (git(repository, ["ls-files", "--others", "--exclude-standard", "-z"], index).length > 0) return false;
    const deleted = git(repository, ["diff", "--name-only", "--diff-filter=D", "-z", state.baseline, state.sourceTree])
      .split("\0").filter(Boolean);
    for (const path of deleted) if (await exists(join(repository, path))) return false;
    return true;
  } catch {
    return false;
  }
}

async function report(root, action, state) {
  const upstream = join(root, "upstream");
  const dependenciesInstalled = await exists(join(upstream, "node_modules", "typescript", "bin", "tsc"));
  return {
    schemaVersion: "1.0.0",
    action,
    baseline: state.baseline,
    patchSha256: state.patchSha256,
    sourceTree: state.sourceTree,
    patchedFiles: state.files.length,
    dependenciesInstalled,
    nextStep: dependenciesInstalled ? "pnpm check" : "npm ci --prefix upstream",
    preserved: await preservedUpstreams(join(root, INSTALL_CACHE)),
  };
}

export async function install(directory) {
  const root = resolve(directory);
  const upstream = join(root, "upstream");
  const cache = join(root, INSTALL_CACHE);
  const index = join(cache, "expected.index");
  const statePath = join(cache, "state.json");
  const baseline = await readJson(join(root, "baseline.json"));
  const manifest = await readJson(join(root, "patch-manifest.json"));
  if (!/^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(baseline.tag ?? "")
      || !/^[a-f0-9]{40}$/u.test(baseline.commit ?? "")
      || typeof baseline.repository !== "string" || baseline.repository.length === 0
      || !Array.isArray(manifest.files) || manifest.files.some((path) => typeof path !== "string")
      || new Set(manifest.files).size !== manifest.files.length) {
    throw new Error("CodeGraph 基线或补丁清单格式无效");
  }
  const patchPath = join(root, "patches", `0001-codegraph-${baseline.tag}-rwmod.patch`);
  const input = { baseline: baseline.commit, patchSha256: sha256(await readFile(patchPath)), files: [...manifest.files].sort() };
  await mkdir(cache, { recursive: true });
  await rm(`${index}.lock`, { force: true });
  let state = await optionalJson(statePath);
  if (sameInput(state, input) && await matches(upstream, state, index)) {
    await removeStages(cache);
    return report(root, "unchanged", state);
  }

  // 已有源码可直接核验；补丁只应用到受管 index，不重置用户修改。
  if (await exists(join(upstream, ".git")) && gitSucceeds(upstream, ["cat-file", "-e", `${input.baseline}^{commit}`])) {
    git(upstream, ["read-tree", input.baseline], index);
    git(upstream, ["apply", "--cached", "--binary", "--whitespace=error-all", patchPath], index);
    state = stateFromIndex(upstream, input, index);
    if (await matches(upstream, state, index)) {
      await writeJson(statePath, state);
      await removeStages(cache);
      return report(root, "unchanged", state);
    }
  }

  let stage;
  let recovered = false;
  for (const path of await managedDirectories(cache, "stage-")) {
    const prepared = await optionalJson(join(path, "ready.json"));
    if (sameInput(prepared, input) && await matches(join(path, "source"), prepared, index)) {
      stage = path;
      state = prepared;
      recovered = true;
      break;
    }
  }
  await removeStages(cache, stage);
  if (stage === undefined) {
    stage = await mkdtemp(join(cache, "stage-"));
    await writeFile(join(stage, ".owner"), owner, "utf8");
    const source = join(stage, "source");
    const candidates = [upstream, ...await preservedUpstreams(cache)];
    const cloneSource = candidates.find((path) => gitSucceeds(path, ["cat-file", "-e", `${input.baseline}^{commit}`])) ?? baseline.repository;
    run("git", ["clone", "--quiet", "--no-hardlinks", "--no-checkout", "--config", "core.autocrlf=false", cloneSource, source]);
    git(source, ["remote", "set-url", "origin", baseline.repository]);
    git(source, ["checkout", "--quiet", "--detach", input.baseline]);
    git(source, ["apply", "--index", "--binary", "--whitespace=error-all", patchPath]);
    state = stateFromIndex(source, input);
    if (!await matches(source, state, index)) throw new Error("新源码缓存未通过补丁内容校验");
    await writeJson(join(stage, "ready.json"), state);
  }

  let retained;
  if (await exists(upstream)) {
    retained = await mkdtemp(join(cache, "retained-"));
    await writeFile(join(retained, ".owner"), owner, "utf8");
    await rename(upstream, join(retained, "upstream"));
  }
  try {
    await rename(join(stage, "source"), upstream);
  } catch (error) {
    if (retained !== undefined && !await exists(upstream)) await rename(join(retained, "upstream"), upstream);
    throw new Error(`源码切换未完成，可重新运行 install；恢复目录：${retained ?? stage}`, { cause: error });
  }
  await writeJson(statePath, state);
  await removeStages(cache);
  return report(root, recovered ? "recovered" : "installed", state);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = codegraphRoot(dirname(fileURLToPath(import.meta.url)));
  const result = process.argv.includes("--clean") ? await clean(root) : await install(root);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
