/**
 * @fileoverview HandGestures Component (Gesture Engine)
 *
 * Behavior-only component that drives VRM humanoid arm/hand bone animations
 * based on speech content semantics and emotion state. Returns null (no DOM).
 *
 * Architecture:
 * - Parses response text for semantic markers to select gesture category
 * - Picks random variation within the chosen category
 * - Animates bones using ease-in-out interpolation between keyframes
 * - Modulates amplitude based on detected emotion
 * - Returns arms to neutral position within 600ms on speech end
 * - Handles short speech (< 500ms) with single hold gesture
 * - Uses additive blending at reduced weight when bone conflicts detected
 * - Never modifies Avatar group position (owned by Idle.jsx)
 * - Gracefully skips bones not exposed by the VRM model
 *
 * @module HandGestures
 */

import { useRef, useEffect } from "react";
import { useFrame } from "@react-three/fiber";
import { GESTURE_LIBRARY, NEUTRAL_POSITION } from "./gestureLibrary.js";

// ─── Constants ───────────────────────────────────────────────────────────────

/** VRM humanoid bone names targeted by this component */
const BONE_NAMES = [
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
];

/** Maps bone names to their arm side and joint key in gesture keyframes */
const BONE_MAP = {
  leftUpperArm: { arm: "leftArm", joint: "shoulder" },
  leftLowerArm: { arm: "leftArm", joint: "elbow" },
  leftHand: { arm: "leftArm", joint: "wrist" },
  rightUpperArm: { arm: "rightArm", joint: "shoulder" },
  rightLowerArm: { arm: "rightArm", joint: "elbow" },
  rightHand: { arm: "rightArm", joint: "wrist" },
};

/** Duration in ms for return-to-neutral transition after speech ends */
const RETURN_TO_NEUTRAL_DURATION = 600;

/** Speech duration threshold in ms — below this, play single gesture and hold */
const SHORT_SPEECH_THRESHOLD = 500;

/** Additive blending weight range when yielding to another system */
const ADDITIVE_WEIGHT_MIN = 0.2;
const ADDITIVE_WEIGHT_MAX = 0.5;

/**
 * Emotion-based amplitude multipliers.
 * Modulates gesture scale to match the emotional context.
 */
const EMOTION_AMPLITUDE = {
  excited: { min: 1.2, max: 1.4 },
  sad: { min: 0.5, max: 0.7 },
  concerned: { min: 0.5, max: 0.7 },
  neutral: { min: 1.0, max: 1.0 },
  happy: { min: 1.0, max: 1.1 },
  angry: { min: 1.1, max: 1.3 },
  curious: { min: 0.9, max: 1.0 },
  calm: { min: 0.8, max: 0.9 },
};

// ─── Animation State Enum ────────────────────────────────────────────────────

const STATE = {
  IDLE: "idle",
  PLAYING: "playing",
  HOLDING: "holding",
  RETURNING: "returning",
};

// ─── Utility Functions ───────────────────────────────────────────────────────

/**
 * Ease-in-out interpolation (quadratic).
 * @param {number} t - Progress value between 0 and 1
 * @returns {number} Eased value between 0 and 1
 */
function easeInOut(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/**
 * Linearly interpolate between two values.
 * @param {number} a - Start value
 * @param {number} b - End value
 * @param {number} t - Progress (0 to 1)
 * @returns {number}
 */
function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Interpolate between two Euler angle arrays [x, y, z] using eased progress.
 * @param {[number, number, number]} from - Start rotation
 * @param {[number, number, number]} to - End rotation
 * @param {number} t - Raw progress (0 to 1), will be eased internally
 * @returns {[number, number, number]} Interpolated rotation
 */
function interpolateRotation(from, to, t) {
  const eased = easeInOut(Math.max(0, Math.min(1, t)));
  return [
    lerp(from[0], to[0], eased),
    lerp(from[1], to[1], eased),
    lerp(from[2], to[2], eased),
  ];
}

/**
 * Random float in range [min, max].
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function randomInRange(min, max) {
  return min + Math.random() * (max - min);
}

/**
 * Select a random integer index from 0 to length-1.
 * @param {number} length
 * @returns {number}
 */
function randomIndex(length) {
  return Math.floor(Math.random() * length);
}

// ─── Text Parsing ────────────────────────────────────────────────────────────

/**
 * Parses response text and determines the appropriate gesture category.
 *
 * Priority order:
 * 1. Question marks → "thinking"
 * 2. List items (lines starting with number/bullet/dash) → "listing"
 * 3. Exclamation marks → "emphasis"
 * 4. No markers → "open-palm" (default)
 *
 * @param {string} text - The response text to parse
 * @returns {string} Gesture category key from GESTURE_LIBRARY
 */
function parseTextForGestureCategory(text) {
  if (!text || typeof text !== "string") {
    return "open-palm";
  }

  // Check for question marks → thinking
  if (text.includes("?")) {
    return "thinking";
  }

  // Check for list items — lines beginning with a number, bullet (•, *, ●), or dash
  const listPattern = /^[\s]*(\d+[.)]\s|[-•*●]\s)/m;
  if (listPattern.test(text)) {
    return "listing";
  }

  // Check for exclamation marks → emphasis
  if (text.includes("!")) {
    return "emphasis";
  }

  // Default — no semantic markers detected
  return "open-palm";
}

