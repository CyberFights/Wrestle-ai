'use strict';

const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_CHARS = 2500;
const AUDIO_EXTENSIONS = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac' };

function sanitizeForSpeech(text) {
  return String(text)
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_#>|]+/g, ' ')
    .replace(/^\s*[-•]\s*/gm, '')
    .replace(/[ \t]+/g, ' ').trim();
}

// Audio tags are supported by Eleven v3/v4, not the legacy turbo v2.5 default.
// Only infer a direction from clear textual cues; never invent sound effects.
const AUDIO_TAG_MODEL = /^(?:eleven_v3(?:_conversational)?|eleven_v4(?:_turbo)?)$/;
const VOICE_TAG = /\[(?:curious|excited|sad|angry|fearful|sarcastic|mischievously|crying|whispers|shouts|sighs|clears throat|mumbles|gasping|hurried|slowly|laughs|giggles|yawn|cough|snicker|sings|woo|fart|strong french accent|slight scottish accent|southern american accent|whispering, nervous|hurried, impatient)\]/ig;
function prepareSpeech(text, model) {
  let clean = sanitizeForSpeech(text);
  if (!AUDIO_TAG_MODEL.test(model)) return clean.replace(VOICE_TAG, '').trim();
  // Preserve caller-supplied directions, including combinations and inline changes.
  if (/\[[a-z][a-z ,'-]{0,60}\]/i.test(clean)) return clean;
  let tag = '';
  if (/\b(?:whisper|whispers|whispering)\b/i.test(clean)) tag = 'whispers';
  else if (/\b(?:laugh|laughs|laughing|haha)\b/i.test(clean)) tag = 'laughs';
  else if (/\b(?:excited|amazing|wonderful)\b/i.test(clean)) tag = 'excited';
  else if (/\b(?:sorry|sad|grief)\b/i.test(clean)) tag = 'sad';
  else if (/\?/.test(clean)) tag = 'curious';
  return tag && clean.length + tag.length + 3 <= MAX_TEXT_CHARS ? `[${tag}] ${clean}` : clean;
}

// Never forward provider response bodies: they may contain request data or secrets.
function sttFailureCode(status) {
  if (status === 401 || status === 403) return 'provider_auth';
  if (status === 402) return 'provider_billing';
  if (status === 429) return 'provider_rate_limit';
  if (status >= 400 && status < 500) return 'provider_request';
  return 'provider_unavailable';
}

function reportSttFailure(res, code, upstreamStatus) {
  const status = Number.isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus <= 599 ? upstreamStatus : undefined;
  console.warn(`ElevenLabs STT failed: ${code}${status ? ` (HTTP ${status})` : ''}`);
  return res.status(502).json({ error: 'Speech transcription failed.', code, ...(status ? { upstream_status: status } : {}) });
}

function createVoiceRouter({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const router = express.Router();
  const key = env.ELEVENLABS_API_KEY || env.ELEVEN_LABS_API_KEY || '';
  const accessKey = env.VOICE_API_TOKEN || '';
  const voiceId = env.ELEVENLABS_VOICE_ID || '';
  const model = env.ELEVENLABS_MODEL || 'eleven_turbo_v2_5';
  const sttModel = env.ELEVENLABS_STT_MODEL || 'scribe_v2';
  const timestamps = [];
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 0, parts: 1 } }).single('file');

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // A separate server-side bearer token is mandatory: these endpoints spend credits.
    if (!key || accessKey.length < 24) return res.status(503).json({ error: 'Voice service is not configured.' });
    const match = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
    const supplied = Buffer.from(match?.[1] || '');
    const expected = Buffer.from(accessKey);
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
      return res.status(401).json({ error: 'Unauthorized.' });
    }
    // Shared per-process cap; deployments should also enforce a distributed limit.
    const now = Date.now();
    while (timestamps.length && timestamps[0] <= now - 60000) timestamps.shift();
    if (timestamps.length >= 30) return res.status(429).json({ error: 'Voice rate limit exceeded.' });
    timestamps.push(now);
    next();
  });

  router.post('/tts', async (req, res) => {
    if (!voiceId || !/^[a-zA-Z0-9_-]{1,100}$/.test(voiceId)) return res.status(503).json({ error: 'Voice ID is not configured.' });
    if (typeof req.body?.text !== 'string' || req.body.text.length > MAX_TEXT_CHARS) {
      return res.status(400).json({ error: `Text must be a string of at most ${MAX_TEXT_CHARS} characters.` });
    }
    const text = prepareSpeech(req.body.text, model);
    if (!text || !text.replace(/\[[^\]]+\]/g, '').trim()) return res.status(400).json({ error: 'Text is empty.' });
    try {
      const response = await fetchImpl(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
        method: 'POST', signal: AbortSignal.timeout(30000),
        headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: model, voice_settings: { stability: 0.42, similarity_boost: 0.78, style: 0.3, use_speaker_boost: true } })
      });
      if (!response.ok) return res.status(502).json({ error: 'Speech generation failed.' });
      const audio = Buffer.from(await response.arrayBuffer());
      if (!audio.length || audio.length > MAX_AUDIO_BYTES) return res.status(502).json({ error: 'Invalid audio response.' });
      res.type('audio/mpeg').send(audio);
    } catch (_) { res.status(502).json({ error: 'Speech generation failed.' }); }
  });

  router.post('/stt', (req, res) => {
    if (!req.is('multipart/form-data')) return res.status(415).json({ error: 'Send multipart/form-data with one audio file.' });
    upload(req, res, async err => {
      if (err) return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: 'Invalid audio upload.' });
      if (!req.file || !req.file.size || !Object.hasOwn(AUDIO_EXTENSIONS, req.file.mimetype)) return res.status(400).json({ error: 'Unsupported or empty audio file.' });
      try {
        const form = new FormData();
        form.append('file', new Blob([req.file.buffer], { type: req.file.mimetype }), `speech.${AUDIO_EXTENSIONS[req.file.mimetype]}`);
        form.append('model_id', sttModel);
        form.append('tag_audio_events', 'false');
        form.append('diarize', 'false');
        const response = await fetchImpl('https://api.elevenlabs.io/v1/speech-to-text', {
          method: 'POST', signal: AbortSignal.timeout(60000), headers: { 'xi-api-key': key }, body: form
        });
        if (!response.ok) return reportSttFailure(res, sttFailureCode(response.status), response.status);
        let data;
        try { data = await response.json(); } catch (_) { return reportSttFailure(res, 'provider_invalid_response'); }
        if (!data || typeof data.text !== 'string') return reportSttFailure(res, 'provider_invalid_response');
        return res.json({ text: data.text.trim() });
      } catch (error) {
        return reportSttFailure(res, error?.name === 'TimeoutError' ? 'provider_timeout' : 'provider_connection');
      }
    });
  });
  return router;
}

module.exports = { createVoiceRouter, sanitizeForSpeech, prepareSpeech };
