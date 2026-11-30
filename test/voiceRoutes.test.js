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
