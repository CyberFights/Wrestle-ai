# Wrestle-ai

Custom Mistral-powered wrestling roleplay AI server.

Uses a **MongoDB** database (via the official `mongodb` driver) — designed to run on
[Railway](https://railway.app) with its MongoDB database.

## Requirements

Use Node.js **22.12 or newer** (the minimum supported by the installed dependencies).
Run `npm ci` to install dependencies and `npm test` to run the local test suite.
The tests do not require live API credentials.

## Environment variables

- `MONGO_URL` — MongoDB connection string, e.g. `mongodb://mongo:password@host:27017`.
  Railway sets this automatically when a MongoDB database is attached.
  `MONGODB_URI`, `MONGO_PUBLIC_URL` and `DATABASE_URL` are accepted as fallbacks.
- `MISTRAL_API_KEY` — Mistral AI API key.
- `PORT` — port to listen on (default `8080`).

Optional:

- `MONGO_DB_NAME` — database to use (default: the one in `MONGO_URL`, otherwise `wrestling_bot`).
- `MONGO_MEMORY_COLLECTION` — name of the legacy flat collection (default `memory`). Only used
  to migrate old data into per-user folders on startup.
- `MEMORY_CHAT_LIMIT` — how many chats each chats file keeps (default `2000`).
- `MEMORY_FACT_LIMIT` — how many matches / key facts each facts file keeps (default `500`).
- `MODEL_HISTORY_LIMIT` — how many of the most recent chats are sent to the model (default `10`).
  Only stored history is affected by `MEMORY_CHAT_LIMIT`; the model never sees more than this.
- `MODEL_MEMORY_CHAR_LIMIT` — how many characters of the most recent memory facts are sent to
  the model (default `6000`). Full memory remains stored in MongoDB.
- `MISTRAL_MODEL` — Mistral chat model to use (default `mistral-large-2512`, i.e. Mistral
  Large 3 — see "Model compatibility" below).
- `MISTRAL_REASONING_EFFORT` — optional. Set to `none` to disable the thinking phase on
  **reasoning models** (`mistral-small-2603` / `mistral-small-4`, `mistral-medium-3-5`,
  `mistral-large-4`). Without it, reasoning models spend their whole `max_tokens` budget
  (and seconds of wall-clock) on reasoning and return empty replies; see
  "reasoning_only=true" below. The client only sends the parameter to a model that
  accepts it, so leaving it set is harmless with the default `mistral-large-2512` (which
  has no reasoning phase and answers HTTP 422 to the field): the value is dropped with one
  warning in the logs. Values the model publishes are passed through (`none` / `high`, or
  `low` / `medium` / `high` on Mistral Large 4); an unpublished value (e.g. `none` on
  Mistral Large 4) is also dropped with a warning instead of failing the call.
- `MISTRAL_TIMEOUT_MS` — per-attempt timeout for Mistral API calls (default `30000`).
  Personality-profile analysis uses `PROFILE_MISTRAL_TIMEOUT_MS` instead (default `120000`)
  because a 4000-token profile JSON often needs more than 30 seconds.
- `MISTRAL_MAX_RETRIES` — how many times a failed Mistral call is retried (default `3`).
  Retries only happen for transient failures — rate limits (429) and server errors
  (5xx, e.g. the 503 Mistral returns when overloaded), timeouts and connection
  errors, and received-but-empty completions (see "empty or malformed reply" below) —
  with exponential backoff. Permanent client errors (400/401/…) fail immediately.
- `MISTRAL_TEMPERATURE` — sampling temperature for chat/battle replies (default `0.9`, range `0`–`2`).
  Higher values vary wording more (less repetitive, more human); lower values are steadier.
  Per-call `temperature` overrides win over this.
- `MISTRAL_TOP_P` — nucleus sampling for chat/battle replies (default `0.95`, range `0`–`1`).
  Together with temperature this is the main lever against "same safe sentence every turn".
  Per-call `top_p` overrides win over this.
- `REQUEST_BODY_LIMIT` — maximum HTTP request body size accepted by the API (default `1mb`).
- `RESPONSE_HUMANIZER_ENABLED` — enable the built-in, local response humanizer (default `true`).
  Set to `false` to return the model wording untouched by default; a request's `humanize`
  field can still override the server default for that response.
- `PROFILE_CONTEXT_CHAR_LIMIT` — how many characters of source documents are sent to the
  model when building a personality profile (default `24000`).
- `PROFILE_MAX_TOKENS` — model reply token cap for `POST /personality_profile` (default `8000`).
  Cut-off JSON is repaired when possible; a compact retry runs if the first reply still cannot be parsed.
- `PROFILE_MISTRAL_TIMEOUT_MS` — per-attempt Mistral timeout for profile/memory extraction
  (default `120000`). Battle and casual chat still use `MISTRAL_TIMEOUT_MS`.
- `PROFILE_MEMORY_CHUNKS` — max document chunks sent through the second memory-extraction
  pass (default `4`).
- `PROFILE_UPLOAD_MAX_BYTES` — per-file upload limit for profile documents (default `8388608`).
- `PROFILE_MEMORY_LIMIT` — max extracted memories stored per person (default `200`).
- `PROFILE_MEMORY_CHAR_LIMIT` — how many characters of those memories are sent to the model (default `6000`).
- `PERSONA_CHAT_MAX_TOKENS` — model reply token cap when `/wrestling_chat` uses `person_name` (default `800`).
- `CHAT_PERSONALITY_TIMEOUT_MS` — timeout for the optional per-turn personality analysis (default `5000`; no retries).
- `PROFILE_SOURCE_ARCHIVE_LIMIT` — max characters of original source text kept per person (default `400000`).
- `PROFILE_REVISION_LIMIT` — how many prior profile snapshots to keep for rollback (default `20`).

## ElevenLabs voice endpoints (optional)

The API can provide the same ElevenLabs voice configuration used by `jax-nova`, without
changing the existing `/wrestling_chat` response. Configure these server-side environment
variables (do not commit them):

- `ELEVENLABS_API_KEY` (also accepts `ELEVEN_LABS_API_KEY`) — ElevenLabs API key.
- `ELEVENLABS_VOICE_ID` — set this to the **same voice ID configured in Jax Nova**;
  the server does not guess which account voice is Jax. Required for TTS.
- `ELEVENLABS_MODEL` — defaults to `eleven_turbo_v2_5`.
- `ELEVENLABS_STT_MODEL` — defaults to `scribe_v2`.
- `VOICE_API_TOKEN` — separate, high-entropy server-to-server bearer token, at least
  24 characters. Both endpoints are disabled unless it and the ElevenLabs key are set.

`POST /voice/stt` accepts multipart form field `file` (audio/webm, ogg, wav, mp3,
mp4/m4a, aac, or flac; at most 10 MiB) and returns `{ "text": "..." }`. Send that
text as the `message` to `/wrestling_chat`, then send its `response` to `POST /voice/tts`
as `{ "text": "..." }`; TTS returns an `audio/mpeg` MP3.
For expressive audio tags, set `ELEVENLABS_MODEL=eleven_v3`, `eleven_v4`, or
`eleven_v4_turbo` (subject to account/model availability). The endpoint preserves
inline square-bracket directions such as `[whispers]` and `[laughs]`; if no direction
is present, it adds one for a few obvious textual cues (questions, excitement, sadness,
laughter or whispering). This heuristic can misread intent and is not emotion detection.
With the default `eleven_turbo_v2_5`, no tags are inferred and recognized tags are removed
to avoid reading them aloud. Performance varies by model and voice. This is a turn-based API,
not a live or streaming call, and does not add a microphone UI. Client apps must manage
recording, playback, interruptions and their own chat authentication.

Both voice requests require `Authorization: Bearer <VOICE_API_TOKEN>`. Keep this token
on a trusted backend, not in browser or mobile app code. Use HTTPS and authenticate and
authorize end users at your gateway; the voice token is shared and does not identify
individual users or protect the existing chat routes. Voice calls incur ElevenLabs costs.
There is a shared 30-request/minute **per-process** limit; use a distributed rate limit
and spending controls at the gateway for multi-instance deployments. Audio and generated
speech are sent to ElevenLabs; obtain consent and consult its retention/privacy terms.
The server does not save audio or transcripts through these endpoints, but the chat route
stores submitted text as usual. Provider errors are returned without sensitive details.

## Discord voice bot (optional)

Run the Discord voice worker as a **separate process** alongside the Wrestle AI API.
It listens to opted-in speakers in a server voice channel, sends each utterance to the
ElevenLabs STT endpoint, sends the transcript to `/wrestling_chat`, and plays the
ElevenLabs TTS reply back to the channel. It is turn-based, not a continuous live call:
only one utterance at a time is processed; overlapping speech is skipped, and a turn is
limited to 15 seconds. Discord voice reception is not officially guaranteed by Discord.

Requirements:

1. Node **22.12+** and FFmpeg installed on the worker's `PATH`. Install the project dependencies normally;
   the Discord voice encryption dependency must be available for your OS/architecture.
2. Configure the voice endpoints above, including the exact same `ELEVENLABS_VOICE_ID`
   as Jax Nova and a strong `VOICE_API_TOKEN`. Start the API.
3. Create a Discord application and bot, invite it to your server with `bot` and
   `applications.commands` scopes and permission to **View Channel**, **Connect** and
   **Speak**. Set `DISCORD_BOT_TOKEN` on the worker, and set `VOICE_API_TOKEN` to the
   same value as on the API. `WRESTLE_API_URL` defaults to `http://127.0.0.1:8080`;
   non-local URLs must be HTTPS and protected by a trusted gateway. Optionally set
   `DISCORD_GUILD_ID` to register commands only on one server (faster than global
   registration). Never put tokens in frontend code or commit them.
4. Run `npm run discord:voice`. In Discord, join a server voice channel and use
   `/jax join`. Each participant who wants Jax to listen must run `/jax listen`, read
   the private notice, and run `/jax listen` again to opt in. `/jax stop` withdraws
   consent and cancels that speaker's current turn; leaving the channel also clears it.
   The session starter or a server manager can use `/jax leave`. Consent resets when
   the bot disconnects or restarts.

### Deploying the worker on Railway

Use a **separate service** for the worker; do not change the API service's build or
start settings. Connect it to this repository and select the Dockerfile builder with
`Dockerfile.worker` as its Dockerfile path. That image installs Node 22 and FFmpeg
and starts the worker automatically. Set `DISCORD_BOT_TOKEN`, `VOICE_API_TOKEN` and
`WRESTLE_API_URL` in the worker service's variables. The URL must be the API service's
HTTPS URL (not the worker URL); localhost is not shared between Railway services. The
voice token must match the API service's value. Add `DISCORD_GUILD_ID` if registering
commands to one server. The worker makes outbound connections and does not serve HTTP,
so it does not need a public domain or an HTTP health check. Deploy the branch/version
containing `Dockerfile.worker` first.

Startup logs report missing worker variables, an invalid backend URL, missing FFmpeg,
or a Discord-rejected token without printing secret values. A successful Discord login
only confirms the worker started; the separately configured API and ElevenLabs endpoints
must also be running. If an image push fails before startup, retry the Railway deployment;
that registry failure is distinct from the worker's configuration.

Only opted-in Discord user streams are captured, but another person's voice could be
picked up by an opted-in speaker's microphone. Make sure everyone present knows the
conversation is being processed. Speech is sent to ElevenLabs and transcripts to the
chat model; transcripts and chat responses are stored as chat history. Replies are
**audible to everyone** in the voice channel. To avoid pulling private chat/persona
memories into a public call, each speaker gets a separate persistent voice-chat identity
for each server and channel. Voice-chat memories are therefore public-channel context,
not the person's existing private chat memory. Filtering and model instructions cannot
guarantee that a response will not reveal something said in a prior voice turn; do not
share secrets. Secure access to the underlying chat API separately: `user_id` alone is
not authentication. The worker does not log audio, transcripts or provider error bodies.
The in-process rate limit described above and ElevenLabs billing still apply.

If voice transcription returns HTTP 502, check the **API service** logs for
`ElevenLabs STT failed` and the safe diagnostic code (the worker logs only the
failed stage and HTTP status). `provider_auth` suggests checking the ElevenLabs API key
and its speech-to-text permissions; `provider_billing` suggests checking account billing;
`provider_rate_limit` means the provider returned HTTP 429; `provider_request` means a
provider 4xx response such as 400 or 422, so check `ELEVENLABS_STT_MODEL` and audio input;
`provider_unavailable` means a provider server error; `provider_connection` or
`provider_timeout` indicates a network or timeout failure; `provider_invalid_response`
means the provider returned an unexpected response. These are categories, not a definitive
diagnosis. Do not share keys, recordings or transcripts when seeking support. The provider
response body is not logged or forwarded. For STT the default batch model is `scribe_v2`;
realtime models require a different API and are not supported by this worker.

## Model compatibility

`mistralClient.js` keeps a small table of what each model accepts, so pointing
`MISTRAL_MODEL` at another Mistral model cannot turn every turn into a failed request.
Mistral validates the request body per model and answers **422** for parameters the model
does not support — a status that is deliberately *not* retried, so a single unsupported
field would fail every call until the config changed.

The default, **Mistral Large 3** (`mistral-large-2512`):

- is **instruct-only** — there is no thinking phase, and the model does not accept
  `reasoning_effort`. The client therefore never sends it, even when
  `MISTRAL_REASONING_EFFORT` is set (it warns once and continues).
- has a **256k context** and an **8k per-reply output cap**. A larger `max_tokens`
  (e.g. an explicit override above `PROFILE_MAX_TOKENS`) is capped to the published
  limit with a warning instead of being rejected. The reply-length escalation that grows
  `max_tokens` after a `finish_reason=length` reply never exceeds the cap either.
- was **deprecated by Mistral on 2026-10-31** and is scheduled for retirement on
  **2027-04-29**; `mistral-large-4` is the replacement. Pinning `mistral-large-2512`
  keeps today's behaviour (the `-latest` aliases move to the newer model) — switching is
  a `MISTRAL_MODEL` change only, and `mistral-large-4` takes `reasoning_effort=high`
  (or `medium` / `low`), which this client passes through.

Other models in the table: `ministral-*`, `codestral*`, `devstral*`, `voxtral*`,
`open-*`, `magistral-*` and older pinned `mistral-large-*` snapshots are treated as
instruct-only; `mistral-small-2603` / `mistral-small-4`, `mistral-medium-3-5`,
`mistral-large-4` / `mistral-large-latest` and `zai-glm-*` are sent their published
`reasoning_effort` values only.

A model that is **not** in the table — a brand-new release, or whatever sits behind a
custom `MISTRAL_API_URL` — is sent the request untouched: the client cannot know its
limits, and `MISTRAL_API_URL` may point at a server that is not Mistral at all. Every
model added to the table is covered by `test/mistralClient.test.js`.

## Mistral API errors

Calls to Mistral go through `mistralClient.js`. Never `console.error` a raw axios error
object from these calls — it contains `config.headers.Authorization`, i.e. the raw API
key. Use `describeMistralError(error)`, which builds a short summary without any headers;
that is what the endpoints log and return in the `details` field of an error response.
Every response also includes an `X-Request-Id` header for correlation.

Run the tests with `npm test` (stubbed Mistral server, no real API key needed).

## Free response humanizer

`POST /ugcw_rp` is the same battle roleplay pipeline as `POST /wrestling_bot`, except it does **not** scale damage by height or weight. Self height and weight are still accepted and injected into the system prompt. Each fighter's state can be supplied either as a nested object (`self` / `opponent`, with `health`, `stamina`, `trapped`) or as flat fields (`self_health` / `self_stamina` / `self_trapped` and `opponent_health` / `opponent_stamina` / `opponent_trapped`). Anything omitted defaults to a fresh fighter (100 health, 100 stamina, not trapped). These states change move damage, the local humanizer (trapped skips phrase-dropping), and the move limiter (low health or being trapped caps outbound moves).

Position-aware checks also track ring positions automatically for each user and battle endpoint, saving the state alongside that endpoint's memory. Clear outcomes in the user's action and AI reply update the positions; the next request uses the saved state without needing extra fields. The result includes `meta.current_positioning` once either fighter's position is known. This is a lightweight narrative tracker, so it only infers positions from recognizable moves or explicit descriptions. AI attacks are treated as attempts for position tracking, not automatic knockdowns. The model is prompted to consider direction and reach, but this is not a deterministic geometry check: a downward kick by itself can reach a standing opponent if the attacker jumps, and ambiguous attacks may still be counted as damage.

You can override or seed either or both positions on any turn with `positioning: { user: 'standing', opponent: 'grounded' }` (also accepts `self` / `attacker` and `target` / `defender` keys), or the flat `user_position` and `opponent_position` fields. A partial override changes only the supplied fighter and preserves the other tracked position; use `'unknown'` to explicitly clear one. Supported positions are `standing`, `grounded`, `seated`, `kneeling`, `cornered`, and `ropes` (common aliases such as `down`, `on the mat`, `upright`, and `corner` are normalized). The server checks common move families that need an upright or grounded opponent, plus standing attacker requirements for charging attacks. If a known position conflicts with the move, it is reported in `meta.move_positioning`, the user's move deals no damage, and the model is instructed not to narrate it as successful. If a message explicitly describes getting the target into the required position first (for example, pulling them to their feet before a suplex), that transition is accepted.

Both directions of a battle turn are resolved, and each one damages the *other* fighter:

- An attack found in the request `message` is dealt by `self` and damages `opponent` → `meta.opponent` plus `meta.damage.from_user`.
- An attack found in the generated AI reply is dealt by `opponent` and damages `self` → `meta.self` plus `meta.damage.from_ai`.

Each damage object contains `health`, `stamina`, and `bodyPart`, and is zeroed when that side did not attack (attacks in the AI reply are only resolved after generation, so narration alone never invents a hit). Feed `meta.self` and `meta.opponent` back in as the next request's `self` / `opponent` to carry the match forward. Memory for this endpoint is stored in a separate `_ugcw` folder pair.

Both `POST /wrestling_bot` and `POST /wrestling_chat` pass successful model text through a
small local humanizer by default. It is **free**: it has no external service, API key,
account, network request, or per-response charge. The humanizer only makes conservative
wording changes; it does not generate new moves, alter the response order, or take control
of the opponent. URLs, inline/fenced code, and `[1]`-style citation markers are preserved
as-is.

What the humanizer does (all deterministic, no extra model call):

- drops AI / essay boilerplate (`As an AI …`, `It is important to note that …`,
  `In conclusion`, …) and re-capitalizes the sentence that follows
- swaps formal connectors for spoken ones (`furthermore` → `Plus,`, `therefore` → `So,`,
  `delve` → `dig`, `extremely` → `really`, …)
- contracts the full set a person would contract (`I have` → `I've`, `you would not` →
  `you wouldn't`, `let us` → `let's`, `who is` → `who's`, `you will` → `you'll`, …),
  with negatives resolved before positives so `you would not` never becomes `you'd not`
- tidies lowercase `i` → `I` and stray space before punctuation

What makes replies sound human beyond the humanizer (prompt + sampling, no extra cost):

- **Voice prompts, not just rules.** The battle and chat system prompts now carry a
  `Human voice` block: mix short fragments with longer sentences, never start every
  sentence with `I`, vary openers turn to turn, mirror the user's energy/length, show
  fatigue in the voice when health/stamina is low, and match a short example line's
  feel without copying it. Persona prompts built by `buildSystemPrompt` get the same
  reminder (`HUMAN_VOICE_REMINDER`) on top of the person's own speech patterns,
  catchphrases, and example lines.
- **Sampling.** Defaults are `temperature 0.9` + `top_p 0.95` (see `MISTRAL_TEMPERATURE`
  / `MISTRAL_TOP_P` above). The old fixed `0.8` with no `top_p` sampled the same safe
  token too often, which reads as repetitive and robotic even when the prompt is good.
- **Anti-robot bans in the prompt.** No `furthermore` / `moreover` / `delve` /
  `it is important to note` / `as an AI`, no bullet lists or perfect 3-point structure
  unless asked — the humanizer is a backstop, the prompt is the first line of defence.

If replies still feel flat, tune in this order: (1) raise `MISTRAL_TEMPERATURE` toward
`1.0`–`1.1`, (2) check the persona's `speech_patterns` / example lines — a thin profile
gives a thin voice, (3) only then consider a second model pass, which costs latency and
money on every turn and can invent moves the sanitizer then has to clean up.

To bypass it for one response, send `humanize: false` (or `humanize: 'false'` for a
form-encoded request). The `RESPONSE_HUMANIZER_ENABLED=false` environment variable changes
the default for all requests. On battle responses, humanization occurs before the existing
move/stamina sanitizer, so the existing `your turn.` and move-limit rules still apply.

## Personality profiles (`POST /personality_profile`)

Upload a journal, letter, transcript, or any text document about a person and the server
builds a **psychological profile**, extracts **recallable memories**, and writes an
**AI system prompt** that recreates their voice. Analysis follows the Academic Psychologist
method (Big Five, attachment theory, Vaillant defenses, CBT distortions, relational models):
observe evidence first, name the framework and its limits, never reduce a person to a DSM
code. The profile and memories are stored in that caller's own memory folder
(`<base>_profiles`), keyed by the person's name — isolated from chat, battle, and UGCW memory.

```js
await fetch(`${apiUrl}/personality_profile`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    user_id: userId,
    person_name: 'Mara Quinn',
    document: journalText          // or `text` / `journal`
    // replace: true               // optional; default merges into an existing profile
  })
});
```

Multipart uploads work too (`files`, `file`, or `document`). Supported types: `txt`, `md`,
`json`, `html`, `csv`, `rtf`, `pdf`, `docx`. Images and audio are rejected unless you also
send a `transcript` (OCR or audio transcript). Omit `consent` to proceed; `consent: false`
returns 400. A `privacy_notice` is included on profile responses.

What comes back:

```jsonc
{
  "person_name": "Mara Quinn",
  "person_key": "mara_quinn",
  "profile": {
    "summary": "…",
    "frameworks_used": [{ "name": "Big Five", "limitations": "…" }],
    "big_five": { "extraversion": { "level": "Low", "manifestation": "writes instead of calling" } },
    "attachment": { "style": "Dismissive-Avoidant", "triggered_by": "being needed" },
    "defense_mechanisms": { "primary": [{ "label": "intellectualization" }], "under_stress": [] },
    "core_wound": { "label": "…" },
    "coping_strategy": { "adaptive": "…", "maladaptive": "…" },
    "blind_spot": { "label": "…" },
    "cognitive_distortions": [],
    "personality_traits": [{ "trait": "guarded", "evidence": "…", "confidence": "high" }],
    "characteristics": [],
    "mindsets": [],
    "psychological_indicators": [{ "label": "…", "not_a_diagnosis": true }],
    "speech_patterns": { "tone": "dry", "catchphrases": [], "example_lines": [] },
    "ideologies": [],
    "values": [],
    "fears": [],
    "motivations": [],
    "relationships": [{ "name": "Dad", "model": "Attachment", "unspoken_contract": "…" }],
    "memories": [{
      "type": "event",
      "title": "Dad stopped calling",
      "content": "He stopped calling after the funeral.",
      "who": ["Dad"],
      "importance": "high",
      "evidence": "…"
    }],
    "disclaimer": "Inferred from the supplied documents for persona recreation only. …"
  },
  "memories": [ /* same list, also stored at the top level for the AI to reference */ ],
  "system_prompt": "You are Mara Quinn. Stay in character…",
  "sources": [{ "filename": "journal.txt", "charCount": 1200, "excerpt": "…" }],
  "meta": { "memory_folder": "profiles", "merged": false, "memory_count": 1 }
}
```

`psychological_indicators` are **inferred from the text for persona recreation only** — not
a clinical diagnosis or medical advice. Traits are not diagnoses.

Memories are concrete events, people, places, quotes, and habits taken from the documents
(profile pass, then a second memory-extraction pass over document chunks). They are saved
with the profile, given ids, and retrieved by the current chat message so the model can
*reference a past it actually has* instead of inventing one. Contradictory sources are
kept as disputed rather than silently overwritten. Later uploads merge new memories with
existing ones (`replace: true` starts over). Full source text is archived (capped).
`PATCH` / `DELETE /personality_profile` edit or remove a profile; `PATCH` /
`DELETE /personality_profile/memory` edit one memory; `POST /personality_profile/restore`
rolls back a revision.

Speak as that person on chat:

```js
await fetch(`${apiUrl}/wrestling_chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    user_id: userId,
    person_name: 'Mara Quinn',   // loads system_prompt + retrieved memories
    message: 'What happened with your dad?'
    // humanize: true            // persona replies are not humanized unless you ask
    // learn_from_chat: true     // optional: extract new memories from this conversation
    // system_p: extraInstructions // merged with the persona prompt; does not replace it
  })
});
```

Or pass `system_p` yourself from the saved `system_prompt`. Read a saved profile with
`GET /personality_profile?user_id=…&person_name=…` (includes `memories`). List everyone
stored for a caller with `GET /personality_profiles?user_id=…`.

A browser form lives at **`GET /personality`**: drop a document (or paste the text), preview
what the page can read, then save through `POST /personality_profile`.

## Learn about the speaker from `/wrestling_chat`

Send `learn_personality: true` to opt in to analyzing the speaker's current message
and using their saved observations before replying. No document or existing
profile is required. Use a stable, authenticated `user_id` for the same speaker:

```json
{
  "user_id": "your-user-id",
  "message": "I usually prefer short, direct answers. I enjoy baking bread.",
  "learn_personality": true
}
```

The profiler looks for explicitly stated communication style, preferences,
interests, values, and habits. It saves at most one short note per category as
`key_info`, updating just the categories for which the new message provides
support. It checks that the model can point to an exact quote in the message,
but only saves the note, not the quote, in the speaker profile. This is for
non-clinical personalization, not diagnosis. The analysis uses only the current
speaker message, not earlier turns or AI messages. It makes one additional
Mistral call for eligible messages; if analysis fails, the chat still replies
and can use previously saved notes. The reply shape is unchanged: `{ "response": "..." }`.

- `GET /wrestling_chat/personality?user_id=…` returns `{ "key_info": { ... } }`
  (empty when there are no saved notes).
- `DELETE /wrestling_chat/personality?user_id=…` clears learned notes without
  deleting ordinary chat history. Future opted-in turns can learn new notes.
- Omit `learn_personality` or set it to `false` to skip learning **and** skip using
  these notes for that turn. Normal chat history and memory still work as before.

`person_name` still selects the persona the bot plays. `learn_from_chat` is the
separate, existing option for adding biographical memories to that named persona;
`learn_personality` never modifies the named persona. Only enable speaker learning
with the speaker's permission. Deploy these routes behind an authenticated gateway
that binds `user_id` to the caller; a supplied `user_id` is not authentication.

## Troubleshooting common logs

### `Mistral API attempt 1 of 4 failed ... timeout of 30000ms exceeded`

The server successfully received the request, but Mistral did not answer within
`MISTRAL_TIMEOUT_MS` for that attempt. The client retries transient failures automatically.
If this happens often, try increasing `MISTRAL_TIMEOUT_MS`, switching `MISTRAL_MODEL` to a
faster model, or reducing how much `system_p`/memory text is sent with each request. The
server already caps model-visible memory with `MODEL_MEMORY_CHAR_LIMIT` so old accumulated
facts do not make every Mistral call grow forever.

### `Mistral API request failed: unexpected error: Mistral API returned an empty or malformed reply`

The call reached Mistral and got a `200` back, but the completion contained no usable text.
The client now:

- accepts the non-standard shapes Mistral returns (content as an array of chunks, or a
  double-encoded JSON body) instead of rejecting them,
- treats a genuinely empty completion as transient and retries it automatically with the
  same backoff as 429/5xx responses, and
- when the reply stays empty through all retries, logs the *shape* of what came back
  (e.g. `shape=content-missing`, `shape=content-chunks`, `shape=content-string`) and the
  upstream `finish_reason` so the cause is visible.

Common follow-ups:

- **`finish_reason=length`** with **`reasoning_only=true`**: a reasoning model
  spent the whole token budget on thinking chunks and emitted no text. The client
  grows `max_tokens` automatically on each retry (×4, floor 1024, cap 4096), but if
  the model still never stops reasoning the only real fix is configuration:
  **set `MISTRAL_REASONING_EFFORT=none`** (reasoning models only — instruct-only
  models such as `mistral-large-2512` reject the field with HTTP 422, so the client
  omits it for them) or switch `MISTRAL_MODEL` to a non-reasoning model such as
  `mistral-large-2512`.
  Reasoning turns that take tens of seconds also trip reverse-proxy timeouts, so this
  misconfiguration is the usual root cause of `HTTP 499`-style client-closed errors
  (see below).
- **`finish_reason=content_filter`**: the request was refused; the client does not retry
  these because an identical request will be refused again.
- **`shape=content-missing` / `finish_reason=stop`**: usually an overloaded platform
  answering with an empty string. Retries normally absorb this — if you see it in logs
  persistently, it is upstream; check Mistral's status page and consider a smaller/faster
  `MISTRAL_MODEL`.

### `HTTP 499` / `Mistral HTTP 499: ...` (or an nginx 499 in the edge logs)

499 is not an official HTTP status — it is nginx's "Client Closed Request": whoever called
(the browser, the caller's HTTP client, or a proxy in front of either side) gave up before
the response finished. In this app it almost always means the upstream Mistral turn was too
slow, typically because a **reasoning model** was thinking for tens of seconds per turn while
the client waited. Retrying with a bigger token budget (below) makes each attempt slower, so
an all-reasoning reply multiplies the wall-clock and trips the caller's timeout.

Fixes, in order:

1. If `MISTRAL_MODEL` is a reasoning model, **set `MISTRAL_REASONING_EFFORT=none`** — the
   emptiest-thinking turns also become the fastest.
2. If you cannot change the reasoning effort, switch `MISTRAL_MODEL` to a non-reasoning
   model (e.g. `mistral-large-2512`).
3. Only then, raise `MISTRAL_TIMEOUT_MS` (default 30000) or the caller's own timeout — and
   check the proxy in front of the deployment for a `proxy_read_timeout` shorter than the
   slowest allowed Mistral turn.
4. `MISTRAL_MAX_RETRIES` (default 3) multiplies the worst-case latency when every attempt
   fails; lowering it to 1–2 caps the user-facing wait while still absorbing blips.

The client treats a `499` response from Mistral itself as retryable (like a transient 5xx).

### `Rejected malformed JSON: POST /wrestling_bot`

The request never reached the route or Mistral: Express rejected the HTTP body because it
was not valid JSON. To pinpoint the issue, server warnings and HTTP 400 responses include
a `snippet` preview showing the characters around the parse failure (with the offending
token highlighted).

Common causes include:
- **`Unexpected token y in JSON at position ...`**:
  - **Unescaped quotes in `system_p` or `message`**: hand-concatenating JSON strings when the
    text contains quotes (e.g. dialogue like `Jax says "your turn"` or `"you won't win"`)
    terminates the JSON string prematurely. The parser then encounters the raw word starting
    with `y` outside quotes.
  - **Unquoted booleans**: sending `"in_battle": yes` instead of `"in_battle": true` or
    `"in_battle": "yes"`. In JSON, only `true`, `false`, and `null` are recognized literal
    tokens; bare words like `yes` cause `Unexpected token y`.
  - **Unquoted string interpolation**: e.g. `"message": ${message}` or `"in_battle": ${inBattle}`
    where the variable starts with `y` or is unquoted.
- To avoid log floods, only the first few malformed JSON warnings per minute are printed
  in full; later ones are summarized.

## Sending requests

Always let a JSON serializer encode the **complete** request object. In particular, do not
interpolate `message` or `system_p` into a hand-built JSON string: prompts commonly contain
quotes and newlines, which make that string invalid and cause `Unexpected token ... in JSON`
errors before the request reaches either route.

```js
await fetch(`${apiUrl}/wrestling_bot`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    user_id: userId,
    message,
    system_p: systemPrompt,
    in_battle: true,
    stats
  })
});
```

Malformed request bodies receive a JSON `400` response with `error: "Invalid JSON body."`,
`snippet` (showing the offending snippet around the syntax failure), and a `request_id`
that also appears in the `X-Request-Id` response header and server logs.
The server does not guess how to repair invalid JSON, because arbitrary prompt text makes
that lossy and ambiguous.

If your client cannot safely produce JSON, send form-encoded fields instead. This avoids
having to escape quotes and newlines inside `message` or `system_p`:

```js
const body = new URLSearchParams({
  user_id: userId,
  message,
  system_p: systemPrompt,
  in_battle: 'true',
  stats: JSON.stringify(stats)
});

