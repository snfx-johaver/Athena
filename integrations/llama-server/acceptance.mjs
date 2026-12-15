import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const MODEL_CHECKS = [
  'health.8081', 'model.8081', 'health.8082', 'model.8082', 'health.8083', 'model.8083',
  'completion.27b', 'completion.voice', 'embedding', 'prefix.template',
  'prefix.cold', 'prefix.warm', 'prefix.cold_control', 'prefix.reuse', 'prefix.speedup',
  'kv.27b', 'kv.voice',
];
const ROLES = ['27b', 'voice', 'embed', 'whisper', 'xtts'];
export const EXPECTED_CHECKS = [
  'runtime.binding', ...MODEL_CHECKS, 'voice.whisper.health', 'voice.xtts.speakers',
  'voice.xtts.warmup', ...ROLES.map(role => `load.${role}`),
  ...ROLES.map(role => `gpu.residency.${role}`), 'gpu.simultaneous_load', 'gpu.headroom',
];

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function speechFixture(wav) {
  requireValue(wav.length >= 44 && wav.toString('ascii', 0, 4) === 'RIFF'
    && wav.toString('ascii', 8, 12) === 'WAVE', 'XTTS did not return a WAV');
  let format;
  let data;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const size = wav.readUInt32LE(offset + 4);
    requireValue(offset + 8 + size <= wav.length, 'Truncated WAV chunk');
    const chunk = wav.subarray(offset + 8, offset + 8 + size);
    if (wav.toString('ascii', offset, offset + 4) === 'fmt ') format = chunk;
    if (wav.toString('ascii', offset, offset + 4) === 'data') data = chunk;
    offset += 8 + size + size % 2;
  }
  requireValue(format?.length >= 16 && data?.length > 0, 'WAV format/data missing');
  requireValue(format.readUInt16LE(0) === 1 && format.readUInt16LE(2) === 1
    && format.readUInt16LE(14) === 16, 'Expected mono PCM16 XTTS speech');
  const rate = format.readUInt32LE(4);
  requireValue(rate >= 8000 && rate <= 96000, 'Invalid WAV sample rate');
  const bytes = rate * 2 * 30;
  const fixture = Buffer.alloc(44 + bytes);
  fixture.write('RIFF', 0);
  fixture.writeUInt32LE(36 + bytes, 4);
  fixture.write('WAVEfmt ', 8);
  fixture.writeUInt32LE(16, 16);
  format.copy(fixture, 20, 0, 16);
  fixture.write('data', 36);
  fixture.writeUInt32LE(bytes, 40);
  for (let offset = 44; offset < fixture.length; offset += data.length) data.copy(fixture, offset);
  return fixture;
}

