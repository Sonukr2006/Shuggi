/**
 * FacialExpressions.jsx — Expression_Controller for the Shuggi Avatar.
 *
 * Behavior-only component that drives VRM facial blend shapes based on
 * detected emotion, confidence, and conversation state. Implements:
 *
 * - Linear interpolation transitions (400–800ms) between emotions
 * - Confidence-based intensity scaling
 * - Protected target exclusion (blink + mouth during LipSync)
 * - 100ms grace period after LipSync stops before resuming mouth targets
 * - Idle micro-expressions (random brow/smile at 3–8s intervals)
 * - Attentive listening expression (eyebrow raise 0.2–0.4)
 *
 * @module FacialExpressions
 */

import { useFrame } from "@react-three/fiber";
import { useRef, useEffect } from "react";

import {
  EMOTION_EXPRESSIONS,
  PROTECTED_TARGETS,
  MOUTH_TARGETS,
  LIP_SYNC_RELEASE_DELAY_MS,
  TRANSITION_DURATIONS,
  MICRO_EXPRESSIONS,
  getExpressionForEmotion,
  getTransitionDuration,
  isProtectedTarget,
  isMouthTarget,
} from "./expressionMappings.js";

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

/** Attentive listening blend-shape config (eyebrow raise). */
const LISTENING_EXPRESSION = { surprised: 0.3 };

/** Min/max eyebrow raise intensity for listening state. */
const LISTENING_INTENSITY_MIN = 0.2;
const LISTENING_INTENSITY_MAX = 0.4;

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Clamps a value to the [0.0, 1.0] range.
 * @param {number} v
 * @returns {number}
 */
function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Safely sets a blend-shape value on the VRM expression manager.
 * Silently ignores missing targets (same pattern as LipSync.jsx).
 *
 * @param {object} expressionManager - VRM expressionManager instance
 * @param {string} key - Morph target name
 * @param {number} value - Target value (will be clamped to 0–1)
 */
function setExpressionSafe(expressionManager, key, value) {
  try {
    expressionManager.setValue(key, clamp01(value));
  } catch {
    // Target not available on this VRM model — skip silently.
  }
}

/**
 * Returns a random number between min and max (inclusive).
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function randomRange(min, max) {
  return min + Math.random() * (max - min);
}

// ─────────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────────

/**
 * FacialExpressions — Expression_Controller behavior component.
 *
 * @param {object} props
 * @param {React.RefObject} props.avatarRef - Ref to the ShuggiModel
 * @param {boolean} [props.enabled=true] - Whether expressions are active
 * @param {string} [props.emotion="neutral"] - Primary emotion from Emotion_Detector
 * @param {number} [props.confidence=1.0] - Confidence score (0–1), scales intensity
 * @param {boolean} [props.speaking=false] - True while LipSync is active
 * @param {boolean} [props.listening=false] - True while user is speaking
 * @returns {null} Behavior-only, renders nothing
 */
