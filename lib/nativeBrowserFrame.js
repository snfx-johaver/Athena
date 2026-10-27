'use strict';

const WebSocket = require('ws');
const { NativeBrowserError } = require('./nativeBrowser');
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

function decodeFrame(data) {
  const bytes = Buffer.from(data);
  if (bytes.length < 8 || bytes.length > MAX_FRAME_BYTES) throw new Error('Invalid native browser frame size');
  const headerLength = bytes.readUInt32BE(0);
  if (headerLength < 2 || headerLength > 16384 || headerLength + 6 > bytes.length) {
    throw new Error('Invalid native browser frame header');
  }
  const header = JSON.parse(bytes.subarray(4, 4 + headerLength).toString('utf8'));
  if (![header.cssWidth, header.cssHeight].every(value => Number.isFinite(value) && value > 0 && value <= 20000)
      || typeof header.url !== 'string' || header.url.length > 8192) {
    throw new Error('Invalid native browser viewport metadata');
  }
  const image = bytes.subarray(4 + headerLength);
  if (image[0] !== 0xff || image[1] !== 0xd8 || image[image.length - 2] !== 0xff || image[image.length - 1] !== 0xd9) {
    throw new Error('Native browser frame is not JPEG');
  }
  return { mimeType: 'image/jpeg', image: image.toString('base64'), url: header.url,
    width: header.cssWidth, height: header.cssHeight };
}

function captureNativeBrowserFrame(gatewayUrl, ticket, { signal, timeoutMs = 15000, Socket = WebSocket } = {}) {
  if (typeof ticket?.token !== 'string' || !/^[a-f0-9]{48}$/.test(ticket.token)
      || ticket.wsPath !== `/browser/screencast?token=${ticket.token}`
      || !Number.isFinite(ticket.expiresAtMs) || ticket.expiresAtMs <= Date.now()) {
    throw new NativeBrowserError(502, 'native_browser_stream_invalid', 'OpenClaw did not return a valid native browser frame ticket.');
  }
  const endpoint = new URL(gatewayUrl);
  if (!['ws:', 'wss:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new Error('Native browser requires the configured Gateway WebSocket endpoint');
  }
  const url = new URL(ticket.wsPath, endpoint);
  return new Promise((resolve, reject) => {
    let socket;
    let settled = false;
    let timer;
    const finish = (error, frame) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      socket?.terminate();
      if (error) reject(error); else resolve(frame);
    };
    const abort = () => finish(signal.reason || new Error('Native browser frame cancelled'));
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => finish(new NativeBrowserError(504, 'native_browser_frame_timeout',
      'No native browser frame arrived. Refresh the view; no action will be replayed.')), timeoutMs);
    try {
      socket = new Socket(url, { maxPayload: MAX_FRAME_BYTES, handshakeTimeout: timeoutMs, followRedirects: false });
    } catch (error) {
      finish(error);
      return;
    }
    socket.on('message', (data, binary) => {
      if (settled) return;
      try {
        if (binary) finish(null, decodeFrame(data));
        else {
          const event = JSON.parse(data.toString());
          if (event.type === 'error') finish(new NativeBrowserError(502, 'native_browser_stream_failed',
            'The native browser stream ended with an error. Refresh its current view.'));
        }
      } catch (error) { finish(error); }
    });
    socket.on('error', error => finish(error));
    socket.on('close', () => finish(new NativeBrowserError(502, 'native_browser_stream_closed',
      'Native browser viewing authority ended before a frame arrived. Reopen its current view.')));
  });
}

module.exports = { captureNativeBrowserFrame, decodeFrame };
