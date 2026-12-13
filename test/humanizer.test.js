'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { humanizeText, humanizeResponse } = require('../humanizer');

test('humanizer turns common formal phrasing into natural conversational wording', () => {
  const input = 'It is important to note that I am not backing down. I will keep fighting because I cannot quit.';

  assert.equal(
    humanizeText(input),
    "I'm not backing down. I'll keep fighting because I can't quit."
  );
});

test('humanizer keeps the original actions and sentence order intact', () => {
  const input = 'At this point in time, I am going to grab the ropes. Additionally, you are not getting past me.';

  assert.equal(
    humanizeText(input),
    "Now, I'm going to grab the ropes. Also, you aren't getting past me."
  );
});

test('humanizer does not rewrite URLs or inline/fenced code', () => {
  const input = 'I am ready. Read `I am not changing` and visit https://example.test/I_am.\n```txt\nI will not change\n```';

  assert.equal(
    humanizeText(input),
    "I'm ready. Read `I am not changing` and visit https://example.test/I_am.\n```txt\nI will not change\n```"
  );
});

test('humanizer can be disabled without changing the response', () => {
  const input = 'I am ready, and I will not quit.';

  assert.equal(humanizeResponse(input, { enabled: false }), input);
});

test('trapped status skips phrase-dropping rewrites but still contracts', () => {
  const input = 'It is important to note that I am not backing down.';
  assert.equal(
    humanizeText(input, { trapped: true }),
    "It's important to note that I'm not backing down."
  );
});

test('humanizer leaves citation markers pointing at the same sources', () => {
  const input = 'It is important to note that I am not guessing here: the ridge slipped twice [1], and I will cite it again [12] below.';

  assert.equal(
    humanizeText(input),
    "I'm not guessing here: the ridge slipped twice [1], and I'll cite it again [12] below."
  );
});

test('humanizer strips AI self-reference and essay connectors', () => {
  assert.equal(
    humanizeText('As an AI language model, I cannot help with that. Furthermore, I will not do it.'),
    "I can't help with that. Plus, I won't do it."
  );
  assert.equal(
    humanizeText('Moreover, you have been warned. Therefore, I will not back down.'),
    "Plus, you've been warned. So, I won't back down."
  );
});

test('humanizer contracts the full verb set a person would contract', () => {
  assert.equal(
    humanizeText('I have been here. You have been here. He has been here. She has been here.'),
    "I've been here. You've been here. He's been here. She's been here."
  );
  assert.equal(
    humanizeText('You would not believe it. He could not move. She should not stay.'),
    "You wouldn't believe it. He couldn't move. She shouldn't stay."
  );
  assert.equal(
    humanizeText('Let us go. Who is ready? Where is the rope? How is it going?'),
    "Let's go. Who's ready? Where's the rope? How's it going?"
  );
  assert.equal(
    humanizeText('You will fall. He will rise. It will hurt.'),
    "You'll fall. He'll rise. It'll hurt."
  );
});

test('humanizer capitalizes the sentence after dropping boilerplate and fixes lowercase i', () => {
  assert.equal(
    humanizeText('It is important to note that the ridge slipped. i am still here.'),
    'The ridge slipped. I\'m still here.'
  );
  assert.equal(
    humanizeText('It is worth noting that i will not quit.'),
    'I won\'t quit.'
  );
});

test('humanizer swaps formal intensifiers and delve for plain words', () => {
  assert.equal(
    humanizeText('This is extremely painful. Let us delve into it.'),
    "This is really painful. Let's dig into it."
  );
});
