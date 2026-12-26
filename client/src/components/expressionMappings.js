/**
 * Expression Mappings for the Shuggi Avatar Expression_Controller.
 *
 * Maps emotions returned by the Emotion_Detector to VRM blend-shape
 * configurations. Also defines ownership boundaries so that the
 * Expression_Controller never conflicts with Blink or LipSync systems.
 *
 * VRM standard expression names used here:
 *   happy, sad, angry, surprised, relaxed (preset expressions)
 *
 * @module expressionMappings
 */

// ─────────────────────────────────────────────────────────────────────────────
// 2.1 — Emotion-to-blend-shape configuration for all 8 emotions
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Maps each supported emotion to its target VRM blend-shape values.
 * Keys are VRM expression names; values are intensities in [0.0, 1.0].
 * The Expression_Controller scales these by the emotion confidence score.
 *
 * @type {Record<string, Record<string, number>>}
 */
export const EMOTION_EXPRESSIONS = {
  happy: { happy: 0.7, relaxed: 0.3 },
  excited: { happy: 0.9, surprised: 0.4 },
  sad: { sad: 0.7 },
  concerned: { angry: 0.3, sad: 0.2 },
  angry: { angry: 0.8 },
  curious: { surprised: 0.4 },
  calm: { relaxed: 0.5, happy: 0.2 },
  neutral: {},
};

// ─────────────────────────────────────────────────────────────────────────────
// 2.2 — Protected targets the Expression_Controller must never write to
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Blend-shape targets owned by other animation systems (Blink + LipSync).
 * The Expression_Controller must skip these at all times to avoid conflicts.
 *
 * - "blink" is owned by Blink.jsx
 * - Mouth visemes are owned by LipSync.jsx
 *
 * @type {readonly string[]}
 */
export const PROTECTED_TARGETS = Object.freeze([
  "blink",
  "aa",
  "ih",
  "ou",
  "ee",
  "oh",
]);

// ─────────────────────────────────────────────────────────────────────────────
// 2.3 — Mouth-related targets excluded while LipSync is active
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Mouth-related morph targets and their known VRM name variants.
 * The Expression_Controller must not write to any of these while LipSync is
 * actively speaking. Once LipSync stops, a 100 ms grace period passes before
 * the Expression_Controller may resume writing to these targets.
 *
 * Variants sourced from the VISEME_KEYS map in LipSync.jsx.
 *
 * @type {readonly string[]}
 */
export const MOUTH_TARGETS = Object.freeze([
  // Primary viseme keys
  "aa",
  "ih",
  "ou",
  "ee",
  "oh",
  // LipSync.jsx alternate name variants
  "a",
  "A",
  "mouthA",
  "mouthAa",
  "viseme_aa",
  "i",
  "I",
  "mouthI",
  "viseme_ih",
  "u",
  "U",
  "mouthU",
  "viseme_ou",
  "e",
  "E",
  "mouthE",
  "viseme_ee",
  "o",
  "O",
  "mouthO",
  "viseme_oh",
  "mouthOpen",
]);

/**
 * Grace period (ms) to wait after LipSync stops before the Expression_Controller
 * resumes writing to mouth-related targets.
 *
 * @type {number}
 */
export const LIP_SYNC_RELEASE_DELAY_MS = 100;

// ─────────────────────────────────────────────────────────────────────────────
// 2.4 — Transition duration configuration per emotion (400–800 ms)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Duration (ms) for linearly interpolating from the previous expression to
 * the target emotion's blend-shape configuration.
 *
 * Faster transitions are used for high-energy emotions (excited, angry) while
 * slower, gentler transitions are used for low-energy states (calm, sad).
 *
 * @type {Record<string, number>}
 */
export const TRANSITION_DURATIONS = {
  happy: 500,
  excited: 400,
  sad: 700,
  concerned: 600,
  angry: 400,
  curious: 500,
  calm: 800,
  neutral: 600,
};

// ─────────────────────────────────────────────────────────────────────────────
// 2.5 — Micro-expression definitions for idle state
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} MicroExpression
 * @property {string} name - Descriptive identifier for the micro-expression
 * @property {Record<string, number>} targets - VRM expression targets with
 *   delta values (max 0.15 per requirement)
 * @property {number} minInterval - Minimum random interval before triggering (ms)
 * @property {number} maxInterval - Maximum random interval before triggering (ms)
 * @property {number} minDuration - Minimum hold duration (ms)
 * @property {number} maxDuration - Maximum hold duration (ms)
 */

/**
 * Micro-expressions applied during idle state to keep the avatar feeling alive.
 * Each entry fires at a random interval within [minInterval, maxInterval] and
 * holds for a random duration within [minDuration, maxDuration].
 *
 * Blend-shape deltas must not exceed 0.15 (requirement 2-AC5).
 *
 * @type {readonly MicroExpression[]}
 */
export const MICRO_EXPRESSIONS = Object.freeze([
  {
    name: "browRaise",
    targets: { surprised: 0.12 },
    minInterval: 3000,
    maxInterval: 8000,
    minDuration: 400,
    maxDuration: 1000,
  },
  {
    name: "slightSmile",
    targets: { happy: 0.1 },
    minInterval: 4000,
    maxInterval: 8000,
    minDuration: 500,
    maxDuration: 1000,
  },
  {
    name: "browFurrow",
    targets: { angry: 0.08 },
    minInterval: 5000,
    maxInterval: 8000,
    minDuration: 400,
    maxDuration: 800,
  },
  {
    name: "subtleRelax",
    targets: { relaxed: 0.1 },
    minInterval: 4000,
    maxInterval: 7000,
    minDuration: 600,
    maxDuration: 1000,
  },
]);

// ─────────────────────────────────────────────────────────────────────────────
// Derived helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Set of all supported emotion keys for quick validation.
 *
 * @type {ReadonlySet<string>}
 */
export const SUPPORTED_EMOTIONS = Object.freeze(
  new Set(Object.keys(EMOTION_EXPRESSIONS))
);

/**
 * Returns the blend-shape config for a given emotion, or the neutral config
 * if the emotion is unrecognized.
 *
 * @param {string} emotion - Emotion label from the Emotion_Detector
 * @returns {Record<string, number>} Target blend-shape values
 */
export function getExpressionForEmotion(emotion) {
  return EMOTION_EXPRESSIONS[emotion] ?? EMOTION_EXPRESSIONS.neutral;
}

/**
 * Returns the transition duration (ms) for a given emotion, defaulting to
 * 600 ms for unrecognized emotions.
 *
 * @param {string} emotion - Emotion label from the Emotion_Detector
 * @returns {number} Duration in milliseconds
 */
export function getTransitionDuration(emotion) {
  return TRANSITION_DURATIONS[emotion] ?? 600;
}

/**
 * Checks whether a given blend-shape target is protected (owned by Blink or
 * LipSync) and should not be written to by the Expression_Controller.
 *
 * @param {string} target - VRM expression/morph target name
 * @returns {boolean}
 */
export function isProtectedTarget(target) {
  return PROTECTED_TARGETS.includes(target);
}

/**
 * Checks whether a given blend-shape target is a mouth-related target that
 * should be excluded while LipSync is actively speaking.
 *
 * @param {string} target - VRM expression/morph target name
 * @returns {boolean}
 */
export function isMouthTarget(target) {
  return MOUTH_TARGETS.includes(target);
}
