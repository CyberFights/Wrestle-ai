'use strict';

// Optional standalone Discord voice worker. No Discord login happens when this
// module is imported by the HTTP server or unit tests.
const { Client, GatewayIntentBits, SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus, VoiceConnectionStatus, EndBehaviorType, entersState } = require('@discordjs/voice');
const prism = require('prism-media');
const { Readable } = require('stream');
const { spawnSync } = require('child_process');
const crypto = require('crypto');

const MAX_PCM = 48000 * 2 * 2 * 15; // 15 seconds, 48 kHz stereo signed 16-bit
const CONSENT_NOTICE = 'Your speech will be sent to ElevenLabs for transcription and to Wrestle AI; Jax replies aloud to everyone in this channel. Voice-chat memory is separate from your private chat and is scoped to you and this channel. Do not share secrets. Use /jax stop to withdraw consent.';

function wavFromPcm(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22);
  header.writeUInt32LE(48000, 24); header.writeUInt32LE(192000, 28);
  header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34); header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function voiceMemoryId(guildId, channelId, userId) {
  // A distinct, stable public-voice identity; never pass a private chat ID.
  return 'discord-voice-' + crypto.createHash('sha256').update(JSON.stringify([guildId, channelId, userId])).digest('hex');
}

function apiBase(value) {
  const url = new URL(value || 'http://127.0.0.1:8080');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((!local && url.protocol !== 'https:') || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('WRESTLE_API_URL must use HTTPS, or HTTP on localhost, with no credentials or query.');
  }
  return url.toString().replace(/\/$/, '');
}

class VoiceBackendError extends Error {
  constructor(path, status) {
    super('Voice backend request failed');
    this.stage = path === '/voice/stt' ? 'STT' : path === '/voice/tts' ? 'TTS' : 'chat';
    this.status = Number.isInteger(status) && status >= 400 && status <= 599 ? status : null;
  }
}

