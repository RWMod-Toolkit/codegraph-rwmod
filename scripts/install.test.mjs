import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { clean, install, INSTALL_CACHE } from "./install.mjs";
import { readJson, run, sha256 } from "./shared.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function git(root, args) {
  return String(run("git", args, { cwd: root }));
}

async function json(path, value) {
  await writeFile(path, `${JSON.stringify(value)}\n`, "utf8");
}

async function patch(fixture, tag, commit) {
  git(fixture.origin, ["add", "-A"]);
  const bytes = run("git", ["diff", "--cached", "--binary", "--full-index", commit], {
    cwd: fixture.origin,
    encoding: "buffer",
  });
  const files = git(fixture.origin, ["diff", "--cached", "--name-only", "-z", commit]).split("\0").filter(Boolean);
  await writeFile(join(fixture.root, "patches", `0001-codegraph-${tag}-rwmod.patch`), bytes);
  await json(join(fixture.root, "baseline.json"), { repository: fixture.origin, tag, commit });
  await json(join(fixture.root, "patch-manifest.json"), { files });
  return join(fixture.root, "patches", `0001-codegraph-${tag}-rwmod.patch`);
}

async function fixture(t) {
  const parent = join(repository, INSTALL_CACHE);
  await mkdir(parent, { recursive: true });
  const temporary = await mkdtemp(join(parent, "test-"));
  t.after(() => rm(temporary, { recursive: true, force: true, maxRetries: 3 }));
  const origin = join(temporary, "origin");
  const root = join(temporary, "extension");
  await mkdir(join(origin, "src"), { recursive: true });
  await mkdir(join(root, "patches"), { recursive: true });
  git(origin, ["init", "--quiet", "--initial-branch=main"]);
  git(origin, ["config", "core.autocrlf", "false"]);
  git(origin, ["config", "user.name", "安装测试"]);
  git(origin, ["config", "user.email", "install-test@localhost"]);
  await writeFile(join(origin, ".gitignore"), "node_modules/\ndist/\ncache.bin\n", "utf8");
  await writeFile(join(origin, "src", "main.txt"), "baseline\n", "utf8");
  await writeFile(join(origin, "src", "remove.txt"), "remove me\n", "utf8");
  await writeFile(join(origin, "README.md"), "upstream\n", "utf8");
  git(origin, ["add", "-A"]);
  git(origin, ["commit", "--quiet", "-m", "建立测试基线"]);
  const commit = git(origin, ["rev-parse", "HEAD"]).trim();
  await writeFile(join(origin, "src", "main.txt"), "patched\n", "utf8");
  await writeFile(join(origin, "src", "rwmod.bin"), Buffer.from([0, 1, 2, 255]));
  await rm(join(origin, "src", "remove.txt"));
  const result = { origin, root, commit, upstream: join(root, "upstream") };
  result.patchPath = await patch(result, "v1.0.0", commit);
  return result;
}

async function clone(fixture, destination) {
  git(fixture.root, ["clone", "--quiet", "--no-hardlinks", "--config", "core.autocrlf=false", fixture.origin, destination]);
  git(destination, ["checkout", "--quiet", "--detach", fixture.commit]);
}

async function managed(root, prefix) {
  const path = await mkdtemp(join(root, INSTALL_CACHE, prefix));
  await writeFile(join(path, ".owner"), "codegraph-rwmod-install", "utf8");
  return path;
}

test("空缓存安装、二进制补丁和重复执行不改变源码或用户 index", async (t) => {
  const f = await fixture(t);
  const first = await install(f.root);
  assert.equal(first.action, "installed");
  assert.equal(first.baseline, f.commit);
  assert.equal(git(f.upstream, ["config", "--local", "core.autocrlf"]).trim(), "false");
  assert.equal(await readFile(join(f.upstream, "src", "main.txt"), "utf8"), "patched\n");
  assert.deepEqual(await readFile(join(f.upstream, "src", "rwmod.bin")), Buffer.from([0, 1, 2, 255]));
  await assert.rejects(stat(join(f.upstream, "src", "remove.txt")), { code: "ENOENT" });
  const compiler = join(f.upstream, "node_modules", "typescript", "bin");
  await mkdir(compiler, { recursive: true });
  await writeFile(join(compiler, "tsc"), "cached dependency\n", "utf8");
  const beforeIndex = sha256(await readFile(join(f.upstream, ".git", "index")));
  const beforeMtime = (await stat(join(f.upstream, "src", "main.txt"))).mtimeMs;
  const second = await install(f.root);
  assert.equal(second.action, "unchanged");
  assert.equal(second.dependenciesInstalled, true);
  assert.deepEqual(second.preserved, []);
  assert.equal(sha256(await readFile(join(f.upstream, ".git", "index"))), beforeIndex);
  assert.equal((await stat(join(f.upstream, "src", "main.txt"))).mtimeMs, beforeMtime);
});

