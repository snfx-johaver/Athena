'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const SUBPROCESS_TIMEOUT_MS = 30_000;
const compose = fs.readFileSync(path.join(root, 'docker-compose.legacy.yml'), 'utf8');
const dockerfile = fs.readFileSync(path.join(root, 'browser-worker', 'Dockerfile'), 'utf8');
const entrypoint = fs.readFileSync(path.join(root, 'browser-worker', 'entrypoint.sh'), 'utf8');
const start = compose.indexOf('\n  browser-worker:');
const end = compose.indexOf('\n  redis:', start);
assert.ok(start >= 0 && end > start, 'browser-worker service must exist before redis');
const worker = compose.slice(start, end);

console.log('\nbrowser worker compose isolation');
assert.doesNotMatch(worker, /^\s+ports:/m, 'browser-worker must not publish a host port');
assert.doesNotMatch(worker, /^\s+volumes:/m, 'browser-worker must not mount host files or Docker socket');
assert.doesNotMatch(worker, /^\s+env_file:/m, 'browser-worker must not inherit the application environment');
assert.doesNotMatch(worker, /docker\.sock|MCP_|HOME_ASSISTANT|HA_TOKEN/i, 'browser-worker must not receive privileged integrations');
assert.match(worker, /read_only:\s*true/);
assert.match(worker, /no-new-privileges:true/);
assert.match(worker, /pids_limit:/);
assert.match(worker, /BROWSER_MAX_STEPS=/);
assert.match(worker, /BROWSER_TASK_DEADLINE_MS=/);
assert.ok(worker.includes('BROWSER_LLM_BASE_URL=${BROWSER_LLM_BASE_URL:-${LLAMA_BASE_URL:?'),
  'the browser planner endpoint must be independently overridable');
assert.ok(worker.includes('BROWSER_LLM_API_KEY=${BROWSER_LLM_API_KEY:-}'),
  'the browser planner key must never inherit a different service key');
