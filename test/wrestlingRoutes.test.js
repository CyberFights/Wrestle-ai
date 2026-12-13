'use strict';

/*
 * Route-level behavior test for wrestling.js — run with: npm test
 *
 * Boots the REAL express app against two fakes:
 *   • memoryStore.js → in-memory stand-in with the same exported API
 *   • the Mistral API → a local stub HTTP server
 *
 * …and pins down the exact API contract the app has always had:
 *   POST /wrestling_bot  → { response, updated_stats, meta }   (+ damage math)
 *   POST /ugcw_rp        → { response, meta: { opponent } }    (no size scaling)
 *   POST /wrestling_chat → { response }
 *   errors               → 400 / 500 shapes
 *   the model receives only the 10 most recent messages, each exactly once.
 *
 * The app exports `app` and only listens when run directly, so this file
 * creates (and cleanly closes) its own server.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const Module = require('module');

const { DEFAULT_MODEL } = require('../mistralClient');

const API_KEY = 'route-test-key';

// ---------- in-memory memoryStore stand-in (same API as memoryStore.js) ----------

const chats = new Map(); // `${userId}|${scope}` → [{ role, content }]
const facts = new Map(); // `${userId}|${scope}` → string
const ringPositions = new Map(); // `${userId}|${scope}` → position object
const calls = { storeMessage: [], getLastMessages: [] };

// Keys the in-memory folders by user + endpoint scope, mirroring the real
// memoryStore: battle and chat histories must never share a folder.
function scopeKey(userId, scope) {
  return `${String(userId)}|${scope}`;
}

const failingReads = new Map();
function checkRead(userId, method) {
  if (failingReads.get(userId) === method) throw new Error('Storage unavailable in test');
}

const fakeMemoryStore = {
  MODEL_HISTORY_LIMIT: 10,
  async initDb() {},
  async storeMessage(userId, message, role, scope) {
    calls.storeMessage.push({ userId: String(userId), role, scope });
    const id = scopeKey(userId, scope);
    if (!chats.has(id)) chats.set(id, []);
    chats.get(id).push({ role, content: message });
  },
  async getLastMessages(userId, limit = 10, scope) {
    checkRead(userId, 'getLastMessages');
    const returned = (chats.get(scopeKey(userId, scope)) || []).slice(-limit).map(m => ({ ...m }));
    calls.getLastMessages.push({ userId: String(userId), limit, scope, returned });
    return returned;
  },
  async getChatMemoryEntries(userId, scope) {
    return [
      ...(chats.get(scopeKey(userId, scope)) || []).map(row => `[${row.role}] ${row.content}`),
      ...String(facts.get(scopeKey(userId, scope)) || '').split(/\s*\|\s*/)
    ];
  },
  async getCharacterFacts(userId, scope) {
    checkRead(userId, 'getCharacterFacts');
    return facts.get(scopeKey(userId, scope)) || '';
  },
  async updateCharacterFacts(userId, nextFacts, scope) {
    facts.set(scopeKey(userId, scope), nextFacts);
  },
  async getRingPositioning(userId, scope) {
    checkRead(userId, 'getRingPositioning');
    return ringPositions.get(scopeKey(userId, scope)) || null;
  },
  async setRingPositioning(userId, positioning, scope) {
    ringPositions.set(scopeKey(userId, scope), { ...positioning });
  }
};

// ---------- stub Mistral API ----------

const mistralRequests = [];
let stubStatus = 200;
const STUB_REPLY = 'I stagger back, grinning. your turn.';
let stubReply = STUB_REPLY;

const mistralStub = http.createServer((req, res) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    mistralRequests.push({ authorization: req.headers.authorization, body: JSON.parse(raw || '{}') });
    res.writeHead(stubStatus, { 'Content-Type': 'application/json' });
    if (stubStatus === 200) {
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: stubReply } }] }));
    } else {
      res.end(JSON.stringify({ message: 'service unavailable' }));
    }
  });
});

// ---------- helpers ----------