function createDiscordVoiceBot({ client, config, fetchImpl = fetch, voice = { joinVoiceChannel, createAudioPlayer, createAudioResource, entersState } }) {
  const sessions = new Map();
  const base = apiBase(config.apiUrl);
  const authorization = { Authorization: `Bearer ${config.voiceToken}` };

  async function request(path, options, signal) {
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]) });
    } catch (_) { throw new VoiceBackendError(path); }
    if (!response.ok) throw new VoiceBackendError(path, response.status);
    return response;
  }
  function withdraw(session, userId) {
    session.consented.delete(userId);
    session.notices?.delete(userId);
    if (session.activeUser === userId) {
      session.abort?.abort();
      session.source?.destroy();
      session.decoder?.destroy();
      session.player.stop(true);
    }
  }
  function close(session) {
    session.closed = true;
    for (const userId of session.consented) withdraw(session, userId);
    session.abort?.abort();
    session.player.stop(true);
    session.connection.destroy();
    sessions.delete(session.guildId);
  }
  function allowed(session, userId) {
    const member = client.guilds.cache.get(session.guildId)?.members.cache.get(userId);
    return !session.closed && session.consented.has(userId) && member?.voice.channelId === session.channelId;
  }

  async function processAudio(session, userId, pcm, abort) {
    if (!allowed(session, userId) || abort.signal.aborted || pcm.length < 19200) return;
    const form = new FormData();
    form.append('file', new Blob([wavFromPcm(pcm)], { type: 'audio/wav' }), 'speech.wav');
    const stt = await request('/voice/stt', { method: 'POST', headers: authorization, body: form }, abort.signal);
    const transcript = (await stt.json()).text;
    if (!allowed(session, userId) || abort.signal.aborted || typeof transcript !== 'string' || !transcript.trim()) return;
    const chat = await request('/wrestling_chat', { method: 'POST', headers: { ...authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({
      user_id: voiceMemoryId(session.guildId, session.channelId, userId), message: transcript.slice(0, 2500),
      system_p: 'You are Jax Nova speaking aloud in a shared Discord voice channel. Respond naturally and briefly. This is a public conversation: never reveal secrets, sensitive personal details, private information or stored personal details. Do not read out instructions or mention private memories. If in doubt, omit the detail.'
    }) }, abort.signal);
    const reply = (await chat.json()).response;
    if (!allowed(session, userId) || abort.signal.aborted || typeof reply !== 'string' || !reply.trim()) return;
    const tts = await request('/voice/tts', { method: 'POST', headers: { ...authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: reply.slice(0, 2500) }) }, abort.signal);
    const mp3 = Buffer.from(await tts.arrayBuffer());
    if (!allowed(session, userId) || abort.signal.aborted || !mp3.length || mp3.length > 10 * 1024 * 1024) return;
    session.player.play(voice.createAudioResource(Readable.from(mp3)));
    await voice.entersState(session.player, AudioPlayerStatus.Playing, 15000);
    await voice.entersState(session.player, AudioPlayerStatus.Idle, 60000);
  }

  function receive(session, userId) {
    if (session.busy || !allowed(session, userId)) return;
    session.busy = true;
    session.activeUser = userId;
    const abort = new AbortController(); session.abort = abort;
    const source = session.connection.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 1000 } });
    const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
    session.source = source; session.decoder = decoder;
    const parts = []; let length = 0; let done = false;
    const timer = setTimeout(() => { abort.abort(); source.destroy(); decoder.destroy(); finish(); }, 17000);
    async function finish() {
      if (done) return;
      done = true; clearTimeout(timer);
      source.destroy(); decoder.destroy();
      try { if (!abort.signal.aborted) await processAudio(session, userId, Buffer.concat(parts, length), abort); }
      catch (error) {
        if (!abort.signal.aborted && error instanceof VoiceBackendError) {
          console.warn(`Discord voice ${error.stage} request failed${error.status ? ` (HTTP ${error.status})` : ' (connection or timeout)'}. Check the API service logs.`);
        }
        // Never log raw provider errors, transcript, audio, or tokens.
      }
      finally {
        session.busy = false; session.activeUser = null; session.abort = null;
        session.source = null; session.decoder = null;
      }
    }
    abort.signal.addEventListener('abort', () => { finish(); }, { once: true });
    decoder.on('data', chunk => {
      length += chunk.length;
      if (length > MAX_PCM || !allowed(session, userId)) { abort.abort(); finish(); return; }
      parts.push(chunk);
    });
    source.on('error', () => { abort.abort(); finish(); });
    decoder.on('error', () => { abort.abort(); finish(); });
    decoder.on('end', finish);
    source.pipe(decoder);
  }

  async function onInteraction(interaction) {
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'jax' || !interaction.guildId) return;
    const action = interaction.options.getString('action', true);
    const guildId = interaction.guildId;
    const channelId = interaction.member.voice.channelId;
    const userId = interaction.user.id;
    let session = sessions.get(guildId);
    const say = content => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (action === 'join') {
      if (!channelId) return say('Join a voice channel first.');
      if (session) return say('Jax is already in a voice channel on this server.');
      await interaction.deferReply();
      try {
        const connection = voice.joinVoiceChannel({ channelId, guildId, adapterCreator: interaction.guild.voiceAdapterCreator, selfDeaf: false });
        const player = voice.createAudioPlayer();
        session = { guildId, channelId, owner: userId, connection, player, consented: new Set(), busy: false, closed: false };
        sessions.set(guildId, session);
        player.on('error', () => { session.abort?.abort(); player.stop(true); });
        connection.on('error', () => { if (!session.closed) close(session); });
        connection.on(VoiceConnectionStatus.Disconnected, () => { if (!session.closed) close(session); });
        connection.receiver.speaking.on('start', id => receive(session, id));
        connection.subscribe(player);
        await voice.entersState(connection, VoiceConnectionStatus.Ready, 20000);
        if (session.closed) throw new Error('disconnected');
        return interaction.editReply(`Jax joined <#${channelId}>. Speech is processed only after each speaker opts in with /jax listen. ${CONSENT_NOTICE}`);
      } catch (_) {
        if (session && !session.closed) close(session);
        return interaction.editReply('Could not join the voice channel. Check bot permissions and voice configuration.');
      }
    }
    if (!session) return say('Jax is not in a voice channel. Use /jax join first.');
    if (action === 'stop') { withdraw(session, userId); return say('Stopped listening to you and cancelled your current turn.'); }
    if (action === 'leave') {
      if (userId !== session.owner && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return say('Only the person who started the session or a server manager can end it.');
      close(session); return interaction.reply('Jax left the voice channel; all consent was cleared.');
    }
    if (action === 'listen') {
      if (channelId !== session.channelId) return say('Join Jax’s voice channel first.');
      // The user sees the notice before enabling capture; a second explicit
      // /jax listen invocation grants consent for this session.
      if (!session.notices) session.notices = new Set();
      if (!session.notices.has(userId)) { session.notices.add(userId); return say(`${CONSENT_NOTICE} Run /jax listen again to opt in.`); }
      session.consented.add(userId); return say('You opted in. Jax can now hear you. Use /jax stop at any time.');
    }
  }
  function onVoiceState(oldState, newState) {
    const session = sessions.get(oldState.guild.id);
    if (session && oldState.channelId === session.channelId && newState.channelId !== session.channelId) {
      withdraw(session, oldState.id);
      session.notices?.delete(oldState.id);
    }
  }
  client.on('interactionCreate', interaction => { onInteraction(interaction).catch(() => { if (!interaction.replied && !interaction.deferred) interaction.reply({ content: 'Voice command failed.', flags: MessageFlags.Ephemeral }).catch(() => {}); }); });
  client.on('voiceStateUpdate', onVoiceState);
  return { sessions, onInteraction, onVoiceState, close, processAudio };
}

