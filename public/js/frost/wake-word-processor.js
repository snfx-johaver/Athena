/**
 * Frost Wake Word — AudioWorklet Processor
 *
 * Runs in the Web Audio API's worklet thread. Collects audio,
 * resamples to 16kHz if needed, then sends 1280-sample chunks (80ms)
 * to the main thread for ONNX inference.
 *
 * Registered as: 'frost-wake-word-processor'
 */

class FrostWakeWordProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.targetRate = 16000;
    this.chunkSize = 1280; // 80ms at 16kHz — openWakeWord standard
    this.active = true;
    this.buffer = [];
    this.resampleBuffer = [];

    // sampleRate is always available in AudioWorkletGlobalScope
    this.inputRate = sampleRate; // global in worklet scope
    this.resampleRatio = this.targetRate / this.inputRate;

    // Simple linear interpolation resampler state
    this.resampleFraction = 0;

    this.port.onmessage = (e) => {
      if (e.data === 'stop') {
        this.active = false;
      } else if (e.data === 'start') {
        this.active = true;
        this.buffer = [];
        this.resampleFraction = 0;
      }
    };
  }

  process(inputs) {
    if (!this.active || !inputs[0] || !inputs[0][0]) return true;

    const input = inputs[0][0]; // mono channel

    if (Math.abs(this.resampleRatio - 1.0) < 0.001) {
      // No resampling needed (already 16kHz)
      for (let i = 0; i < input.length; i++) {
        this.buffer.push(input[i]);
      }
    } else {
      // Resample from inputRate to 16kHz using linear interpolation
      const step = 1.0 / this.resampleRatio; // e.g., 3.0 for 48k→16k
      let pos = Math.max(0, this.resampleFraction);
      while (pos < input.length - 1) {
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const sample = input[idx] * (1 - frac) + input[idx + 1] * frac;
        this.buffer.push(sample);
        pos += step;
      }
      this.resampleFraction = pos - input.length;
    }

    // Send complete chunks to main thread
    while (this.buffer.length >= this.chunkSize) {
      const chunk = new Float32Array(this.chunkSize);
      for (let i = 0; i < this.chunkSize; i++) {
        chunk[i] = this.buffer[i];
      }
      this.buffer.splice(0, this.chunkSize);
      this.port.postMessage({ type: 'audio-chunk', data: chunk }, [chunk.buffer]);
    }

    return true; // keep processor alive
  }
}

registerProcessor('frost-wake-word-processor', FrostWakeWordProcessor);
