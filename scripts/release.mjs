import { access, cp, mkdir, mkdtemp, opendir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { codegraphRoot, readJson, run, sha256 } from "./shared.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const root = codegraphRoot(scriptDirectory);
const upstream = join(root, "upstream");
const output = join(root, "dist");
const packageMetadata = await readJson(join(root, "package.json"));
const baseline = await readJson(join(root, "baseline.json"));
const upstreamMetadata = await readJson(join(upstream, "package.json"));
const artifactName = `codegraph-rwmod-${packageMetadata.version}-codegraph-${upstreamMetadata.version}.tgz`;
const artifactPath = join(output, artifactName);
const extensionArtifactName = `codegraph-rwmod-${packageMetadata.version}-install-ready.zip`;
const extensionArtifactPath = join(output, extensionArtifactName);
const temporaryRoot = await mkdtemp(join(tmpdir(), "codegraph-rwmod-release-"));

function createZip(artifact, parent, entry) {
  if (process.platform === "win32") run("tar", ["-a", "-cf", artifact, "-C", parent, entry]);
  else run("zip", ["-q", "-r", artifact, entry], { cwd: parent });
}

function extractZip(artifact, destination) {
  if (process.platform === "win32") run("tar", ["-xf", artifact, "-C", destination]);
  else run("unzip", ["-q", artifact, "-d", destination]);
}

async function filesUnder(directory) {
  const files = [];
  const handle = await opendir(directory);
  for await (const entry of handle) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await filesUnder(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

async function rejectMachinePaths(directory) {
  const candidates = new Set([
    root,
    dirname(root),
    homedir(),
    process.env.USERPROFILE,
  ].filter((value) => typeof value === "string" && value.length > 3));
  const needles = [...candidates].flatMap((value) => [
    value,
    value.replaceAll("\\", "/"),
    value.replaceAll("\\", "\\\\"),
  ]);
  for (const path of await filesUnder(directory)) {
    const bytes = await readFile(path);
    for (const needle of needles) {
      const lower = needle.toLocaleLowerCase("en");
      if (bytes.toString("latin1").toLocaleLowerCase("en").includes(lower)
          || bytes.includes(Buffer.from(needle, "utf16le"))) {
        throw new Error(`发布包包含本机路径：${path}`);
      }
    }
  }
}

async function smokeTest(entry, label) {
  const projectRoot = join(temporaryRoot, `fixture-${label}`);
  await access(entry);
  const runtimeRoot = dirname(dirname(dirname(entry)));
  const nativePrebuild = join(runtimeRoot, "codegraph-kernel", "prebuilds", `${process.platform}-${process.arch}`, "codegraph-kernel.node");
  if (label === "install-ready") {
    try {
      await access(nativePrebuild);
      run(process.execPath, ["-e", `const m = require(${JSON.stringify(join(runtimeRoot, "dist", "extraction", "kernel", "loader.js"))}); const k = m.getKernel(); if (!k || !k.contractInfo().languages.includes("rwmod")) process.exit(2);`]);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  await cp(join(root, "fixtures", "golden", "project"), projectRoot, { recursive: true });
  await writeFile(join(projectRoot, "generic.ts"), "export function genericStep() { return 1; }\n", "utf8");
  await writeFile(join(projectRoot, "record.c"), "union GenericRecord { int value; float ratio; };\n", "utf8");
  run(process.execPath, [entry, "version"]);
  run(process.execPath, [entry, "init", projectRoot]);
  const status = JSON.parse(String(run(process.execPath, [entry, "status", "--json", projectRoot])));
  if (status.initialized !== true || status.index?.state !== "complete") {
    throw new Error("发布包安装后未完成 RWMod 索引");
  }
  const query = JSON.parse(String(run(process.execPath, [entry, "query", "Tank", "--path", projectRoot, "--json"])));
  if (!JSON.stringify(query).includes('"language":"rwmod"')) {
    throw new Error("发布包安装后的查询缺少 rwmod 节点");
  }
  for (const [name, kind, language] of [["genericStep", "function", "typescript"], ["GenericRecord", "union", "c"]]) {
    const results = JSON.parse(String(run(process.execPath, [entry, "query", name, "--kind", kind, "--path", projectRoot, "--json"])));
    if (!results.some(({ node }) => node.name === name && node.language === language && node.kind === kind)) {
      throw new Error(`发布包缺少上游通用语言能力：${language}/${kind}/${name}`);
    }
  }
}

async function smokeTestNpmPackage() {
  const installRoot = join(temporaryRoot, "install");
  await mkdir(installRoot, { recursive: true });
  run("npm", ["install", "--no-audit", "--no-fund", "--prefix", installRoot, artifactPath], {
    shell: process.platform === "win32",
  });
  await smokeTest(join(
    installRoot,
    "node_modules",
    "@colbymchenry",
    "codegraph",
    "dist",
    "bin",
    "codegraph.js",
  ), "npm");
}

async function stageInstallReady(commit, artifactHash) {
  const stageParent = join(temporaryRoot, "extension-stage");
  const stage = join(stageParent, "codegraph-rwmod");
  const runtime = join(stage, "runtime");
  const provenance = join(stage, "provenance");
  await mkdir(runtime, { recursive: true });
  await mkdir(provenance, { recursive: true });
  for (const name of ["package.json", "package-lock.json", "LICENSE", "README.md"]) {
    await cp(join(upstream, name), join(runtime, name));
  }
  await cp(join(upstream, "dist"), join(runtime, "dist"), { recursive: true });
  const bundledNativePlatforms = [];
  const prebuildsRoot = join(upstream, "codegraph-kernel", "prebuilds");
  try {
    const entries = await opendir(prebuildsRoot);
    for await (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const binary = join(prebuildsRoot, entry.name, "codegraph-kernel.node");
      try {
        await access(binary);
        await mkdir(join(runtime, "codegraph-kernel", "prebuilds", entry.name), { recursive: true });
        await cp(binary, join(runtime, "codegraph-kernel", "prebuilds", entry.name, "codegraph-kernel.node"));
        bundledNativePlatforms.push(entry.name);
      } catch {
        // 该平台无预构建原生核时跳过
      }
    }
  } catch {
    // 无 prebuilds 目录时保持纯 WASM 回退
  }
  bundledNativePlatforms.sort((a, b) => a.localeCompare(b, "en"));
  run("npm", ["ci", "--workspaces=false", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: runtime,
    shell: process.platform === "win32",
  });
  await rm(join(runtime, "package-lock.json"), { force: true });
  await rm(join(runtime, "node_modules", ".package-lock.json"), { force: true });
  await cp(artifactPath, join(stage, basename(artifactPath)));
  for (const name of ["baseline.json", "patch-manifest.json"]) await cp(join(root, name), join(provenance, name));
  await cp(join(root, "patches"), join(provenance, "patches"), { recursive: true });
  await cp(join(upstream, "package-lock.json"), join(provenance, "upstream-package-lock.json"));
  const upstreamLock = await readFile(join(upstream, "package-lock.json"));
  const runtimeEntry = await readFile(join(runtime, "dist", "bin", "codegraph.js"));
  await writeFile(join(provenance, "source.json"), `${JSON.stringify({
    schemaVersion: "1.0.0",
    repository: packageMetadata.name,
    commit,
    artifact: basename(artifactPath),
    sha256: artifactHash,
    upstreamLockSha256: sha256(upstreamLock),
    runtimeEntrySha256: sha256(runtimeEntry),
  }, null, 2)}\n`, "utf8");
  const nativeNote = bundledNativePlatforms.length > 0
    ? `已内置原生 Rust codegraph-kernel（${bundledNativePlatforms.join("、")}），其余平台自动回退 WASM。`
    : "未内置原生内核，运行时使用 WASM 解析器。";
  await writeFile(join(stage, "PACKAGE-README.md"), `# codegraph-rwmod ${packageMetadata.version}\n\n无需 npm install：使用 Node.js 直接运行 runtime/dist/bin/codegraph.js。${nativeNote}provenance 保存补丁来源，npm 包保留用于单独安装。\n`, "utf8");
  await rejectMachinePaths(stage);
  await rm(extensionArtifactPath, { force: true });
  createZip(extensionArtifactPath, stageParent, "codegraph-rwmod");
  const checkRoot = join(temporaryRoot, "extension-check");
  await mkdir(checkRoot, { recursive: true });
  extractZip(extensionArtifactPath, checkRoot);
  await smokeTest(join(checkRoot, "codegraph-rwmod", "runtime", "dist", "bin", "codegraph.js"), "install-ready");
  return { path: extensionArtifactPath, bundledNativePlatforms };
}

try {
  await access(join(upstream, "dist", "bin", "codegraph.js"));
  await mkdir(output, { recursive: true });
  await rm(artifactPath, { force: true });

  // 两种发行包都从 dist 取文法，随 WASM 附上该模块声明的许可。
  const grammarLicense = "dist/extraction/wasm/tree-sitter-rwmod.LICENSE";
  await cp(join(root, "tree-sitter-rwmod", "LICENSE"), join(upstream, grammarLicense));
  const packed = JSON.parse(String(run("npm", ["pack", "--json", "--pack-destination", output], {
    cwd: upstream,
    shell: process.platform === "win32",
  })));
  if (!Array.isArray(packed) || packed.length !== 1) throw new Error("npm pack 未返回唯一产物");
  const packageResult = packed[0];
  const included = new Set(packageResult.files.map((file) => file.path));
  for (const required of [
    "README.md",
    "package.json",
    "dist/bin/codegraph.js",
    "dist/db/schema.sql",
    "dist/extraction/wasm/tree-sitter-rwmod.wasm",
    grammarLicense,
    "dist/viewer/index.html",
  ]) {
    if (!included.has(required)) throw new Error(`发布包缺少 ${required}`);
  }
  const forbidden = [...included].filter((path) => /^(?:src|scripts|__tests__|codegraph-kernel|node_modules|\.git)(?:\/|$)/u.test(path));
  if (forbidden.length > 0) throw new Error(`发布包包含开发文件：${forbidden.join("、")}`);

  const generatedPath = join(output, packageResult.filename);
  if (generatedPath !== artifactPath) {
    await rm(artifactPath, { force: true });
    await rename(generatedPath, artifactPath);
  }
  run("tar", ["-xzf", artifactPath, "-C", temporaryRoot]);
  await rejectMachinePaths(join(temporaryRoot, "package"));
  await smokeTestNpmPackage();

  const artifactHash = sha256(await readFile(artifactPath));
  const commit = String(run("git", ["rev-parse", "HEAD"], { cwd: root })).trim();
  const dirty = String(run("git", ["status", "--porcelain=v1"], { cwd: root })).trim().length > 0;
  const installReady = await stageInstallReady(commit, artifactHash);
  const installReadyBytes = await readFile(installReady.path);
  const manifest = {
    schemaVersion: "1.0.0",
    name: packageMetadata.name,
    version: packageMetadata.version,
    archiveRoot: "codegraph-rwmod",
    entrypoints: { cli: "runtime/dist/bin/codegraph.js" },
    codegraphVersion: upstreamMetadata.version,
    baseline: baseline.commit,
    commit,
    dirty,
    capabilities: [
      "rwmod-language",
      "offline-runtime",
      "provenance",
      "npm-install",
      ...(installReady.bundledNativePlatforms.length > 0 ? ["rust-native-kernel"] : []),
    ],
    ...(installReady.bundledNativePlatforms.length > 0
      ? { nativeKernel: { platforms: installReady.bundledNativePlatforms, verifiedInArtifact: true } }
      : {}),
    artifacts: [
      {
        role: "npm-package",
        artifact: artifactName,
        mediaType: "application/gzip",
        files: packageResult.entryCount,
        bytes: packageResult.size,
        sha256: artifactHash,
      },
      {
        role: "install-ready",
        artifact: extensionArtifactName,
        mediaType: "application/zip",
        bytes: installReadyBytes.length,
        sha256: sha256(installReadyBytes),
      },
    ],
  };
  await writeFile(join(output, "release.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await writeFile(join(output, "SHA256SUMS.txt"), `${manifest.artifacts.map((item) => `${item.sha256}  ${item.artifact}`).join("\n")}\n`, "ascii");
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
} finally {
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 3 });
}