await fetch(`${apiUrl}/wrestling_bot`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body
});
```

## How memory is stored

The bot's memory lives in the MongoDB database (the "memory folder"). Inside it, **every
user gets TWO folder pairs of their own** — one pair per endpoint — so the wrestling
battle bot and the casual chat bot keep **separate** conversation histories. This is what
keeps the `/wrestling_chat` conversation distinct from battle roleplay (and vice versa):

```
<database>/                      ← the memory folder
├── memory_r_12345_chats         ← chat messages via POST /wrestling_chat
├── memory_r_12345_facts         ← character facts via POST /wrestling_chat
├── memory_r_12345_chats_battle  ← chat messages via POST /wrestling_bot
├── memory_r_12345_facts_battle  ← character facts via POST /wrestling_bot
├── memory_r_12345_profiles      ← psychological profiles keyed by person name
├── memory_r_67890_chats
├── memory_r_67890_facts
└── …
```

Folder names are derived from the user id (`memory_r_<user_id>` for ids made of letters,
digits, `-` and `_`; `memory_b_<base64url>` or `memory_h_<sha256>` for anything else), with
`_chats` / `_facts` (chat scope), `_chats_battle` / `_facts_battle` (battle scope), or
`_profiles` (one document per person name) appended to pick the folder, so they are always
unique per user and always valid in MongoDB. A new user's folders are created automatically the first time anything is stored
or read for them.

Each folder holds **one memory file** — a single document keyed by the user id:

```jsonc
// <base>_chats — the chat messages folder
{
  "_id": "<user_id>",
  "user_id": "<user_id>",
  "chats": [ { "role": "user", "message": "…", "timestamp": "…" } ],  // conversation history
  "created_at": "…",
  "updated_at": "…"
}

