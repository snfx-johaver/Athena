// Read-only taps: never acquire a microphone or reroute audible playback.
export function visibleLevel(peak) {
  return Number.isFinite(peak) ? Math.min(1, Math.sqrt(Math.max(0, peak - .008) * 4)) : 0;
}

export function createVisualAudioMeter({ readSources, AudioContext = window.AudioContext || window.webkitAudioContext, warn = console.warn }) {
  let output = null, context = null, input = null, time = null, frequency = null;
  let failedAudio = null, disposed = false;
  const bands = new Float32Array(12);

  function detach(source, analyser) {
    try {
      source.disconnect(analyser);
    } catch (error) {
      // The playback owner may already have disconnected an ended/stopped node.
      if (error.name !== 'InvalidAccessError') warn('[Frost visualizer] Meter tap cleanup failed:', error);
    }
  }

  function releaseOutput() {
    if (!output) return;
    if (output.mediaSource) output.mediaSource.disconnect();
    for (const source of output.sources || []) {
      detach(source, output.analyser);
    }
    output.analyser.disconnect();
    output = null;
  }

  function playback(audio, realtimeContext, sources) {
    if (audio && !audio.paused && !audio.ended) {
      if (output?.audio === audio) return output.analyser;
      releaseOutput();
      if (failedAudio === audio || audio.readyState < 2) return null;
      try {
        if (typeof audio.captureStream !== 'function') throw new Error('Playback captureStream is unavailable');
        const stream = audio.captureStream();
        if (!stream.getAudioTracks().length) return null;
        if (!context || context.state === 'closed') context = new AudioContext();
        if (context.state === 'suspended') {
          context.resume().catch(error => warn('[Frost visualizer] Playback meter could not resume:', error));
        }
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        const mediaSource = context.createMediaStreamSource(stream);
        mediaSource.connect(analyser);
        output = { audio, analyser, mediaSource };
        return analyser;
      } catch (error) {
        failedAudio = audio;
        warn('[Frost visualizer] Playback metering unavailable:', error);
        return null;
      }
    }
    if (realtimeContext?.state === 'running' && sources?.length) {
      if (!output || output.context !== realtimeContext) {
        releaseOutput();
        const analyser = realtimeContext.createAnalyser();
        analyser.fftSize = 1024;
        output = { context: realtimeContext, analyser, sources: new Set() };
      }
      for (const source of sources) {
        if (!output.sources.has(source)) {
          source.connect(output.analyser);
          output.sources.add(source);
        }
      }
      for (const source of output.sources) {
        if (!sources.includes(source)) {
          detach(source, output.analyser);
          output.sources.delete(source);
        }
      }
      return output.analyser;
    }
    releaseOutput();
    return null;
  }

  return {
    read() {
      bands.fill(0);
      if (disposed) return { level: 0, bands, speaking: false };
      const state = readSources();
      const speaker = playback(state.audio, state.realtimeContext, state.sources);
      const analyser = speaker || (!state.muted && state.input);
      if (!analyser || analyser.context.state !== 'running') return { level: 0, bands, speaking: false };
      if (input !== analyser) {
        input = analyser;
        time = new Uint8Array(analyser.fftSize);
        frequency = new Uint8Array(analyser.frequencyBinCount);
      }
      analyser.getByteTimeDomainData(time);
      let peak = 0;
      for (const sample of time) peak = Math.max(peak, Math.abs(sample - 128) / 128);
      analyser.getByteFrequencyData(frequency);
      const binHz = analyser.context.sampleRate / analyser.fftSize;
      const level = visibleLevel(peak);
      for (let band = 0; band < bands.length; band++) {
        const start = Math.max(1, Math.floor(80 * Math.pow(75, band / 12) / binHz));
        const end = Math.min(frequency.length, Math.max(start + 1, Math.ceil(80 * Math.pow(75, (band + 1) / 12) / binHz)));
        let value = 0;
        for (let bin = start; bin < end; bin++) value = Math.max(value, frequency[bin] / 255);
        bands[band] = value * level;
      }
      return { level, bands, speaking: !!speaker };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      releaseOutput();
      if (context && context.state !== 'closed') context.close().catch(error => warn('[Frost visualizer] Playback meter cleanup failed:', error));
    },
  };
}
