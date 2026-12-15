import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

export function codegraphRoot(scriptDirectory) {
  return resolve(option("--root", resolve(scriptDirectory, "..")));
}

export function run(command, arguments_, options = {}) {
  const result = spawnSync(command, arguments_, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    encoding: options.encoding ?? "utf8",
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    shell: options.shell ?? false,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const stderr = Buffer.isBuffer(result.stderr) ? result.stderr.toString("utf8") : result.stderr;
    const stdout = Buffer.isBuffer(result.stdout) ? result.stdout.toString("utf8") : result.stdout;
    throw new Error(`${command} ${arguments_.join(" ")} 失败（退出码 ${result.status}）：${stderr || stdout}`);
  }
  return result.stdout;
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function parseJsonOutput(output, label) {
  const text = Buffer.isBuffer(output) ? output.toString("utf8") : output;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} 未返回有效 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
}
