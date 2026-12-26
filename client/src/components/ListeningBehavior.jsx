import { useFrame } from "@react-three/fiber";
import { useRef, useEffect } from "react";

/**
 * @module ListeningBehavior
 *
 * Drives the avatar's active listening behavior while the user is speaking.
 * This is a behavior-only component (renders null).
 *
 * Behaviors implemented:
 * - Head nods at randomized intervals (2–5 s), rotating head bone 5–10° downward
 *   and back over 300–500 ms
 * - Attentive expression (eyebrow raise at 0.2–0.4 intensity) while user speaks
 * - Curious/thinking expression on user pause (silence 2–5 s)
 * - Rapid transition back to attentive when user resumes (within 300 ms)
 * - Thinking pose on end-of-speech (within 200 ms), held 300–500 ms before response
 * - Ambiguous pause/end case: continues listening until silence exceeds 5 seconds
 *
 * IMPORTANT: This component applies head nod as an ADDITIVE offset on the
 * head bone's x-rotation. It does NOT conflict with HeadLookAt, which uses
 * vrm.lookAt (handles eye + head split separately). HeadLookAt remains
 * enabled at strength 1.0 during listening.
 *
 * @see HeadLookAt.jsx — eye/head look-at system (not modified here)
 * @see expressionMappings.js — shared emotion/blend-shape config
 */

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

/** Minimum interval between head nods (ms) */
const NOD_INTERVAL_MIN = 2000;
/** Maximum interval between head nods (ms) */
const NOD_INTERVAL_MAX = 5000;
/** Minimum nod amplitude (radians) — 5 degrees */
const NOD_AMPLITUDE_MIN = 0.087;
/** Maximum nod amplitude (radians) — 10 degrees */
const NOD_AMPLITUDE_MAX = 0.175;
/** Minimum nod duration (ms) */
const NOD_DURATION_MIN = 300;
/** Maximum nod duration (ms) */
const NOD_DURATION_MAX = 500;

/** Attentive expression intensity range */
const ATTENTIVE_INTENSITY_MIN = 0.2;
const ATTENTIVE_INTENSITY_MAX = 0.4;

/** Thinking/curious expression intensity range (same as attentive per requirement) */
const THINKING_INTENSITY_MIN = 0.2;
const THINKING_INTENSITY_MAX = 0.4;

/** Time to transition back to attentive when user resumes speaking (ms) */
const RESUME_TRANSITION_MS = 300;
/** Time to transition to thinking pose on end-of-speech (ms) */
const END_TRANSITION_MS = 200;
/** Hold time for thinking pose before response starts (ms) */
const THINKING_HOLD_MIN = 300;
const THINKING_HOLD_MAX = 500;

/** Silence threshold to treat as end-of-speech (ms) — requirement 6.6 */
const SILENCE_END_THRESHOLD = 5000;

// ─────────────────────────────────────────────────────────────────────────────
// Phases
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {'idle' | 'listening' | 'paused' | 'end-thinking'} ListeningPhase
 */
const PHASE_IDLE = "idle";
const PHASE_LISTENING = "listening";
const PHASE_PAUSED = "paused";
const PHASE_END_THINKING = "end-thinking";

// ─────────────────────────────────────────────────────────────────────────────
// Utility helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Returns a random float in [min, max].
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function randRange(min, max) {
  return min + Math.random() * (max - min);
}

/**
 * Clamps a value between 0 and 1.
 * @param {number} v
 * @returns {number}
 */
function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

/**
 * Smooth ease-in-out (sine-based).
 * @param {number} t - Progress in [0, 1]
 * @returns {number}
 */
function easeInOut(t) {
  return 0.5 - 0.5 * Math.cos(t * Math.PI);
}

// ─────────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ListeningBehavior — drives active listening animations on the avatar.
 *
 * @param {Object} props
 * @param {React.MutableRefObject} props.avatarRef - Ref to ShuggiModel (avatarRef.current.vrm)
 * @param {boolean} [props.enabled=true] - Whether listening behavior is active
 * @param {boolean} [props.userSpeaking=false] - True while user mic is active and producing audio
 * @param {boolean} [props.userPaused=false] - True when silence > 2 s but < 5 s during user speech
 * @returns {null}
 */
