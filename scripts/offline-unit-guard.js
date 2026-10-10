'use strict';

let attempted = false;
function deny() {
  attempted = true;
  throw new Error('Fast unit tests must not use network, servers, or child processes');
}
process.on('exit', () => {
  if (attempted) process.exitCode = 1;
});

const net = require('node:net');
net.Socket.prototype.connect = deny;
net.Server.prototype.listen = deny;
for (const name of ['node:http', 'node:https']) {
  const transport = require(name);
  transport.request = deny;
  transport.get = deny;
}
globalThis.fetch = deny;
const dgram = require('node:dgram');
dgram.createSocket = deny;
const dns = require('node:dns');
for (const name of Object.keys(dns)) {
  if (/^(?:lookup|resolve|reverse)/.test(name)) dns[name] = deny;
}
for (const name of Object.keys(dns.promises)) {
  if (/^(?:lookup|resolve|reverse)/.test(name)) dns.promises[name] = deny;
}
const childProcess = require('node:child_process');
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  childProcess[name] = deny;
}
