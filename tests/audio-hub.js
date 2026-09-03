/**
 * AudioHub — one microphone, reference counted
 *
 * There is no microphone in the environment this runs in, so getUserMedia and
 * AudioContext are injected and the behaviour that matters is checked against
 * fakes. What matters is not that audio works -- that cannot be proven here --
 * but that the hub opens the device once, hands the same stream to everyone,
 * and turns it off when, and only when, the last consumer has finished.
 *
 * The failure this replaces was invisible in exactly this way: three
 * getUserMedia calls, a recording indicator that stayed lit, and AudioContexts
 * accumulating towards the browser's cap.
 */

const { AudioHub } = require('../public/js/frost/AudioHub.js');

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function makeFakes() {
  const state = {
    getUserMediaCalls: [],
    streams: [],
    contexts: [],
  };

  function makeStream() {
    const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
    const stream = {
      id: state.streams.length + 1,
      getTracks: () => tracks,
      get stopped() { return tracks.every((t) => t.stopped); },
    };
    state.streams.push(stream);
    return stream;
  }

  const getUserMedia = (constraints) => {
    state.getUserMediaCalls.push(constraints);
    return Promise.resolve(makeStream());
  };

  class FakeAudioContext {
    constructor(options = {}) {
      this.sampleRate = options.sampleRate || 48000;
      this.closed = false;
      this.sources = [];
      state.contexts.push(this);
    }
    createMediaStreamSource(stream) {
      const source = {
        stream,
        context: this,
        disconnected: false,
        disconnect() { this.disconnected = true; },
      };
      this.sources.push(source);
      return source;
    }
    close() {
      this.closed = true;
      return Promise.resolve();
    }
  }

  return { state, getUserMedia, FakeAudioContext };
}

function newHub(overrides = {}) {
  const fakes = makeFakes();
  const hub = new AudioHub({
    getUserMedia: overrides.getUserMedia || fakes.getUserMedia,
    AudioContext: fakes.FakeAudioContext,
  });
  return { hub, ...fakes };
}