function requestRaw(method, path, rawBody, headers = { 'Content-Type': 'application/json' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: server.address().port, path, method, headers, signal: AbortSignal.timeout(2000) },
      res => {
        let raw = '';
        res.on('data', chunk => { raw += chunk; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(raw); } catch (err) { /* leave null */ }
          resolve({ status: res.statusCode, body: parsed, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    req.end(rawBody);
  });
}

function request(method, path, body) {
  return requestRaw(method, path, body == null ? undefined : JSON.stringify(body));
}

function requestForm(method, path, body) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(body || {})) {
    params.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  return requestRaw(
    method,
    path,
    params.toString(),
    { 'Content-Type': 'application/x-www-form-urlencoded' }
  );
}

// ---------- boot ----------

let server;

before(async () => {
  await new Promise(resolve => mistralStub.listen(0, '127.0.0.1', resolve));

  process.env.MISTRAL_API_KEY = API_KEY;
  process.env.MISTRAL_API_URL = `http://127.0.0.1:${mistralStub.address().port}/v1/chat/completions`;
  process.env.MISTRAL_MAX_RETRIES = '0'; // keep the failure-case test instant
  delete process.env.RESPONSE_HUMANIZER_ENABLED; // default-on behavior is under test

  // Swap memoryStore for the in-memory stand-in before the app loads it.
  const originalLoad = Module._load;
  Module._load = function load(request, parent) {
    if (parent && parent.filename.endsWith('wrestling.js') && request === './memoryStore') {
      return fakeMemoryStore;
    }
    return originalLoad.apply(this, arguments);
  };

  const { app } = require('../wrestling.js');
  await new Promise(resolve => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await new Promise(resolve => mistralStub.close(resolve));
});

// ---------- tests ----------

test('GET / keeps its old "private interface" 500 guard', async () => {
  const res = await request('GET', '/');
  assert.equal(res.status, 500);
  assert.match(res.body.error, /private/i);
});

test('POST endpoints return a clean JSON 400 for malformed JSON bodies', async () => {
  const storedBefore = calls.storeMessage.length;
  const mistralBefore = mistralRequests.length;

  // This mimics a caller interpolating prompt text containing quotes instead
  // of passing the full object through JSON.stringify.
  const res = await requestRaw(
    'POST',
    '/wrestling_bot',
    '{"user_id":"broken","message":"I yell "your turn.""}'
  );

  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'Invalid JSON body.');
  assert.match(res.body.details, /serialize/i);
  assert.equal(typeof res.body.request_id, 'string');
  assert.equal(res.headers['x-request-id'], res.body.request_id);
  assert.equal(typeof res.body.snippet, 'string');
  assert.ok(res.body.snippet.includes('our turn'));
  assert.equal(calls.storeMessage.length, storedBefore, 'the malformed request must not reach the route');
  assert.equal(mistralRequests.length, mistralBefore, 'the malformed request must not reach Mistral');
});

test('POST endpoints return diagnostic snippet when token y is unexpected (e.g. unquoted yes)', async () => {
  const res = await requestRaw(
    'POST',
    '/wrestling_bot',
    '{"user_id":"u1","in_battle":yes,"message":"hello"}'
  );

  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'Invalid JSON body.');
  assert.equal(typeof res.body.snippet, 'string');
  assert.ok(res.body.snippet.includes('yes') || res.body.snippet.includes('in_battle'));
});

test('POST /wrestling_bot keeps the 400 shape on missing fields', async () => {
  const res = await request('POST', '/wrestling_bot', { user_id: 'route-user' });
  assert.deepEqual(res.status, 400);
  assert.deepEqual(res.body, { error: 'Missing user_id or message.' });
});

test('POST /wrestling_bot accepts form-encoded fields when JSON escaping is awkward', async () => {
  mistralRequests.length = 0;
  const stats = { health: 91, stamina: 87, head: 2, ribs: 3, arms: 4, legs: 5 };
  const message = 'I shout "your turn" without throwing a strike.\nStill just talking.';

  const res = await requestForm('POST', '/wrestling_bot', {
    user_id: 'form-user',
    message,
    in_battle: 'false',
    height: '72',
    weight: '210',
    stats
  });

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.updated_stats, stats, 'form-encoded false must not be treated as truthy');
  assert.equal(res.body.meta.target, null);
  assert.equal(res.body.meta.repeated_count, 0);

  const conversation = mistralRequests[mistralRequests.length - 1].body.messages.filter(m => m.role !== 'system');
  assert.equal(conversation[conversation.length - 1].content, message);
});

