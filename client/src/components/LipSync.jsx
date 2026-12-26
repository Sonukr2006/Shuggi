import { useFrame } from "@react-three/fiber";
import { useEffect, useRef } from "react";

/**
 * Mapping of viseme names to possible VRM expression keys.
 * Tries multiple naming conventions for compatibility.
 */
const VISEME_KEYS = {
  aa: ["aa", "a", "A", "mouthA", "mouthAa", "viseme_aa"],
  ih: ["ih", "i", "I", "mouthI", "viseme_ih"],
  ou: ["ou", "u", "U", "mouthU", "viseme_ou"],
  ee: ["ee", "e", "E", "mouthE", "viseme_ee"],
  oh: ["oh", "o", "O", "mouthO", "viseme_oh", "mouthOpen"],
};

/**
 * Text-based phoneme patterns for fallback lip sync.
 * Each pattern represents a mouth shape configuration.
 */
const PHONEME_PATTERNS = [
  { aa: 1.0, ih: 0.08, ou: 0.12, ee: 0.1, oh: 0.25 },
  { aa: 0.12, ih: 1.0, ou: 0.12, ee: 0.42, oh: 0.08 },
  { aa: 0.18, ih: 0.08, ou: 1.0, ee: 0.08, oh: 0.62 },
  { aa: 0.2, ih: 0.52, ou: 0.08, ee: 1.0, oh: 0.08 },
  { aa: 0.42, ih: 0.08, ou: 0.4, ee: 0.08, oh: 1.0 },
];

/** Duration (in seconds) to interpolate mouth to closed after audio stops */
const CLOSE_DURATION = 0.15;

function setExpressionSafe(expressionManager, key, value) {
  try {
    expressionManager.setValue(key, value);
  } catch {
    // Ignore keys that the loaded VRM does not expose.
  }
}

function applyViseme(expressionManager, viseme, value) {
  const targets = VISEME_KEYS[viseme] || [];
  for (const key of targets) {
    setExpressionSafe(expressionManager, key, value);
  }
}

function clearMouth(expressionManager) {
  for (const viseme of Object.keys(VISEME_KEYS)) {
    applyViseme(expressionManager, viseme, 0);
  }
}

function findJawNode(vrm) {
  return (
    vrm?.humanoid?.getRawBoneNode?.("jaw") ||
    vrm?.humanoid?.getNormalizedBoneNode?.("jaw") ||
    null
  );
}

/**
 * LipSync component supporting dual modes:
 * 1. Audio-driven mode: Uses an AudioAnalyzer instance to derive visemes from real-time audio.
 * 2. Text-based mode (fallback): Uses phoneme patterns cycled over time.
 *
 * @param {Object} props
 * @param {React.RefObject} props.avatarRef - Reference to the VRM avatar
 * @param {boolean} [props.enabled=true] - Whether lip sync is enabled
 * @param {boolean} [props.speaking=false] - Whether the avatar should animate speech (text mode)
 * @param {number} [props.strength=0.85] - Viseme strength multiplier
 * @param {import('../audio/audioAnalyzer').AudioAnalyzer | null} [props.audioAnalyzer=null] - AudioAnalyzer instance for audio-driven mode
 */
