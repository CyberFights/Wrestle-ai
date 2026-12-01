'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createVoiceRouter, sanitizeForSpeech } = require('../voiceRoutes');

const token = 'a-secure-test-token-123456789';
const calls = [];
let failure = false;
const fakeFetch = async (url, options) => {
  calls.push({ url, options });
  if (failure) return { ok: false, status: 401, text: async () => 'secret key and provider details' };
  if (url.includes('speech-to-text')) return { ok: true, json: async () => ({ text: ' Hello Jax. ' }) };
  return { ok: true, arrayBuffer: async () => Buffer.from('fake-mp3') };
};
const app = express();
app.use(express.json());
app.use('/voice', createVoiceRouter({ env: { ELEVENLABS_API_KEY: 'private-eleven-key', VOICE_API_TOKEN: token, ELEVENLABS_VOICE_ID: 'jax-voice' }, fetchImpl: fakeFetch }));
app.use('/disabled', createVoiceRouter({ env: { ELEVENLABS_API_KEY: 'private-eleven-key' }, fetchImpl: fakeFetch }));
let server, base;
before(async () => { server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => new Promise(resolve => server.close(resolve)));
const auth = { Authorization: `Bearer ${token}` };

test('voice endpoints fail closed without configuration or authorization', async () => {
  const disabled = await fetch(`${base}/disabled/tts`, { method: 'POST', headers: auth });
  assert.equal(disabled.status, 503);
  const denied = await fetch(`${base}/voice/tts`, { method: 'POST', headers: { Authorization: 'Bearer incorrect' } });
  assert.equal(denied.status, 401);
  assert.equal(calls.length, 0);
});

test('TTS uses configured Jax voice, model and settings and returns audio', async () => {
  const response = await fetch(`${base}/voice/tts`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Hello **Jax**!', voiceId: 'other' }) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /audio\/mpeg/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(await response.text(), 'fake-mp3');
  const call = calls.at(-1);
  assert.match(call.url, /jax-voice/);
  assert.equal(call.options.headers['xi-api-key'], 'private-eleven-key');
  assert.deepEqual(JSON.parse(call.options.body), { text: 'Hello Jax !', model_id: 'eleven_turbo_v2_5', voice_settings: { stability: 0.42, similarity_boost: 0.78, style: 0.3, use_speaker_boost: true } });
  assert.equal(sanitizeForSpeech('test https://example.com'), 'test');
});

test('STT forwards audio as ElevenLabs Scribe multipart and returns text', async () => {
  const form = new FormData();
  form.append('file', new Blob(['audio bytes'], { type: 'audio/webm' }), 'clip.webm');
  const response = await fetch(`${base}/voice/stt`, { method: 'POST', headers: auth, body: form });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: 'Hello Jax.' });
  const call = calls.at(-1);
  assert.equal(call.options.body.get('model_id'), 'scribe_v2');
  assert.equal(call.options.body.get('file').name, 'speech.webm');
  assert.equal(await call.options.body.get('file').text(), 'audio bytes');
});

test('invalid inputs are rejected and provider errors never leak details', async () => {
  const beforeCalls = calls.length;
  let res = await fetch(`${base}/voice/tts`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'a'.repeat(2501) }) });
  assert.equal(res.status, 400);
  const form = new FormData();
  form.append('file', new Blob(['bad'], { type: 'text/plain' }), 'test.txt');
  res = await fetch(`${base}/voice/stt`, { method: 'POST', headers: auth, body: form });
  assert.equal(res.status, 400);
  assert.equal(calls.length, beforeCalls);
  failure = true;
  try {
    res = await fetch(`${base}/voice/tts`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'hello' }) });
    assert.equal(res.status, 502);
    assert.doesNotMatch(await res.text(), /secret|private-eleven-key/);
  } finally { failure = false; }
});

test('audio upload size is limited before calling the provider', async () => {
  const beforeCalls = calls.length;
  const form = new FormData();
  form.append('file', new Blob([Buffer.alloc(10 * 1024 * 1024 + 1)], { type: 'audio/webm' }), 'large.webm');
  const res = await fetch(`${base}/voice/stt`, { method: 'POST', headers: auth, body: form });
  assert.equal(res.status, 413);
  assert.equal(calls.length, beforeCalls);
});