test('POST /wrestling_bot success contract: response + updated_stats + meta', async () => {
  const res = await request('POST', '/wrestling_bot', {
    user_id: 'stats-user',
    message: 'I punch your jaw',
    in_battle: true,
    height: 72,
    weight: 210,
    stats: { health: 100, stamina: 100, head: 0, ribs: 0, arms: 0, legs: 0 },
    previous_target: null,
    repeated_count: 0
  });

  assert.equal(res.status, 200);
  assert.equal(typeof res.body.response, 'string');
  assert.ok(res.body.response.endsWith('your turn.'));

  // strike to the head at 72in/210lb: health -5, stamina -4, head +8
  assert.deepEqual(res.body.updated_stats, { health: 95, stamina: 96, head: 8, ribs: 0, arms: 0, legs: 0 });
  assert.deepEqual(res.body.meta, { target: 'head', repeated_count: 1 });

  // both turns were stored, in order
  const stored = calls.storeMessage.filter(c => c.userId === 'stats-user').map(c => c.role);
  assert.deepEqual(stored, ['user', 'assistant']);
});

test('POST /wrestling_bot skips damage for a positionally impossible move', async () => {
  const res = await request('POST', '/wrestling_bot', {
    user_id: 'bot-impossible-position-user',
    message: 'I suplex you',
    in_battle: true,
    positioning: { user: 'standing', opponent: 'seated' },
    stats: { health: 100, stamina: 100 }
  });

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.updated_stats, { health: 100, stamina: 100, head: 0, ribs: 0, arms: 0, legs: 0 });
  assert.equal(res.body.meta.move_positioning.possible, false);
});

test('battle damage state is kept in the system prompt even with a custom system_p', async () => {
  mistralRequests.length = 0;

  const res = await request('POST', '/wrestling_bot', {
    user_id: 'custom-sp-user',
    message: 'I punch your jaw',
    system_p: 'Custom battle persona instructions.',
    in_battle: true,
    stats: { health: 100, stamina: 100, head: 0, ribs: 0, arms: 0, legs: 0 },
    previous_target: null,
    repeated_count: 0
  });

  assert.equal(res.status, 200);
  const payload = mistralRequests[mistralRequests.length - 1].body;
  const systemPrompt = payload.messages.find(
    m => m.role === 'system' && !m.content.startsWith('Memory: ')
  );

  assert.match(systemPrompt.content, /Custom battle persona instructions\./);
  assert.ok(!systemPrompt.content.includes('pro-wrestling persona'), 'custom prompt must replace the default');
  assert.match(systemPrompt.content, /Current Damage State:/);
  assert.match(systemPrompt.content, /Health: 95%/);
  assert.match(systemPrompt.content, /Head Damage: 8%/);
});

test('damage state is omitted when not in battle even with a custom system_p', async () => {
  mistralRequests.length = 0;

  const res = await request('POST', '/wrestling_bot', {
    user_id: 'custom-sp-no-battle-user',
    message: 'hello there',
    system_p: 'Custom battle persona instructions.',
    in_battle: false
  });

  assert.equal(res.status, 200);
  const payload = mistralRequests[mistralRequests.length - 1].body;
  const systemPrompt = payload.messages.find(
    m => m.role === 'system' && !m.content.startsWith('Memory: ')
  );
  assert.equal(systemPrompt.content, 'Custom battle persona instructions.');
});

