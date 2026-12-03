'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const dependencyRequire = createRequire(path.resolve(process.argv[2] || path.join(__dirname, '..'), 'package.json'));
const spawn = dependencyRequire('cross-spawn');
const { Client } = dependencyRequire('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = dependencyRequire('@modelcontextprotocol/sdk/client/stdio.js');

async function main() {
  const args = ['space value', '%PATH%', '!PATH!', '" & echo INJECTION_PROBE & "', 'C:\\directory\\', ''];
  const echo = 'console.log(JSON.stringify(process.argv.slice(1)))';
  const result = spawn.sync(process.execPath, ['-e', echo, '--', ...args], { encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), args);

  if (process.platform === 'win32') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-spawn-'));
    const batch = path.join(root, 'forward.cmd');
    const script = path.join(root, 'arguments.cjs');
    try {
      fs.writeFileSync(script, 'console.log(JSON.stringify(process.argv.slice(2)))');
      fs.writeFileSync(batch, `@echo off\r\n"${process.execPath}" "%~dp0arguments.cjs" %*\r\n`);
      const forwarded = spawn.sync(batch, args, { encoding: 'utf8', timeout: 5000 });
      assert.ifError(forwarded.error);
      assert.equal(forwarded.status, 0, forwarded.stderr);
      assert.deepEqual(JSON.parse(forwarded.stdout), args);
      for (const lineBreak of ['\n', '\r']) {
        assert.throws(() => spawn.sync(batch, [`value${lineBreak}echo INJECTION_PROBE`]), TypeError);
        assert.throws(() => spawn(batch, [`value${lineBreak}echo INJECTION_PROBE`]), TypeError);
      }
    } finally {
      fs.unlinkSync(batch);
      fs.unlinkSync(script);
      fs.rmdirSync(root);
    }
    console.log('PASS Windows batch arguments remain literal; command-separator line breaks are rejected.');
  } else {
    console.log('SKIP Windows batch execution checks: Windows is required.');
  }

  const server = `
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const request = JSON.parse(line);
      if (request.id === undefined) return;
      const result = request.method === 'initialize'
        ? {protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'spawn-probe',version:'1.0.0'}}
        : {tools:[]};
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n');
    });
  `;
  const transport = new StdioClientTransport({ command: process.execPath, args: ['-e', server], stderr: 'pipe' });
  const client = new Client({ name: 'athena-spawn-test', version: '1.0.0' });
  try {
    await client.connect(transport, { timeout: 5000 });
    assert.equal(client.getServerVersion().name, 'spawn-probe');
    assert.deepEqual((await client.listTools(undefined, { timeout: 5000 })).tools, []);
  } finally {
    await client.close();
  }
  console.log('PASS CommonJS synchronous spawning and MCP SDK stdio initialization/tool discovery.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
