'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createDiscordVoiceBot, wavFromPcm, voiceMemoryId, apiBase } = require('../discordVoice');

test('voice audio is encoded as a proper PCM WAV and memory IDs are per user and channel', () => {
  const wav = wavFromPcm(Buffer.alloc(384));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(40), 384);
  const id = voiceMemoryId('guild', 'channel', 'user');
  assert.equal(id, voiceMemoryId('guild', 'channel', 'user'));
  assert.notEqual(id, voiceMemoryId('guild', 'channel', 'other'));
  assert.notEqual(id, voiceMemoryId('guild', 'other', 'user'));
  assert.notEqual(id, 'user');
});

test('backend URL requires HTTPS unless using localhost', () => {
  assert.equal(apiBase('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080');
  assert.equal(apiBase('https://example.com'), 'https://example.com');
  assert.throws(() => apiBase('http://example.com'));
  assert.throws(() => apiBase('https://user:pass@example.com'));
});

test('Discord voice requires explicit per-speaker consent and clears it when they leave', async () => {
  const client = new EventEmitter();
  const members = new Map([['user1', { voice: { channelId: 'chan' } }], ['user2', { voice: { channelId: 'chan' } }]]);
  client.guilds = { cache: new Map([['guild', { members: { cache: members } }]]) };
  const connection = new EventEmitter();
  let subscriptions = 0;
  connection.receiver = { speaking: new EventEmitter(), subscribe() { subscriptions++; throw Error('unexpected capture'); } };
  connection.subscribe = () => {}; connection.destroy = () => {};
  const player = new EventEmitter(); player.stop = () => {};
  const voice = { joinVoiceChannel: () => connection, createAudioPlayer: () => player, entersState: async () => {} };
  const bot = createDiscordVoiceBot({ client, config: { voiceToken: 'test', apiUrl: 'http://localhost:8080' }, voice });
  function interaction(userId, action) {
    return {
      isChatInputCommand: () => true, commandName: 'jax', guildId: 'guild', user: { id: userId },
      member: { voice: { channelId: 'chan' } }, guild: { voiceAdapterCreator: {} },
      options: { getString: () => action }, reply: async message => { interaction.messages.push(message); },
      deferReply: async () => {}, editReply: async message => { interaction.messages.push(message); }
    };
  }
  interaction.messages = [];
  await bot.onInteraction(interaction('user1', 'join'));
  const session = bot.sessions.get('guild');
  connection.receiver.speaking.emit('start', 'user1');
  assert.equal(subscriptions, 0);
  await bot.onInteraction(interaction('user1', 'listen'));
  assert.equal(session.consented.has('user1'), false);
  assert.match(interaction.messages.at(-1).content, /Run \/jax listen again/);
  await bot.onInteraction(interaction('user1', 'listen'));
  assert.equal(session.consented.has('user1'), true);
  connection.receiver.speaking.emit('start', 'user2');
  assert.equal(subscriptions, 0);
  const abort = new AbortController(); session.activeUser = 'user1'; session.abort = abort;
  await bot.onInteraction(interaction('user1', 'stop'));
  assert.equal(abort.signal.aborted, true);
  assert.equal(session.consented.has('user1'), false);
  await bot.onInteraction(interaction('user1', 'listen'));
  assert.equal(session.consented.has('user1'), false, 'renewal requires notice again');
  await bot.onInteraction(interaction('user1', 'listen'));
  bot.onVoiceState({ guild: { id: 'guild' }, id: 'user1', channelId: 'chan' }, { channelId: null });
  assert.equal(session.consented.has('user1'), false);
  await bot.onInteraction(interaction('user1', 'leave'));
  assert.equal(bot.sessions.size, 0);
});

test('consented audio uses scoped memory and server-only token for STT and TTS', async () => {
  const client = new EventEmitter();
  client.guilds = { cache: new Map([['g', { members: { cache: new Map([['u', { voice: { channelId: 'c' } }]]) } }]]) };
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/voice/stt')) return { ok: true, json: async () => ({ text: 'Hello Jax' }) };
    if (url.endsWith('/wrestling_chat')) return { ok: true, json: async () => ({ response: 'Hello there' }) };
    return { ok: true, arrayBuffer: async () => Buffer.from('mp3') };
  };
  let played = false;
  const voice = { createAudioResource: stream => stream, entersState: async () => {} };
  const bot = createDiscordVoiceBot({ client, config: { apiUrl: 'http://localhost:8080', voiceToken: 'server-token' }, fetchImpl: fakeFetch, voice });
  const session = { guildId: 'g', channelId: 'c', consented: new Set(['u']), closed: false, player: { play() { played = true; } } };
  await bot.processAudio(session, 'u', Buffer.alloc(19200), new AbortController());
  assert.equal(calls.length, 3);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer server-token');
  assert.equal(calls[2].options.headers.Authorization, 'Bearer server-token');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer server-token');
  const payload = JSON.parse(calls[1].options.body);
  assert.equal(payload.user_id, voiceMemoryId('g', 'c', 'u'));
  assert.equal(payload.message, 'Hello Jax');
  assert.match(payload.system_p, /public conversation/i);
  assert.equal(played, true);
  session.consented.delete('u');
  await bot.processAudio(session, 'u', Buffer.alloc(19200), new AbortController());
  assert.equal(calls.length, 3);
});

test('startup diagnostics identify missing configuration without exposing secrets', () => {
  const { startupDiagnostic } = require('../discordVoice');
  const valid = { DISCORD_BOT_TOKEN: 'sensitive-discord-token', VOICE_API_TOKEN: 'sensitive-voice-token-123456', WRESTLE_API_URL: 'https://api.example.com' };
  assert.match(startupDiagnostic({}, true), /DISCORD_BOT_TOKEN/);
  assert.match(startupDiagnostic({ DISCORD_BOT_TOKEN: valid.DISCORD_BOT_TOKEN }, true), /VOICE_API_TOKEN/);
  assert.match(startupDiagnostic({ ...valid, RAILWAY_PROJECT_ID: 'id', WRESTLE_API_URL: '' }, true), /WRESTLE_API_URL/);
  assert.match(startupDiagnostic({ ...valid, WRESTLE_API_URL: 'http://remote.example' }, true), /HTTPS/);
  assert.match(startupDiagnostic(valid, false), /FFmpeg/);
  assert.equal(startupDiagnostic(valid, true), null);
  const diagnostic = startupDiagnostic({ ...valid, WRESTLE_API_URL: 'https://secret:password@example.com' }, true);
  assert.doesNotMatch(diagnostic, /secret|password|sensitive/);
});

test('backend failure reports the failed stage and status without leaking the response', async () => {
  const client = new EventEmitter();
  client.guilds = { cache: new Map([['g', { members: { cache: new Map([['u', { voice: { channelId: 'c' } }]]) } }]]) };
  const voice = {};
  const bot = createDiscordVoiceBot({ client, config: { apiUrl: 'http://localhost:8080', voiceToken: 'secret-token' }, voice,
    fetchImpl: async () => ({ ok: false, status: 502, text: async () => 'private text secret-token' }) });
  const session = { guildId: 'g', channelId: 'c', consented: new Set(['u']), closed: false };
  await assert.rejects(() => bot.processAudio(session, 'u', Buffer.alloc(19200), new AbortController()), error => {
    assert.equal(error.stage, 'STT');
    assert.equal(error.status, 502);
    assert.doesNotMatch(error.message, /private|secret-token/);
    return true;
  });
});