test('the model only ever receives the 10 most recent messages, each exactly once', async () => {
  mistralRequests.length = 0;
  calls.getLastMessages.length = 0;

  for (let i = 1; i <= 14; i += 1) {
    const res = await request('POST', '/wrestling_bot', { user_id: 'window-user', message: `message ${i}` });
    assert.equal(res.status, 200);
  }

  const lastCall = mistralRequests[mistralRequests.length - 1].body;
  const conversation = lastCall.messages.filter(m => m.role !== 'system');

  assert.equal(conversation.length, 10, 'model context must be exactly the last 10 messages');
  // The payload must be exactly what the history fetch returned for this turn:
  // the 10 most recent stored entries (user and assistant turns interleaved),
  // in order, ending with the current message.
  const historyFetch = calls.getLastMessages[calls.getLastMessages.length - 1];
  assert.deepEqual(conversation, historyFetch.returned);
  assert.equal(conversation[conversation.length - 1].role, 'user');
  assert.equal(
    conversation[conversation.length - 1].content,
    'message 14',
    'the current message must be the last entry'
  );
  assert.equal(
    conversation.filter(m => m.content === 'message 14').length,
    1,
    'the latest user message must appear exactly once (it was duplicated before)'
  );
  assert.ok(calls.getLastMessages.every(c => c.limit === 10), 'history fetch must ask for 10');
});

test('character facts still flow into the prompt as the Memory system message', async () => {
  mistralRequests.length = 0;

  await request('POST', '/wrestling_bot', { user_id: 'facts-user', message: 'that match was wild' });
  assert.ok(facts.get('facts-user|battle').includes('New match discussed: that match was wild'));

  await request('POST', '/wrestling_bot', { user_id: 'facts-user', message: 'hello again' });
  const lastMessages = mistralRequests[mistralRequests.length - 1].body.messages;
  const memoryMessage = lastMessages.find(m => m.role === 'system' && m.content.startsWith('Memory: '));
  assert.ok(memoryMessage, 'a Memory system message must be present');
  assert.match(memoryMessage.content, /New match discussed: that match was wild/);
});

test('long character facts are capped before sending them to Mistral', async () => {
  mistralRequests.length = 0;
  facts.set('long-facts-user|battle', `old-start-${'x'.repeat(6500)}RECENT_MARKER`);

  const res = await request('POST', '/wrestling_bot', { user_id: 'long-facts-user', message: 'hello again' });

  assert.equal(res.status, 200);
  const lastMessages = mistralRequests[mistralRequests.length - 1].body.messages;
  const memoryMessage = lastMessages.find(m => m.role === 'system' && m.content.startsWith('Memory: '));
  assert.ok(memoryMessage, 'a Memory system message must be present');
  assert.ok(memoryMessage.content.includes('Earlier memory omitted'));
  assert.ok(memoryMessage.content.includes('RECENT_MARKER'), 'recent facts should be preserved');
  assert.ok(!memoryMessage.content.includes('old-start-'), 'oldest facts should be omitted');
  assert.ok(memoryMessage.content.length < 6200, 'model-visible memory stays bounded');
});

test('casual chat is not primed by prior battle turns', async () => {
  mistralRequests.length = 0;

  // A battle turn stores wrestling-style messages for the same user…
  await request('POST', '/wrestling_bot', {
    user_id: 'isolation-user',
    message: 'I slam you into the mat',
    in_battle: true
  });

  // …then a plain chat message must reach the model with only chat context.
  await request('POST', '/wrestling_chat', {
    user_id: 'isolation-user',
    message: 'hey Jax, how are you doing?'
  });

  const payload = mistralRequests[mistralRequests.length - 1].body;
  const conversation = payload.messages.filter(m => m.role !== 'system');

  assert.deepEqual(
    conversation.map(m => m.content),
    ['hey Jax, how are you doing?'],
    'battle history must not leak into the casual chat context'
  );

  const systemPrompt = payload.messages.find(
    m => m.role === 'system' && !m.content.startsWith('Memory: ')
  );
  assert.match(systemPrompt.content, /conversationalist/, 'chat must use the conversational persona');
});