// ─── Gesture Selection ───────────────────────────────────────────────────────

/**
 * Selects a gesture sequence with random variation from the given category.
 * Falls back to open-palm if category is not found.
 *
 * @param {string} category - Gesture category key
 * @returns {import('./gestureLibrary.js').GestureSequence}
 */
function selectGesture(category) {
  const variations = GESTURE_LIBRARY[category] || GESTURE_LIBRARY["open-palm"];
  const index = randomIndex(variations.length);
  return variations[index];
}

// ─── Amplitude Modulation ────────────────────────────────────────────────────

/**
 * Gets the amplitude multiplier for the given emotion.
 * Returns a random value within the emotion's defined range.
 *
 * @param {string} emotion - Current emotion label
 * @returns {number} Amplitude multiplier (typically 0.5 to 1.4)
 */
function getAmplitudeMultiplier(emotion) {
  const config = EMOTION_AMPLITUDE[emotion] || EMOTION_AMPLITUDE.neutral;
  return randomInRange(config.min, config.max);
}

/**
 * Applies amplitude modulation to a rotation array.
 * Scales rotation values relative to neutral baseline.
 *
 * @param {[number, number, number]} rotation - Target rotation
 * @param {[number, number, number]} neutral - Neutral baseline rotation
 * @param {number} amplitude - Multiplier
 * @returns {[number, number, number]} Modulated rotation
 */
function applyAmplitude(rotation, neutral, amplitude) {
  return [
    neutral[0] + (rotation[0] - neutral[0]) * amplitude,
    neutral[1] + (rotation[1] - neutral[1]) * amplitude,
    neutral[2] + (rotation[2] - neutral[2]) * amplitude,
  ];
}

// ─── Bone Access Helpers ─────────────────────────────────────────────────────

/**
 * Safely retrieves a VRM humanoid bone node.
 * Returns null if the bone is not exposed by the model.
 *
 * @param {object|null} vrm - The VRM instance
 * @param {string} boneName - VRM humanoid bone name
 * @returns {object|null} The bone node or null
 */
function getBoneNode(vrm, boneName) {
  if (!vrm?.humanoid) return null;

  // Try getRawBoneNode first (preferred for direct manipulation)
  const rawBone = vrm.humanoid.getRawBoneNode?.(boneName);
  if (rawBone) return rawBone;

  // Fallback to getNormalizedBoneNode
  const normalizedBone = vrm.humanoid.getNormalizedBoneNode?.(boneName);
  return normalizedBone || null;
}

/**
 * Gets the neutral rotation for a specific bone.
 *
 * @param {string} boneName - VRM bone name
 * @returns {[number, number, number]} Neutral rotation [x, y, z]
 */
function getNeutralRotation(boneName) {
  const { arm, joint } = BONE_MAP[boneName];
  return NEUTRAL_POSITION[arm][joint];
}

/**
 * Gets the target rotation from a keyframe for a specific bone.
 *
 * @param {object} keyframe - Gesture keyframe object
 * @param {string} boneName - VRM bone name
 * @returns {[number, number, number]} Target rotation [x, y, z]
 */
function getKeyframeRotation(keyframe, boneName) {
  const { arm, joint } = BONE_MAP[boneName];
  return keyframe[arm][joint];
}

// ─── Component ───────────────────────────────────────────────────────────────

/**
 * HandGestures — Behavior-only component (returns null).
 *
 * Drives VRM arm/hand bone animations synchronized with speech.
 * Selects gestures based on text semantics, modulates by emotion,
 * and blends additively when conflicting with other animation systems.
 *
 * @param {object} props
 * @param {React.RefObject} props.avatarRef - Ref to ShuggiModel instance
 * @param {boolean} [props.enabled=true] - Whether gestures are active
 * @param {boolean} [props.speaking=false] - Whether the avatar is currently speaking
 * @param {string} [props.emotion="neutral"] - Current detected emotion
 * @param {string} [props.responseText=""] - Response text for semantic parsing
 * @returns {null}
 */