test('STT returns safe diagnostic categories and upstream status without provider content', async () => {
  const statuses = [401, 403, 402, 422, 429, 503];
  const codes = ['provider_auth', 'provider_auth', 'provider_billing', 'provider_request', 'provider_rate_limit', 'provider_unavailable'];
  const app2 = express();
  let upstreamStatus = 401;
  app2.use('/voice', createVoiceRouter({
    env: { ELEVENLABS_API_KEY: 'super-secret', VOICE_API_TOKEN: token },
    fetchImpl: async () => ({ ok: false, status: upstreamStatus, text: async () => 'sensitive audio transcript or secret' })
  }));
  const server2 = app2.listen(0, '127.0.0.1');
  await new Promise(resolve => server2.once('listening', resolve));
  const endpoint = `http://127.0.0.1:${server2.address().port}/voice/stt`;
  try {
    for (let i = 0; i < statuses.length; i++) {
      upstreamStatus = statuses[i];
      const form = new FormData(); form.append('file', new Blob(['audio'], { type: 'audio/wav' }), 'audio.wav');
      const response = await fetch(endpoint, { method: 'POST', headers: auth, body: form });
      assert.equal(response.status, 502);
      const result = await response.json();
      assert.equal(result.code, codes[i]);
      assert.equal(result.upstream_status, statuses[i]);
      assert.doesNotMatch(JSON.stringify(result), /super-secret|sensitive audio transcript/);
    }
  } finally { await new Promise(resolve => server2.close(resolve)); }
});

test('STT distinguishes timeout, network and malformed responses', async () => {
  const app2 = express();
  let mode = 'timeout';
  app2.use('/voice', createVoiceRouter({ env: { ELEVENLABS_API_KEY: 'key', VOICE_API_TOKEN: token }, fetchImpl: async () => {
    if (mode === 'timeout') throw Object.assign(new Error('private'), { name: 'TimeoutError' });
    if (mode === 'network') throw new Error('private');
    return { ok: true, json: async () => { throw new Error('secret'); } };
  } }));
  const server2 = app2.listen(0, '127.0.0.1');
  await new Promise(resolve => server2.once('listening', resolve));
  try {
    for (const [scenario, expected] of [['timeout', 'provider_timeout'], ['network', 'provider_connection'], ['bad-json', 'provider_invalid_response']]) {
      mode = scenario;
      const form = new FormData(); form.append('file', new Blob(['audio'], { type: 'audio/wav' }), 'audio.wav');
      const response = await fetch(`http://127.0.0.1:${server2.address().port}/voice/stt`, { method: 'POST', headers: auth, body: form });
      assert.equal(response.status, 502);
      const body = await response.json();
      assert.equal(body.code, expected);
      assert.doesNotMatch(JSON.stringify(body), /private|secret/);
    }
  } finally { await new Promise(resolve => server2.close(resolve)); }
});

test('expressive models add a conservative direction and preserve inline tags', () => {
  const { prepareSpeech } = require('../voiceRoutes');
  assert.equal(prepareSpeech('How are you?', 'eleven_v3'), '[curious] How are you?');
  assert.equal(prepareSpeech('That is wonderful!', 'eleven_v4_turbo'), '[excited] That is wonderful!');
  assert.equal(prepareSpeech('[whispers] Quiet. [laughs] Hello!', 'eleven_v3'), '[whispers] Quiet. [laughs] Hello!');
  assert.equal(prepareSpeech('[whispering, nervous] Quiet.', 'eleven_v4'), '[whispering, nervous] Quiet.');
  assert.equal(prepareSpeech('How are you?', 'eleven_turbo_v2_5'), 'How are you?');
  assert.equal(prepareSpeech('[laughs] Hello!', 'eleven_turbo_v2_5'), 'Hello!');
  assert.equal(prepareSpeech('a'.repeat(2499) + '?', 'eleven_v3').length, 2500);
});

test('TTS passes tagged text to an expressive ElevenLabs model', async () => {
  const app2 = express(); app2.use(express.json());
  let payload;
  app2.use('/voice', createVoiceRouter({ env: { ELEVENLABS_API_KEY: 'key', VOICE_API_TOKEN: token, ELEVENLABS_VOICE_ID: 'voice', ELEVENLABS_MODEL: 'eleven_v3' }, fetchImpl: async (_url, options) => {
    payload = JSON.parse(options.body);
    return { ok: true, arrayBuffer: async () => Buffer.from('audio') };
  } }));
  const server2 = app2.listen(0, '127.0.0.1');
  await new Promise(resolve => server2.once('listening', resolve));
  try {
    const url = `http://127.0.0.1:${server2.address().port}/voice/tts`;
    const send = text => fetch(url, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    assert.equal((await send('How are you?')).status, 200);
    assert.equal(payload.text, '[curious] How are you?');
    assert.equal(payload.model_id, 'eleven_v3');
    assert.equal((await send('[laughs]')).status, 400);
  } finally { await new Promise(resolve => server2.close(resolve)); }
});