assert.match(worker, /BROWSER_LLM_MODEL=\$\{BROWSER_LLM_MODEL:\?/,
  'the planner model must be supplied by private deployment configuration');
assert.match(worker, /BROWSER_WORKER_TOKEN=\$\{BROWSER_WORKER_TOKEN:\?/);
assert.match(worker, /cap_drop:\s*\n\s+- ALL/);
assert.match(worker, /cap_add:\s*\n\s+- NET_ADMIN[\s\S]*?\n\s+- SETPCAP\s*\n\s+- SETGID\s*\n\s+- SETUID/);
assert.match(worker, /build:\s*\n\s+context:\s*\.\s*\n\s+dockerfile:\s*browser-worker\/Dockerfile/);
assert.match(compose, /BROWSER_WORKER_URL=http:\/\/browser-worker:3210/);
assert.match(dockerfile, /apt-get install -y --no-install-recommends iptables/);
assert.match(dockerfile, /COPY browser-worker\/entrypoint\.sh browser-worker\/policy\.js browser-worker\/taskFlow\.js browser-worker\/worker\.js \.\//);
assert.match(dockerfile, /COPY lib\/browserTaskUrl\.js \/app\/lib\/browserTaskUrl\.js/);
assert.match(dockerfile, /COPY lib\/aiChatOptions\.js \/app\/lib\/aiChatOptions\.js/);
assert.match(dockerfile, /COPY lib\/llamaConnection\.js \/app\/lib\/llamaConnection\.js/);
assert.match(dockerfile, /ENTRYPOINT \["\/app\/browser-worker\/entrypoint\.sh"\]/);
assert.match(entrypoint, /ESTABLISHED,RELATED/);
assert.match(entrypoint, /BROWSER_LLM_BASE_URL did not resolve/);
assert.match(entrypoint, /192\.168\.0\.0\/16/);
assert.match(entrypoint, /fc00::\/7/);
assert.match(entrypoint, /fec0::\/10/);
assert.match(entrypoint, /-o lo -m owner --uid-owner 0 -j ACCEPT/);
assert.doesNotMatch(entrypoint, /-o lo -j ACCEPT/);
assert.match(entrypoint, /--ctorigdst "\$address" --ctorigdstport 53 --ctdir ORIGINAL -j ACCEPT/);
assert.match(entrypoint, /--bounding-set=-all/);
assert.ok(
  entrypoint.indexOf('--ctorigdstport 53') < entrypoint.indexOf('fec0::/10'),
  'specific DNS egress must be allowed before the private IPv6 rejection'
);
assert.ok(
  entrypoint.indexOf('getent ahosts "$llm_host"') < entrypoint.indexOf('fec0::/10'),
  'the runtime firewall must reject fec0::/10 after destination resolution'
);

const firewall = childProcess.spawnSync(
  process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash',
  ['-s'],
  {
    input: `
node() { printf '192.168.1.5\\n10000\\n'; }
getent() { printf '192.168.1.5 STREAM test\\n'; }
awk() {
  if [[ "$*" == *nameserver* ]]; then
    printf '127.0.0.11\\n2001:4860:4860::8888\\n';
  else
    command awk "$@";
  fi
}
iptables() { printf 'iptables %s\\n' "$*"; }
ip6tables() { printf 'ip6tables %s\\n' "$*"; }
setpriv() { printf 'setpriv %s\\n' "$*"; }
exec() { "$@"; }
${entrypoint}
`,
    encoding: 'utf8',
timeout: SUBPROCESS_TIMEOUT_MS,
  }
);
assert.strictEqual(firewall.status, 0, firewall.error || firewall.stderr);
const rules = firewall.stdout.split('\n').filter((line) => /^(?:ip6?tables) -A OUTPUT /.test(line));
for (const [binary, address] of [
  ['iptables', '127.0.0.11'],
  ['ip6tables', '2001:4860:4860::8888'],
]) {
  for (const protocol of ['udp', 'tcp']) {
    const expected = `${binary} -A OUTPUT -p ${protocol} -d ${address} -m conntrack --ctorigdst ${address} --ctorigdstport 53 --ctdir ORIGINAL -j ACCEPT`;
    assert.ok(rules.includes(expected), `Missing exact DNS rule: ${expected}`);
  }
}
assert.match(firewall.stdout, /setpriv --reuid=1000 --regid=1000 --init-groups --bounding-set=-all/);

function allowsResolverPacket(rule, packet) {
  const args = rule.split(' ');
  const option = (name) => args[args.indexOf(name) + 1];
  if (!args.includes('--ctorigdstport') || option('-j') !== 'ACCEPT') return false;
  return option('-p') === packet.protocol
    && option('-d') === packet.destination
    && option('--ctorigdst') === packet.originalDestination
    && Number(option('--ctorigdstport')) === packet.originalPort
    && option('--ctdir') === packet.direction;
}
const dnsRules = rules.filter((rule) => rule.includes('--ctorigdstport'));
const dnsPacket = {
  protocol: 'udp',
  destination: '127.0.0.11',
  destinationPort: 49633,
  originalDestination: '127.0.0.11',
  originalPort: 53,
  direction: 'ORIGINAL',
};
assert.ok(dnsRules.some((rule) => allowsResolverPacket(rule, dnsPacket)), 'Docker DNAT DNS must remain allowed for the unprivileged worker');
for (const changed of [
  { originalPort: 3210 },
  { originalDestination: '127.0.0.1' },
  { destination: '127.0.0.1' },
  { destination: '192.168.1.5' },
  { protocol: 'icmp' },
  { direction: 'REPLY' },
]) {
  assert.ok(!dnsRules.some((rule) => allowsResolverPacket(rule, { ...dnsPacket, ...changed })), JSON.stringify(changed));
}
const legacyRules = dnsRules.map((rule) => rule.replace(/-m conntrack .*? -j ACCEPT/, '--dport 53 -j ACCEPT'));
assert.ok(!legacyRules.some((rule) => allowsResolverPacket(rule, dnsPacket)), 'must-fail control: port-53-only rules cannot admit Docker-remapped DNS');

const imageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-browser-worker-image-'));
try {
  const workerRoot = path.join(imageRoot, 'app', 'browser-worker');
  const libRoot = path.join(imageRoot, 'app', 'lib');
  const playwrightRoot = path.join(workerRoot, 'node_modules', 'playwright');
  fs.mkdirSync(playwrightRoot, { recursive: true });
  fs.mkdirSync(libRoot, { recursive: true });
  for (const file of ['policy.js', 'taskFlow.js', 'worker.js']) {
    fs.copyFileSync(path.join(root, 'browser-worker', file), path.join(workerRoot, file));
  }
  fs.copyFileSync(path.join(root, 'lib', 'browserTaskUrl.js'), path.join(libRoot, 'browserTaskUrl.js'));
  fs.copyFileSync(path.join(root, 'lib', 'aiChatOptions.js'), path.join(libRoot, 'aiChatOptions.js'));
  fs.copyFileSync(path.join(root, 'lib', 'llamaConnection.js'), path.join(libRoot, 'llamaConnection.js'));
  fs.writeFileSync(
    path.join(playwrightRoot, 'index.js'),
    "'use strict'; module.exports = { chromium: { launch: async () => { throw new Error('not used at startup'); } } };\n"
  );
  const startup = childProcess.spawnSync(process.execPath, [
    '-e',
    "require('./worker'); setTimeout(() => process.exit(0), 25);",
  ], {
    cwd: workerRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      PORT: '0',
      BROWSER_WORKER_TOKEN: 'test-token',
      BROWSER_LLM_BASE_URL: 'http://127.0.0.1:9',
    },
    timeout: SUBPROCESS_TIMEOUT_MS,
  });
  assert.strictEqual(startup.status, 0, startup.stderr || startup.stdout);
  assert.match(startup.stdout, /\[browser-worker\] listening on 0/);

  fs.renameSync(path.join(workerRoot, 'taskFlow.js'), path.join(workerRoot, 'taskFlow.js.missing'));
  const missingModule = childProcess.spawnSync(process.execPath, ['-e', "require('./worker')"], {
    cwd: workerRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      PORT: '0',
      BROWSER_WORKER_TOKEN: 'test-token',
      BROWSER_LLM_BASE_URL: 'http://127.0.0.1:9',
    },
    timeout: SUBPROCESS_TIMEOUT_MS,
  });
  assert.notStrictEqual(missingModule.status, 0, 'missing taskFlow.js must fail worker startup');
  assert.match(missingModule.stderr, /Cannot find module '\.\/taskFlow'/);
} finally {
  fs.rmSync(imageRoot, { recursive: true, force: true });
}
console.log('  ok  browser worker has a private, bounded runtime\n');