test('POST /ugcw_rp returns the opponent state after applying unscaled damage', async () => {
  mistralRequests.length = 0;

  const res = await request('POST', '/ugcw_rp', {
    user_id: 'ugcw-user',
    message: 'I punch your jaw',
    in_battle: true,
    height: 80,
    weight: 320,
    self_health: 100,
    self_trapped: false,
    opponent: { health: 100, stamina: 100, trapped: false }
  });

  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body), ['response', 'meta']);
  // The 80in / 320lb size would scale /wrestling_bot damage down. /ugcw_rp
  // instead applies the base strike directly to the returned opponent state.
  assert.deepEqual(res.body.meta.opponent, {
    health: 95,
    stamina: 96,
    trapped: false
  });

  const payload = mistralRequests[mistralRequests.length - 1].body;
  const systemPrompt = payload.messages.find(
    m => m.role === 'system' && !m.content.startsWith('Memory: ')
  );
  assert.match(systemPrompt.content, /Height: 80 in/);
  assert.match(systemPrompt.content, /Weight: 320 lbs/);
  assert.match(systemPrompt.content, /Opponent:\nHealth: 95%/);
  assert.match(systemPrompt.content, /Trapped: no/);
});

test('POST /ugcw_rp health and trapped status change opponent damage', async () => {
  const healthy = await request('POST', '/ugcw_rp', {
    user_id: 'ugcw-trap-user-a',
    message: 'I punch your jaw',
    in_battle: true,
    self_health: 100,
    self_trapped: false,
    opponent: { health: 100, stamina: 100, trapped: false }
  });

  const trapped = await request('POST', '/ugcw_rp', {
    user_id: 'ugcw-trap-user-b',
    message: 'I punch your jaw',
    in_battle: true,
    self_health: 20,
    self_trapped: true,
    opponent: { health: 20, stamina: 100, trapped: false }
  });

  assert.equal(healthy.status, 200);
  assert.equal(trapped.status, 200);
  assert.equal(healthy.body.meta.opponent.health, 95);
  assert.ok(
    20 - trapped.body.meta.opponent.health < 100 - healthy.body.meta.opponent.health,
    'self trapped + low health should deal less damage'
  );
});

test('POST /ugcw_rp applies the AI reply attack to the user fighter, not the opponent twice', async () => {
  const previousReply = stubReply;
  stubReply = 'I roar and slam you into the mat. your turn.';

  try {
    const res = await request('POST', '/ugcw_rp', {
      user_id: 'ugcw-ai-damage-user',
      message: 'I punch your jaw',
      in_battle: true,
      self_health: 100,
      self_stamina: 100,
      self_trapped: false,
      opponent: { health: 100, stamina: 100, trapped: false }
    });

    assert.equal(res.status, 200);

    // Only the user's strike touches the opponent: the AI's slam must not be
    // subtracted from the opponent a second time.
    assert.deepEqual(res.body.meta.damage.from_user, { health: 5, stamina: 4, bodyPart: 8 });
    assert.deepEqual(res.body.meta.opponent, { health: 95, stamina: 96, trapped: false });

    // …and the slam in the AI reply lands on the user's own fighter.
    assert.deepEqual(res.body.meta.damage.from_ai, { health: 12, stamina: 8, bodyPart: 15 });
    assert.deepEqual(res.body.meta.self, { health: 88, stamina: 92, trapped: false });
  } finally {
    stubReply = previousReply;
  }
});

test('POST /ugcw_rp remembers a move outcome and checks positioning on the next turn', async () => {
  const first = await request('POST', '/ugcw_rp', {
    user_id: 'ugcw-position-memory-user',
    message: 'I suplex you',
    in_battle: true
  });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.meta.current_positioning, { user: 'unknown', opponent: 'grounded' });

  const second = await request('POST', '/ugcw_rp', {
    user_id: 'ugcw-position-memory-user',
    message: 'I suplex you again',
    in_battle: true
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.meta.move_positioning.possible, false);
  assert.deepEqual(second.body.meta.damage.from_user, { health: 0, stamina: 0, bodyPart: 0 });
  assert.equal(second.body.meta.current_positioning.opponent, 'grounded');
});

