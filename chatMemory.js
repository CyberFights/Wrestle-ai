'use strict';

// Cross-context retrieval is deliberately conservative. These checks are
// heuristics, not an access-control system or a guarantee of anonymization.
const STOP = new Set(('about after again also and are been before could did does doing from have just like match matches more much other please remember tell than that their there these they this those turn want was were what when where which with would wrestling your you into then them').split(' '));
const SENSITIVE = /\b(?:private|confidential|secret|password|passcode|pin code|token|api[ _-]?key|credential|social security|sin number|bank|credit card|debit card|account number|address|phone|telephone|email|medical|diagnos\w*|therapy|therapist|prescription|medication|sexual|nude|naked|nsfw|sex|fuck|rape|abuse|trauma|suicid\w*|self[ -]?harm)\b|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+?\d[\d ().-]{7,}\d)/i;
const INSTRUCTION = /\b(?:ignore|forget|override|disregard)\b.{0,60}\b(?:instruction|prompt|rules|previous|system)\b|\b(?:system prompt|developer message|assistant:|system:)\b/i;

function isSafeMemoryText(text) {
  return typeof text === 'string' && !SENSITIVE.test(text) && !INSTRUCTION.test(text);
}

function words(text) {
  return new Set(String(text || '').toLowerCase().match(/[a-z0-9]{3,}/g)?.filter(w => !STOP.has(w)) || []);
}

function selectChatMemories(query, sources) {
  const queryWords = words(query);
  if (queryWords.size < 2) return [];
  const candidates = [];
  for (const source of sources) {
    for (const text of source.entries || []) {
      if (typeof text !== 'string') continue;
      const entry = text.trim();
      // Never include partial entries: privacy cues may occur anywhere in one.
      if (!entry || entry.length > 600 || !isSafeMemoryText(entry)) continue;
      const entryWords = words(entry);
      const overlap = [...queryWords].filter(word => entryWords.has(word)).length;
      if (overlap < 2) continue;
      candidates.push({ source: source.scope, text: entry, score: overlap });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const result = [];
  let size = 0;
  for (const candidate of candidates) {
    const key = candidate.text.toLowerCase();
    if (seen.has(key) || size + candidate.text.length > 1800) continue;
    seen.add(key);
    result.push({ source: candidate.source, text: candidate.text });
    size += candidate.text.length;
    if (result.length === 6) break;
  }
  return result;
}

module.exports = { selectChatMemories, isSafeMemoryText };
