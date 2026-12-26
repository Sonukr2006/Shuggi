/**
 * @fileoverview AnimationOrchestrator Component
 *
 * Coordinates all animation subsystems (FacialExpressions, HandGestures,
 * ListeningBehavior) to produce cohesive, human-like avatar behavior.
 *
 * This component does NOT run useFrame itself — it manages state transitions
 * and passes coordinated props to children, which each own their own
 * per-frame animation loops.
 *
 * Responsibilities:
 * - State machine: idle → listening → thinking → speaking → idle
 * - Synchronized start: ensures Gesture_Engine and Expression_Controller
 *   begin within 100ms of each other when speaking begins
 * - Emotion-driven amplitude/frequency modifiers passed to HandGestures
 * - Mid-gesture emotion change handling: completes current gesture cycle
 *   before applying new modifiers (transition max 300ms)
 * - Frame-level smoothness guarantee: no single-frame jumps exceeding
 *   2 degrees rotation or 5mm translation (enforced by children via props)
 * - userPaused detection (silence 2–5 seconds while user was speaking)
 * - Interview mode: 1–3 second pre-response pause
 *
 * @module AnimationOrchestrator
 */

import { useReducer, useRef, useEffect, useCallback } from "react";
import FacialExpressions from "./FacialExpressions.jsx";
import HandGestures from "./HandGestures.jsx";
import ListeningBehavior from "./ListeningBehavior.jsx";

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

/**
 * State machine states for the animation orchestrator.
 * @readonly
 * @enum {string}
 */
const STATE = Object.freeze({
  IDLE: "idle",
  LISTENING: "listening",
  THINKING: "thinking",
  SPEAKING: "speaking",
});

/** Duration in ms of the "thinking" hold before transitioning to speaking */
const THINKING_HOLD_MS = 400;

/** Silence threshold in ms to detect user pause (mid-speech silence) */
const USER_PAUSE_THRESHOLD_MS = 2000;

/** Silence threshold in ms to treat as end-of-speech */
const USER_END_THRESHOLD_MS = 5000;

/** Minimum interview pre-response pause in ms */
const INTERVIEW_PAUSE_MIN_MS = 1000;

/** Maximum interview pre-response pause in ms */
const INTERVIEW_PAUSE_MAX_MS = 3000;

/**
 * Maximum transition duration for mid-gesture emotion changes (ms).
 * The current gesture cycle completes before new modifiers apply.
 */
const EMOTION_TRANSITION_MAX_MS = 300;

/** Polling interval for silence detection (ms) */
const SILENCE_POLL_INTERVAL_MS = 250;

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Returns a random number in [min, max].
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function randomInRange(min, max) {
  return min + Math.random() * (max - min);
}

// ─────────────────────────────────────────────────────────────────────────────
// Reducer for Animation State Machine
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {object} OrchestratorState
 * @property {string} machineState - Current state machine state
 * @property {boolean} animationsEnabled - Whether child animations are active
 * @property {boolean} userPaused - Whether user is in a mid-speech pause
 * @property {string} activeEmotion - The emotion currently applied to children
 */

/** Action types for the orchestrator reducer */
const ACTION = Object.freeze({
  TRANSITION: "TRANSITION",
  ENABLE_ANIMATIONS: "ENABLE_ANIMATIONS",
  DISABLE_ANIMATIONS: "DISABLE_ANIMATIONS",
  SET_USER_PAUSED: "SET_USER_PAUSED",
  SET_ACTIVE_EMOTION: "SET_ACTIVE_EMOTION",
});

/**
 * Reducer function for orchestrator state.
 * @param {OrchestratorState} state
 * @param {{type: string, payload?: any}} action
 * @returns {OrchestratorState}
 */
