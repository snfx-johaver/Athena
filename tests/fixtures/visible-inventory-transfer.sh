#!/bin/sh
exec node -e '
"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const BOOT = "798a246416600ac35119fdf4d2835338a1d12e1cb3f9108a6ea3adc0e76534d3";
const RUNNER = "522b9142d8b178672702691d54f094f63bcaa9e9058df7c947de2f2305748e23";
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
function decode(value, expected) {
  if (typeof value !== "string") throw new Error("input");
  const data = Buffer.from(value, "base64");
  if (data.toString("base64") !== value || digest(data) !== expected) throw new Error("source");
  return data;
}
function run(file, request) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file], {
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      env: { ...process.env, INVENTORY_PARENT_FD: "3" },
    });
    const chunks = [];
    let size = 0, settled = false;
    const finish = (error, output) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        child.kill("SIGKILL");
        child.stdout.destroy();
        child.stderr.destroy();
        child.stdin.destroy();
        child.stdio[3].destroy();
        reject(error);
      } else resolve(output);
    };
    const timer = setTimeout(() => finish(new Error("timeout")), 50000);
    child.on("error", () => finish(new Error("spawn")));
    child.stdio[3].on("error", () => finish(new Error("parent channel")));
    child.stdin.on("error", () => finish(new Error("stdin")));
    child.stdout.on("data", chunk => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) finish(new Error("output limit"));
      else chunks.push(chunk);
    });
    child.stderr.on("data", chunk => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) finish(new Error("output limit"));
    });
    child.on("close", code => code === 0
      ? finish(null, Buffer.concat(chunks).toString("utf8"))
      : finish(new Error("child failure")));
    child.stdin.end(JSON.stringify(request));
  });
}
async function main() {
  if (process.platform !== "linux") throw new Error("Linux required");
  let input = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    input = Buffer.concat([input, chunk]);
    if (input.length > 131072) throw new Error("input limit");
  }
  const request = JSON.parse(input.toString("utf8"));
  if (!request || typeof request.tempParent !== "string" || typeof request.root !== "string"
      || typeof request.docker !== "string" || !path.isAbsolute(request.tempParent)
      || path.resolve(request.tempParent) !== request.tempParent
      || fs.realpathSync(request.tempParent) !== request.tempParent
      || !path.isAbsolute(request.root) || !path.isAbsolute(request.docker))
    throw new Error("input");
  const payloads = {
    "bootstrap.js": decode(request.bootstrapBase64, BOOT),
    "runner.js": decode(request.runnerBase64, RUNNER),
  };
  const uid = BigInt(process.geteuid()), parent = fs.lstatSync(request.tempParent, { bigint: true });
  if (!parent.isDirectory() || (parent.uid !== 0n && parent.uid !== uid)
      || (parent.mode & 0o7777n) !== 0o1777n) throw new Error("temporary parent");
  process.umask(0o077);
  const dir = fs.mkdtempSync(path.join(request.tempParent, "inventory-"));
  const flags = fs.constants;
  const dirFd = fs.openSync(dir, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW);
  const files = new Map();
  let output;
  try {
    const dirStat = fs.fstatSync(dirFd, { bigint: true });
    const anchored = `/proc/self/fd/${dirFd}`;
    const checkDir = () => {
      const current = fs.lstatSync(dir, { bigint: true }), held = fs.fstatSync(dirFd, { bigint: true });
      const currentParent = fs.lstatSync(request.tempParent, { bigint: true });
      if (!current.isDirectory() || !same(current, dirStat) || !same(held, dirStat)
          || !same(currentParent, parent) || currentParent.uid !== parent.uid
          || (currentParent.mode & 0o7777n) !== 0o1777n
          || held.uid !== uid || (held.mode & 0o7777n) !== 0o700n)
        throw new Error("directory custody");
    };
    const checkFile = name => {
      const { fd, stat } = files.get(name), held = fs.fstatSync(fd, { bigint: true });
      const current = fs.lstatSync(path.join(anchored, name), { bigint: true });
      const data = payloads[name], bytes = Buffer.alloc(data.length);
      if (!current.isFile() || !same(current, stat) || !same(held, stat)
          || held.uid !== uid || (held.mode & 0o7777n) !== 0o600n
          || held.nlink !== 1n || held.size !== BigInt(data.length)
          || fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length || !bytes.equals(data))
        throw new Error("file custody");
    };
    checkDir();
    for (const [name, data] of Object.entries(payloads)) {
      const file = path.join(anchored, name);
      const fd = fs.openSync(file, flags.O_CREAT | flags.O_EXCL | flags.O_RDWR | flags.O_NOFOLLOW, 0o600);
      files.set(name, { fd, stat: fs.fstatSync(fd, { bigint: true }) });
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
      checkDir();
      checkFile(name);
    }
    checkDir();
    for (const name of Object.keys(payloads)) checkFile(name);
    output = await run(path.join(dir, "bootstrap.js"), {
      root: request.root, docker: request.docker, runner: path.join(dir, "runner.js"),
    });
    JSON.parse(output);
    checkDir();
    for (const name of Object.keys(payloads)) checkFile(name);
    for (const name of Object.keys(payloads)) {
      checkDir();
      checkFile(name);
      fs.unlinkSync(path.join(anchored, name));
    }
    checkDir();
    if (fs.readdirSync(anchored).length !== 0) throw new Error("directory contents");
    checkDir();
    fs.rmdirSync(dir);
  } finally {
    for (const { fd } of files.values()) fs.closeSync(fd);
    fs.closeSync(dirFd);
  }
  process.stdout.write(output);
}
main().catch(() => { console.error("transfer refused; inspect temporary and custody state"); process.exitCode = 1; });
'