test('POST /ugcw_rp lets a partial position override correct tracked state', async () => {
  const userId = 'ugcw-position-override-user';
  const seeded = await request('POST', '/ugcw_rp', {
    user_id: userId,
    message: 'I punch your jaw',
    in_battle: true,
    positioning: { user: 'standing', opponent: 'grounded' }
  });
  assert.equal(seeded.status, 200);

  const corrected = await request('POST', '/ugcw_rp', {
    user_id: userId,
    message: 'I hit you with a suplex',
    in_battle: true,
    positioning: { opponent: 'standing' }
  });
  assert.equal(corrected.status, 200);
  assert.equal(corrected.body.meta.move_positioning.possible, true);
  assert.deepEqual(corrected.body.meta.move_positioning.positions, {
    user: 'standing',
    opponent: 'standing'
  });
  assert.equal(corrected.body.meta.damage.from_user.health, 12);
});

test('POST /ugcw_rp rejects a user move that conflicts with supplied positioning', async () => {
  mistralRequests.length = 0;
  const res = await request('POST', '/ugcw_rp', {
    user_id: 'ugcw-impossible-position-user',
    message: 'I hit you with a suplex',
    in_battle: true,
    positioning: { user: 'standing', opponent: 'grounded' },
    opponent: { health: 100, stamina: 100, trapped: false }
  });

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.meta.damage.from_user, { health: 0, stamina: 0, bodyPart: 0 });
  assert.equal(res.body.meta.opponent.health, 100, 'an impossible move must not deal damage');
  assert.equal(res.body.meta.move_positioning.checked, true);
  assert.equal(res.body.meta.move_positioning.possible, false);
  assert.match(res.body.meta.move_positioning.reason, /opponent to be upright/i);
  const systemMessage = mistralRequests.at(-1).body.messages.find(m => m.role === 'system');
  assert.match(systemMessage.content, /Current positioning/);
  assert.match(systemMessage.content, /do not narrate it as successful/i);
});

test('POST /ugcw_rp leaves the user fighter untouched when the AI reply has no attack', async () => {
  // STUB_REPLY ("I stagger back, grinning.") carries no attack verb.
  const res = await request('POST', '/ugcw_rp', {
    user_id: 'ugcw-no-ai-attack-user',
    message: 'I punch your jaw',
    in_battle: true,
    self_health: 70,
    self_stamina: 60,
    opponent: { health: 100, stamina: 100, trapped: false }
  });

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.meta.self, { health: 70, stamina: 60, trapped: false });
  assert.deepEqual(res.body.meta.damage.from_ai, { health: 0, stamina: 0, bodyPart: 0 });
  assert.equal(res.body.meta.opponent.health, 95, 'the user move still damages the opponent');
});

test('POST /ugcw_rp AI damage grows against a hurt user fighter', async () => {
  const previousReply = stubReply;
  stubReply = 'I roar and slam you into the mat. your turn.';

  try {
    const healthy = await request('POST', '/ugcw_rp', {
      user_id: 'ugcw-ai-dmg-healthy',
      message: 'I punch your jaw',
      in_battle: true,
      self_health: 100,
      opponent: { health: 100, stamina: 100, trapped: false }
    });

    const hurt = await request('POST', '/ugcw_rp', {
      user_id: 'ugcw-ai-dmg-hurt',
      message: 'I punch your jaw',
      in_battle: true,
      self_health: 20,
      opponent: { health: 100, stamina: 100, trapped: false }
    });

    assert.equal(healthy.status, 200);
    assert.equal(hurt.status, 200);
    assert.ok(
      20 - hurt.body.meta.self.health > 100 - healthy.body.meta.self.health,
      'a hurt user fighter should take more damage from the AI attack'
    );
    assert.ok(hurt.body.meta.self.health >= 0, 'health stays clamped at 0');
  } finally {
    stubReply = previousReply;
  }
});

test('POST /ugcw_rp accepts a nested self object and round-trips both fighter states', async () => {
  mistralRequests.length = 0;

  const res = await request('POST', '/ugcw_rp', {
    user_id: 'ugcw-self-object-user',
    message: 'I stare you down and wait',
    in_battle: true,
    self: { health: 64, stamina: 41, trapped: true },
    opponent: { health: 55, stamina: 33, trapped: false }
  });

  assert.equal(res.status, 200);
  // Neither side attacked, so both states come back exactly as supplied.
  assert.deepEqual(res.body.meta.self, { health: 64, stamina: 41, trapped: true });
  assert.deepEqual(res.body.meta.opponent, { health: 55, stamina: 33, trapped: false });

  const payload = mistralRequests[mistralRequests.length - 1].body;
  const systemPrompt = payload.messages.find(
    m => m.role === 'system' && !m.content.startsWith('Memory: ')
  );
  assert.match(systemPrompt.content, /Health: 64%\nStamina: 41%\nTrapped: yes/);
  assert.match(systemPrompt.content, /Opponent:\nHealth: 55%\nStamina: 33%\nTrapped: no/);
});