export default function LipSync({
  avatarRef,
  enabled = true,
  speaking = false,
  strength = 0.85,
  audioAnalyzer = null,
}) {
  const mouthStateRef = useRef({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
  const phaseRef = useRef(Math.random() * Math.PI * 2);
  const wasSpeakingRef = useRef(false);
  const jawRef = useRef({ node: null, baseX: 0 });

  // Track when audio-driven mode becomes inactive for smooth close
  const audioWasActiveRef = useRef(false);
  const closingElapsedRef = useRef(0);
  const closingStartWeightsRef = useRef({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });

  useEffect(() => {
    if (speaking) return;
    // Don't clear mouth if audio analyzer is actively driving visemes
    if (audioAnalyzer && audioWasActiveRef.current) return;

    const vrm = avatarRef.current?.vrm;
    const expressionManager = vrm?.expressionManager;
    if (!expressionManager) return;
    clearMouth(expressionManager);
    mouthStateRef.current = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    const jawNode = findJawNode(vrm);
    if (jawNode) {
      jawNode.rotation.x = jawRef.current.baseX;
    }
  }, [avatarRef, speaking, audioAnalyzer]);

  useFrame((_, delta) => {
    if (!enabled) return;

    const vrm = avatarRef.current?.vrm;
    const expressionManager = vrm?.expressionManager;
    if (!expressionManager) return;

    if (!jawRef.current.node) {
      const jawNode = findJawNode(vrm);
      if (jawNode) {
        jawRef.current.node = jawNode;
        jawRef.current.baseX = jawNode.rotation.x;
      }
    }
    const jawNode = jawRef.current.node;

    // ─── Audio-Driven Mode ───────────────────────────────────────────
    if (audioAnalyzer) {
      const isActive = audioAnalyzer.isActive();

      if (isActive) {
        // Audio is active — drive visemes from frequency analysis
        audioWasActiveRef.current = true;
        closingElapsedRef.current = 0;

        const weights = audioAnalyzer.getVisemeWeights();
        const smoothing = Math.min(1, delta * 14);
        let jawOpen = 0;

        for (const viseme of Object.keys(VISEME_KEYS)) {
          const targetValue = (weights[viseme] || 0) * strength;
          const currentValue = mouthStateRef.current[viseme];
          const nextValue = currentValue + (targetValue - currentValue) * smoothing;

          mouthStateRef.current[viseme] = nextValue;
          jawOpen = Math.max(jawOpen, nextValue);
          applyViseme(expressionManager, viseme, nextValue);
        }

        if (jawNode) {
          jawNode.rotation.x = jawRef.current.baseX + jawOpen * 0.26;
        }

        wasSpeakingRef.current = true;
        return;
      }

      // Audio just stopped — interpolate to closed over CLOSE_DURATION
      if (audioWasActiveRef.current) {
        closingElapsedRef.current += delta;
        const t = Math.min(closingElapsedRef.current / CLOSE_DURATION, 1);

        if (t < 1) {
          // Capture starting weights on first closing frame
          if (closingElapsedRef.current <= delta) {
            closingStartWeightsRef.current = { ...mouthStateRef.current };
          }

          let jawOpen = 0;
          for (const viseme of Object.keys(VISEME_KEYS)) {
            const startVal = closingStartWeightsRef.current[viseme] || 0;
            const nextValue = startVal * (1 - t);
            mouthStateRef.current[viseme] = nextValue;
            jawOpen = Math.max(jawOpen, nextValue);
            applyViseme(expressionManager, viseme, nextValue);
          }

          if (jawNode) {
            jawNode.rotation.x = jawRef.current.baseX + jawOpen * 0.26;
          }
          return;
        }

        // Closing complete
        audioWasActiveRef.current = false;
        clearMouth(expressionManager);
        mouthStateRef.current = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
        if (jawNode) {
          jawNode.rotation.x = jawRef.current.baseX;
        }
        wasSpeakingRef.current = false;
        return;
      }

      // Audio analyzer present but not active and wasn't recently active
      // Fall through to text-based mode if speaking flag is set
    }

    // ─── Text-Based Mode (Fallback) ─────────────────────────────────
    if (!speaking) {
      if (wasSpeakingRef.current) {
        clearMouth(expressionManager);
        mouthStateRef.current = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
        if (jawNode) {
          jawNode.rotation.x = jawRef.current.baseX;
        }
      }
      wasSpeakingRef.current = false;
      return;
    }

    wasSpeakingRef.current = true;
    phaseRef.current += delta * 9.5;

    const envelope = 0.4 + 0.6 * ((Math.sin(phaseRef.current * 2.1) + 1) / 2);
    const pattern =
      PHONEME_PATTERNS[Math.floor(phaseRef.current * 1.7) % PHONEME_PATTERNS.length];
    const smoothing = Math.min(1, delta * 16);
    let jawOpen = 0;

    for (const viseme of Object.keys(VISEME_KEYS)) {
      const targetValue = (pattern[viseme] || 0) * envelope * strength;
      const currentValue = mouthStateRef.current[viseme];
      const nextValue = currentValue + (targetValue - currentValue) * smoothing;

      mouthStateRef.current[viseme] = nextValue;
      jawOpen = Math.max(jawOpen, nextValue);
      applyViseme(expressionManager, viseme, nextValue);
    }

    if (jawNode) {
      jawNode.rotation.x = jawRef.current.baseX + jawOpen * 0.26;
    }
  });

  return null;
}