export default function HandGestures({
  avatarRef,
  enabled = true,
  speaking = false,
  emotion = "neutral",
  responseText = "",
}) {
  // ─── Mutable Animation State (refs avoid re-renders) ────────────────────

  /** Current animation state machine state */
  const stateRef = useRef(STATE.IDLE);

  /** The currently active gesture sequence */
  const gestureRef = useRef(null);

  /** Elapsed time in ms since gesture playback started */
  const elapsedRef = useRef(0);

  /** Amplitude multiplier for current gesture (set once per gesture) */
  const amplitudeRef = useRef(1.0);

  /** Whether we were speaking in the previous frame */
  const wasSpeakingRef = useRef(false);

  /** Time in ms since speaking started (for short speech detection) */
  const speakingDurationRef = useRef(0);

  /** Snapshot of bone rotations when return-to-neutral begins */
  const returnFromRef = useRef(null);

  /** Progress through return-to-neutral transition (0 to 1) */
  const returnProgressRef = useRef(0);

  /** Tracks which bones have conflicts with other systems */
  const boneConflictsRef = useRef(new Set());

  /** Previous bone rotations for conflict detection */
  const prevBoneRotationsRef = useRef({});

  /** Whether the gesture is being held (short speech scenario) */
  const holdingRef = useRef(false);

  // ─── Speech State Change Detection ─────────────────────────────────────

  useEffect(() => {
    if (!enabled) return;

    if (speaking && !wasSpeakingRef.current) {
      // Speech just started — select gesture and begin playback
      const category = parseTextForGestureCategory(responseText);
      const gesture = selectGesture(category);
      const amplitude = getAmplitudeMultiplier(emotion);

      gestureRef.current = gesture;
      amplitudeRef.current = amplitude;
      elapsedRef.current = 0;
      speakingDurationRef.current = 0;
      holdingRef.current = false;
      stateRef.current = STATE.PLAYING;
      returnFromRef.current = null;
      returnProgressRef.current = 0;
    } else if (!speaking && wasSpeakingRef.current) {
      // Speech just ended — begin return to neutral
      initiateReturnToNeutral();
    }

    wasSpeakingRef.current = speaking;
  }, [speaking, enabled, responseText, emotion]);

  /**
   * Captures current bone positions and transitions to RETURNING state.
   * For short speech (< 500ms), goes through HOLDING first.
   */
  function initiateReturnToNeutral() {
    const vrm = avatarRef.current?.vrm;

    // Snapshot current rotations as the starting point for return transition
    const snapshot = {};
    for (const boneName of BONE_NAMES) {
      const bone = getBoneNode(vrm, boneName);
      if (bone) {
        snapshot[boneName] = [bone.rotation.x, bone.rotation.y, bone.rotation.z];
      } else {
        snapshot[boneName] = getNeutralRotation(boneName);
      }
    }

    returnFromRef.current = snapshot;
    returnProgressRef.current = 0;

    // Short speech handling: if speech was < 500ms, the gesture is already
    // being held in place (it didn't finish its first cycle). Transition
    // directly to returning from whatever pose we're currently in.
    stateRef.current = STATE.RETURNING;
    gestureRef.current = null;
    holdingRef.current = false;
  }

  // ─── Per-Frame Animation Loop ──────────────────────────────────────────

  useFrame((_, delta) => {
    if (!enabled) return;

    const vrm = avatarRef.current?.vrm;
    if (!vrm) return;

    const deltaMs = delta * 1000;

    // Track speaking duration for short speech detection
    if (speaking) {
      speakingDurationRef.current += deltaMs;
    }

    // Detect bone conflicts: check if another system moved our bones
    detectBoneConflicts(vrm);

    switch (stateRef.current) {
      case STATE.PLAYING:
        updatePlaying(vrm, deltaMs);
        break;
      case STATE.HOLDING:
        // Hold current pose — nothing to update, just wait for speech end
        break;
      case STATE.RETURNING:
        updateReturning(vrm, deltaMs);
        break;
      case STATE.IDLE:
      default:
        break;
    }

    // Store current bone rotations for conflict detection next frame
    storeBoneRotations(vrm);
  });

  // ─── Playing State Update ──────────────────────────────────────────────

  /**
   * Advances gesture playback by interpolating between keyframes.
   * Handles looping for long speech and short-speech holding.
   *
   * @param {object} vrm - VRM instance
   * @param {number} deltaMs - Frame delta in milliseconds
   */
  function updatePlaying(vrm, deltaMs) {
    const gesture = gestureRef.current;
    if (!gesture || !gesture.keyframes || gesture.keyframes.length < 2) {
      stateRef.current = STATE.IDLE;
      return;
    }

    elapsedRef.current += deltaMs;
    const { keyframes, duration } = gesture;

    // Short speech handling: if speech duration is < 500ms and gesture
    // hasn't completed, hold at the peak keyframe
    if (
      speaking &&
      speakingDurationRef.current < SHORT_SPEECH_THRESHOLD &&
      elapsedRef.current >= keyframes[1].time
    ) {
      holdingRef.current = true;
      stateRef.current = STATE.HOLDING;
      // Apply the peak keyframe (second keyframe typically)
      applyKeyframePose(vrm, keyframes[1]);
      return;
    }

    // Loop gesture if speech is still active and we've exceeded duration
    if (speaking && elapsedRef.current >= duration) {
      elapsedRef.current = elapsedRef.current % duration;
    }

    // If not speaking and past duration, we shouldn't be here
    if (!speaking && elapsedRef.current >= duration) {
      initiateReturnToNeutral();
      return;
    }

    // Find surrounding keyframes for interpolation
    const currentTime = elapsedRef.current;
    let kfStart = keyframes[0];
    let kfEnd = keyframes[keyframes.length - 1];

    for (let i = 0; i < keyframes.length - 1; i++) {
      if (currentTime >= keyframes[i].time && currentTime < keyframes[i + 1].time) {
        kfStart = keyframes[i];
        kfEnd = keyframes[i + 1];
        break;
      }
    }

    // Calculate interpolation progress between the two keyframes
    const segmentDuration = kfEnd.time - kfStart.time;
    const segmentProgress =
      segmentDuration > 0
        ? (currentTime - kfStart.time) / segmentDuration
        : 1.0;

    // Apply interpolated pose to all bones
    applyInterpolatedPose(vrm, kfStart, kfEnd, segmentProgress);
  }

  // ─── Returning State Update ────────────────────────────────────────────

  /**
   * Smoothly returns all bones to neutral position over RETURN_TO_NEUTRAL_DURATION.
   *
   * @param {object} vrm - VRM instance
   * @param {number} deltaMs - Frame delta in milliseconds
   */
  function updateReturning(vrm, deltaMs) {
    returnProgressRef.current += deltaMs / RETURN_TO_NEUTRAL_DURATION;

    if (returnProgressRef.current >= 1.0) {
      // Transition complete — snap to neutral and go idle
      returnProgressRef.current = 1.0;
      applyNeutralPose(vrm);
      stateRef.current = STATE.IDLE;
      returnFromRef.current = null;
      return;
    }

    const snapshot = returnFromRef.current;
    if (!snapshot) {
      stateRef.current = STATE.IDLE;
      return;
    }

    // Interpolate from snapshot to neutral using ease-in-out
    for (const boneName of BONE_NAMES) {
      const bone = getBoneNode(vrm, boneName);
      if (!bone) continue; // 5.10: Skip bones gracefully

      const from = snapshot[boneName] || getNeutralRotation(boneName);
      const neutral = getNeutralRotation(boneName);
      const rotation = interpolateRotation(from, neutral, returnProgressRef.current);

      // 5.9: Apply with additive blending if conflict detected
      applyRotationToBone(bone, boneName, rotation);
    }
  }

  // ─── Pose Application Helpers ──────────────────────────────────────────

  /**
   * Applies an interpolated pose between two keyframes to all bones.
   *
   * @param {object} vrm - VRM instance
   * @param {object} kfStart - Start keyframe
   * @param {object} kfEnd - End keyframe
   * @param {number} progress - Interpolation progress (0 to 1)
   */
  function applyInterpolatedPose(vrm, kfStart, kfEnd, progress) {
    const amplitude = amplitudeRef.current;

    for (const boneName of BONE_NAMES) {
      const bone = getBoneNode(vrm, boneName);
      if (!bone) continue; // 5.10: Skip missing bones

      const fromRotation = getKeyframeRotation(kfStart, boneName);
      const toRotation = getKeyframeRotation(kfEnd, boneName);
      const neutral = getNeutralRotation(boneName);

      // Interpolate between keyframes with ease-in-out
      const interpolated = interpolateRotation(fromRotation, toRotation, progress);

      // 5.5: Apply emotion-based amplitude modulation
      const modulated = applyAmplitude(interpolated, neutral, amplitude);

      // 5.9: Apply with additive blending if conflict detected
      applyRotationToBone(bone, boneName, modulated);
    }
  }

  /**
   * Applies a single keyframe pose directly (used for holding in short speech).
   *
   * @param {object} vrm - VRM instance
   * @param {object} keyframe - The keyframe to apply
   */
  function applyKeyframePose(vrm, keyframe) {
    const amplitude = amplitudeRef.current;

    for (const boneName of BONE_NAMES) {
      const bone = getBoneNode(vrm, boneName);
      if (!bone) continue; // 5.10: Skip missing bones

      const rotation = getKeyframeRotation(keyframe, boneName);
      const neutral = getNeutralRotation(boneName);

      // Apply amplitude modulation
      const modulated = applyAmplitude(rotation, neutral, amplitude);

      // Apply with conflict handling
      applyRotationToBone(bone, boneName, modulated);
    }
  }

  /**
   * Applies neutral pose to all bones.
   *
   * @param {object} vrm - VRM instance
   */
  function applyNeutralPose(vrm) {
    for (const boneName of BONE_NAMES) {
      const bone = getBoneNode(vrm, boneName);
      if (!bone) continue; // 5.10: Skip missing bones

      const neutral = getNeutralRotation(boneName);
      applyRotationToBone(bone, boneName, neutral);
    }
  }

  // ─── Conflict Detection and Additive Blending ──────────────────────────

  /**
   * Detects if another animation system has modified bones we're controlling.
   * Compares current bone rotation against what we last set.
   * If discrepancy found, marks the bone as conflicted.
   *
   * @param {object} vrm - VRM instance
   */
  function detectBoneConflicts(vrm) {
    const conflicts = boneConflictsRef.current;
    const prev = prevBoneRotationsRef.current;

    for (const boneName of BONE_NAMES) {
      const bone = getBoneNode(vrm, boneName);
      if (!bone) continue;

      const prevRot = prev[boneName];
      if (!prevRot) continue;

      // Check if bone was modified externally (by another system)
      const dx = Math.abs(bone.rotation.x - prevRot[0]);
      const dy = Math.abs(bone.rotation.y - prevRot[1]);
      const dz = Math.abs(bone.rotation.z - prevRot[2]);

      // Threshold: if bone moved more than 0.01 rad from what we set,
      // another system is controlling it
      const threshold = 0.01;
      if (dx > threshold || dy > threshold || dz > threshold) {
        conflicts.add(boneName);
      } else {
        conflicts.delete(boneName);
      }
    }
  }

  /**
   * Stores current bone rotations after we've applied our animation.
   * Used for conflict detection in the next frame.
   *
   * @param {object} vrm - VRM instance
   */
  function storeBoneRotations(vrm) {
    const stored = prevBoneRotationsRef.current;

    for (const boneName of BONE_NAMES) {
      const bone = getBoneNode(vrm, boneName);
      if (!bone) continue;
      stored[boneName] = [bone.rotation.x, bone.rotation.y, bone.rotation.z];
    }
  }

  /**
   * Applies rotation to a bone, handling conflict cases with additive blending.
   *
   * When a conflict is detected (another system owns the bone):
   * - Yields primary control to the other system
   * - Applies own contribution as an additive offset at 0.2-0.5 weight
   *
   * @param {object} bone - Three.js bone object
   * @param {string} boneName - VRM bone name
   * @param {[number, number, number]} targetRotation - Desired rotation [x, y, z]
   */
  function applyRotationToBone(bone, boneName, targetRotation) {
    if (!bone) return;

    if (boneConflictsRef.current.has(boneName)) {
      // 5.9: Additive blending — yield primary control, contribute at reduced weight
      const weight = randomInRange(ADDITIVE_WEIGHT_MIN, ADDITIVE_WEIGHT_MAX);
      const neutral = getNeutralRotation(boneName);

      // Calculate our offset from neutral
      const offsetX = (targetRotation[0] - neutral[0]) * weight;
      const offsetY = (targetRotation[1] - neutral[1]) * weight;
      const offsetZ = (targetRotation[2] - neutral[2]) * weight;

      // Add offset to whatever the other system has set
      bone.rotation.x += offsetX;
      bone.rotation.y += offsetY;
      bone.rotation.z += offsetZ;
    } else {
      // Full control — apply rotation directly
      bone.rotation.set(targetRotation[0], targetRotation[1], targetRotation[2]);
    }
  }

  // ─── 5.8: Never modify Avatar group position ──────────────────────────
  // This component exclusively targets arm/hand bones via VRM humanoid API.
  // The Avatar group position is owned by Idle.jsx and is never touched here.

  // Behavior-only component — renders nothing
  return null;
}