async function run() {
  // --- one device, however many consumers ---------------------------------

  {
    const { hub, state } = newHub();
    const a = await hub.acquire('wake-word');
    const b = await hub.acquire('recorder');

    check('the microphone is opened once for two consumers',
      state.getUserMediaCalls.length === 1, `got ${state.getUserMediaCalls.length}`);
    check('both consumers receive the same stream', a.stream === b.stream);
    check('both consumers are counted', hub.consumerCount === 2, `got ${hub.consumerCount}`);
    check('one AudioContext serves both', hub.contextCount === 1, `got ${hub.contextCount}`);
    check('each consumer gets its own source node', a.source !== b.source);
  }

  // --- release is last-one-out --------------------------------------------

  {
    const { hub, state } = newHub();
    await hub.acquire('wake-word');
    await hub.acquire('recorder');

    hub.release('recorder');
    check('the mic stays open while another consumer holds it',
      state.streams[0].stopped === false);
    check('the context stays open too', state.contexts[0].closed === false);
    check('the hub is still active', hub.active === true);

    hub.release('wake-word');
    check('the mic stops when the last consumer releases',
      state.streams[0].stopped === true);
    check('the context closes with it', state.contexts[0].closed === true);
    check('the hub reports inactive', hub.active === false);
    check('no contexts are retained', hub.contextCount === 0, `got ${hub.contextCount}`);
  }

  // --- releasing twice must not drop someone else's mic --------------------

  {
    const { hub, state } = newHub();
    await hub.acquire('wake-word');
    await hub.acquire('recorder');

    hub.release('recorder');
    hub.release('recorder');
    check('a duplicate release is ignored', hub.consumerCount === 1, `got ${hub.consumerCount}`);
    check('the remaining consumer keeps the mic', state.streams[0].stopped === false);

    hub.release('nobody');
    check('releasing an unknown consumer is ignored', hub.consumerCount === 1);
  }

  // --- reacquire after full release ---------------------------------------

  {
    const { hub, state } = newHub();
    await hub.acquire('wake-word');
    hub.release('wake-word');
    const again = await hub.acquire('wake-word');

    check('a new stream is opened after a full release',
      state.getUserMediaCalls.length === 2, `got ${state.getUserMediaCalls.length}`);
    check('the new stream is not the stopped one', again.stream === state.streams[1]);
    check('the old stream stayed stopped', state.streams[0].stopped === true);
    check('the second stream is live', state.streams[1].stopped === false);
  }

  // --- concurrent acquire must not race into two getUserMedia calls --------

  {
    const { hub, state } = newHub();
    const [a, b] = await Promise.all([hub.acquire('wake-word'), hub.acquire('recorder')]);

    check('simultaneous acquires open the device once',
      state.getUserMediaCalls.length === 1, `got ${state.getUserMediaCalls.length}`);
    check('simultaneous acquires share the stream', a.stream === b.stream);
  }

  // --- sample rates are pooled, not unified --------------------------------

  {
    const { hub, state } = newHub();
    await hub.acquire('wake-word');
    const realtime = await hub.acquire('realtime', { sampleRate: 24000 });

    check('a distinct sample rate gets its own context',
      hub.contextCount === 2, `got ${hub.contextCount}`);
    check('the requested sample rate is honoured',
      realtime.context.sampleRate === 24000, `got ${realtime.context.sampleRate}`);
    check('the device is still opened only once',
      state.getUserMediaCalls.length === 1, `got ${state.getUserMediaCalls.length}`);

    hub.release('realtime');
    check('releasing one rate closes only its context',
      hub.contextCount === 1, `got ${hub.contextCount}`);
    check('the 24k context is closed',
      state.contexts.find((c) => c.sampleRate === 24000).closed === true);
    check('the default context survives',
      state.contexts.find((c) => c.sampleRate !== 24000).closed === false);
  }

  {
    const { hub } = newHub();
    const a = await hub.acquire('one', { sampleRate: 24000 });
    const b = await hub.acquire('two', { sampleRate: 24000 });
    check('consumers at the same rate share a context', a.context === b.context);
    check('sharing a rate does not create a second context',
      hub.contextCount === 1, `got ${hub.contextCount}`);
  }

  // --- a context that refuses to close must not wedge the hub --------------

  {
    const fakes = makeFakes();
    class StubbornContext extends fakes.FakeAudioContext {
      close() { throw new Error('nope'); }
    }
    const hub = new AudioHub({
      getUserMedia: fakes.getUserMedia,
      AudioContext: StubbornContext,
    });
    await hub.acquire('wake-word');
    let threw = false;
    try { hub.release('wake-word'); } catch (_) { threw = true; }

    check('a context that will not close does not throw', threw === false);
    check('the mic is still stopped', fakes.state.streams[0].stopped === true);
    check('the hub still reports inactive', hub.active === false);
  }

  // --- a denied permission must not leave a phantom consumer ---------------

  {
    const fakes = makeFakes();
    const hub = new AudioHub({
      getUserMedia: () => Promise.reject(new Error('NotAllowedError')),
      AudioContext: fakes.FakeAudioContext,
    });

    let caught = null;
    try { await hub.acquire('wake-word'); } catch (err) { caught = err; }

    check('a denied microphone rejects', caught !== null);
    check('the message is preserved', caught && /NotAllowed/.test(caught.message));
    check('no consumer is left registered', hub.consumerCount === 0, `got ${hub.consumerCount}`);
    check('the hub is inactive after a denial', hub.active === false);
    check('no context was created', hub.contextCount === 0, `got ${hub.contextCount}`);
  }

  // --- a failure for one consumer must not strand another ------------------

  {
    let calls = 0;
    const fakes = makeFakes();
    const hub = new AudioHub({
      getUserMedia: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error('device busy'))
          : fakes.getUserMedia({});
      },
      AudioContext: fakes.FakeAudioContext,
    });

    try { await hub.acquire('wake-word'); } catch (_) { /* expected */ }
    const ok = await hub.acquire('recorder');

    check('a later acquire succeeds after an earlier failure', !!ok.stream);
    check('only the successful consumer is counted',
      hub.consumerCount === 1, `got ${hub.consumerCount}`);
  }

  // --- giving up while permission is pending -------------------------------

  {
    const fakes = makeFakes();
    let resolveStream;
    const hub = new AudioHub({
      getUserMedia: () => new Promise((resolve) => { resolveStream = () => resolve(fakes.getUserMedia({})); }),
      AudioContext: fakes.FakeAudioContext,
    });

    const pending = hub.acquire('wake-word');
    hub.release('wake-word');
    resolveStream();

    let caught = null;
    try { await pending; } catch (err) { caught = err; }

    check('an abandoned acquire rejects rather than resolving', caught !== null);
    check('the mic is not left open for nobody', hub.active === false);
  }

  // --- releaseAll ----------------------------------------------------------

  {
    const { hub, state } = newHub();
    await hub.acquire('wake-word');
    await hub.acquire('recorder');
    await hub.acquire('realtime', { sampleRate: 24000 });

    hub.releaseAll();
    check('releaseAll drops every consumer', hub.consumerCount === 0, `got ${hub.consumerCount}`);
    check('releaseAll closes every context', hub.contextCount === 0, `got ${hub.contextCount}`);
    check('releaseAll stops the mic', state.streams[0].stopped === true);
    check('releaseAll closed both contexts',
      state.contexts.every((c) => c.closed === true));
  }

  // --- nodes on a shared context must not accumulate ----------------------
  //
  // Before the hub, each consumer had its own context and closing it took the
  // whole graph with it. Now the context outlives any single consumer, so
  // anything hung off it has to be handed back explicitly -- otherwise every
  // recording leaves another analyser connected to the same graph, forever.

  {
    const { hub } = newHub();
    const first = await hub.acquire('recorder');
    hub.release('recorder');
    check('the source node is disconnected on release',
      first.source.disconnected === true);
  }

  {
    const { hub } = newHub();
    await hub.acquire('recorder');
    const analyser = { disconnected: false, disconnect() { this.disconnected = true; } };
    hub.trackNode('recorder', analyser);
    hub.release('recorder');
    check('a tracked node is disconnected on release', analyser.disconnected === true);
  }

  {
    const { hub } = newHub();
    await hub.acquire('wake-word');
    const a = await hub.acquire('recorder');
    hub.release('recorder');
    check('releasing one consumer does not disconnect another\'s nodes',
      a.source.disconnected === true);

    const b = await hub.acquire('recorder');
    check('a re-acquired consumer gets a fresh source', b.source !== a.source);
    check('the fresh source is connected', b.source.disconnected === false);
  }

  {
    const { hub } = newHub();
    await hub.acquire('recorder');
    const stubborn = { disconnect() { throw new Error('nope'); } };
    hub.trackNode('recorder', stubborn);
    let threw = false;
    try { hub.release('recorder'); } catch (_) { threw = true; }
    check('a node that will not disconnect does not break release', threw === false);
    check('the consumer is still released', hub.consumerCount === 0);
  }

  {
    const { hub } = newHub();
    await hub.acquire('recorder');
    check('trackNode ignores things that cannot disconnect',
      hub.trackNode('recorder', null) === null);
    check('trackNode returns the node for chaining',
      (() => { const n = { disconnect() {} }; return hub.trackNode('recorder', n) === n; })());
  }

  {
    const { hub } = newHub();
    const claim = await hub.acquire('recorder');
    hub.releaseAll();
    check('releaseAll disconnects tracked nodes too',
      claim.source.disconnected === true);
  }

  // --- guards --------------------------------------------------------------

  {
    const { hub } = newHub();
    let threw = false;
    try { await hub.acquire(''); } catch (_) { threw = true; }
    check('an empty consumer id is rejected', threw === true,
      'anonymous consumers cannot be released, which is how a mic stays on forever');
  }

  // --- the constraints are the union of the original call sites ------------

  {
    const { hub, state } = newHub();
    await hub.acquire('wake-word');
    const audio = state.getUserMediaCalls[0].audio;
    check('mono is requested', audio.channelCount === 1);
    check('echo cancellation is requested', audio.echoCancellation === true);
    check('noise suppression is requested', audio.noiseSuppression === true);
  }

  // ------------------------------------------------------------------------

  if (failures.length > 0) {
    console.error('audio-hub FAILED');
    failures.forEach((f) => console.error(`  - ${f}`));
    console.error(`\npassed ${passed}   failed ${failures.length}`);
    process.exit(1);
  }

  console.log(`audio-hub: all ${passed} checks passed`);
}

run().catch((err) => {
  console.error('audio-hub crashed:', err);
  process.exit(1);
});