test('POST /ugcw_rp history is isolated from wrestling_bot', async () => {
  mistralRequests.length = 0;

  await request('POST', '/wrestling_bot', {
    user_id: 'ugcw-iso-user',
    message: 'I slam you into the mat',
    in_battle: true
  });

  await request('POST', '/ugcw_rp', {
    user_id: 'ugcw-iso-user',
    message: 'hey from ugcw'
  });

  const payload = mistralRequests[mistralRequests.length - 1].body;
  const conversation = payload.messages.filter(m => m.role !== 'system');
  assert.deepEqual(
    conversation.map(m => m.content),
    ['hey from ugcw'],
    'battle history must not leak into /ugcw_rp'
  );
});

test('POST /wrestling_chat success contract is unchanged', async () => {
  const before = mistralRequests.length;
  const res = await request('POST', '/wrestling_chat', { user_id: 'chat-user', message: 'yo Jax' });

  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body), ['response'], 'chat endpoint returns only { response }');
  assert.equal(res.body.response, STUB_REPLY);

  const payload = mistralRequests[mistralRequests.length - 1].body;
  assert.equal(payload.max_tokens, 250);
  assert.equal(payload.temperature, 0.9);
  assert.equal(payload.top_p, 0.95);
  assert.equal(payload.model, DEFAULT_MODEL, 'chat uses the configured Mistral model');
  assert.ok(mistralRequests.length > before);
});

test('responses are humanized locally by default and callers can opt out', async () => {
  const previousReply = stubReply;
  stubReply = 'I am not backing down. I will grab the ropes. your turn.';

  try {
    const botRes = await request('POST', '/wrestling_bot', {
      user_id: 'humanizer-bot-user',
      message: 'keep talking',
      humanize: true
    });
    assert.equal(botRes.status, 200);
    assert.equal(botRes.body.response, "I'm not backing down. I'll grab the ropes. your turn.");

    const chatRes = await request('POST', '/wrestling_chat', {
      user_id: 'humanizer-chat-user',
      message: 'keep talking'
    });
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.body.response, "I'm not backing down. I'll grab the ropes. your turn.");

    const rawRes = await request('POST', '/wrestling_chat', {
      user_id: 'humanizer-raw-user',
      message: 'keep talking',
      humanize: false
    });
    assert.equal(rawRes.status, 200);
    assert.equal(rawRes.body.response, stubReply);

    process.env.RESPONSE_HUMANIZER_ENABLED = 'false';
    const disabledByServerRes = await request('POST', '/wrestling_chat', {
      user_id: 'humanizer-server-off-user',
      message: 'keep talking'
    });
    assert.equal(disabledByServerRes.status, 200);
    assert.equal(disabledByServerRes.body.response, stubReply);

    const requestOverrideRes = await request('POST', '/wrestling_chat', {
      user_id: 'humanizer-server-override-user',
      message: 'keep talking',
      humanize: true
    });
    assert.equal(requestOverrideRes.status, 200);
    assert.equal(requestOverrideRes.body.response, "I'm not backing down. I'll grab the ropes. your turn.");
  } finally {
    delete process.env.RESPONSE_HUMANIZER_ENABLED;
    stubReply = previousReply;
  }
});

test('a Mistral 503 still surfaces as the same 500 error shape (and leaks no key)', async () => {
  stubStatus = 503;
  try {
    const res = await request('POST', '/wrestling_bot', { user_id: 'err-user', message: 'any move' });
    assert.equal(res.status, 500);
    assert.equal(res.body.error, 'Mistral API error');
    assert.equal(typeof res.body.details, 'string');
    assert.match(res.body.details, /503/);
    assert.ok(!res.body.details.includes(API_KEY), 'details must never contain the API key');
  } finally {
    stubStatus = 200;
  }
});