test("接管手工应用的完整补丁时验证内容且不改变原暂存区", async (t) => {
  const f = await fixture(t);
  await clone(f, f.upstream);
  git(f.upstream, ["apply", "--binary", f.patchPath]);
  const beforeIndex = sha256(await readFile(join(f.upstream, ".git", "index")));
  assert.equal((await install(f.root)).action, "unchanged");
  assert.equal(sha256(await readFile(join(f.upstream, ".git", "index"))), beforeIndex);
});

test("同名文件内容漂移、暂存修改和额外文件完整保留到恢复目录", async (t) => {
  const f = await fixture(t);
  await install(f.root);
  await writeFile(join(f.upstream, "src", "main.txt"), "user modification\n", "utf8");
  await writeFile(join(f.upstream, "README.md"), "user documentation\n", "utf8");
  await writeFile(join(f.upstream, "notes.txt"), "untracked work\n", "utf8");
  await writeFile(join(f.upstream, "cache.bin"), "ignored user data\n", "utf8");
  git(f.upstream, ["add", "README.md"]);
  const beforeIndex = sha256(await readFile(join(f.upstream, ".git", "index")));
  const result = await install(f.root);
  assert.equal(result.action, "installed");
  assert.equal(result.preserved.length, 1);
  const retained = result.preserved[0];
  assert.equal(await readFile(join(retained, "src", "main.txt"), "utf8"), "user modification\n");
  assert.equal(await readFile(join(retained, "README.md"), "utf8"), "user documentation\n");
  assert.equal(await readFile(join(retained, "notes.txt"), "utf8"), "untracked work\n");
  assert.equal(await readFile(join(retained, "cache.bin"), "utf8"), "ignored user data\n");
  assert.equal(sha256(await readFile(join(retained, ".git", "index"))), beforeIndex);
  assert.equal(await readFile(join(f.upstream, "src", "main.txt"), "utf8"), "patched\n");
  assert.equal(git(f.upstream, ["remote", "get-url", "origin"]).trim(), f.origin);
  assert.equal((await install(f.root)).action, "unchanged");
});

test("补丁外的单独源码修改和单独新增文件不会被清单验证漏过", async (t) => {
  const f = await fixture(t);
  await install(f.root);
  await writeFile(join(f.upstream, "README.md"), "outside patch\n", "utf8");
  assert.equal((await install(f.root)).preserved.length, 1);
  await writeFile(join(f.upstream, "user.txt"), "new file\n", "utf8");
  const result = await install(f.root);
  assert.equal(result.preserved.length, 2);
  assert.ok((await Promise.all(result.preserved.map(async (path) => {
    try { return await readFile(join(path, "user.txt"), "utf8"); } catch { return ""; }
  }))).includes("new file\n"));
});

test("部分应用的旧源码和中断的 clone 可以重试", async (t) => {
  const f = await fixture(t);
  await clone(f, f.upstream);
  await writeFile(join(f.upstream, "src", "main.txt"), "patched\n", "utf8");
  await mkdir(join(f.root, INSTALL_CACHE), { recursive: true });
  const incomplete = await managed(f.root, "stage-");
  await mkdir(join(incomplete, "source"));
  await writeFile(join(incomplete, "source", "partial"), "partial clone", "utf8");
  const result = await install(f.root);
  assert.equal(result.action, "installed");
  assert.equal(await readFile(join(result.preserved[0], "src", "remove.txt"), "utf8"), "remove me\n");
  await assert.rejects(stat(incomplete), { code: "ENOENT" });
  assert.equal((await install(f.root)).action, "unchanged");
});

test("切换前已保存旧源码但进程中断时复用经过验证的 stage", async (t) => {
  const f = await fixture(t);
  await install(f.root);
  const state = await readJson(join(f.root, INSTALL_CACHE, "state.json"));
  const stage = await managed(f.root, "stage-");
  await clone(f, join(stage, "source"));
  git(join(stage, "source"), ["apply", "--index", "--binary", f.patchPath]);
  assert.equal(git(join(stage, "source"), ["write-tree"]).trim(), state.sourceTree);
  await json(join(stage, "ready.json"), state);
  const retained = await managed(f.root, "retained-");
  await rename(f.upstream, join(retained, "upstream"));
  const result = await install(f.root);
  assert.equal(result.action, "recovered");
  assert.ok(result.preserved.includes(join(retained, "upstream")));
  assert.equal(await readFile(join(f.upstream, "src", "main.txt"), "utf8"), "patched\n");
  assert.equal((await install(f.root)).action, "unchanged");
});

