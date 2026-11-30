'use strict';

const POSITION_ALIASES = new Map([
  ['standing', 'standing'], ['stand', 'standing'], ['upright', 'standing'],
  ['grounded', 'grounded'], ['ground', 'grounded'], ['down', 'grounded'], ['lying', 'grounded'], ['mat', 'grounded'], ['on the mat', 'grounded'], ['on the ground', 'grounded'], ['prone', 'grounded'], ['supine', 'grounded'],
  ['seated', 'seated'], ['sitting', 'seated'], ['seat', 'seated'],
  ['kneeling', 'kneeling'], ['kneeling down', 'kneeling'], ['knees', 'kneeling'],
  ['cornered', 'cornered'], ['corner', 'cornered'],
  ['against the ropes', 'ropes'], ['at the ropes', 'ropes'], ['ropes', 'ropes'], ['on the ropes', 'ropes']
]);

function normalizePosition(value) {
  const normalized = String(value == null ? '' : value).trim().toLowerCase().replace(/[_-]+/g, ' ');
  return POSITION_ALIASES.get(normalized) || 'unknown';
}

function normalizePositioning(value = {}) {
  let parsed = value;
  if (typeof parsed === 'string' && parsed.trim()) {
    try { parsed = JSON.parse(parsed); } catch (error) { parsed = {}; }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {};
  return {
    user: normalizePosition(parsed.user ?? parsed.self ?? parsed.attacker),
    opponent: normalizePosition(parsed.opponent ?? parsed.target ?? parsed.defender)
  };
}

function mergePositioning(current, overrides) {
  const next = normalizePositioning(current);
  let parsed = overrides;
  if (typeof parsed === 'string' && parsed.trim()) {
    try { parsed = JSON.parse(parsed); } catch (error) { parsed = {}; }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return next;

  const userKey = ['user', 'self', 'attacker'].find(key => Object.prototype.hasOwnProperty.call(parsed, key));
  const opponentKey = ['opponent', 'target', 'defender'].find(key => Object.prototype.hasOwnProperty.call(parsed, key));
  if (userKey && parsed[userKey] !== undefined) next.user = normalizePosition(parsed[userKey]);
  if (opponentKey && parsed[opponentKey] !== undefined) next.opponent = normalizePosition(parsed[opponentKey]);
  return next;
}

function classifyPositionRequirement(message) {
  const text = String(message || '').toLowerCase();
  const bringsTargetUpright = /\b(pull|drag|haul|lift|bring|hoist|roll)\b.{0,45}\b(to (their|your|his|her) feet|upright|standing)\b/.test(text);
  const bringsTargetDown = /\b(take|bring|pull|drag|throw|slam|knock|dump|takedown)\b.{0,45}\b(to the mat|down|to the ground|onto the canvas)\b/.test(text);

  if (/\b(pin|cover|stomp|elbow drop|leg drop|splash|moonsault|senton|diving (?:elbow|splash)|ground and pound)\b/.test(text)) {
    return { target: bringsTargetDown ? null : 'grounded', attacker: /\b(elbow drop|leg drop|splash|moonsault|senton|diving)\b/.test(text) ? 'standing' : null, move: 'ground attack' };
  }
  if (/\b(clothesline|spear|dropkick|tackle|charge|running attack)\b/.test(text)) {
    return { target: bringsTargetUpright ? null : 'standing', attacker: 'standing', move: 'standing charge' };
  }
  if (/\b(suplex|powerbomb|piledriver|chokeslam|ddt|body slam|bodyslam|slam|driver|irish whip|vertical suplex|german suplex)\b/.test(text)) {
    return { target: bringsTargetUpright ? null : 'standing', attacker: null, move: 'standing grapple' };
  }
  return null;
}

function validateMovePosition(message, positioning) {
  const positions = normalizePositioning(positioning);
  const requirement = classifyPositionRequirement(message);
  const result = {
    checked: Boolean(requirement && (positions.user !== 'unknown' || positions.opponent !== 'unknown')),
    possible: true,
    move: requirement?.move || null,
    positions
  };
  if (!requirement || !result.checked) return result;

  const uprightPositions = new Set(['standing', 'cornered', 'ropes']);
  if (requirement.target === 'grounded' && positions.opponent !== 'unknown' && positions.opponent !== 'grounded') {
    result.possible = false;
    result.reason = `This ${requirement.move} requires the opponent to be grounded, but they are ${positions.opponent}.`;
  } else if (requirement.target === 'standing' && positions.opponent !== 'unknown' && !uprightPositions.has(positions.opponent)) {
    result.possible = false;
    result.reason = `This ${requirement.move} requires the opponent to be upright, but they are ${positions.opponent}.`;
  } else if (requirement.attacker === 'standing' && positions.user !== 'unknown' && !uprightPositions.has(positions.user)) {
    result.possible = false;
    result.reason = `This ${requirement.move} requires the attacker to be upright, but you are ${positions.user}.`;
  }
  return result;
}

function describePosition(text, subject) {
  const source = String(text || '').toLowerCase();
  const subjectPattern = subject === 'actor' ? '(?:i|we|myself)' : '(?:you|your opponent|the opponent)';
  const standing = new RegExp(`\\b${subjectPattern}\\b.{0,35}\\b(standing|upright|on my feet|on your feet|on their feet)\\b`);
  const grounded = new RegExp(`\\b${subjectPattern}\\b.{0,35}\\b(grounded|down|lying|prone|on the mat|on the ground|on the canvas)\\b`);
  const seated = new RegExp(`\\b${subjectPattern}\\b.{0,35}\\b(seated|sitting)\\b`);
  const kneeling = new RegExp(`\\b${subjectPattern}\\b.{0,35}\\b(kneeling|on my knees|on your knees)\\b`);
  if (standing.test(source) || (subject === 'actor' && /\b(get|rise|climb|stand)\w*\b.{0,20}\b(to my feet|upright|up)\b/.test(source))) return 'standing';
  if (grounded.test(source) || (subject === 'actor' && /\b(fall|drop|land|collapse|crash)\w*\b.{0,20}\b(to the mat|to the ground|down|on the canvas)\b/.test(source))) return 'grounded';
  if (seated.test(source)) return 'seated';
  if (kneeling.test(source)) return 'kneeling';
  if (subject === 'target' && /\b(pull|drag|haul|lift|bring|hoist)\b.{0,45}\b(to (their|your|his|her) feet|upright|standing)\b/.test(source)) return 'standing';
  if (subject === 'target' && /\byou\s+(?:get|rise|climb|stand)\w*\b.{0,20}\b(?:to your feet|upright|up)\b/.test(source)) return 'standing';
  if (subject === 'target' && /\b(knock|take|bring|pull|drag|throw|slam|dump|takedown)\b.{0,45}\b(to the mat|down|to the ground|onto the canvas)\b/.test(source)) return 'grounded';
  return null;
}

// In first-person user text, the actor is the user; in the AI reply, the actor
// is the AI/opponent. Explicitly described movement wins, then recognized move
// outcomes provide a useful default for the next turn.
function advancePositioning(message, positioning, actor = 'user', moveLanded = true) {
  const current = normalizePositioning(positioning);
  const next = { ...current };
  const actorKey = actor === 'opponent' ? 'opponent' : 'user';
  const targetKey = actorKey === 'user' ? 'opponent' : 'user';
  const actorDescription = describePosition(message, 'actor');
  const targetDescription = describePosition(message, 'target');
  if (actorDescription) next[actorKey] = actorDescription;
  if (targetDescription) next[targetKey] = targetDescription;

  if (moveLanded && !targetDescription) {
    const requirement = classifyPositionRequirement(message);
    if (requirement?.target === 'standing') next[targetKey] = 'grounded';
    if (requirement?.target === 'grounded') next[targetKey] = 'grounded';
    // A clear slam/suplex family move usually leaves its target on the mat.
    if (/\b(slam|suplex|powerbomb|piledriver|chokeslam|ddt|body slam|bodyslam)\b/i.test(message)) {
      next[targetKey] = 'grounded';
    }
  }
  return next;
}

module.exports = {
  normalizePosition,
  normalizePositioning,
  mergePositioning,
  classifyPositionRequirement,
  validateMovePosition,
  advancePositioning
};
