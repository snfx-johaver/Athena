'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { requireAuth } = require('../lib/sessionGuard');
const { createMediaWidgetsRouter, projectMediaReceipt } = require('../lib/mediaWidgets');
const { validateWidgetLayout } = require('../lib/widgetLayout');
const { createMediaClient, validateRequest, validateSpeakers, validateCastDevices, projectSearch, projectStatus, validArtwork, artworkUrl, MAX_ARTWORK_BYTES } =
  require('../integrations/openclaw/snfx-media/client.cjs');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const uri = 'spotify:album:2noRn2Aes5aoNVsU6iWThc';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=', 'base64');
const artwork = 'data:image/png;base64,' + png.toString('base64');
const speakers = [{ id: 'office', name: 'Office', ip: '192.168.50.20' }];
const sonosStatus = { transport: { State: 'PLAYING' }, nowPlaying: { title: 'A song', artist: 'An artist' }, volume: 20, mute: false };
const spotifyStatus = { is_playing: false, device: { id: 'connect-device', volume_percent: 12 },
  item: { name: 'Music', artists: [{ name: 'Artist' }] } };
function fixture() {
  const calls = [];
  let fail = false;
  const sonosReading = structuredClone(sonosStatus);
  const connectReading = structuredClone(spotifyStatus);
  const client = createMediaClient({ speakers: () => speakers, defaultSpeakerId: () => 'office',
    wait: async () => {},
    stateDir: '/private/native', run: async (binary, args, options) => {
      calls.push({ binary, args, options });
      if (fail) throw new Error('Planted command failure');
      if (binary === 'sonos') {
        if (args[0] === 'volume') sonosReading.volume = Number(args[2]);
        if (args[0] === 'mute') sonosReading.mute = args[1] === 'on';
        if (args[0] === 'open') {
          sonosReading.position = { TrackURI: args[1] };
          sonosReading.transport.State = 'PLAYING';
        }
        if (args[0] === 'pause') sonosReading.transport.State = 'PAUSED_PLAYBACK';
        return JSON.stringify(sonosReading);
      }
      if (args.includes('search')) return JSON.stringify({ type: args[args.indexOf('search') + 1], offset: 0, total: 1,
        items: [{ name: 'Discovery', uri, artists: ['Daft Punk'], secret: 'never-project' }] });
      if (args.includes('library')) return JSON.stringify({ total: 1,
        items: [{ name: 'Personal music', type: args.includes('playlists') ? 'playlist' : 'album',
          uri: args.includes('playlists') ? uri.replace(':album:', ':playlist:') : uri }] });
      if (args.includes('list')) return JSON.stringify([{ id: 'connect-device', name: 'Desktop',
        is_active: true, is_restricted: false, volume_percent: connectReading.device.volume_percent }]);
      if (args.includes('play')) connectReading.is_playing = true;
      if (args.includes('pause')) connectReading.is_playing = false;
      if (args.includes('volume')) connectReading.device.volume_percent = Number(args[args.indexOf('volume') + 1]);
      return JSON.stringify(connectReading);
    } });
  return { calls, client, fail() { fail = true; } };
}
test('music requests reject arbitrary commands, option injection, URI injection and invalid volumes before execution', () => {
  for (const input of [
    { provider: 'homeassistant', operation: 'snapshot' },
    { provider: 'spotify', operation: 'search', type: 'album', query: '--config=/private/token' },
    { provider: 'spotify', operation: 'search', type: 'album', query: 'x', offset: -1 },
    { provider: 'sonos', operation: 'control', action: 'exec', deviceId: 'office' },
    { provider: 'sonos', operation: 'control', action: 'volume', deviceId: 'office', value: 101 },
    { provider: 'sonos', operation: 'control', action: 'volume', deviceId: 'office', value: '20' },
    { provider: 'sonos', operation: 'control', action: 'mute', deviceId: 'office', value: 1 },
    { provider: 'spotify', operation: 'control', action: 'play', deviceId: 'x', uri: 'https://evil.invalid/' },
    { provider: 'spotify', operation: 'control', action: 'play', deviceId: 'x', uri: uri + ';rm -rf /' },
    { provider: 'sonos', operation: 'snapshot', command: 'whoami' },
    { provider: 'sonos', operation: 'library', type: 'playlist' },
    { provider: 'spotify', operation: 'library', type: 'artist' },
    { provider: 'spotify', operation: 'library', type: 'album', offset: -1 },
    { provider: 'spotify', operation: 'library', type: 'album', query: 'x' },
    { provider: 'spotify', operation: 'control', action: 'play', deviceId: 'x', sourceDeviceId: 'y' },
  ]) assert.throws(() => validateRequest(input));
  assert.equal(validateRequest({ provider: 'sonos', operation: 'control', action: 'play', deviceId: 'office', uri }).uri, uri);
  for (const ip of ['127.0.0.1', '8.8.8.8', '169.254.169.254', '192.168.1.1;echo x', 'localhost']) {
    assert.throws(() => validateSpeakers([{ ...speakers[0], ip }]));
  }
  assert.throws(() => validateSpeakers([...speakers, ...speakers]));
});
test('personal playlists and saved albums use bounded native library operations, never search', async () => {
  for (const type of ['playlist', 'album']) {
    const f = fixture();
    const input = { provider: 'spotify', operation: 'library', type };
    const result = await f.client.execute(input);
    assert.equal(result.operation, 'library');
    assert.equal(result.items[0].name, 'Personal music');
    assert.equal(projectMediaReceipt(result, input).items[0].type, type);
    assert.deepEqual(f.calls[0].args.slice(6), ['library', type + 's', 'list', '--limit', '10', '--offset', '0']);
    assert.equal(f.calls.length, 1);
  }
});
test('Spotify queue reads preserve three ordered episodes through native and HTTP projections without controlling playback', async () => {
  const calls = [];
  const queue = [1, 2, 3].map(number => ({ uri: 'spotify:episode:' + String(number).repeat(22),
    name: 'Episode ' + number, type: 'track', show: 'Podcast', token: 'never-project' }));
  let reading = { currently_playing: null, queue };
  const client = createMediaClient({ run: async (binary, args) => {
    calls.push({ binary, args });
    return JSON.stringify(reading);
  } });
  const input = { provider: 'spotify', operation: 'queue' };
  const result = projectMediaReceipt(await client.execute(input), input);
  assert.equal(result.availability, 'available');
  assert.deepEqual(result.items.map(item => [item.name, item.type]), [
    ['Episode 1', 'episode'], ['Episode 2', 'episode'], ['Episode 3', 'episode'],
  ]);
  assert.equal(result.currentlyPlaying, null);
  assert.doesNotMatch(JSON.stringify(result), /never-project/);
  assert.deepEqual(calls, [{ binary: 'spogo', args: ['--engine', 'web', '--auth', 'oauth', '--no-input', '--json', 'queue', 'show'] }]);
  for (const value of [
    {}, { queue: null }, { queue: {} }, { queue: Array(101).fill(queue[0]) },
    { queue: [{ uri: 'https://example.test/episode', name: 'Not a Spotify item' }] },
    { queue: [null] }, { queue: [], currently_playing: { uri: queue[0].uri } },
  ]) {
    reading = value;
    await assert.rejects(client.execute(input), /Invalid Spotify queue/);
  }
  reading = { queue: [], currently_playing: queue[0] };
  assert.equal((await client.execute(input)).currentlyPlaying.type, 'episode');
  for (const change of [{ provider: 'sonos' }, { deviceId: 'sonos:office' }, { action: 'next' }]) {
    assert.throws(() => validateRequest({ ...input, ...change }));
  }
  assert.throws(() => projectMediaReceipt({ ...result, items: [{ ...result.items[0], type: 'track' }] }, input));
});
test('a null Spotify queue checks playback read-only and reports inactive with an unknown count, not an empty queue', async () => {
  const calls = [];
  let queue = { queue: null };
  let status = { is_playing: false, device: { id: '' } };
  let statusError;
  const client = createMediaClient({ run: async (binary, args) => {
    calls.push({ binary, args });
    if (args.at(-1) === 'status') {
      if (statusError) throw statusError;
      return JSON.stringify(status);
    }
    return JSON.stringify(queue);
  } });
  const input = { provider: 'spotify', operation: 'queue' };
  const result = projectMediaReceipt(await client.execute(input), input);
  assert.deepEqual(result, { provider: 'spotify', operation: 'queue', availability: 'inactive',
    checkedAt: result.checkedAt, currentlyPlaying: null, items: null });
  assert.deepEqual(calls.map(call => call.args.slice(6)), [['queue', 'show'], ['status']]);
  assert(calls.every(call => call.binary === 'spogo'));
  for (const change of [{ items: [] }, { currentlyPlaying: {} }, { availability: 'unknown' }]) {
    assert.throws(() => projectMediaReceipt({ ...result, ...change }, input), /Invalid native music receipt/);
  }
  for (const value of [
    { is_playing: true, device: { id: 'connect-device' } },
    { is_playing: false, device: { id: 'connect-device' } },
    { is_playing: false, device: {} }, { device: { id: '' } },
    { is_playing: false, device: { id: '' }, item: { name: 'Current episode' } },
  ]) {
    status = value;
    await assert.rejects(client.execute(input), /Invalid Spotify queue response/);
  }
  status = { is_playing: false, device: { id: '' } };
  statusError = new Error('Planted playback read failure');
  await assert.rejects(client.execute(input), /Planted playback read failure/);
  statusError = null;
  queue = { queue: [] };
  const before = calls.length;
  const empty = projectMediaReceipt(await client.execute(input), input);
  assert.equal(empty.availability, 'available');
  assert.deepEqual(empty.items, []);
  assert.equal(calls.length, before + 1, 'An explicit queue array needs no activity inference');
});
test('configured Google Cast uses native receiver authorization and direct verified volume without Home Assistant', async () => {
  const target = { id: '0123456789abcdef0123456789abcdef', name: 'Cast fixture',
    ip: '192.168.50.21', model: 'Nest Mini' };
  const deviceId = 'cast:' + target.id;
  const calls = [];
  let volume = 18;
  let muted = false;
  let playing = false;
  const client = createMediaClient({ castDevices: () => [target], wait: async () => {},
    run: async (binary, args) => {
      calls.push({ binary, args });
      if (binary.endsWith('python')) {
        const request = JSON.parse(args[1]);
        if (request.action === 'volume') volume = request.value;
        if (request.action === 'mute') muted = request.value;
        return JSON.stringify({ spotifyDeviceId: 'native-cast-connect', volume, muted });
      }
      if (args.includes('list')) return JSON.stringify([{ id: 'native-cast-connect',
        name: 'Cast fixture', is_active: playing, is_restricted: false, volume_percent: volume }]);
      if (args.includes('play')) playing = true;
      return JSON.stringify({ is_playing: playing, device: { id: 'native-cast-connect', volume_percent: volume } });
    } });
  const play = await client.execute({ provider: 'spotify', operation: 'control', action: 'play', deviceId, uri });
  assert.equal(play.status.deviceId, deviceId);
  assert.equal(play.devices.length, 1, 'Known receiver Connect identity does not duplicate the Cast target');
  assert.equal(projectMediaReceipt(play, { provider: 'spotify', operation: 'control' }).devices[0].kind, 'cast');
  assert(calls.some(call => call.binary.endsWith('python') && JSON.parse(call.args[1]).action === 'ensure'));
  assert(calls.some(call => call.binary === 'spogo' && call.args.includes('--device') && call.args.includes('native-cast-connect')));
  for (const [action, value] of [['volume', 23], ['mute', true]]) {
    const result = await client.execute({ provider: 'spotify', operation: 'control', action, deviceId, value });
    assert.equal(action === 'volume' ? result.status.volume : result.status.muted, value);
  }
  assert(calls.every(call => call.binary === 'spogo' || call.binary.endsWith('python')));
  for (const change of [{ ip: '8.8.8.8' }, { id: 'invalid' }, { model: '' }, { command: 'exec' }]) {
    assert.throws(() => validateCastDevices([{ ...target, ...change }]));
  }
  const broken = createMediaClient({ castDevices: () => [target], run: async binary => {
    if (binary.endsWith('python')) throw Error('Planted receiver failure');
    return '[]';
  } });
  await assert.rejects(broken.execute({ provider: 'spotify', operation: 'control', action: 'play', deviceId }),
    /Planted receiver failure/);
});
test('Sonos uses the configured private default with direct IP, never discovery or Home Assistant', async () => {
  const f = fixture();
  const result = await f.client.execute({ provider: 'sonos', operation: 'snapshot' });
  assert.equal(result.selectedDeviceId, 'office');
  assert.equal(result.status.title, 'A song');
  assert.equal(result.status.volume, 20);
  assert.deepEqual(result.devices.map(item => item.id), ['office']);
  assert(!JSON.stringify(result).includes('192.168'));
  assert(f.calls.every(call => call.binary === 'sonos' && call.args.includes('192.168.50.20')));
  assert(f.calls.every(call => !call.args.includes('discover') && !call.args.includes('--name')));
});
test('Sonos reports the actual TV, line-in or queue source without inventing track metadata or leaking URIs', async () => {
  for (const [uri, source] of [
    ['x-sonos-htastream:RINCON_FIXTURE:spdif', 'TV audio'],
    ['x-rincon-stream:RINCON_FIXTURE', 'Line-in'],
    ['x-rincon-queue:RINCON_FIXTURE#0', 'Sonos queue'],
    ['spotify:track:1NeLwFETswx8Fzxl2AFl91', 'Spotify on Sonos'],
    ['https://private.invalid/stream?credential=fixture', 'Sonos network stream'],
  ]) {
    const client = createMediaClient({ speakers: () => speakers, defaultSpeakerId: () => 'office',
      run: async binary => binary === 'spogo' ? '[]' : JSON.stringify({
        transport: { State: 'PLAYING' }, position: { TrackURI: uri }, volume: 20, mute: false,
      }),
    });
    const input = { provider: 'spotify', operation: 'snapshot' };
    const result = projectMediaReceipt(await client.execute(input), input);
    assert.equal(result.status.playing, true);
    assert.equal(result.status.title, '', 'a source name is not a fabricated song title');
    assert.equal(result.status.source, source);
    assert.doesNotMatch(JSON.stringify(result), /RINCON_FIXTURE|private\.invalid|credential/);
  }
  const track = projectStatus('sonos', { ...sonosStatus, position: { TrackURI: 'x-rincon-queue:fixture#0' } }, 'office');
  assert.equal(track.title, 'A song');
  assert.equal(track.artist, 'An artist');
  assert.equal(track.source, 'Sonos queue');
});
test('a transfer within one Sonos group fails before play/pause, using direct bounded topology evidence', async () => {
  const sourceUdn = 'RINCON_AAAAAAAA01400', targetUdn = 'RINCON_BBBBBBBB01400';
  const rooms = [...speakers, {id:'other',name:'Other',ip:'192.168.50.22'}];
  const calls = [];
  const client = createMediaClient({speakers:()=>rooms,
    run:async(binary,args)=>{
      calls.push(args);
      if(binary==='spogo')return '[]';
      return JSON.stringify({...sonosStatus,device:{udn:args.includes(rooms[1].ip)?targetUdn:sourceUdn},
        position:{TrackURI:'spotify:track:1NeLwFETswx8Fzxl2AFl91'}});
    },
    fetchImpl:async(url,options)=>{
      assert.equal(url,'http://192.168.50.22:1400/ZoneGroupTopology/Control');
      assert.equal(options.redirect,'error');
      assert.equal(options.method,'POST');
      return new Response(`<ZoneGroups><ZoneGroup Coordinator="${sourceUdn}"><ZoneGroupMember UUID="${sourceUdn}"/><ZoneGroupMember UUID="${targetUdn}"/></ZoneGroup></ZoneGroups>`);
    }});
  await assert.rejects(client.execute({provider:'spotify',operation:'control',action:'transfer',
    deviceId:'sonos:other',sourceDeviceId:'sonos:office'}),/already share a playback group/);
  assert(calls.every(args=>!args.includes('open')&&!args.includes('pause')));
});
test('Spotify searches use persistent OAuth, all categories and bounded pagination without leaking raw fields', async () => {
  for (const type of ['track', 'album', 'playlist', 'artist', 'episode', 'show']) {
    const f = fixture();
    if (type !== 'album') {
      const item = { uri: uri.replace(':album:', ':' + type + ':'), name: 'Result' };
      const result = projectSearch({ type, total: 1, offset: 0, items: [item] }, { type });
      assert.equal(result.items[0].type, type);
    } else {
      const result = await f.client.execute({ provider: 'spotify', operation: 'search', type, query: 'Discovery' });
      assert.equal(result.items[0].detail, 'Daft Punk');
      assert(!JSON.stringify(result).includes('never-project'));
      assert.deepEqual(f.calls[0].args, ['--engine', 'web', '--auth', 'oauth', '--no-input', '--json',
        'search', 'album', 'Discovery', '--limit', '10', '--offset', '0']);
      assert.equal(f.calls[0].options.env.XDG_CONFIG_HOME, path.join('/private/native', 'tool-config'));
    }
  }
  assert.throws(() => projectSearch({ type: 'album', total: 1, offset: 0, items: [] }, { type: 'album' }), /progress/);
  assert.throws(() => projectSearch({ type: 'album', total: 1, offset: 0, items: [{ name: 'x', uri: 'javascript:bad' }] },
    { type: 'album' }), /Invalid/);
  const placeholder = { id: '', uri: '', name: '', type: 'playlist' };
  const visible = { uri: uri.replace(':album:', ':playlist:'), name: 'Jazz' };
  const partial = projectSearch({ type: 'playlist', total: 4, offset: 0, items: [placeholder, visible, placeholder] }, { type: 'playlist' });
  assert.equal(partial.items.length, 1);
  assert.equal(partial.unavailableCount, 2);
  assert.equal(partial.nextOffset, 3, 'Pagination advances over raw Spotify slots, not just playable results');
});
test('Spotify lists Connect plus Sonos targets and defaults to Sonos even without an active Connect session', async () => {
  const f = fixture();
  const result = await f.client.execute({ provider: 'spotify', operation: 'snapshot' });
  assert.equal(result.selectedDeviceId, 'sonos:office');
  assert.deepEqual(result.devices.map(item => item.kind), ['spotify', 'sonos']);
  assert.equal(result.status.deviceId, 'sonos:office');
  assert.equal(result.status.title, 'A song');
  assert.deepEqual(f.calls.map(call => call.binary), ['spogo', 'sonos']);
  const connect = await f.client.execute({ provider: 'spotify', operation: 'snapshot', deviceId: 'connect-device' });
  assert.equal(connect.status.title, 'Music');
  assert.equal(connect.status.artist, 'Artist');
});
test('explicit controls execute once on the selected native target and require a real readback', async () => {
  for (const [provider, action, values, expected] of [
    ['sonos', 'volume', { value: 37 }, ['volume', 'set', '37']],
    ['sonos', 'mute', { value: true }, ['mute', 'on']],
    ['sonos', 'previous', {}, ['prev']],
    ['spotify', 'play', { uri }, ['open', uri]],
  ]) {
    const f = fixture();
    const result = await f.client.execute({ provider, operation: 'control', action,
      deviceId: provider === 'spotify' ? 'sonos:office' : 'office', ...values });
    assert.equal(result.accepted, true);
    const controls = f.calls.filter(call => call.binary === 'sonos' && call.args[0] !== 'status');
    assert.equal(controls.length, 1);
    assert.deepEqual(controls[0].args.slice(0, expected.length), expected);
    assert.equal(f.calls.at(-1).args[0], 'status');
  }
  const f = fixture();
  await f.client.execute({ provider: 'spotify', operation: 'control', action: 'play',
    deviceId: 'connect-device', uri });
  assert(f.calls.some(call => call.binary === 'spogo' && call.args.includes(uri)
    && call.args.includes('--device') && call.args.includes('connect-device')));
});
test('volume and mute cannot report success when the selected device ignores the command', async () => {
  const ignored = createMediaClient({ speakers: () => speakers, wait: async () => {},
    run: async () => JSON.stringify(sonosStatus) });
  await assert.rejects(ignored.execute({ provider: 'spotify', operation: 'control', action: 'volume',
    deviceId: 'sonos:office', value: 55 }), /Invalid Spotify devices/);
  await assert.rejects(ignored.execute({ provider: 'sonos', operation: 'control', action: 'volume',
    deviceId: 'office', value: 55 }), /did not confirm/);
  await assert.rejects(ignored.execute({ provider: 'sonos', operation: 'control', action: 'mute',
    deviceId: 'office', value: true }), /did not confirm/);
});
test('transfer resumes Connect and confirms Sonos track playback before pausing the source', async () => {
  const calls = [];
  let transferred = false;
  const connectClient = createMediaClient({ wait: async () => {}, run: async (binary, args) => {
    calls.push({ binary, args });
    if (args.includes('list')) return JSON.stringify(['source', 'target'].map(id => ({
      id, name: id, is_active: id === (transferred ? 'target' : 'source'), is_restricted: false,
    })));
    if (args.includes('set')) transferred = true;
    return JSON.stringify({ ...spotifyStatus, is_playing: transferred, device: { id: transferred ? 'target' : 'source' } });
  } });
  await connectClient.execute({ provider: 'spotify', operation: 'control', action: 'transfer', deviceId: 'target' });
  assert(calls.some(call => call.args.includes('set') && call.args.includes('target')));
  assert(calls.some(call => call.args.includes('play') && call.args.includes('--device')));
  calls.length = 0;
  const trackUri = uri.replace(':album:', ':track:');
  let opened = false;
  let sourcePlaying = true;
  const client = createMediaClient({ speakers: () => speakers, wait: async () => {}, run: async (binary, args) => {
    calls.push({ binary, args });
    if (binary === 'sonos') {
      if (args[0] === 'open') { assert.equal(args[1], trackUri); opened = true; }
      return JSON.stringify({ ...sonosStatus, position: { TrackURI: opened ? trackUri : 'x-sonos-htastream:' } });
    }
    if (args.includes('list')) return JSON.stringify([{ id: 'desktop', name: 'Desktop', is_active: true, is_restricted: false }]);
    if (args.includes('pause')) sourcePlaying = false;
    return JSON.stringify({ ...spotifyStatus, is_playing: sourcePlaying, device: { id: 'desktop' }, item: { uri: trackUri } });
  } });
  const result = await client.execute({ provider: 'spotify', operation: 'control', action: 'transfer',
    sourceDeviceId: 'desktop', deviceId: 'sonos:office' });
  assert.equal(result.accepted, true);
  assert.equal(result.status.playing, true);
  assert.deepEqual(calls.at(-2).args.slice(-3), ['pause', '--device', 'desktop']);
  assert.equal(calls.at(-1).args.at(-1), 'status', 'Source pause needs an actual readback');
  assert.equal(sourcePlaying, false);
  assert(calls.findIndex(call => call.binary === 'sonos' && call.args[0] === 'status')
    < calls.findIndex(call => call.args.includes('pause')));
  const count = calls.length;
  await assert.rejects(client.execute({ provider: 'spotify', operation: 'control', action: 'transfer',
    deviceId: 'sonos:office', sourceDeviceId: 'sonos:office' }), /different device/);
  assert.equal(calls.slice(count).filter(call => call.args[0] === 'open').length, 0);
});
test('website projection cannot expose native credentials, command output or private speaker addresses', async () => {
  const f = fixture();
  const input = { provider: 'sonos', operation: 'snapshot' };
  const raw = await f.client.execute(input);
  raw.token = 'private-token';
  raw.status.password = 'private-password';
  raw.devices[0].ip = '192.168.50.20';
  const projected = projectMediaReceipt(raw, input);
  assert(!JSON.stringify(projected).includes('private-token'));
  assert(!JSON.stringify(projected).includes('private-password'));
  assert(!JSON.stringify(projected).includes('192.168'));
  assert.throws(() => projectMediaReceipt({ ...raw, status: { ...raw.status, volume: 999 } }, input));
  assert.equal(projectMediaReceipt({ ...raw, status: { ...raw.status, artwork } }, input).status.artwork, artwork);
  for (const unsafe of ['http://192.168.50.20:1400/getaa', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,YmFk',
    'data:image/png;base64,' + Buffer.alloc(MAX_ARTWORK_BYTES + 1).toString('base64')]) {
    assert(!validArtwork(unsafe));
    assert.throws(() => projectMediaReceipt({ ...raw, status: { ...raw.status, artwork: unsafe } }, input));
  }
});
test('native album artwork allows only configured Sonos images or fixed Spotify sources and never follows redirects', async () => {
  const requests = [];
  const raw = { ...sonosStatus, nowPlaying: { ...sonosStatus.nowPlaying, album: 'An album' },
    albumArtURL: 'http://192.168.50.20:1400/getaa?s=1' };
  let source = raw;
  const client = createMediaClient({ speakers: () => speakers, defaultSpeakerId: () => 'office',
    run: async () => JSON.stringify(source),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response(png, { headers: { 'Content-Type': 'image/png' } });
    } });
  const input = { provider: 'sonos', operation: 'snapshot' };
  const result = await client.execute(input);
  assert.equal(result.status.artwork, artwork);
  assert.equal(result.status.album, 'An album');
  for (const host of ['i.scdn.co', 'mosaic.scdn.co', 'image-cdn-ak.spotifycdn.com', 'image-cdn-fa.spotifycdn.com']) {
    assert.equal(artworkUrl('https://' + host + '/image/current', speakers), 'https://' + host + '/image/current');
  }
  assert(!JSON.stringify(result).includes('192.168'));
  assert.equal(requests[0].options.redirect, 'error');
  assert.equal(requests[0].options.credentials, 'omit');
  await client.execute(input);
  assert.equal(requests.length, 1, 'The same album is cached, not downloaded by every poll');
  for (const url of ['http://127.0.0.1:1400/getaa', 'http://192.168.50.99:1400/getaa',
    'http://192.168.50.20:1400/private', 'http://192.168.50.20:80/getaa',
    'https://i.scdn.co.evil.invalid/image/a', 'https://user:secret@example.test/image/a', 'file:///private']) {
    assert.throws(() => artworkUrl(url, speakers));
    source = { ...raw, albumArtURL: url };
    const rejected = await client.execute(input);
    assert.equal(rejected.status.artwork, null);
    assert.match(rejected.status.artworkMessage, /unavailable/);
  }
  assert.equal(requests.length, 1, 'Untrusted artwork must never cause an outbound request');
  const credentialUrl = new URL('https://i.scdn.co/image/current');
  credentialUrl.username = 'fixture';
  assert.throws(() => artworkUrl(credentialUrl.href, speakers));
  source = { ...raw, albumArtURL: 'https://i.scdn.co/image/second' };
  const tool = await client.execute(input, undefined, () => {}, false);
  assert.equal(tool.status.artwork, null);
  assert.equal(requests.length, 1, 'AI calls skip artwork fetches and base64 model payloads');
});
test('Spotify artwork resolves the exact current URI without credentials and exposes bounded raster failures', async () => {
  const requests = [];
  const client = createMediaClient({ run: async (_binary, args) => JSON.stringify(args.includes('list')
    ? [{ id: 'connect-device', name: 'Desktop', is_active: true, is_restricted: false }]
    : { ...spotifyStatus, item: { ...spotifyStatus.item, uri: uri.replace(':album:', ':track:'), album: 'An album' } }),
  fetchImpl: async (url, options) => {
    requests.push({ url, options });
    return url.startsWith('https://open.spotify.com/oembed')
      ? Response.json({ thumbnail_url: 'https://image-cdn-fa.spotifycdn.com/image/current' })
      : new Response(png, { headers: { 'Content-Type': 'image/png' } });
  } });
  const input = { provider: 'spotify', operation: 'snapshot', deviceId: 'connect-device' };
  const result = await client.execute(input);
  assert.equal(result.status.artwork, artwork);
  assert.equal(result.status.album, 'An album');
  assert.equal(new URL(requests[0].url).searchParams.get('url'), 'https://open.spotify.com/track/2noRn2Aes5aoNVsU6iWThc');
  assert(requests.every(request => !request.options.headers && request.options.credentials === 'omit'));
  for (const response of [
    new Response(png, { status: 503, headers: { 'Content-Type': 'image/png' } }),
    new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }),
    new Response(Buffer.alloc(MAX_ARTWORK_BYTES + 1), { headers: { 'Content-Type': 'image/png' } }),
    new Response('not an image', { headers: { 'Content-Type': 'image/png' } }),
  ]) {
    const failing = createMediaClient({ speakers: () => speakers, defaultSpeakerId: () => 'office',
      run: async () => JSON.stringify({ ...sonosStatus, albumArtURL: 'https://i.scdn.co/image/current' }),
      fetchImpl: async () => response });
    const snapshot = await failing.execute({ provider: 'sonos', operation: 'snapshot' });
    assert.equal(snapshot.status.artwork, null);
    assert.match(snapshot.status.artworkMessage, /unavailable/);
    assert.equal(snapshot.status.playing, true, 'Artwork errors must not fabricate a playback failure');
  }
});
test('unknown/restricted devices, cancelled authority and failing commands never produce accepted controls', async () => {
  const f = fixture();
  await assert.rejects(f.client.execute({ provider: 'spotify', operation: 'control', action: 'play', deviceId: 'unknown' }), /unavailable/);
  assert(!f.calls.some(call => call.args.includes('play')));
  await assert.rejects(f.client.execute({ provider: 'spotify', operation: 'control', action: 'transfer', deviceId: 'sonos:office' }), /transfer/);
  f.fail();
  await assert.rejects(f.client.execute({ provider: 'sonos', operation: 'control', action: 'play', deviceId: 'office' }), /failure/);
  await assert.rejects(f.client.execute({ provider: 'sonos', operation: 'snapshot' }, undefined, () => { throw new Error('Stale authority'); }), /Stale/);
  await assert.rejects(f.client.execute({ provider: 'sonos', operation: 'snapshot' }, AbortSignal.abort()), /abort/i);
  assert.throws(() => projectStatus('sonos', { ...sonosStatus, volume: null }, 'office'), /Invalid/);
});
test('floating geometry is account-persisted for music and non-music widgets and stays bounded', async () => {
  const floating = { x: 20, y: 40, width: 360, height: 560 };
  const layout = { columns: { left: 1, right: 1 }, widgets: {
    spotify: { rail: 'right', column: 0, order: 0, minimized: false, removed: false, floating },
  } };
  assert.deepEqual(validateWidgetLayout(layout).widgets.spotify.floating, floating);
  const floatingSource = read('public/js/frost/floatingWidgets.js').replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '')
    + '\nexport { validFloatingWidget };';
  const { validFloatingWidget } = await import('data:text/javascript;base64,' + Buffer.from(floatingSource).toString('base64'));
  assert(validFloatingWidget(floating));
  for (const invalid of [{ ...floating, x: -1 }, { ...floating, height: 0 }, { ...floating, width: Infinity },
    { ...floating, command: 'exec' }]) {
    assert(!validFloatingWidget(invalid));
    assert.throws(() => validateWidgetLayout({ ...layout, widgets: { spotify: { ...layout.widgets.spotify, floating: invalid } } }));
  }
  assert.deepEqual(validateWidgetLayout({ ...layout, widgets: { clock: layout.widgets.spotify } }).widgets.clock.floating, floating);
});
test('HTTP music controls require authentication and reject body/route spoofing before invoking native gateway', async () => {
  const calls = [];
  let stopped = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = req.headers['x-test-auth'] ? { authenticated: true, username: 'fixture' } : {}; next(); });
  app.use('/api/frost/media', requireAuth, createMediaWidgetsRouter({
    connect: async () => ({ methods: ['snfx.media.execute'], stop() { stopped++; },
      async request(method, input) {
        calls.push({ method, input });
        if (input.operation === 'queue') return { provider: 'spotify', operation: 'queue', checkedAt: new Date().toISOString(),
          currentlyPlaying: null, items: [{ type: 'episode', uri: uri.replace(':album:', ':episode:'), name: 'Queued episode', detail: 'Podcast' }] };
        return { provider: input.provider,
        operation: input.operation, devices: [], status: { playing: false, state: 'No active device',
          deviceId: '', title: '', artist: '', volume: null, muted: null },
        selectedDeviceId: '', checkedAt: new Date().toISOString() }; } }),
    onError() {},
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/frost/media';
  async function request(route, body = {}, auth = true) {
    return fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json',
      ...(auth ? { 'X-Test-Auth': '1' } : {}) }, body: JSON.stringify(body) });
  }
  try {
    assert.equal((await request('/sonos/snapshot', {}, false)).status, 401);
    assert.equal((await request('/sonos/snapshot', { provider: 'spotify' })).status, 400);
    assert.equal((await request('/homeassistant/snapshot')).status, 400);
    assert.equal((await request('/sonos/snapshot')).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(stopped, 1);
    assert.equal((await request('/spotify/queue', {}, false)).status, 401);
    assert.equal((await request('/sonos/queue')).status, 400);
    const queued = await request('/spotify/queue');
    assert.equal(queued.status, 200);
    assert.match(queued.headers.get('cache-control'), /no-store/);
    assert.equal((await queued.json()).items[0].name, 'Queued episode');
    assert.deepEqual(calls.at(-1), { method: 'snfx.media.execute', input: { provider: 'spotify', operation: 'queue' } });
    const serverSource = read('server.js');
    assert.match(serverSource, /app\.use\('\/api\/frost\/media', requireAuth, verifyCsrfUnsafe/);
    const plugin = read('integrations/openclaw/snfx-media/index.mjs');
    assert.match(plugin, /context\.assertInvocationCurrent\(\)/);
    assert.match(plugin, /hasCurrentClientAuthority\(\)/);
    assert.match(plugin, /scope: 'operator.write'/);
    assert.match(plugin, /input\.deviceId = input\.provider === 'spotify' \? 'sonos:' \+ id : id/);
    assert.doesNotMatch(plugin, /homeassistant__|shell:\s*true|client.secret/i);
    const prompt = require('../lib/homeAssistantOpenclaw').homeAssistantRoutingSystemPrompt();
    assert.match(prompt, /belong to native Sonos\/Spotify skills, not Home Assistant/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('actual detach header control preserves placement and reversible reattachment for every widget', () => {
  const frost = read('public/js/frost/Frost.js');
  const handlerSource = frost.match(/^    function handleWidgetControl\(event\) \{[^]*?^    \}/m);
  assert(handlerSource, 'The shipped widget control handler must be extractable');
  for (const { id } of require('../lib/widgetCatalog').CATALOG) {
  const panel = { dataset: { widgetId: id, widgetColumn: '1' }, getAttribute: () => id,
    classList: { contains: () => false } };
  let detached = false;
  let saved = { [id]: { rail: 'right', column: 1, order: 4, minimized: false, removed: false } };
  let placed = 0;
  let persisted = 0;
  const geometry = { x: 40, y: 70, width: 360, height: 550 };
  const button = { dataset: { widgetAction: 'detach' }, closest: () => panel, focus() {} };
  const handler = new Function('deps', `
    const {panel,button,floatingWidgets,placeWidget,persistWidgetLayout}=deps;
    const widgetRail=()=>deps.saved[panel.dataset.widgetId].rail;
    let widgetPreferencesReady=true,savedWidgetLayout=deps.saved;
    const surface={addEventListener(){}},contextNotice={},catalogButton={focus(){}};
    const refreshWidgetColumns=()=>{},setWidgetMinimized=()=>{},removeWidget=()=>{};
    ${handlerSource[0]}
    return handleWidgetControl;
  `)({ panel, button, saved, floatingWidgets: { host: { addEventListener() {} },
    contains: () => detached, attach() { detached = true; }, release() { detached = false; }, geometry: () => geometry },
  placeWidget() { placed++; }, persistWidgetLayout() { persisted++; } });
  const event = { target: { closest: () => button } };
  handler(event);
  assert.equal(detached, true);
  assert.deepEqual(saved[id].floating, geometry);
  assert.equal(saved[id].rail, 'right');
  assert.equal(saved[id].column, 1);
  assert.equal(saved[id].order, 4);
  handler(event);
  assert.equal(detached, false);
  assert.equal(saved[id].floating, undefined);
  assert.equal(placed, 2);
  assert.equal(persisted, 2);
  }
});

class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this.value = ''; this.textContent = ''; }
  append(...nodes) { for (const node of nodes) { node.remove(); this.children.push(node); node.parent = this; } }
  appendChild(node) { this.append(node); return node; }
  prepend(...nodes) { for (const node of nodes.reverse()) { node.remove(); this.children.unshift(node); node.parent = this; } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this); this.parent = null; }
  insertBefore(node, before) { node.remove(); const index = this.children.indexOf(before); this.children.splice(index < 0 ? this.children.length : index, 0, node); node.parent = this; }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  removeAttribute(key) { delete this.attributes[key]; }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  querySelectorAll(selector) {
    const matches = node => selector.split(',').map(value => value.trim()).some(value =>
      value.startsWith('.') ? node.className?.split(' ').includes(value.slice(1)) : node.tagName === value);
    return this.children.flatMap(node => [...(matches(node) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  fire(name) { if (this.disabled) return; for (const fn of this.listeners[name] || []) fn({ preventDefault() {} }); }
}
const settle = () => new Promise(resolve => setTimeout(resolve, 10));
test('shared floating controller moves, touch-resizes, keyboard-resizes, clamps and cleans up real panels', async () => {
  class FloatingElement extends Element {
    style = {};
    scrollLeft = 0;
    scrollTop = 0;
    captures = new Set();
    className = '';
    classList = {
      contains: name => this.className.split(' ').includes(name),
      add: name => { this.className = [...new Set([...this.className.split(' '), name])].join(' ').trim(); },
      remove: name => { this.className = this.className.split(' ').filter(value => value !== name).join(' '); },
    };
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }
    matches(selector) {
      if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
      if (selector === '[data-floating-resize]') return Boolean(this.dataset.floatingResize);
      return selector === '[data-widget-action="detach"]' && this.dataset.widgetAction === 'detach';
    }
    closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) || null; }
    querySelector(selector) {
      return this.children.find(child => child.matches(selector)) || this.children.map(child => child.querySelector(selector)).find(Boolean) || null;
    }
    removeEventListener(name, listener) { this.listeners[name] = (this.listeners[name] || []).filter(fn => fn !== listener); }
    setPointerCapture(id) { this.captures.add(id); }
    hasPointerCapture(id) { return this.captures.has(id); }
    releasePointerCapture(id) { this.captures.delete(id); }
    get offsetWidth() { return parseFloat(this.style.width) || 360; }
    get offsetHeight() { return parseFloat(this.style.height) || 280; }
    getBoundingClientRect() {
      return { left: parseFloat(this.style.left) || 25, top: parseFloat(this.style.top) || 30,
        width: this.offsetWidth * (this.visualScale || 1), height: this.offsetHeight * (this.visualScale || 1) };
    }
  }
  let observed;
  const pending = new Map();
  let timerId = 0;
  class Observer {
    constructor(callback) { this.callback = callback; observed = this; }
    observe(panel) { this.panel = panel; }
    unobserve(panel) { assert.equal(panel, this.panel); this.panel = null; }
  }
  const iconSource = read('public/js/frost/resizeIcon.js').replace(/^export /gm, '');
  const widgetIconSource = read('public/js/frost/widgetIcons.js').replace(/^export /gm, '');
  const create = new Function('ResizeObserver', 'setTimeout', 'clearTimeout', 'resizeIcon', 'widgetIcon',
    read('public/js/frost/floatingWidgets.js').replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '')
      + ';return createFloatingWidgets;')(
    Observer, fn => { pending.set(++timerId, fn); return timerId; }, id => pending.delete(id),
    new Function(`${iconSource};return resizeIcon;`)(),
    new Function(`${widgetIconSource};return widgetIcon;`)());
  const window = new FloatingElement('window');
  window.innerWidth = 1000; window.innerHeight = 800;
  const document = { body: new FloatingElement('body'), createElement: tag => new FloatingElement(tag),
    createElementNS: (_namespace, tag) => new FloatingElement(tag) };
  let changes = 0;
  const floating = create({ document, window, onChange: () => { changes++; } });
  const panel = new FloatingElement('section');
  const heading = new FloatingElement('h2'); heading.className = 'frost-cc-widget-heading';
  const detach = new FloatingElement('button'); detach.dataset.widgetAction = 'detach';
  panel.append(heading, detach);
  floating.attach(panel);
  floating.sync(true);
  assert.deepEqual(floating.geometry(panel), { x: 25, y: 30, width: 360, height: 280 });
  const handle = panel.querySelector('[data-floating-resize]');
  assert(handle && handle.attributes['aria-label']);
  const dispatch = (name, target, values = {}, node = floating.host) => {
    const event = { target, button: 0, pointerId: 7, clientX: 0, clientY: 0,
      preventDefault() {}, stopPropagation() {}, ...values };
    for (const listener of node.listeners[name] || []) listener(event);
  };
  dispatch('pointerdown', handle, { clientX: 300, clientY: 200 });
  dispatch('pointermove', handle, { clientX: 480.3, clientY: 300.7 });
  dispatch('pointerup', handle);
  assert.deepEqual(floating.geometry(panel), { x: 25, y: 30, width: 540, height: 381 });
  assert.equal(changes, 1);
  panel.scrollTop = 150;
  dispatch('scroll', panel, { currentTarget: panel }, panel);
  assert.equal(handle.style.transform, 'translate(0px, 150px)', 'the resize affordance stays accessible while content scrolls');
  dispatch('keydown', handle, { key: 'ArrowRight' });
  assert.equal(floating.geometry(panel).width, 560);
  dispatch('keydown', heading, { key: 'ArrowDown', altKey: true, shiftKey: true });
  assert.equal(floating.geometry(panel).height, 401);
  dispatch('pointerdown', heading);
  dispatch('pointermove', heading, { clientX: 10000, clientY: -10000 });
  dispatch('pointerup', heading);
  assert.deepEqual(floating.geometry(panel), { x: 440, y: 0, width: 560, height: 401 });
  window.innerWidth = 320; window.innerHeight = 400;
  dispatch('resize', window, {}, window);
  assert.deepEqual(floating.geometry(panel), { x: 16, y: 0, width: 304, height: 384 });
  detach.disabled = true;
  dispatch('keydown', handle, { key: 'ArrowLeft' });
  assert.equal(floating.geometry(panel).width, 304, 'disabled editing cannot resize');
  detach.disabled = false;
  panel.visualScale = 1.25;
  const beforeZoomedObservation = floating.geometry(panel);
  for (let i = 0; i < 10; i++) observed.callback([{ target: panel }]);
  assert.deepEqual(floating.geometry(panel), beforeZoomedObservation,
    'visual dashboard zoom must not feed back into saved CSS-pixel size');
  panel.style.width = '280px';
  observed.callback([{ target: panel }]);
  assert(pending.size > 0);
  dispatch('pointerdown', handle);
  floating.release(panel);
  assert.equal(handle.hasPointerCapture(7), false);
  assert.equal(panel.querySelector('[data-floating-resize]'), null);
  panel.remove();
  const count = changes;
  for (const fn of pending.values()) fn();
  assert.equal(changes, count, 'a released panel cannot save late geometry');
  assert.equal(panel.style.width, '');
  assert.equal(detach.attributes['aria-label'], 'Detach widget');
});

test('real Spotify widget loads playlists by default and applies slider changes without duplicate actions', async () => {
  const { createMediaWidget } = await import('data:text/javascript;base64,' + Buffer.from(read('public/js/frost/mediaWidgets.js')).toString('base64'));
  const calls = [];
  const previousWindow = global.window;
  global.window = { SNFXTime: require('../public/utils/siteTime') };
  let fail = false;
  let pending = null;
  const widget = createMediaWidget('spotify', { document: { createElement: tag => new Element(tag),
    createElementNS: (_namespace, tag) => new Element(tag) },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      const operation = url.split('/').at(-1);
      calls.push({ operation, body });
      if (pending) await pending;
      if (fail) return new Response(JSON.stringify({ message: 'Planted native failure' }), { status: 502 });
      return new Response(JSON.stringify(operation === 'search' || operation === 'library'
        ? { provider: 'spotify', operation, items: [{ uri: uri.replace(':album:', ':' + body.type + ':'),
          type: body.type, name: 'Found music', detail: 'An artist' }], nextOffset: null }
        : { provider: 'spotify', operation, devices: [{ id: 'sonos:office', name: 'Office', kind: 'sonos',
          active: true, restricted: false, volume: null }], selectedDeviceId: 'sonos:office',
          status: { playing: true, state: 'Playing', title: 'Music', artist: 'Artist', album: 'An album', artwork, volume: 20, muted: null },
          checkedAt: new Date().toISOString(), accepted: operation === 'control' }));
    } });
  try {
    widget.start();
    await settle();
    assert.deepEqual(calls.slice(0, 2).map(call => call.operation), ['snapshot', 'library']);
    assert.deepEqual(calls[1].body, { type: 'playlist', offset: 0 });
    assert.equal(calls.some(call => call.operation === 'search'), false);
    const panel = widget.element;
    const libraryBody = panel.querySelectorAll('.frost-media-library-body')[0];
    const minimize = panel.querySelectorAll('button').find(button => button.title === 'Expand music library');
    const beforeMinimize = calls.length;
    assert.equal(libraryBody.hidden, true);
    assert.equal(minimize.getAttribute('aria-expanded'), 'false');
    assert.equal(minimize.getAttribute('aria-label'), 'Expand music library');
    assert.equal(!!panel.querySelectorAll('.frost-media-now')[0].hidden, false);
    minimize.fire('click');
    assert.equal(libraryBody.hidden, false);
    assert.equal(minimize.getAttribute('aria-expanded'), 'true');
    assert.equal(minimize.title, 'Minimize music library');
    minimize.fire('click');
    assert.equal(libraryBody.hidden, true);
    assert.equal(minimize.getAttribute('aria-expanded'), 'false');
    assert.equal(minimize.title, 'Expand music library');
    minimize.fire('click');
    assert.equal(libraryBody.hidden, false);
    assert.equal(calls.length, beforeMinimize, 'Library minimization never changes playback or makes native calls');
    const cover = panel.querySelectorAll('img')[0];
    assert.equal(cover.getAttribute('src'), artwork);
    assert.equal(cover.hidden, false);
    assert.equal(cover.alt, 'Album cover for An album');
    assert.equal(panel.dataset.animating, 'true');
    cover.fire('error');
    assert.equal(cover.hidden, true);
    assert(panel.querySelectorAll('.frost-media-help').some(item => /could not be displayed/.test(item.textContent)));
    await widget.refresh();
    assert.equal(cover.hidden, false);
    for (const button of panel.querySelectorAll('.frost-media-icon-button')) {
      assert(button.attributes['aria-label']);
      assert.equal(button.textContent, '');
      assert.equal(button.querySelectorAll('svg').length, 1);
    }
    const form = panel.querySelectorAll('form')[0];
    const query = form.querySelectorAll('input')[0];
    const type = form.querySelectorAll('select')[0];
    query.value = 'Discovery';
    type.value = 'album';
    form.fire('submit'); await settle();
    assert.deepEqual(calls.at(-1), { operation: 'search', body: { query: 'Discovery', type: 'album', offset: 0 } });
    const results = panel.querySelectorAll('.frost-media-results')[0];
    assert.equal(results.children.length, 1);
    let release;
    pending = new Promise(resolve => { release = resolve; });
    results.querySelectorAll('button')[0].fire('click');
    results.querySelectorAll('button')[0].fire('click');
    await settle();
    assert.equal(calls.filter(call => call.operation === 'control').length, 1);
    assert.deepEqual(calls.at(-1).body, { action: 'play', deviceId: 'sonos:office', uri });
    release(); pending = null; await settle();
    const volumeRow = panel.querySelectorAll('.frost-media-volume')[0];
    const volume = volumeRow.querySelectorAll('input')[0];
    const volumeHeading = volumeRow.querySelectorAll('.frost-media-volume-heading')[0];
    const volumeValue = volumeRow.querySelectorAll('output')[0];
    assert.equal(volumeHeading.children[0].textContent, 'Volume');
    assert.equal(volumeHeading.children[1], volumeValue);
    assert.equal(volumeValue.textContent, '20%');
    assert.equal(volumeRow.querySelectorAll('label')[0].children[1], volume);
    volume.value = '38'; volume.fire('input');
    assert.equal(volumeValue.textContent, '38%');
    assert.equal(calls.filter(call => call.operation === 'control').length, 1, 'Drag input only previews; release commits');
    volume.fire('change'); await settle();
    assert.equal(calls.at(-1).body.action, 'volume');
    assert.equal(calls.at(-1).body.value, 38);
    assert.equal(panel.querySelectorAll('button').some(button => button.title === 'Set volume'), false);
    panel.querySelectorAll('.frost-media-library-tabs')[0].querySelectorAll('button')[1].fire('click'); await settle();
    assert.deepEqual(calls.at(-1), { operation: 'library', body: { type: 'album', offset: 0 } });
    type.value = 'playlist'; query.value = 'Jazz'; form.fire('submit'); await settle();
    assert.equal(calls.at(-1).body.type, 'playlist');
    fail = true;
    results.querySelectorAll('button')[0].fire('click'); await settle();
    assert.equal(panel.querySelectorAll('.frost-media-message')[0].textContent, 'Planted native failure');
    widget.clear();
    assert.equal(cover.getAttribute('src'), null);
    assert.equal(cover.hidden, true);
    assert.equal(panel.dataset.animating, 'false');
    widget.render({ devices: [], status: { title: 'A song', artist: '', playing: false, state: 'Paused',
      volume: null, artwork: 'https://evil.invalid/art.png' }, checkedAt: new Date().toISOString() });
    assert.equal(cover.getAttribute('src'), null, 'The browser never requests raw/native artwork URLs');
    assert.equal(panel.dataset.animating, 'false');
    widget.render({ devices: [], status: { title: '', source: 'TV audio', artist: '', playing: true, state: 'PLAYING',
      volume: 20 }, checkedAt: new Date().toISOString() });
    assert.equal(panel.querySelectorAll('.frost-media-track-title')[0].textContent, 'TV audio');
    widget.clear();
    assert.equal(results.children.length, 0);
    assert.equal(panel.querySelectorAll('select')[0].children.length, 0);
    assert.equal(query.value, '');
  } finally {
    widget.stop();
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
  }
});
test('music widget and Reader play locally through the shared browser adapter without sending local IDs or accounts to native controls', async () => {
  const { createMediaWidget } = await import('data:text/javascript;base64,' + Buffer.from(read('public/js/frost/mediaWidgets.js')).toString('base64'));
  const previousWindow = global.window;
  global.window = { SNFXTime: require('../public/utils/siteTime') };
  try {
    for (const reader of [false, true]) {
      const nativeCalls = [];
      const browserCalls = [];
      let connected = false;
      let playing = false;
      let subscription;
      const browserPlayer = {
        subscribe(callback) { subscription = callback; return () => { subscription = null; }; },
        async connect() { browserCalls.push('connect'); connected = true; return true; },
        async disconnect() { connected = false; },
        reset() { connected = false; },
        async snapshot() { return { connected, status: { playing, state: playing ? 'Playing' : 'Paused', title: 'Local song',
          artist: 'Local artist', volume: 35, muted: false, uri: 'spotify:track:' + 'a'.repeat(22) } }; },
        async control(action, values) { browserCalls.push({ action, values }); if (action === 'play') playing = true; },
        async request(operation) {
          browserCalls.push(operation);
          return { provider: 'spotify', operation, availability: 'available', currentlyPlaying: null,
            items: operation === 'queue' ? [{ name: 'Local episode', type: 'episode' }]
              : [{ name: 'Local playlist', type: 'playlist', uri }], nextOffset: null };
        },
      };
      const widget = createMediaWidget('spotify', { reader, browserPlayer,
        document: { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag) },
        fetch: async (url, init) => {
          const operation = url.split('/').at(-1);
          nativeCalls.push({ operation, body: JSON.parse(init.body) });
          return new Response(JSON.stringify(operation === 'library' || operation === 'queue'
            ? { provider: 'spotify', operation, items: [], nextOffset: null }
            : { provider: 'spotify', operation, devices: [{ id: 'sonos:office', name: 'Office', kind: 'sonos',
              restricted: false }], selectedDeviceId: 'sonos:office', status: { state: 'Paused', playing: false, volume: 20 },
              checkedAt: new Date().toISOString() }));
        } });
      try {
        widget.start();
        await settle();
        assert.deepEqual(browserCalls, [], 'opening either surface never authorizes or plays automatically');
        const panel = widget.element;
        const select = panel.querySelectorAll('select')[0];
        assert(select.children.some(option => option.value === 'browser:local'));
        const before = nativeCalls.length;
        panel.querySelectorAll('button').find(button => button.title === 'Connect Spotify on this device').fire('click');
        await settle();
        assert.equal(select.value, 'browser:local');
        assert.equal(nativeCalls.length, before, 'local connection and initial library/queue stay with the browser account');
        assert(browserCalls.includes('library'));
        const localResults = panel.querySelectorAll('.frost-media-results').at(-1);
        assert.equal(localResults.children[0].querySelectorAll('strong')[0].textContent, 'Local playlist');
        assert.equal(panel.querySelectorAll('button').find(button => button.title.startsWith('Choose music and press Play')).disabled, true);
        localResults.querySelectorAll('button')[0].fire('click');
        await settle();
        assert.deepEqual(browserCalls.find(call => call.action === 'play'), { action: 'play', values: { uri } });
        assert.equal(panel.dataset.playing, 'true');
        assert.equal(nativeCalls.length, before);
        if (reader) {
          const queue = panel.querySelectorAll('ol')[0];
          assert.equal(queue.children[0].querySelectorAll('strong')[0].textContent, 'Local episode');
        }
        widget.stop();
        assert.equal(subscription, null, 'hidden surfaces unsubscribe without stopping the shared player');
        widget.clear();
        assert.equal(connected, false, 'logout clears the SDK');
        assert.equal(select.children.length, 0);
      } finally { widget.stop(); }
    }
  } finally {
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
  }
});
test('Reader shares Sonos controls and refreshes the real Spotify queue, never confusing unavailable with empty', async () => {
  const { createMediaWidget } = await import('data:text/javascript;base64,' + Buffer.from(read('public/js/frost/mediaWidgets.js')).toString('base64'));
  const previousWindow = global.window;
  global.window = { SNFXTime: require('../public/utils/siteTime') };
  const calls = [];
  let queueFailed = false, snapshotFailed = false, queueInactive = false;
  let queue = [1, 2, 3].map(number => ({ name: 'Queued episode ' + number, detail: 'Podcast', type: 'episode',
    uri: 'spotify:episode:' + String(number).repeat(22) }));
  let release;
  let pending;
  const widget = createMediaWidget('spotify', { reader: true,
    document: { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag) },
    fetch: async (url, init) => {
      const operation = url.split('/').at(-1), body = JSON.parse(init.body);
      calls.push({ operation, body });
      if (operation === 'queue' && pending) await pending;
      if (operation === 'queue' && queueFailed || operation === 'snapshot' && snapshotFailed) {
        return new Response(JSON.stringify({ message: 'Planted native failure' }), { status: 502 });
      }
      return Response.json(operation === 'queue' ? { provider: 'spotify', operation,
        availability: queueInactive ? 'inactive' : 'available',
        currentlyPlaying: null, items: queueInactive ? null : queue } : operation === 'library'
        ? { provider: 'spotify', operation, items: [], nextOffset: null }
        : { provider: 'spotify', operation, devices: [{ id: 'sonos:office', name: 'Office', kind: 'sonos',
          active: true, restricted: false, volume: 20 }], selectedDeviceId: 'sonos:office',
          status: { playing: false, state: 'Paused', title: 'Episode', volume: 20, muted: false },
          checkedAt: new Date().toISOString(), accepted: operation === 'control' });
    } });
  const panel = widget.element;
  try {
    widget.start(); await settle();
    assert.deepEqual(calls.map(call => call.operation), ['snapshot', 'queue', 'library']);
    assert.equal(panel.querySelectorAll('select')[0].value, 'sonos:office');
    assert.equal(panel.querySelectorAll('select')[1].value, 'episode');
    assert.equal(panel.querySelectorAll('.frost-media-library-body')[0].hidden, false);
    const items = panel.querySelectorAll('ol')[0];
    assert.deepEqual(items.children.map(row => row.children[0].children[0].textContent),
      ['Queued episode 1', 'Queued episode 2', 'Queued episode 3']);
    const refresh = panel.querySelectorAll('button').find(button => button.title === 'Refresh playback, devices and Spotify queue');
    assert(refresh && !refresh.disabled);
    const volume = panel.querySelectorAll('input')[0];
    volume.value = '32'; volume.fire('change'); await settle();
    assert.deepEqual(calls.find(call => call.operation === 'control').body,
      { action: 'volume', deviceId: 'sonos:office', value: 32 });
    queue = [queue[0]];
    refresh.fire('click'); await settle();
    assert.equal(items.children.length, 1);
    queueFailed = true;
    await widget.refresh();
    assert.equal(items.children.length, 0);
    assert(panel.querySelectorAll('.frost-media-help').some(node => /Spotify queue unavailable: Planted native failure/.test(node.textContent)));
    assert.equal(refresh.disabled, false);
    queueFailed = false; snapshotFailed = true;
    await widget.refresh();
    assert.equal(items.children.length, 1, 'Spotify queue stays readable when a Sonos snapshot fails');
    queueInactive = true;
    await widget.refresh();
    assert.equal(items.children.length, 0, 'Inactive state clears previously displayed queue entries');
    assert(panel.querySelectorAll('.frost-media-help').some(node =>
      /no active playback session.*unavailable, not empty/.test(node.textContent)));
    assert(!panel.querySelectorAll('.frost-media-help').some(node => /No upcoming items/.test(node.textContent)));
    queueInactive = false; queue = [];
    await widget.refresh();
    assert(panel.querySelectorAll('.frost-media-help').some(node => /No upcoming items/.test(node.textContent)));
    queue = [{ name: 'Episode after reconnect', type: 'episode', uri: 'spotify:episode:' + '4'.repeat(22) }];
    await widget.refresh();
    assert.equal(items.children.length, 1, 'An active queue replaces the inactive notice on refresh');
    assert(!panel.querySelectorAll('.frost-media-help').some(node => /no active playback session/.test(node.textContent)));
    assert(calls.filter(call => call.operation === 'control').every(call => call.body.action === 'volume'),
      'refresh never starts playback or changes either queue');
    snapshotFailed = false;
    pending = new Promise(resolve => { release = resolve; });
    const refreshing = widget.refresh(); await settle();
    widget.clear(); release(); await refreshing;
    assert.equal(items.children.length, 0, 'a late queue result cannot reappear after logout or unmount');
    assert.equal(refresh.disabled, true);
  } finally {
    release?.(); widget.clear();
    if (previousWindow === undefined) delete global.window; else global.window = previousWindow;
  }
});