export default function FacialExpressions({
  avatarRef,
  enabled = true,
  emotion = "neutral",
  confidence = 1.0,
  speaking = false,
  listening = false,
}) {
  // ─── Mutable animation state (refs avoid re-renders) ───────────────────────

  /**
   * Transition state for emotion-driven blend shapes.
   * @type {React.MutableRefObject<{
   *   fromValues: Record<string, number>,
   *   toValues: Record<string, number>,
   *   currentValues: Record<string, number>,
   *   duration: number,
   *   elapsed: number,
   *   active: boolean,
   *   currentEmotion: string,
   *   currentConfidence: number,
   * }>}
   */
  const transitionRef = useRef({
    fromValues: {},
    toValues: {},
    currentValues: {},
    duration: 600,
    elapsed: 0,
    active: false,
    currentEmotion: "neutral",
    currentConfidence: 1.0,
  });

  /**
   * Tracks speaking state for the 100ms mouth-target release delay.
   * @type {React.MutableRefObject<{
   *   wasSpeaking: boolean,
   *   speakingStoppedAt: number,
   *   mouthLocked: boolean,
   * }>}
   */
  const lipSyncGuardRef = useRef({
    wasSpeaking: false,
    speakingStoppedAt: 0,
    mouthLocked: false,
  });

  /**
   * Micro-expression state for idle animations.
   * @type {React.MutableRefObject<{
   *   nextTriggerTime: number,
   *   activeMicro: MicroExpression | null,
   *   microElapsed: number,
   *   microDuration: number,
   *   microIndex: number,
   *   microPhase: "ramp-up" | "hold" | "ramp-down",
   * }>}
   */
  const microRef = useRef({
    nextTriggerTime: randomRange(3000, 8000),
    activeMicro: null,
    microElapsed: 0,
    microDuration: 0,
    microIndex: 0,
    microPhase: "ramp-up",
  });

  /** Accumulated time in ms for micro-expression scheduling. */
  const idleTimerRef = useRef(0);

  /** Listening intensity (slightly randomized within 0.2–0.4 range). */
  const listeningIntensityRef = useRef(
    randomRange(LISTENING_INTENSITY_MIN, LISTENING_INTENSITY_MAX)
  );

  // ─── Transition trigger on emotion/confidence change ────────────────────────

  useEffect(() => {
    const state = transitionRef.current;

    // Skip if emotion hasn't actually changed and confidence is the same
    if (
      emotion === state.currentEmotion &&
      Math.abs(confidence - state.currentConfidence) < 0.01
    ) {
      return;
    }

    // Calculate target values scaled by confidence
    const rawTargets = getExpressionForEmotion(emotion);
    const scaledTargets = {};
    for (const [key, value] of Object.entries(rawTargets)) {
      scaledTargets[key] = value * clamp01(confidence);
    }

    // Cancel any in-progress transition: start from current interpolated values
    const fromValues = { ...state.currentValues };

    // Begin new transition
    state.fromValues = fromValues;
    state.toValues = scaledTargets;
    state.duration = getTransitionDuration(emotion);
    state.elapsed = 0;
    state.active = true;
    state.currentEmotion = emotion;
    state.currentConfidence = confidence;
  }, [emotion, confidence]);

  // ─── Per-frame animation loop ──────────────────────────────────────────────

  useFrame((_, delta) => {
    if (!enabled) return;

    const vrm = avatarRef.current?.vrm;
    const expressionManager = vrm?.expressionManager;
    if (!expressionManager) return;

    const deltaMs = delta * 1000;
    const state = transitionRef.current;
    const guard = lipSyncGuardRef.current;

    // ─── LipSync guard: track speaking state transitions ───────────────────
    if (speaking) {
      guard.wasSpeaking = true;
      guard.mouthLocked = true;
    } else if (guard.wasSpeaking) {
      // Speaking just stopped — start the 100ms grace period
      guard.wasSpeaking = false;
      guard.speakingStoppedAt = performance.now();
      // mouthLocked remains true until the delay passes
    }

    // Check if the 100ms grace period has elapsed
    if (guard.mouthLocked && !speaking) {
      const elapsed = performance.now() - guard.speakingStoppedAt;
      if (elapsed >= LIP_SYNC_RELEASE_DELAY_MS) {
        guard.mouthLocked = false;
      }
    }

    // ─── Emotion transition interpolation ──────────────────────────────────
    if (state.active) {
      state.elapsed += deltaMs;
      const progress = Math.min(state.elapsed / state.duration, 1.0);

      // Collect all unique target keys from both from and to values
      const allKeys = new Set([
        ...Object.keys(state.fromValues),
        ...Object.keys(state.toValues),
      ]);

      for (const key of allKeys) {
        // 3.5 — Never write to "blink" (owned by Blink.jsx)
        if (key === "blink") continue;

        // 3.5 — Skip mouth targets while speaking is true
        // 3.6 — Also skip during the 100ms grace period after speaking stops
        if (isMouthTarget(key) && guard.mouthLocked) continue;

        const from = state.fromValues[key] ?? 0;
        const to = state.toValues[key] ?? 0;

        // Linear interpolation
        const interpolated = from + (to - from) * progress;
        const clamped = clamp01(interpolated);

        state.currentValues[key] = clamped;
        setExpressionSafe(expressionManager, key, clamped);
      }

      // Transition complete
      if (progress >= 1.0) {
        state.active = false;
        // Clean up keys that are now zero to avoid stale references
        for (const key of Object.keys(state.currentValues)) {
          if (state.currentValues[key] === 0) {
            delete state.currentValues[key];
          }
        }
      }
    }

    // ─── Attentive listening expression ────────────────────────────────────
    if (listening && !speaking) {
      // Apply a subtle eyebrow raise for attentive listening
      for (const [key, baseValue] of Object.entries(LISTENING_EXPRESSION)) {
        if (key === "blink") continue;

        const intensity = listeningIntensityRef.current;
        const value = clamp01(baseValue * (intensity / 0.3)); // normalize around midpoint
        setExpressionSafe(expressionManager, key, value);
      }
    }

    // ─── Idle micro-expressions ────────────────────────────────────────────
    // Only active when not in active emotion transition, not speaking, not listening
    if (!state.active && !speaking && !listening) {
      idleTimerRef.current += deltaMs;
      const micro = microRef.current;

      if (!micro.activeMicro) {
        // Waiting for next micro-expression trigger
        if (idleTimerRef.current >= micro.nextTriggerTime) {
          // Select a random micro-expression
          const idx = Math.floor(Math.random() * MICRO_EXPRESSIONS.length);
          const selected = MICRO_EXPRESSIONS[idx];

          micro.activeMicro = selected;
          micro.microElapsed = 0;
          micro.microDuration = randomRange(
            selected.minDuration,
            selected.maxDuration
          );
          micro.microPhase = "ramp-up";
          micro.microIndex = idx;

          // Reset idle timer and schedule next trigger
          idleTimerRef.current = 0;
          micro.nextTriggerTime = randomRange(
            selected.minInterval,
            selected.maxInterval
          );
        }
      } else {
        // Animate the active micro-expression
        micro.microElapsed += deltaMs;
        const rampDuration = micro.microDuration * 0.3; // 30% ramp up, 40% hold, 30% ramp down
        const holdDuration = micro.microDuration * 0.4;
        const totalDuration =
          rampDuration + holdDuration + rampDuration;

        let intensity = 0;

        if (micro.microElapsed < rampDuration) {
          // Ramp up
          intensity = micro.microElapsed / rampDuration;
        } else if (micro.microElapsed < rampDuration + holdDuration) {
          // Hold
          intensity = 1.0;
        } else if (micro.microElapsed < totalDuration) {
          // Ramp down
          const rampDownElapsed =
            micro.microElapsed - rampDuration - holdDuration;
          intensity = 1.0 - rampDownElapsed / rampDuration;
        } else {
          // Complete — clear the micro-expression
          for (const [key, value] of Object.entries(
            micro.activeMicro.targets
          )) {
            if (key === "blink") continue;
            // Reset to the current emotion value or 0
            const baseValue = state.currentValues[key] ?? 0;
            setExpressionSafe(expressionManager, key, baseValue);
          }
          micro.activeMicro = null;
          return;
        }

        // Apply micro-expression targets with computed intensity
        for (const [key, delta] of Object.entries(
          micro.activeMicro.targets
        )) {
          if (key === "blink") continue;
          if (isMouthTarget(key) && guard.mouthLocked) continue;

          // Add micro-expression delta on top of current base value
          const baseValue = state.currentValues[key] ?? 0;
          const microValue = baseValue + delta * intensity;
          setExpressionSafe(expressionManager, key, clamp01(microValue));
        }
      }
    } else {
      // Reset micro-expression state when not idle
      if (microRef.current.activeMicro) {
        // Clean up active micro-expression by restoring base values
        const micro = microRef.current;
        for (const [key] of Object.entries(micro.activeMicro.targets)) {
          if (key === "blink") continue;
          const baseValue = state.currentValues[key] ?? 0;
          setExpressionSafe(expressionManager, key, baseValue);
        }
        micro.activeMicro = null;
      }
      idleTimerRef.current = 0;
    }
  });

  // Behavior-only component — renders nothing
  return null;
}
