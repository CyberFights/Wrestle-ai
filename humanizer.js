'use strict';

/*
 * A small, deliberately conservative response humanizer.
 *
 * It runs entirely in this process: there is no third-party API, account,
 * token, or per-request charge. Rather than generating new content (which
 * could change a wrestling move or take control of the opponent), it only
 * makes common overly formal / AI-sounding wording more conversational.
 * URLs, inline or fenced code, and bracketed citation markers ([1], [2] …)
 * are left untouched — a reworded marker would point at the wrong source,
 * or at none.
 *
 * What makes a reply sound robotic (and what this file fights):
 *   - formal filler ("It is important to note that", "furthermore",
 *     "moreover", "delve", "as an AI …") — dropped or swapped for plain words
 *   - uncontracted forms ("I am", "do not", "I have") — contracted
 *   - perfect essay structure — the prompt (not this file) varies sentence
 *     length / openers; this file only polishes wording so it never invents,
 *     removes, or reorders roleplay actions
 *   - lowercase "i" and stray spacing — tidied to what a person would type
 */

const PROTECTED_SEGMENTS = /```[\s\S]*?```|`[^`\r\n]*`|(?:https?:\/\/|www\.)[^\s<>()]+|\[\d{1,3}\]/gi;

// Keep the replacement's capitalization natural when a match begins a
// sentence or is written in all caps.
function matchCase(source, replacement) {
  if (!source || !replacement) return replacement;
  if (source === source.toUpperCase()) return replacement.toUpperCase();
  if (source[0] === source[0].toUpperCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

// Longer / phrase-level substitutions run first. The list intentionally stays
// deterministic so that the humanizer polishes wording without inventing,
// removing, or reordering roleplay actions. Order matters: specific negatives
// and longer phrases must precede their shorter positive forms.
const REWRITES = [
  // --- AI / essay boilerplate: drop it entirely ---------------------------
  { pattern: /\bAs an AI(?: language model)?[^,.]*,?\s*/gi, replacement: '' },
  { pattern: /\bAs a language model[^,.]*,?\s*/gi, replacement: '' },
  { pattern: /\bIt is important to note that\s*/gi, replacement: '' },
  { pattern: /\bIt is worth noting that\s*/gi, replacement: '' },
  { pattern: /\bIt should be noted that\s*/gi, replacement: '' },
  { pattern: /\bPlease note that\s*/gi, replacement: '' },
  { pattern: /\bIt is clear that\s*/gi, replacement: '' },
  { pattern: /\bIt is evident that\s*/gi, replacement: '' },
  { pattern: /\bI understand that\s*/gi, replacement: '' },
  { pattern: /\bIn conclusion,?\s*/gi, replacement: '' },
  { pattern: /\bTo summarize,?\s*/gi, replacement: '' },
  { pattern: /\bIn summary,?\s*/gi, replacement: '' },

  // --- Formal connectors / phrasing -> plain spoken words -----------------
  { pattern: /\bAt this point in time\b/gi, replacement: 'now' },
  { pattern: /\bIn order to\b/gi, replacement: 'to' },
  { pattern: /\bFor the purpose of\b/gi, replacement: 'to' },
  { pattern: /\bWith regard to\b/gi, replacement: 'about' },
  { pattern: /\bDue to the fact that\b/gi, replacement: 'because' },
  { pattern: /\bIn the event that\b/gi, replacement: 'if' },
  { pattern: /\bA large number of\b/gi, replacement: 'a lot of' },
  { pattern: /\bA number of\b/gi, replacement: 'some' },
  { pattern: /\bAdditionally,?\s*/gi, replacement: 'Also, ' },
  { pattern: /\bIn addition,?\s*/gi, replacement: 'Also, ' },
  { pattern: /\bFurthermore,?\s*/gi, replacement: 'Plus, ' },
  { pattern: /\bMoreover,?\s*/gi, replacement: 'Plus, ' },
  { pattern: /\bNevertheless,?\s*/gi, replacement: 'Still, ' },
  { pattern: /\bNonetheless,?\s*/gi, replacement: 'Still, ' },
  { pattern: /\bConsequently,?\s*/gi, replacement: 'So, ' },
  { pattern: /\bTherefore,?\s*/gi, replacement: 'So, ' },
  { pattern: /\bThus,?\s*/gi, replacement: 'So, ' },
  { pattern: /\bHence,?\s*/gi, replacement: 'So, ' },
  { pattern: /\bOn the other hand,?\s*/gi, replacement: 'But ' },
  { pattern: /\bExtremely\b/gi, replacement: 'really' },
  { pattern: /\bIncredibly\b/gi, replacement: 'really' },
  { pattern: /\bDelve into\b/gi, replacement: 'dig into' },
  { pattern: /\bDelve\b/gi, replacement: 'dig' },

  // --- Specific negatives must precede their shorter positive forms -------
  { pattern: /\bI am not\b/gi, replacement: "I'm not" },
  { pattern: /\bI will not\b/gi, replacement: "I won't" },
  { pattern: /\bI cannot\b/gi, replacement: "I can't" },
  { pattern: /\bI can not\b/gi, replacement: "I can't" },
  { pattern: /\bI could not\b/gi, replacement: "I couldn't" },
  { pattern: /\bI have been\b/gi, replacement: "I've been" },
  { pattern: /\bI would\b/gi, replacement: "I'd" },
  { pattern: /\bI will\b/gi, replacement: "I'll" },
  { pattern: /\bI have\b/gi, replacement: "I've" },
  { pattern: /\bI had\b/gi, replacement: "I'd" },
  { pattern: /\bI am\b/gi, replacement: "I'm" },

  { pattern: /\bdo not\b/gi, replacement: "don't" },
  { pattern: /\bdoes not\b/gi, replacement: "doesn't" },
  { pattern: /\bdid not\b/gi, replacement: "didn't" },
  { pattern: /\bwill not\b/gi, replacement: "won't" },
  { pattern: /\bwould not\b/gi, replacement: "wouldn't" },
  { pattern: /\bcould not\b/gi, replacement: "couldn't" },
  { pattern: /\bshould not\b/gi, replacement: "shouldn't" },
  { pattern: /\bmust not\b/gi, replacement: "mustn't" },
  { pattern: /\bhave not\b/gi, replacement: "haven't" },
  { pattern: /\bhas not\b/gi, replacement: "hasn't" },
  { pattern: /\bhad not\b/gi, replacement: "hadn't" },
  { pattern: /\bcannot\b/gi, replacement: "can't" },
  { pattern: /\bcan not\b/gi, replacement: "can't" },
  { pattern: /\bis not\b/gi, replacement: "isn't" },
  { pattern: /\bare not\b/gi, replacement: "aren't" },
  { pattern: /\bwas not\b/gi, replacement: "wasn't" },
  { pattern: /\bwere not\b/gi, replacement: "weren't" },

  { pattern: /\byou have been\b/gi, replacement: "you've been" },
  { pattern: /\bwe have been\b/gi, replacement: "we've been" },
  { pattern: /\bthey have been\b/gi, replacement: "they've been" },
  { pattern: /\bhe has been\b/gi, replacement: "he's been" },
  { pattern: /\bshe has been\b/gi, replacement: "she's been" },
  { pattern: /\byou are\b/gi, replacement: "you're" },
  { pattern: /\bwe are\b/gi, replacement: "we're" },
  { pattern: /\bthey are\b/gi, replacement: "they're" },
  { pattern: /\bhe is\b/gi, replacement: "he's" },
  { pattern: /\bshe is\b/gi, replacement: "she's" },
  { pattern: /\bit is\b/gi, replacement: "it's" },
  { pattern: /\bthat is\b/gi, replacement: "that's" },
  { pattern: /\bthere is\b/gi, replacement: "there's" },
  { pattern: /\bthere are\b/gi, replacement: "there're" },
  { pattern: /\bthere has\b/gi, replacement: "there's" },
  { pattern: /\bwhat is\b/gi, replacement: "what's" },
  { pattern: /\bwhat has\b/gi, replacement: "what's" },
  { pattern: /\bwho is\b/gi, replacement: "who's" },
  { pattern: /\bwho has\b/gi, replacement: "who's" },
  { pattern: /\bwhere is\b/gi, replacement: "where's" },
  { pattern: /\bwhen is\b/gi, replacement: "when's" },
  { pattern: /\bhow is\b/gi, replacement: "how's" },
  { pattern: /\bwhy is\b/gi, replacement: "why's" },
  { pattern: /\blet us\b/gi, replacement: "let's" },

  { pattern: /\byou have\b/gi, replacement: "you've" },
  { pattern: /\bwe have\b/gi, replacement: "we've" },
  { pattern: /\bthey have\b/gi, replacement: "they've" },
  { pattern: /\bhe has\b/gi, replacement: "he's" },
  { pattern: /\bshe has\b/gi, replacement: "she's" },
  { pattern: /\bit has\b/gi, replacement: "it's" },

  { pattern: /\byou would\b/gi, replacement: "you'd" },
  { pattern: /\bhe would\b/gi, replacement: "he'd" },
  { pattern: /\bshe would\b/gi, replacement: "she'd" },
  { pattern: /\bwe would\b/gi, replacement: "we'd" },
  { pattern: /\bthey would\b/gi, replacement: "they'd" },
  { pattern: /\byou had\b/gi, replacement: "you'd" },
  { pattern: /\bhe had\b/gi, replacement: "he'd" },
  { pattern: /\bshe had\b/gi, replacement: "she'd" },
  { pattern: /\bwe had\b/gi, replacement: "we'd" },
  { pattern: /\bthey had\b/gi, replacement: "they'd" },

  { pattern: /\byou will\b/gi, replacement: "you'll" },
  { pattern: /\bhe will\b/gi, replacement: "he'll" },
  { pattern: /\bshe will\b/gi, replacement: "she'll" },
  { pattern: /\bwe will\b/gi, replacement: "we'll" },
  { pattern: /\bthey will\b/gi, replacement: "they'll" },
  { pattern: /\bit will\b/gi, replacement: "it'll" },

];

function humanizeSegment(text, options = {}) {
  let result = text;
  const skipPhraseDrop = Boolean(options.trapped);
  const wasCapitalized = /^[A-Z]/.test(text.trimStart());
  for (const { pattern, replacement } of REWRITES) {
    if (skipPhraseDrop && replacement === '') continue;
    result = result.replace(pattern, match => matchCase(match, replacement));
  }

  // Removing a boilerplate phrase can leave whitespace before punctuation,
  // a lowercase sentence start, or a lowercase standalone "i".
  result = result.replace(/[ \t]+([,.;!?])/g, '$1');
  result = result.replace(/\bi\b/g, 'I');
  if (wasCapitalized) {
    result = result.replace(/^(\s*)([a-z])/, (m, ws, ch) => ws + ch.toUpperCase());
  }
  if (options.worn && !options.trapped) {
    result = result.replace(/\bAdditionally,?\s*/gi, 'Also, ');
  }
  return result;
}

function humanizeText(value, options = {}) {
  const text = value == null ? '' : String(value);
  if (!text || options?.enabled === false) return text;
  // Trapped / worn status keeps more of the raw wording so struggle reads
  // through; still apply contractions unless the caller opted out.

  let result = '';
  let cursor = 0;
  const matcher = new RegExp(PROTECTED_SEGMENTS.source, PROTECTED_SEGMENTS.flags);
  let protectedMatch;

  while ((protectedMatch = matcher.exec(text)) !== null) {
    result += humanizeSegment(text.slice(cursor, protectedMatch.index), options);
    result += protectedMatch[0];
    cursor = protectedMatch.index + protectedMatch[0].length;
  }

  result += humanizeSegment(text.slice(cursor), options);
  return result;
}

// Alias makes the pipeline's intent clear at its call site.
function humanizeResponse(value, options) {
  return humanizeText(value, options);
}

module.exports = {
  humanizeText,
  humanizeResponse
};