// <base>_facts — the character facts folder
{
  "_id": "<user_id>",
  "user_id": "<user_id>",
  "character_facts": "…",   // the memory string sent to the model
  "matches":   [ { "text": "…", "timestamp": "…" } ],  // matches that came up
  "key_facts": [ { "text": "…", "timestamp": "…" } ],  // notable events / facts
  "created_at": "…",
  "updated_at": "…"
}
```

Folders and their indexes are created automatically. Because a MongoDB document maxes out
at 16 MB, the chats file keeps the most recent `MEMORY_CHAT_LIMIT` chats and the facts
file the most recent `MEMORY_FACT_LIMIT` matches / key facts. Only the **10 most recent
chats** (`MODEL_HISTORY_LIMIT`) from the current conversation are sent as conversation turns.

For ordinary `/wrestling_chat`, the server also searches the same user's stored chat,
`/wrestling_bot`, and `/ugcw_rp` chat and facts files for relevant older entries. It
sends at most six short, matching excerpts as labeled historical data, not as live
conversation or an active wrestling match. The lookup uses keyword overlap, so it can
miss relevant material. Named persona chats remain isolated and use only the selected
persona's existing profile, memories and conversation; other personas are not searched.

Cross-context excerpts are filtered for common private/sensitive terms, contact details,
and instruction-like text. **This is best-effort filtering, not a privacy guarantee**:
unlabeled sensitive information may be missed, and model output cannot be guaranteed.
Current chat history and its existing character facts, as well as a selected persona's
profile and memories, still go to the model under the existing rules. Avoid storing secrets
or sensitive information that must never be sent to the model. Folder isolation relies on
`user_id`; it is not authentication, so deployments must authenticate and authorize callers
before trusting that ID.

On startup, any data still stored in an older layout — the old flat `memory` collection or
the previous single-folder layout (one folder per user holding chats and facts together) —
is split into the **battle-scoped** folder pair automatically (the wrestling battle bot is
the original product, so the un-scoped legacy history belongs to it; the casual chat bot
starts with a clean slate). This is idempotent and never deletes the originals, so
restarting never duplicates anything and upgrading never loses data. Once you are happy
everything moved over, you can drop those old collections by hand.

## Migrating your old history

`migrate.js` copies existing history into the MongoDB memory files, either from the old
SQLite database (`wrestling_bot.db`) or from the MySQL database this bot used before.

1. Get your Railway MongoDB URL — on the Railway dashboard, open the MongoDB service →
   **Variables** tab → copy `MONGO_URL` (or `MONGO_PUBLIC_URL` when running from your own machine).
2. Run the migration (from this folder):

   ```bash
   npm install

   # from the old SQLite database
   MONGO_URL="mongodb://user:pass@host:27017" npm run migrate
   node migrate.js /path/to/wrestling_bot.db --url "mongodb://user:pass@host:27017"

   # or from the previous MySQL database
   node migrate.js --from-mysql "mysql://user:pass@host:3306/railway" --url "mongodb://user:pass@host:27017"
   ```

The script copies the conversations and the memory string (including timestamps), and
fills in the `matches` and `key_facts` lists from it. It is safe to run multiple times —
chats that are already in a memory file are skipped, and anything the app has already
written to MongoDB is left untouched.

Reading the SQLite source needs Node >= 22.13 (uses the built-in `node:sqlite`) or the
`better-sqlite3` package; reading the MySQL source needs `mysql2`. Both are installed as
dev dependencies (`npm install`) and are only used by the migration.