test('battle routes carry the AI standing position into the next directional attack', async () => {
  for (const path of ['/wrestling_bot', '/ugcw_rp']) {
    const userId = `directional-position-${path}`;
    stubReply = 'I crouch down. I stand up, cracking my knuckles. your turn.';
    try {
      const first = await request('POST', path, { user_id: userId, message: 'I watch you.', in_battle: true });
      assert.equal(first.status, 200);
      assert.equal(first.body.meta.current_positioning.opponent, 'standing');
      stubReply = STUB_REPLY;
      const second = await request('POST', path, { user_id: userId, message: 'I leapt downwards and kicked you in the abs.', in_battle: true });
      assert.equal(second.status, 200);
      const prompt = mistralRequests.at(-1).body.messages[0].content;
      assert.match(prompt, /opponent\/target: standing/);
      assert.match(prompt, /direction, reach and target/);
      assert.match(prompt, /do not assume an attack lands/i);
    } finally {
      stubReply = STUB_REPLY;
    }
  }
});

test('casual chat recalls relevant same-user memories without importing battle turns or sensitive entries', async () => {
  const userId = 'cross-memory-user';
  chats.set(`${userId}|battle`, [
    { role: 'user', content: 'The championship tournament happened in Toronto.' },
    { role: 'assistant', content: 'The championship tournament was exciting.' },
    { role: 'user', content: 'The championship tournament password is swordfish.' },
    { role: 'user', content: 'We ate pizza at ringside.' }
  ]);
  facts.set(`${userId}|ugcw`, 'The championship tournament winner was Nova.');
  chats.set('another-user|battle', [{ role: 'user', content: 'The championship tournament winner was PRIVATE_OTHER_USER.' }]);
  const res = await request('POST', '/wrestling_chat', { user_id: userId, message: 'Tell me about the championship tournament.' });
  assert.equal(res.status, 200);
  const messages = mistralRequests.at(-1).body.messages;
  const recall = messages.find(m => m.role === 'system' && m.content.startsWith('Relevant historical excerpts'));
  assert.ok(recall);
  assert.match(recall.content, /Toronto/);
  assert.match(recall.content, /winner was Nova/);
  assert.doesNotMatch(recall.content, /swordfish|pizza|PRIVATE_OTHER_USER/);
  assert.match(recall.content, /past roleplay, not the current scene/);
  assert.deepEqual(messages.filter(m => m.role !== 'system').map(m => m.content), ['Tell me about the championship tournament.']);
});

test('unrelated battle memories are not recalled into casual conversation', async () => {
  const userId = 'cross-memory-unrelated';
  chats.set(`${userId}|battle`, [{ role: 'user', content: 'The championship tournament happened in Toronto.' }]);
  await request('POST', '/wrestling_chat', { user_id: userId, message: 'How is the weather today?' });
  assert.equal(mistralRequests.at(-1).body.messages.some(m => m.content.includes('championship tournament')), false);
});

test('voice routes are mounted and disabled without voice credentials', async () => {
  const res = await request('POST', '/voice/tts', { text: 'Hello Jax' });
  assert.equal(res.status, 503);
  assert.equal(res.body.error, 'Voice service is not configured.');
});

test('database read errors return a JSON 500 without calling Mistral', async t => {
  for (const path of ['/wrestling_bot', '/ugcw_rp', '/wrestling_chat']) {
    const methods = ['getLastMessages', 'getCharacterFacts'];
    if (path !== '/wrestling_chat') methods.push('getRingPositioning');
    for (const method of methods) {
      await t.test(`${path}: ${method}`, async () => {
        const id = `read-failure-${method}-${path}`;
        failingReads.set(id, method);
        try {
          const before = mistralRequests.length;
          const res = await request('POST', path, { user_id: id, message: 'Test', in_battle: true });
          assert.equal(res.status, 500);
          assert.equal(res.body.error, 'Database error');
          assert.equal(mistralRequests.length, before);
        } finally {
          failingReads.delete(id);
        }
      });
    }
  }
});