export async function collect(planPath, reportPath) {
  const started = Date.now();
  const deadline = started + 240000;
  const rows = new Map();
  const errors = [];
  const capacitySamples = [];
  let plan;
  const remaining = cap => Math.max(1, Math.min(cap, deadline - Date.now() - 5000));
  const emit = row => {
    requireValue(EXPECTED_CHECKS.includes(row.check) && !rows.has(row.check),
      `Unexpected or duplicate check: ${row.check}`);
    rows.set(row.check, row);
    console.log(JSON.stringify(row));
  };
  const check = async (name, run) => {
    const begin = Date.now();
    const outcome = await Promise.allSettled([Promise.resolve().then(() => {
      requireValue(Date.now() < deadline - 5000, 'Collector deadline exhausted');
      return run();
    })]);
    const result = outcome[0];
    if (result.status === 'fulfilled') {
      emit({ check: name, status: 'pass', details: result.value, elapsed_ms: Date.now() - begin });
      return result.value;
    }
    emit({ check: name, status: 'fail', error: String(result.reason?.message ?? result.reason),
      elapsed_ms: Date.now() - begin });
    return undefined;
  };
  const command = (program, args, cap = 3000) =>
    exec(program, args, { timeout: remaining(cap), killSignal: 'SIGKILL',
      maxBuffer: 4 * 1024 * 1024 });
  const http = async (base, path, body, cap = 10000) => {
    const response = await fetch(new URL(path, base), {
      method: body === undefined ? 'GET' : 'POST',
      headers: body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined || body instanceof FormData ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(remaining(cap)),
    });
    requireValue(response.ok, `${path}: HTTP ${response.status}`);
    return response;
  };
  const json = async (base, path, body, cap) => (await http(base, path, body, cap)).json();
  const modelReady = () => MODEL_CHECKS.slice(0, 9).every(name => rows.get(name)?.status === 'pass');
  const run = async () => {
    plan = JSON.parse(await readFile(planPath, 'utf8'));
    for (const value of [plan.whisperUrl, plan.xttsUrl]) {
      const url = new URL(value);
      const octets = url.hostname.split('.').map(Number);
      const privateAddress = isIP(url.hostname) === 4 && (octets[0] === 127 || octets[0] === 10
        || (octets[0] === 192 && octets[1] === 168)
        || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31));
      requireValue(url.protocol === 'http:' && privateAddress
        && !url.username && !url.password, 'Voice endpoints must use approved private IPv4 bindings');
    }
    const binding = await check('runtime.binding', async () => {
      const { stdout } = await command('docker', ['inspect', plan.containerId]);
      const item = JSON.parse(stdout)[0];
      requireValue(item.Id === plan.containerId && item.Image === plan.imageId, 'Candidate identity mismatch');
      requireValue(item.Config.Labels['org.athena.source.revision'] === plan.runtimeSourceRevision,
        'Runtime source label mismatch');
      const env = new Set(item.Config.Env);
      for (const value of ['FROST_VOICE_MODEL_ID=qwen3-4b-instruct-2507',
        'FROST_27B_CACHE_TYPE_V=q8_0', 'FROST_27B_UBATCH_SIZE=256',
        'FROST_27B_AUTORESTART=false', 'FROST_27B_START_RETRIES=0']) {
        requireValue(env.has(value), `Candidate config missing ${value}`);
      }
      requireValue(item.Mounts.some(mount => mount.Destination === '/models' && !mount.RW),
        'Readonly model mount missing');
      return { containerId: item.Id, imageId: item.Image, state: item.State.Status };
    });
    if (!binding) throw new Error('Candidate binding failed; dependent checks unavailable');

    const python = await readFile(join(dirname(fileURLToPath(import.meta.url)), 'acceptance.py'), 'utf8');
    const modelRun = await Promise.allSettled([new Promise((resolve, reject) => {
      let inputError;
      const child = execFile('docker', ['exec', '-i', plan.containerId, 'python3', '-'],
        { timeout: remaining(85000), killSignal: 'SIGKILL',
          maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
          const failure = error ?? inputError;
          if (failure) {
            failure.stdout = stdout;
            failure.stderr = stderr;
            reject(failure);
          } else resolve({ stdout });
        });
      child.stdin.on('error', error => { inputError = error; });
      child.stdin.end(python);
    })]);
    const modelResult = modelRun[0];
    const output = modelResult.status === 'fulfilled' ? modelResult.value.stdout : modelResult.reason.stdout;
    if (typeof output === 'string') {
      for (const line of output.trim().split('\n').filter(Boolean)) {
        const parsed = await Promise.allSettled([Promise.resolve().then(() => JSON.parse(line))]);
        if (parsed[0].status === 'fulfilled') {
          const row = parsed[0].value;
          if (MODEL_CHECKS.includes(row.check)) emit(row);
        } else errors.push('Malformed model collector output');
      }
    }
    for (const name of MODEL_CHECKS) {
      if (!rows.has(name)) emit({ check: name, status: 'fail',
        error: modelResult.status === 'rejected'
          ? `Model collector unavailable/timeout: ${modelResult.reason.message}`
          : 'Model collector omitted required assertion' });
    }
    if (modelResult.status === 'rejected'
      && MODEL_CHECKS.every(name => rows.get(name)?.status === 'pass')) {
      errors.push(`Model collector exited nonzero despite passing rows: ${modelResult.reason.message}`);
    }

    await check('voice.whisper.health', async () => {
      const result = await json(plan.whisperUrl, '/health', undefined, 3000);
      requireValue(result.status === 'ok', 'Whisper health is not ok');
      return result;
    });
    await check('voice.xtts.speakers', async () => {
      const result = await json(plan.xttsUrl, '/speakers', undefined, 3000);
      requireValue(Array.isArray(result) && result.every(item => typeof item === 'string'
        || typeof item?.voice_id === 'string'), 'Invalid native XTTS speaker registry');
      const ids = result.map(item => typeof item === 'string' ? item : item.voice_id);
      requireValue(ids.includes(plan.speaker), 'Configured XTTS speaker missing');
      return { configuredSpeakerPresent: true };
    });
    let fixture;
    await check('voice.xtts.warmup', async () => {
      requireValue(modelReady(), 'Dependency failed: model health/alias/inference prerequisites');
      const response = await http(plan.xttsUrl, '/tts_to_audio/', {
        text: 'Frost runtime acceptance check. All systems are ready.',
        speaker_wav: plan.speaker, language: 'en',
      }, 20000);
      const wav = Buffer.from(await response.arrayBuffer());
      fixture = speechFixture(wav);
      return { wavBytes: wav.length, transcriptionFixtureSeconds: 30 };
    });

    const pids = {};
    for (const [service, roles] of [[plan.containerId, ['27b', 'voice', 'embed']],
      [plan.whisperContainer, ['whisper']], [plan.xttsContainer, ['xtts']]]) {
      const outcome = await Promise.allSettled([command('docker', ['top', service, '-eo', 'pid,args'])]);
      if (outcome[0].status === 'fulfilled') {
        const lines = outcome[0].value.stdout.trim().split('\n').slice(1);
        for (const role of roles) {
          const alias = { '27b': 'qwen3.8-27b', voice: 'qwen3-4b-instruct-2507', embed: 'nomic-embed' }[role];
          pids[role] = lines.filter(line => !alias || line.includes(`--alias ${alias} `))
            .map(line => Number(line.trim().split(/\s+/)[0]))
            .filter(pid => Number.isInteger(pid) && pid > 0);
        }
      } else {
        errors.push(`Cannot read ${roles.join('/')} host PIDs: ${outcome[0].reason.message}`);
      }
    }

    const active = new Set();
    const load = (role, task) => check(`load.${role}`, async () => {
      requireValue(modelReady(), 'Dependency failed: model health/alias/inference prerequisites');
      active.add(role);
      try { return await task(); } finally { active.delete(role); }
    });
    const loads = [
      load('27b', async () => {
        const value = await json('http://127.0.0.1:8081', '/completion', {
          prompt: 'Count slowly from one to one hundred.', n_predict: 256,
          ignore_eos: true, temperature: 0, id_slot: 1,
        }, 25000);
        requireValue(typeof value.content === 'string' && value.content.length > 0, 'Empty 27B load response');
        return { completion: 'nonempty' };
      }),
      load('voice', async () => {
        const value = await json('http://127.0.0.1:8082', '/v1/chat/completions', {
          model: 'qwen3-4b-instruct-2507', messages: [{ role: 'user', content: 'Say ready.' }],
          max_tokens: 32, temperature: 0, chat_template_kwargs: { enable_thinking: false },
        }, 10000);
        requireValue(Boolean(value.choices[0].message.content?.trim()), 'Empty voice load response');
        return { completion: 'nonempty' };
      }),
      load('embed', async () => {
        const value = await json('http://127.0.0.1:8083', '/v1/embeddings', {
          model: 'nomic-embed', input: 'search_document: Simultaneous Frost capacity check.',
        }, 8000);
        requireValue(value.data[0].embedding.some(value => Number.isFinite(value) && value !== 0),
          'Invalid embedding load response');
        return { dimensions: value.data[0].embedding.length };
      }),
      load('xtts', async () => {
        const response = await http(plan.xttsUrl, '/tts_to_audio/', {
          text: 'This is a bounded Frost runtime capacity measurement. The voice and transcription services '
            + 'are active together with both language models and the embedding service. '
            + 'No message is sent and no physical device is operated. The measurement finishes shortly.',
          speaker_wav: plan.speaker, language: 'en',
        }, 25000);
        const wav = Buffer.from(await response.arrayBuffer());
        speechFixture(wav);
        return { wavBytes: wav.length };
      }),
      load('whisper', async () => {
        requireValue(fixture, 'Dependency failed: valid XTTS speech fixture unavailable');
        const body = new FormData();
        body.append('file', new Blob([fixture], { type: 'audio/wav' }), 'acceptance.wav');
        body.append('language', 'en');
        body.append('vad_filter', 'false');
        const value = await json(plan.whisperUrl, '/v1/audio/transcriptions', body, 25000);
        requireValue(typeof value.text === 'string' && value.text.trim().length > 0,
          'Whisper did not transcribe the speech fixture');
        return { transcriptCharacters: value.text.length };
      }),
    ];
    await Promise.resolve();
    const samples = capacitySamples;
    const sampleErrors = [];
    const monitorDeadline = Math.min(deadline - 5000, Date.now() + 30000);
    while (active.size && Date.now() < monitorDeadline) {
      const before = [...active];
      const outcome = await Promise.allSettled([Promise.all([
        command('nvidia-smi', ['--query-gpu=uuid,memory.free,utilization.gpu', '--format=csv,noheader,nounits']),
        command('nvidia-smi', ['--query-compute-apps=gpu_uuid,pid,used_gpu_memory', '--format=csv,noheader,nounits']),
      ])]);
      if (outcome[0].status === 'fulfilled') {
        const [gpu, processes] = outcome[0].value.map(value => value.stdout.trim().split('\n')
          .filter(Boolean).map(line => line.split(',').map(value => value.trim())));
        const after = [...active];
        const resident = Object.fromEntries(ROLES.map(role => [role, processes.filter(
          ([, pid, memory]) => pids[role]?.includes(Number(pid)) && Number(memory) > 0,
        ).map(([uuid, pid, memory]) => ({ uuid, pid: Number(pid), memoryMiB: Number(memory) }))]));
        samples.push({ elapsed_ms: Date.now() - started, before, after, resident,
          gpu: gpu.map(([uuid, free, utilization]) =>
          ({ uuid, freeMiB: Number(free), utilization: Number(utilization) })) });
      } else sampleErrors.push(outcome[0].reason.message);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await Promise.all(loads);
    for (const role of ROLES) {
      await check(`gpu.residency.${role}`, () => {
        const evidence = samples.flatMap(sample => sample.resident[role]);
        requireValue(evidence.length > 0, `No ${role} GPU PID/memory evidence: ${sampleErrors.join('; ')}`);
        return { samples: evidence };
      });
    }
    const simultaneous = samples.filter(sample => ['27b', 'whisper', 'xtts'].every(
      role => sample.before.includes(role) && sample.after.includes(role),
    )).flatMap(sample => sample.gpu.filter(gpu => Number.isFinite(gpu.freeMiB)
      && gpu.utilization > 0 && ROLES.every(role =>
      sample.resident[role].some(process => process.uuid === gpu.uuid))));
    await check('gpu.simultaneous_load', () => {
      requireValue(simultaneous.length > 0,
        `No sampled overlap of active 27B+Whisper+XTTS with all five GPU residents and GPU utilization: ${sampleErrors.join('; ')}`);
      return { samples: simultaneous };
    });
    await check('gpu.headroom', () => {
      requireValue(simultaneous.length > 0, 'Dependency failed: qualified simultaneous-load samples unavailable');
      const minimum = Math.min(...simultaneous.map(sample => sample.freeMiB));
      requireValue(minimum >= 2560, `Under-load free memory ${minimum} MiB < 2560 MiB`);
      return { minimumFreeMiB: minimum, samples: simultaneous.length, requiredMiB: 2560 };
    });
  };

  const outcome = await Promise.allSettled([run()]);
  if (outcome[0].status === 'rejected') errors.push(String(outcome[0].reason?.message ?? outcome[0].reason));
  for (const name of EXPECTED_CHECKS) {
    if (!rows.has(name)) emit({ check: name, status: 'fail',
      error: `Unavailable/deadline/collector failure: ${errors.join('; ') || 'missing required result'}` });
  }
  const checks = EXPECTED_CHECKS.map(name => rows.get(name));
  const failed = checks.filter(row => row.status !== 'pass').length;
  const report = { schemaVersion: 1, runtimeSourceRevision: plan?.runtimeSourceRevision,
    harnessSourceRevision: plan?.harnessSourceRevision, imageId: plan?.imageId,
    containerId: plan?.containerId, expectedChecks: EXPECTED_CHECKS, complete: checks.length === EXPECTED_CHECKS.length,
    checks, passed: checks.length - failed, failed, collectorErrors: errors,
    loadSamples: capacitySamples,
    allPassed: failed === 0 && errors.length === 0, elapsed_ms: Date.now() - started };
  console.log(JSON.stringify({ summary: report }));
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--list-checks') {
    console.log(JSON.stringify(EXPECTED_CHECKS));
  } else {
    const report = await collect(process.argv[2], process.argv[3]);
    process.exitCode = report.allPassed ? 0 : 1;
  }
}
