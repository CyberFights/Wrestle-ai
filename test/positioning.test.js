'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePosition,
  normalizePositioning,
  mergePositioning,
  classifyPositionRequirement,
  validateMovePosition
} = require('../positioning');

test('normalizes positioning aliases and nested participant keys', () => {
  assert.equal(normalizePosition('on the mat'), 'grounded');
  assert.deepEqual(normalizePositioning({ self: 'upright', target: 'corner' }), {
    user: 'standing',
    opponent: 'cornered'
  });
});

test('partial manual overrides preserve the other fighter and can explicitly clear a position', () => {
  assert.deepEqual(mergePositioning(
    { user: 'standing', opponent: 'grounded' },
    { opponent: 'upright' }
  ), { user: 'standing', opponent: 'standing' });
  assert.deepEqual(mergePositioning(
    { user: 'standing', opponent: 'grounded' },
    { opponent: 'unknown' }
  ), { user: 'standing', opponent: 'unknown' });
});

test('does not make a positional claim when no move requirement or position is known', () => {
  assert.equal(classifyPositionRequirement('I punch your jaw'), null);
  assert.deepEqual(validateMovePosition('I suplex you', {}), {
    checked: false,
    possible: true,
    move: 'standing grapple',
    positions: { user: 'unknown', opponent: 'unknown' }
  });
});

test('rejects moves that conflict with known target and attacker positions', () => {
  const targetDown = validateMovePosition('I hit a suplex', { opponent: 'grounded' });
  assert.equal(targetDown.possible, false);
  assert.match(targetDown.reason, /requires the opponent to be upright/i);

  const attackerDown = validateMovePosition('I charge and hit a clothesline', { user: 'grounded', opponent: 'standing' });
  assert.equal(attackerDown.possible, false);
  assert.match(attackerDown.reason, /requires the attacker to be upright/i);

  const standingTarget = validateMovePosition('I pin you', { opponent: 'standing' });
  assert.equal(standingTarget.possible, false);
  assert.match(standingTarget.reason, /requires the opponent to be grounded/i);
});

test('allows a move that explicitly changes the target position first', () => {
  const result = validateMovePosition('I pull you to your feet and hit a suplex', { opponent: 'grounded' });
  assert.equal(result.possible, true);
});

test('tracks the AI standing up after crouching, without assuming a downward kick requires a grounded target', () => {
  const { advancePositioning } = require('../positioning');
  const positions = advancePositioning('I crouch down, grinning. I stand up, cracking my knuckles.', {}, 'opponent', false);
  assert.equal(positions.opponent, 'standing');
  assert.equal(validateMovePosition('I leapt downwards and kicked you in the abs', positions).possible, true);
});

test('an explicit final target position is not overwritten by a presumed move outcome', () => {
  const { advancePositioning } = require('../positioning');
  const positions = advancePositioning('I suplex you, then pull you to your feet', { opponent: 'standing' });
  assert.equal(positions.opponent, 'standing');
});
