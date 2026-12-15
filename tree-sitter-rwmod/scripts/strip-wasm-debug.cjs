const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

function readUnsignedLeb(bytes, start) {
  let value = 0;
  let shift = 0;
  let offset = start;
  while (offset < bytes.length && shift <= 28) {
    const byte = bytes[offset];
    value |= (byte & 0x7f) << shift;
    offset += 1;
    if ((byte & 0x80) === 0) return { value: value >>> 0, offset };
    shift += 7;
  }
  throw new Error(`无效的 WASM LEB128，偏移 ${start}`);
}

const inputPath = resolve(process.argv[2] ?? "tree-sitter-rwmod.wasm");
const outputPath = resolve(process.argv[3] ?? inputPath);
const bytes = readFileSync(inputPath);
if (bytes.length < 8 || bytes.subarray(0, 8).toString("hex") !== "0061736d01000000") {
  throw new Error(`不是有效的 WASM 模块：${inputPath}`);
}

const parts = [bytes.subarray(0, 8)];
const removed = [];
let offset = 8;
while (offset < bytes.length) {
  const sectionStart = offset;
  const sectionId = bytes[offset];
  offset += 1;
  const size = readUnsignedLeb(bytes, offset);
  const payloadStart = size.offset;
  const sectionEnd = payloadStart + size.value;
  if (sectionEnd > bytes.length) throw new Error(`WASM section 越界，偏移 ${sectionStart}`);

  let customName = "";
  if (sectionId === 0) {
    const nameSize = readUnsignedLeb(bytes, payloadStart);
    const nameEnd = nameSize.offset + nameSize.value;
    if (nameEnd > sectionEnd) throw new Error(`WASM custom section 名称越界，偏移 ${sectionStart}`);
    customName = bytes.subarray(nameSize.offset, nameEnd).toString("utf8");
  }

  if (sectionId === 0 && customName.startsWith(".debug_")) removed.push(customName);
  else parts.push(bytes.subarray(sectionStart, sectionEnd));
  offset = sectionEnd;
}

const stripped = Buffer.concat(parts);
writeFileSync(outputPath, stripped);
process.stdout.write(`${JSON.stringify({ inputPath, outputPath, before: bytes.length, after: stripped.length, removed })}\n`);
