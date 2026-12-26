/**
 * Query Router - Intelligent routing between local Ollama and cloud Gemini
 * Production-grade query classification system with health tracking and interview override
 */

import { config } from '../config.js';

const CLOUD_REQUIRED_KEYWORDS = [
  // Real-time information
  'today', 'weather', 'current', 'latest', 'news', 'live', 'real-time',
  'how many people', 'current price', 'stock price', 'today\'s date',
  'breaking news', 'trending', 'happening now',

  // Web search indicators
  'search', 'find', 'look up', 'search online', 'web search',
  'who is', 'what is the latest', 'recent',

  // Complex reasoning (but LLama can handle some)
  'explain quantum', 'deep learning', 'advanced', 'research paper',
];

const SIMPLE_KEYWORDS = [
  // Local processing friendly
  'hello', 'hi', 'namaste', 'name', 'who are you',
  'thank', 'thanks', 'please', 'help', 'assist',
  'story', 'joke', 'riddle', 'explain', 'how to',
  'python', 'javascript', 'coding', 'programming',
  'math', 'calculate', 'algorithm', 'logic',
];

const CACHE_TTL = 3600000; // 1 hour

class QueryRouter {
  constructor() {
    this.cache = new Map();
    this.stats = {
      totalQueries: 0,
      cloudQueries: 0,
      localQueries: 0,
      cachedQueries: 0,
      forcedCloudQueries: 0,
    };

    // Gemini health status - default to available if API key is configured
    this.geminiAvailable = !!config.geminiApiKey;
  }

  /**
   * Set Gemini availability status (called by health check in websocket.js)
   * Logs state changes for observability
   * @param {boolean} available
   */
  setGeminiAvailable(available) {
    const prev = this.geminiAvailable;
    this.geminiAvailable = !!available;

    if (prev !== this.geminiAvailable) {
      if (this.geminiAvailable) {
        console.log('[QueryRouter] Gemini recovered — cloud routing re-enabled');
      } else {
        console.log('[QueryRouter] Gemini unavailable — forcing local routing');
      }
    }
  }

  /**
   * Check if Gemini is currently available
   * @returns {boolean}
   */
  isGeminiAvailable() {
    return this.geminiAvailable;
  }

  /**
   * Interview mode override — always route to cloud when interview is active
   * @returns {boolean}
   */
  shouldUseCloudForInterview() {
    return true;
  }

  /**
   * Force cloud routing, bypassing scoring (used for interview mode)
   * Returns false if Gemini is not available even when forced
   * @param {string} query
   * @param {string} [reason='interview_mode']
   * @returns {{ useCloud: boolean, provider: 'gemini' | 'ollama', reason: string }}
   */
  forceCloud(query, reason = 'interview_mode') {
    this.stats.totalQueries++;

    if (!this.geminiAvailable) {
      // Even forced cloud falls back to local when Gemini is down
      this.stats.localQueries++;
      console.log(`[QueryRouter] forceCloud denied — Gemini unavailable (reason: ${reason})`);
      return { useCloud: false, provider: 'ollama', reason: 'gemini_unavailable' };
    }

    this.stats.cloudQueries++;
    this.stats.forcedCloudQueries++;
    return { useCloud: true, provider: 'gemini', reason };
  }

  /**
   * Determine if query requires cloud processing
   * Uses multi-factor scoring system for accuracy
   * Returns false if Gemini is not available (forces local routing)
   */
  shouldUseCloud(query) {
    if (!query || typeof query !== 'string') return false;

    // If Gemini is unavailable, always route locally
    if (!this.geminiAvailable) {
      this.stats.totalQueries++;
      this.stats.localQueries++;
      return false;
    }

    const normalized = query.toLowerCase().trim();

    // Quick cache check
    if (this.cache.has(normalized)) {
      const cached = this.cache.get(normalized);
      if (Date.now() - cached.timestamp < CACHE_TTL) {
        this.stats.cachedQueries++;
        return cached.useCloud;
      }
      this.cache.delete(normalized);
    }

    // Calculate decision score
    let score = 0;
    let factors = [];

    // Check for cloud-required keywords (high weight)
    for (const keyword of CLOUD_REQUIRED_KEYWORDS) {
      if (normalized.includes(keyword)) {
        score += 10;
        factors.push(`keyword: ${keyword}`);
        break;
      }
    }

    // Check for simple keywords (negative score)
    for (const keyword of SIMPLE_KEYWORDS) {
      if (normalized.includes(keyword)) {
        score -= 5;
        factors.push(`simple: ${keyword}`);
        break;
      }
    }

    // Query length indicator (very short = likely simple)
    if (query.length < 20) {
      score -= 2;
      factors.push('short_query');
    }

    // Question mark indicator (questions more complex)
    if (normalized.includes('?')) {
      score += 1;
      factors.push('question_mark');
    }

    // Multiple sentences (complex)
    if ((query.match(/[.!?]/g) || []).length > 1) {
      score += 2;
      factors.push('multiple_sentences');
    }

    // URL pattern detection
    if (/https?:\/\/|www\./i.test(query)) {
      score += 8;
      factors.push('url_detected');
    }

    // Time-sensitive patterns
    if (/\b(tomorrow|next week|yesterday|last week|after|before)\b/i.test(query)) {
      score += 6;
      factors.push('time_sensitive');
    }

    const useCloud = score > 5;

    // Cache the decision
    this.cache.set(normalized, {
      useCloud,
      timestamp: Date.now(),
      factors,
      score,
    });

    // Update stats
    this.stats.totalQueries++;
    if (useCloud) {
      this.stats.cloudQueries++;
    } else {
      this.stats.localQueries++;
    }

    return useCloud;
  }

  /**
   * Get routing decision with metadata including provider field
   */
  getDecisionWithMetadata(query) {
    const useCloud = this.shouldUseCloud(query);
    const cached = this.cache.get(query.toLowerCase().trim());

    return {
      useCloud,
      provider: useCloud ? 'gemini' : 'ollama',
      confidence: calculateConfidence(useCloud, cached),
      factors: cached?.factors || [],
      score: cached?.score || 0,
    };
  }

  /**
   * Get router statistics
   */
  getStats() {
    const total = this.stats.totalQueries || 1;
    return {
      ...this.stats,
      geminiAvailable: this.geminiAvailable,
      cloudPercentage: ((this.stats.cloudQueries / total) * 100).toFixed(2),
      cacheHitRate: ((this.stats.cachedQueries / total) * 100).toFixed(2),
      avgCacheSize: this.cache.size,
    };
  }

  /**
   * Clear cache
   */
  clearCache() {
    this.cache.clear();
  }

  /**
   * Reset statistics
   */
  resetStats() {
    this.stats = {
      totalQueries: 0,
      cloudQueries: 0,
      localQueries: 0,
      cachedQueries: 0,
      forcedCloudQueries: 0,
    };
  }
}

function calculateConfidence(useCloud, cached) {
  if (!cached) return 0.5;
  const absScore = Math.abs(cached.score);
  // Higher absolute score = higher confidence
  return Math.min(0.95, 0.5 + (absScore * 0.05));
}

export const queryRouter = new QueryRouter();