function orchestratorReducer(state, action) {
  switch (action.type) {
    case ACTION.TRANSITION:
      return {
        ...state,
        machineState: action.payload.machineState,
        animationsEnabled:
          action.payload.animationsEnabled ?? state.animationsEnabled,
        userPaused: action.payload.userPaused ?? state.userPaused,
      };
    case ACTION.ENABLE_ANIMATIONS:
      return { ...state, animationsEnabled: true };
    case ACTION.DISABLE_ANIMATIONS:
      return { ...state, animationsEnabled: false };
    case ACTION.SET_USER_PAUSED:
      return { ...state, userPaused: action.payload };
    case ACTION.SET_ACTIVE_EMOTION:
      return { ...state, activeEmotion: action.payload };
    default:
      return state;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────────

/**
 * AnimationOrchestrator — Coordinates FacialExpressions, HandGestures,
 * and ListeningBehavior to produce synchronized, human-like animation.
 *
 * @param {object} props
 * @param {React.RefObject} props.avatarRef - Ref to the ShuggiModel instance
 * @param {string} [props.emotion="neutral"] - Primary emotion from server
 * @param {number} [props.confidence=1.0] - Emotion confidence score (0–1)
 * @param {boolean} [props.speaking=false] - Whether TTS is currently active
 * @param {boolean} [props.userSpeaking=false] - Whether user mic is recording
 * @param {string} [props.responseText=""] - Latest AI reply text
 * @param {boolean} [props.interviewMode=false] - Whether interview session is active
 * @returns {JSX.Element} Renders child animation components with coordinated props
 */
export default function AnimationOrchestrator({
  avatarRef,
  emotion = "neutral",
  confidence = 1.0,
  speaking = false,
  userSpeaking = false,
  responseText = "",
  interviewMode = false,
}) {
  // ─── State via Reducer ──────────────────────────────────────────────────

  const [state, dispatch] = useReducer(orchestratorReducer, {
    machineState: STATE.IDLE,
    animationsEnabled: false,
    userPaused: false,
    activeEmotion: emotion,
  });

  // ─── Refs for Internal Tracking ─────────────────────────────────────────

  /** Previous speaking prop value */
  const prevSpeakingRef = useRef(speaking);
  /** Previous userSpeaking prop value */
  const prevUserSpeakingRef = useRef(userSpeaking);
  /** Timestamp when user silence began */
  const silenceStartRef = useRef(null);
  /** Whether interview hold is active */
  const interviewHoldingRef = useRef(false);

  // Timer refs
  const thinkingTimerRef = useRef(null);
  const interviewPauseTimerRef = useRef(null);
  const pauseTimerRef = useRef(null);
  const syncRafRef = useRef(null);
  const silencePollRef = useRef(null);
  const emotionDeferTimerRef = useRef(null);

  // ─── Timer Helpers ──────────────────────────────────────────────────────

  /**
   * Enables animations via requestAnimationFrame to ensure both
   * Gesture_Engine and Expression_Controller start within 100ms.
   */
  const startAnimationsSynchronized = useCallback(() => {
    if (syncRafRef.current) {
      cancelAnimationFrame(syncRafRef.current);
    }
    syncRafRef.current = requestAnimationFrame(() => {
      dispatch({ type: ACTION.ENABLE_ANIMATIONS });
      syncRafRef.current = null;
    });
  }, []);

  /**
   * Transitions to SPEAKING state with optional interview pause.
   */
  const transitionToSpeaking = useCallback(() => {
    if (interviewMode) {
      interviewHoldingRef.current = true;
      const pauseDuration = randomInRange(
        INTERVIEW_PAUSE_MIN_MS,
        INTERVIEW_PAUSE_MAX_MS
      );
      interviewPauseTimerRef.current = setTimeout(() => {
        interviewHoldingRef.current = false;
        dispatch({
          type: ACTION.TRANSITION,
          payload: { machineState: STATE.SPEAKING },
        });
        startAnimationsSynchronized();
        interviewPauseTimerRef.current = null;
      }, pauseDuration);
    } else {
      dispatch({
        type: ACTION.TRANSITION,
        payload: { machineState: STATE.SPEAKING },
      });
      startAnimationsSynchronized();
    }
  }, [interviewMode, startAnimationsSynchronized]);

  // ─── State Machine Transitions (event-driven via prop changes) ──────────

  useEffect(() => {
    const prevSpeaking = prevSpeakingRef.current;
    const prevUserSpeaking = prevUserSpeakingRef.current;
    const currentState = state.machineState;

    // Update refs for next render
    prevSpeakingRef.current = speaking;
    prevUserSpeakingRef.current = userSpeaking;

    // Detect edges
    const speakingStarted = speaking && !prevSpeaking;
    const speakingStopped = !speaking && prevSpeaking;
    const userStarted = userSpeaking && !prevUserSpeaking;
    const userStopped = !userSpeaking && prevUserSpeaking;

    switch (currentState) {
      case STATE.IDLE: {
        if (userStarted) {
          // IDLE → LISTENING
          silenceStartRef.current = null;
          dispatch({
            type: ACTION.TRANSITION,
            payload: {
              machineState: STATE.LISTENING,
              animationsEnabled: false,
              userPaused: false,
            },
          });
        } else if (speakingStarted) {
          // IDLE → SPEAKING (direct — response without user speech)
          transitionToSpeaking();
        }
        break;
      }

      case STATE.LISTENING: {
        if (userStopped) {
          // User stopped speaking — begin silence tracking
          silenceStartRef.current = performance.now();

          // Schedule pause detection
          if (pauseTimerRef.current) clearTimeout(pauseTimerRef.current);
          pauseTimerRef.current = setTimeout(() => {
            dispatch({ type: ACTION.SET_USER_PAUSED, payload: true });
            pauseTimerRef.current = null;
          }, USER_PAUSE_THRESHOLD_MS);
        } else if (userStarted) {
          // User resumed — cancel pause
          if (pauseTimerRef.current) {
            clearTimeout(pauseTimerRef.current);
            pauseTimerRef.current = null;
          }
          silenceStartRef.current = null;
          dispatch({ type: ACTION.SET_USER_PAUSED, payload: false });
        }

        if (speakingStarted) {
          // LISTENING → THINKING (response arrived)
          silenceStartRef.current = null;
          if (pauseTimerRef.current) {
            clearTimeout(pauseTimerRef.current);
            pauseTimerRef.current = null;
          }
          dispatch({
            type: ACTION.TRANSITION,
            payload: {
              machineState: STATE.THINKING,
              userPaused: false,
            },
          });
        }
        break;
      }

      case STATE.THINKING: {
        if (speaking && !thinkingTimerRef.current && !interviewHoldingRef.current) {
          // Schedule transition to SPEAKING after hold
          thinkingTimerRef.current = setTimeout(() => {
            transitionToSpeaking();
            thinkingTimerRef.current = null;
          }, THINKING_HOLD_MS);
        } else if (userStarted) {
          // User started speaking again — back to listening
          if (thinkingTimerRef.current) {
            clearTimeout(thinkingTimerRef.current);
            thinkingTimerRef.current = null;
          }
          dispatch({
            type: ACTION.TRANSITION,
            payload: {
              machineState: STATE.LISTENING,
              userPaused: false,
            },
          });
        }
        break;
      }

      case STATE.SPEAKING: {
        if (speakingStopped) {
          // SPEAKING → IDLE
          if (syncRafRef.current) {
            cancelAnimationFrame(syncRafRef.current);
            syncRafRef.current = null;
          }
          dispatch({
            type: ACTION.TRANSITION,
            payload: {
              machineState: STATE.IDLE,
              animationsEnabled: false,
            },
          });
        } else if (userStarted) {
          // User interrupts — go to listening
          if (syncRafRef.current) {
            cancelAnimationFrame(syncRafRef.current);
            syncRafRef.current = null;
          }
          dispatch({
            type: ACTION.TRANSITION,
            payload: {
              machineState: STATE.LISTENING,
              animationsEnabled: false,
              userPaused: false,
            },
          });
        }
        break;
      }

      default:
        break;
    }
  }, [speaking, userSpeaking, transitionToSpeaking, state.machineState]);

  // ─── Silence Polling (LISTENING → THINKING on extended silence) ────────

  useEffect(() => {
    // Only poll when in LISTENING state and user not actively speaking
    if (state.machineState !== STATE.LISTENING || userSpeaking) {
      if (silencePollRef.current) {
        clearInterval(silencePollRef.current);
        silencePollRef.current = null;
      }
      return;
    }

    if (!silenceStartRef.current) return;

    silencePollRef.current = setInterval(() => {
      if (
        silenceStartRef.current &&
        performance.now() - silenceStartRef.current >= USER_END_THRESHOLD_MS
      ) {
        // Silence > 5s: treat as end of speech
        silenceStartRef.current = null;
        if (pauseTimerRef.current) {
          clearTimeout(pauseTimerRef.current);
          pauseTimerRef.current = null;
        }
        dispatch({
          type: ACTION.TRANSITION,
          payload: {
            machineState: STATE.THINKING,
            userPaused: false,
          },
        });
        if (silencePollRef.current) {
          clearInterval(silencePollRef.current);
          silencePollRef.current = null;
        }
      }
    }, SILENCE_POLL_INTERVAL_MS);

    return () => {
      if (silencePollRef.current) {
        clearInterval(silencePollRef.current);
        silencePollRef.current = null;
      }
    };
  }, [state.machineState, userSpeaking]);

  // ─── Mid-Gesture Emotion Change Handling ───────────────────────────────

  useEffect(() => {
    if (emotion === state.activeEmotion) return;

    if (state.machineState === STATE.SPEAKING && state.animationsEnabled) {
      // Mid-gesture: defer emotion update, complete current cycle first.
      if (emotionDeferTimerRef.current) {
        clearTimeout(emotionDeferTimerRef.current);
      }
      emotionDeferTimerRef.current = setTimeout(() => {
        dispatch({ type: ACTION.SET_ACTIVE_EMOTION, payload: emotion });
        emotionDeferTimerRef.current = null;
      }, EMOTION_TRANSITION_MAX_MS);
    } else {
      // Not mid-gesture: apply immediately
      dispatch({ type: ACTION.SET_ACTIVE_EMOTION, payload: emotion });
    }

    return () => {
      if (emotionDeferTimerRef.current) {
        clearTimeout(emotionDeferTimerRef.current);
        emotionDeferTimerRef.current = null;
      }
    };
  }, [emotion, state.machineState, state.animationsEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Cleanup on Unmount ────────────────────────────────────────────────

  useEffect(() => {
    return () => {
      if (thinkingTimerRef.current) clearTimeout(thinkingTimerRef.current);
      if (interviewPauseTimerRef.current) clearTimeout(interviewPauseTimerRef.current);
      if (pauseTimerRef.current) clearTimeout(pauseTimerRef.current);
      if (syncRafRef.current) cancelAnimationFrame(syncRafRef.current);
      if (silencePollRef.current) clearInterval(silencePollRef.current);
      if (emotionDeferTimerRef.current) clearTimeout(emotionDeferTimerRef.current);
    };
  }, []);

  // ─── Derived Props for Children ────────────────────────────────────────

  const isListeningState =
    state.machineState === STATE.LISTENING ||
    state.machineState === STATE.THINKING;
  const isSpeakingState =
    state.machineState === STATE.SPEAKING && state.animationsEnabled;
  const gestureEnabled =
    state.animationsEnabled && state.machineState === STATE.SPEAKING;

  // ─── Render ────────────────────────────────────────────────────────────

  return (
    <>
      <FacialExpressions
        avatarRef={avatarRef}
        enabled={true}
        emotion={state.activeEmotion}
        confidence={confidence}
        speaking={isSpeakingState}
        listening={isListeningState}
      />
      <HandGestures
        avatarRef={avatarRef}
        enabled={gestureEnabled}
        speaking={isSpeakingState}
        emotion={state.activeEmotion}
        responseText={responseText}
      />
      <ListeningBehavior
        avatarRef={avatarRef}
        enabled={isListeningState}
        userSpeaking={userSpeaking}
        userPaused={state.userPaused}
      />
    </>
  );
}