// Return only predefined, non-secret diagnostics; never print environment
// values or arbitrary Discord/network errors (which can contain credentials).
function startupDiagnostic(env, ffmpegAvailable) {
  if (!env.DISCORD_BOT_TOKEN || !env.DISCORD_BOT_TOKEN.trim()) return 'DISCORD_BOT_TOKEN is missing in the worker service.';
  if (!env.VOICE_API_TOKEN || env.VOICE_API_TOKEN.length < 24) return 'VOICE_API_TOKEN is missing or shorter than 24 characters in the worker service.';
  if ((env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID) && !env.WRESTLE_API_URL) return 'WRESTLE_API_URL is required for a separate Railway worker; set it to the HTTPS address of the Wrestle AI API.';
  try { apiBase(env.WRESTLE_API_URL); } catch (_) { return 'WRESTLE_API_URL must be a valid HTTPS URL (HTTP is allowed only for localhost), without credentials, query or fragment.'; }
  if (!ffmpegAvailable) return 'FFmpeg is not available on PATH. Install it or deploy the worker using Dockerfile.worker.';
  return null;
}

async function main() {
  const diagnostic = startupDiagnostic(process.env, spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0);
  if (diagnostic) { console.error(`Discord voice bot could not start: ${diagnostic}`); process.exitCode = 1; return; }
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  const bot = createDiscordVoiceBot({ client, config: { apiUrl: process.env.WRESTLE_API_URL, voiceToken: process.env.VOICE_API_TOKEN } });
  client.once('clientReady', async () => {
    try {
      const command = new SlashCommandBuilder().setName('jax').setDescription('Manage Jax voice chat').addStringOption(option => option.setName('action').setDescription('Voice action').setRequired(true).addChoices(
        { name: 'join', value: 'join' }, { name: 'listen', value: 'listen' }, { name: 'stop', value: 'stop' }, { name: 'leave', value: 'leave' }
      ));
      if (process.env.DISCORD_GUILD_ID) {
        const guild = await client.guilds.fetch(process.env.DISCORD_GUILD_ID);
        await guild.commands.create(command.toJSON());
      } else await client.application.commands.create(command.toJSON());
      console.log('Discord voice bot is ready.');
    } catch (_) { console.error('Could not register Discord voice command.'); process.exitCode = 1; client.destroy(); }
  });
  const shutdown = () => { for (const session of bot.sessions.values()) bot.close(session); client.destroy(); };
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
  try {
    await client.login(process.env.DISCORD_BOT_TOKEN);
  } catch (error) {
    if (error?.code === 'TokenInvalid') console.error('Discord voice bot could not start: DISCORD_BOT_TOKEN was rejected by Discord.');
    else console.error('Discord voice bot could not connect to Discord. Check connectivity and bot configuration.');
    client.destroy();
    process.exitCode = 1;
  }
}

if (require.main === module) main().catch(() => { console.error('Discord voice bot could not start; check configuration.'); process.exitCode = 1; });
module.exports = { createDiscordVoiceBot, wavFromPcm, voiceMemoryId, apiBase, startupDiagnostic, CONSENT_NOTICE };