test("同基线的新补丁和新基线升级均保存旧源码并支持重复执行", async (t) => {
  const f = await fixture(t);
  await install(f.root);
  await writeFile(join(f.origin, "src", "main.txt"), "patch revision\n", "utf8");
  await patch(f, "v1.0.0", f.commit);
  let result = await install(f.root);
  assert.equal(result.preserved.length, 1);
  assert.equal(await readFile(join(f.upstream, "src", "main.txt"), "utf8"), "patch revision\n");
  git(f.origin, ["commit", "--quiet", "-m", "推进测试基线"]);
  const nextCommit = git(f.origin, ["rev-parse", "HEAD"]).trim();
  await writeFile(join(f.origin, "src", "main.txt"), "new baseline patch\n", "utf8");
  await patch(f, "v2.0.0", nextCommit);
  result = await install(f.root);
  assert.equal(result.baseline, nextCommit);
  assert.equal(result.preserved.length, 2);
  assert.equal(await readFile(join(f.upstream, "src", "main.txt"), "utf8"), "new baseline patch\n");
  assert.equal((await install(f.root)).action, "unchanged");
});

test("无效补丁和错误清单在切换前报错并保留活动源码", async (t) => {
  const f = await fixture(t);
  await install(f.root);
  const originalPatch = await readFile(f.patchPath);
  await writeFile(f.patchPath, "invalid patch\n", "utf8");
  await assert.rejects(install(f.root));
  assert.equal(await readFile(join(f.upstream, "src", "main.txt"), "utf8"), "patched\n");
  await writeFile(f.patchPath, originalPatch);
  await json(join(f.root, "patch-manifest.json"), { files: ["src/main.txt"] });
  await assert.rejects(install(f.root), /清单与实际改动不一致/u);
  assert.equal(await readFile(join(f.upstream, "src", "main.txt"), "utf8"), "patched\n");
});

test("clean 只删除受管缓存及构建产物，保留源码、依赖与恢复数据", async (t) => {
  const f = await fixture(t);
  await install(f.root);
  await writeFile(join(f.upstream, "notes.txt"), "keep this\n", "utf8");
  const installed = await install(f.root);
  const disposable = await managed(f.root, "stage-");
  await managed(f.root, "retained-");
  const foreign = join(f.root, INSTALL_CACHE, "stage-user");
  await mkdir(foreign);
  await writeFile(join(foreign, "notes.txt"), "not managed\n", "utf8");
  const outputs = ["dist", "build", "coverage", "tree-sitter-rwmod/build", "upstream/dist", "upstream/coverage", "upstream/node_modules/.vite"];
  for (const path of outputs) {
    await mkdir(join(f.root, path), { recursive: true });
    await writeFile(join(f.root, path, "generated.txt"), "generated\n", "utf8");
  }
  const keep = ["tree-sitter-rwmod/tree-sitter-rwmod.wasm", "upstream/node_modules/dependency/package.json", "node_modules/dependency/package.json", "benchmarks/cache/keep.txt"];
  for (const path of keep) {
    await mkdir(dirname(join(f.root, path)), { recursive: true });
    await writeFile(join(f.root, path), "preserved\n", "utf8");
  }
  const result = await clean(f.root);
  assert.ok(result.removed.includes(disposable));
  for (const path of outputs) {
    assert.ok(result.removed.includes(join(f.root, path)));
    await assert.rejects(stat(join(f.root, path)), { code: "ENOENT" });
  }
  for (const path of keep) assert.equal(await readFile(join(f.root, path), "utf8"), "preserved\n");
  assert.equal(await readFile(join(f.upstream, "src", "main.txt"), "utf8"), "patched\n");
  assert.deepEqual(result.preserved, installed.preserved);
  assert.equal(await readFile(join(result.preserved[0], "notes.txt"), "utf8"), "keep this\n");
  assert.equal(await readFile(join(foreign, "notes.txt"), "utf8"), "not managed\n");
  assert.deepEqual((await clean(f.root)).removed, []);
  assert.equal((await install(f.root)).action, "unchanged");
});