export default function ListeningBehavior({
  avatarRef,
  enabled = true,
  userSpeaking = false,
  userPaused = false,
}) {
  // ─── Mutable refs for per-frame state (avoids re-renders) ───────────────

  /** @type {React.MutableRefObject<ListeningPhase>} */
  const phase = useRef(PHASE_IDLE);

  // Head nod state
  const nodTimer = useRef(0);
  const nodInterval = useRef(randRange(NOD_INTERVAL_MIN, NOD_INTERVAL_MAX));
  const nodProgress = useRef(0);
  const nodDuration = useRef(randRange(NOD_DURATION_MIN, NOD_DURATION_MAX));
  const nodAmplitude = useRef(randRange(NOD_AMPLITUDE_MIN, NOD_AMPLITUDE_MAX));
  const isNodding = useRef(false);
  /** Tracks the additive rotation currently applied so we can remove it cleanly */
  const currentNodOffset = useRef(0);

  // Expression state
  const currentExpressionIntensity = useRef(0);
  const targetExpressionIntensity = useRef(0);
  const expressionTransitionTimer = useRef(0);
  const expressionTransitionDuration = useRef(RESUME_TRANSITION_MS);
  const startExpressionIntensity = useRef(0);

  /** Current expression type: 'attentive' | 'thinking' | 'none' */
  const currentExpressionType = useRef("none");
  const targetExpressionType = useRef("none");

  // End-of-speech thinking hold
  const endThinkingTimer = useRef(0);
  const endThinkingHold = useRef(randRange(THINKING_HOLD_MIN, THINKING_HOLD_MAX));

  // Silence tracking for ambiguous pause/end (task 6.7)
  const silenceTimer = useRef(0);

  // ─── Phase transition effects ───────────────────────────────────────────

  useEffect(() => {
    if (!enabled) {
      phase.current = PHASE_IDLE;
      return;
    }

    if (userSpeaking && !userPaused) {
      // User is actively speaking
      if (phase.current === PHASE_PAUSED) {
        // Resuming from pause → transition back to attentive (6.4)
        startExpressionTransition("attentive", RESUME_TRANSITION_MS);
      } else if (phase.current !== PHASE_LISTENING) {
        // Starting to listen
        startExpressionTransition(
          "attentive",
          RESUME_TRANSITION_MS
        );
      }
      phase.current = PHASE_LISTENING;
      silenceTimer.current = 0;
    } else if (userSpeaking && userPaused) {
      // User paused mid-speech (2–5 s silence) → curious/thinking (6.3)
      if (phase.current !== PHASE_PAUSED) {
        startExpressionTransition("thinking", RESUME_TRANSITION_MS);
      }
      phase.current = PHASE_PAUSED;
    } else if (!userSpeaking && phase.current !== PHASE_IDLE) {
      // User stopped speaking → end-of-speech transition (6.5)
      if (phase.current !== PHASE_END_THINKING) {
        startExpressionTransition("thinking", END_TRANSITION_MS);
        endThinkingTimer.current = 0;
        endThinkingHold.current = randRange(THINKING_HOLD_MIN, THINKING_HOLD_MAX);
      }
      phase.current = PHASE_END_THINKING;
    }
  }, [enabled, userSpeaking, userPaused]);

  /**
   * Initiates a smooth expression transition to a new type.
   * @param {'attentive' | 'thinking' | 'none'} type
   * @param {number} durationMs
   */
  function startExpressionTransition(type, durationMs) {
    targetExpressionType.current = type;
    startExpressionIntensity.current = currentExpressionIntensity.current;

    if (type === "attentive") {
      targetExpressionIntensity.current = randRange(
        ATTENTIVE_INTENSITY_MIN,
        ATTENTIVE_INTENSITY_MAX
      );
    } else if (type === "thinking") {
      targetExpressionIntensity.current = randRange(
        THINKING_INTENSITY_MIN,
        THINKING_INTENSITY_MAX
      );
    } else {
      targetExpressionIntensity.current = 0;
    }

    expressionTransitionDuration.current = durationMs;
    expressionTransitionTimer.current = 0;
  }

  // ─── Per-frame update ───────────────────────────────────────────────────

  useFrame((_, delta) => {
    if (!enabled) return;

    const vrm = avatarRef.current?.vrm;
    if (!vrm) return;

    const headBone = vrm.humanoid?.getRawBoneNode?.("head");
    const em = vrm.expressionManager;

    const deltaMs = delta * 1000;

    // ─── HEAD NOD LOGIC (6.2) ─────────────────────────────────────────────
    if (
      headBone &&
      (phase.current === PHASE_LISTENING || phase.current === PHASE_PAUSED)
    ) {
      if (!isNodding.current) {
        // Accumulate time until next nod
        nodTimer.current += deltaMs;
        if (nodTimer.current >= nodInterval.current) {
          // Start a new nod
          isNodding.current = true;
          nodProgress.current = 0;
          nodDuration.current = randRange(NOD_DURATION_MIN, NOD_DURATION_MAX);
          nodAmplitude.current = randRange(NOD_AMPLITUDE_MIN, NOD_AMPLITUDE_MAX);
          nodTimer.current = 0;
          nodInterval.current = randRange(NOD_INTERVAL_MIN, NOD_INTERVAL_MAX);
        }
      }

      if (isNodding.current) {
        nodProgress.current += deltaMs;
        const t = clamp01(nodProgress.current / nodDuration.current);

        // Sine wave: 0 → amplitude → 0 (single nod cycle)
        const offset = nodAmplitude.current * Math.sin(t * Math.PI);

        // Remove previous additive offset, apply new one
        headBone.rotation.x -= currentNodOffset.current;
        headBone.rotation.x += offset;
        currentNodOffset.current = offset;

        if (t >= 1) {
          // Nod complete
          isNodding.current = false;
          // Clean up: remove any residual offset
          headBone.rotation.x -= currentNodOffset.current;
          currentNodOffset.current = 0;
        }
      }
    } else if (headBone && currentNodOffset.current !== 0) {
      // Not in a listening/paused phase — remove any lingering nod offset
      headBone.rotation.x -= currentNodOffset.current;
      currentNodOffset.current = 0;
      isNodding.current = false;
    }

    // ─── EXPRESSION TRANSITION LOGIC (6.3, 6.4, 6.5) ─────────────────────
    if (em) {
      // Advance transition timer
      if (expressionTransitionTimer.current < expressionTransitionDuration.current) {
        expressionTransitionTimer.current += deltaMs;
        const progress = clamp01(
          expressionTransitionTimer.current / expressionTransitionDuration.current
        );
        const easedProgress = easeInOut(progress);

        currentExpressionIntensity.current =
          startExpressionIntensity.current +
          (targetExpressionIntensity.current - startExpressionIntensity.current) *
            easedProgress;

        if (progress >= 1) {
          currentExpressionType.current = targetExpressionType.current;
        }
      }

      // Apply expression based on current type and intensity
      const intensity = currentExpressionIntensity.current;
      const type =
        expressionTransitionTimer.current >= expressionTransitionDuration.current
          ? targetExpressionType.current
          : currentExpressionType.current !== "none"
          ? currentExpressionType.current
          : targetExpressionType.current;

      if (type === "attentive") {
        // Attentive: eyebrow raise using "surprised" at low intensity
        em.setValue("surprised", clamp01(intensity));
      } else if (type === "thinking") {
        // Thinking/curious: "surprised" blend for curious brow + slight relaxed
        em.setValue("surprised", clamp01(intensity * 0.8));
        em.setValue("relaxed", clamp01(intensity * 0.3));
      }

      // Clear expressions when transitioning away
      if (
        targetExpressionType.current === "none" &&
        expressionTransitionTimer.current >= expressionTransitionDuration.current
      ) {
        em.setValue("surprised", 0);
        em.setValue("relaxed", 0);
      }

      // Cross-fade: when switching from attentive→thinking or vice versa,
      // fade out the old expression type smoothly
      if (
        currentExpressionType.current === "attentive" &&
        targetExpressionType.current === "thinking"
      ) {
        // Reduce the pure attentive part as we blend toward thinking
        const progress = clamp01(
          expressionTransitionTimer.current / expressionTransitionDuration.current
        );
        // Thinking already sets surprised; no extra work needed
        em.setValue("relaxed", clamp01(intensity * 0.3 * progress));
      } else if (
        currentExpressionType.current === "thinking" &&
        targetExpressionType.current === "attentive"
      ) {
        const progress = clamp01(
          expressionTransitionTimer.current / expressionTransitionDuration.current
        );
        // Fade out relaxed as we go back to pure attentive
        em.setValue("relaxed", clamp01(intensity * 0.3 * (1 - progress)));
      }
    }

    // ─── END-OF-SPEECH THINKING HOLD (6.5) ────────────────────────────────
    if (phase.current === PHASE_END_THINKING) {
      endThinkingTimer.current += deltaMs;
      if (endThinkingTimer.current >= endThinkingHold.current) {
        // Thinking hold complete → return to idle
        startExpressionTransition("none", RESUME_TRANSITION_MS);
        phase.current = PHASE_IDLE;
        // Clean up any nod offset
        if (headBone && currentNodOffset.current !== 0) {
          headBone.rotation.x -= currentNodOffset.current;
          currentNodOffset.current = 0;
        }
        isNodding.current = false;
      }
    }

    // ─── AMBIGUOUS PAUSE/END HANDLING (6.7) ───────────────────────────────
    // If we're in paused phase (silence 2–5 s), keep tracking silence.
    // If silence exceeds 5 s, treat as end-of-speech.
    if (phase.current === PHASE_PAUSED) {
      silenceTimer.current += deltaMs;
      if (silenceTimer.current >= SILENCE_END_THRESHOLD) {
        // Exceeded 5 s → treat as end-of-speech
        startExpressionTransition("thinking", END_TRANSITION_MS);
        endThinkingTimer.current = 0;
        endThinkingHold.current = randRange(THINKING_HOLD_MIN, THINKING_HOLD_MAX);
        phase.current = PHASE_END_THINKING;
      }
    }
  });

  // ─── HeadLookAt stays enabled (6.6) ─────────────────────────────────────
  // This component does NOT modify vrm.lookAt in any way.
  // HeadLookAt.jsx manages look-at independently at strength 1.0.
  // Head nods are purely additive x-rotation offsets on the head bone.

  return null;
}
