/**
 * Enhanced Emotion Detector with Confidence Scores
 *
 * Analyzes text for emotional content using weighted keyword matching.
 * Returns structured emotion data: { primary, secondary, confidence }
 *
 * Supported emotions: happy, excited, sad, concerned, calm, angry, curious, neutral
 */

/**
 * Emotion rules with weighted patterns.
 * Each rule has:
 *   - emotion: the emotion label
 *   - keywords: array of words/phrases to match (case-insensitive)
 *   - weight: base weight per keyword match (stronger indicators get higher weight)
 */
const emotionRules = [
  {
    emotion: "happy",
    keywords: ["great", "awesome", "glad", "love", "wonderful", "yay", "pleased", "delighted", "joyful", "cheerful"],
    weight: 0.3,
  },
  {
    emotion: "excited",
    keywords: ["amazing", "fantastic", "excited", "incredible", "thrilled", "wow", "unbelievable", "blown away"],
    weight: 0.35,
  },
  {
    emotion: "sad",
    keywords: ["sorry", "sad", "unfortunately", "miss", "hurt", "regret", "disappointed", "heartbroken", "loss"],
    weight: 0.3,
  },
  {
    emotion: "concerned",
    keywords: ["careful", "risk", "warning", "issue", "problem", "worry", "troubling", "alarming", "caution"],
    weight: 0.25,
  },
  {
    emotion: "calm",
    keywords: ["breathe", "slowly", "step by step", "take your time", "relax", "peaceful", "gently", "easy"],
    weight: 0.25,
  },
  {
    emotion: "angry",
    keywords: ["angry", "frustrated", "annoyed", "upset", "furious", "outraged", "irritated", "mad"],
    weight: 0.35,
  },
];

/**
 * Build a regex pattern from a keywords array.
 * Handles multi-word phrases and single words with word boundaries.
 */
function buildPattern(keywords) {
  const escaped = keywords.map((kw) => {
    // For multi-word phrases, don't use \b (it doesn't work well with spaces)
    if (kw.includes(" ")) {
      return kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    return `\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`;
  });
  return new RegExp(escaped.join("|"), "gi");
}

/**
 * Count all keyword matches for a given rule in the text.
 * Returns the number of individual keyword hits.
 */
function countMatches(text, keywords) {
  const pattern = buildPattern(keywords);
  const matches = text.match(pattern);
  return matches ? matches.length : 0;
}

/**
 * Detect emotion from text with confidence scoring.
 *
 * Algorithm:
 * 1. Count keyword matches for each emotion
 * 2. Multiply matches by the rule's weight to get a raw score
 * 3. Normalize scores to 0.0-1.0 range using the maximum possible contribution
 * 4. Select primary (highest score) and secondary (second highest, if > 0.3)
 *
 * @param {string} text - The text to analyze
 * @returns {{ primary: string, secondary: string|null, confidence: number }}
 */
export function detectEmotion(text) {
  // Edge case: empty or whitespace-only input
  if (!text || typeof text !== "string" || !text.trim()) {
    return { primary: "neutral", secondary: null, confidence: 1.0 };
  }

  const normalizedText = text.trim();

  // Calculate raw scores for each emotion
  const scores = {};
  let maxRawScore = 0;

  for (const rule of emotionRules) {
    const matchCount = countMatches(normalizedText, rule.keywords);
    const rawScore = matchCount * rule.weight;
    scores[rule.emotion] = rawScore;

    if (rawScore > maxRawScore) {
      maxRawScore = rawScore;
    }
  }

  // If no emotion keywords matched, check for curiosity (question marks) or default to neutral
  if (maxRawScore === 0) {
    if (normalizedText.includes("?")) {
      return { primary: "curious", secondary: null, confidence: 0.6 };
    }
    return { primary: "neutral", secondary: null, confidence: 1.0 };
  }

  // Normalize scores to 0.0-1.0 range
  // Use a normalization factor: cap at a reasonable max (e.g., 3 strong matches)
  const normalizationCap = 1.05; // ~3 matches * 0.35 weight
  const normalizedScores = {};

  for (const [emotion, rawScore] of Object.entries(scores)) {
    normalizedScores[emotion] = Math.min(rawScore / normalizationCap, 1.0);
  }

  // Sort emotions by normalized score descending
  const sorted = Object.entries(normalizedScores)
    .filter(([, score]) => score > 0)
    .sort(([, a], [, b]) => b - a);

  if (sorted.length === 0) {
    return { primary: "neutral", secondary: null, confidence: 1.0 };
  }

  const primary = sorted[0][0];
  const confidence = Math.round(sorted[0][1] * 100) / 100; // Round to 2 decimal places

  // Secondary emotion: must be above 0.3 threshold and there must be at least 2 scored emotions
  let secondary = null;
  if (sorted.length >= 2 && sorted[1][1] > 0.3) {
    secondary = sorted[1][0];
  }

  return {
    primary,
    secondary,
    confidence: Math.max(0.0, Math.min(1.0, confidence)), // Clamp to 0-1
  };
}
