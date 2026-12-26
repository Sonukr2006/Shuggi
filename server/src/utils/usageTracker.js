import { config } from "../config.js";

/**
 * @typedef {Object} UsageStats
 * @property {number} charactersUsed - Characters consumed this month
 * @property {number} monthlyQuota - Total monthly allowance
 * @property {number} remainingCharacters - Quota remaining
 * @property {number} usagePercentage - Percentage used (0-100)
 * @property {string} currentMonth - ISO month string (YYYY-MM)
 * @property {boolean} quotaExhausted - Whether quota is fully consumed
 * @property {boolean} warningThreshold - Whether above 80% usage
 */

/**
 * @typedef {Object} RecordResult
 * @property {boolean} recorded - Whether the characters were recorded
 * @property {boolean} warning - Whether usage has crossed the 80% warning threshold
 */

/**
 * Tracks ElevenLabs character consumption against the monthly quota.
 *
 * Maintains in-memory state that automatically resets when the calendar month
 * rolls over. Provides quota enforcement and warning threshold detection.
 */
export class UsageTracker {
  /**
   * @param {number} [monthlyQuota=10000] - Maximum characters allowed per month
   */
  constructor(monthlyQuota = 10000) {
    /** @type {number} */
    this.charactersUsed = 0;

    /** @type {number} */
    this.monthlyQuota = monthlyQuota;

    /** @type {string} */
    this.currentMonth = new Date().toISOString().slice(0, 7);

    /** @type {boolean} */
    this._warningEmitted = false;
  }

  /**
   * Record characters sent to ElevenLabs.
   *
   * Checks for month rollover before recording. Returns a warning flag
   * when usage first crosses the 80% threshold.
   *
   * @param {number} characterCount - Number of characters to record
   * @returns {RecordResult} Result with recorded status and warning flag
   */
  record(characterCount) {
    this.checkMonthRollover();

    this.charactersUsed += characterCount;

    const usagePercentage = (this.charactersUsed / this.monthlyQuota) * 100;
    let warning = false;

    if (usagePercentage >= 80 && !this._warningEmitted) {
      this._warningEmitted = true;
      warning = true;
    }

    return { recorded: true, warning };
  }

  /**
   * Check if quota allows the given text to be processed.
   *
   * @param {string} text - Text to check against remaining quota
   * @returns {boolean} True if text can be processed within quota
   */
  canProcess(text) {
    this.checkMonthRollover();
    return this.charactersUsed + text.length <= this.monthlyQuota;
  }

  /**
   * Get current usage statistics.
   *
   * @returns {UsageStats} Current usage stats snapshot
   */
  getStats() {
    this.checkMonthRollover();

    const remainingCharacters = Math.max(
      0,
      this.monthlyQuota - this.charactersUsed,
    );
    const usagePercentage = Math.min(
      100,
      (this.charactersUsed / this.monthlyQuota) * 100,
    );

    return {
      charactersUsed: this.charactersUsed,
      monthlyQuota: this.monthlyQuota,
      remainingCharacters,
      usagePercentage: Math.round(usagePercentage * 100) / 100,
      currentMonth: this.currentMonth,
      quotaExhausted: this.charactersUsed >= this.monthlyQuota,
      warningThreshold: usagePercentage >= 80,
    };
  }

  /**
   * Check if the calendar month has rolled over and reset the counter if so.
   *
   * Compares the current YYYY-MM to the stored month. If they differ,
   * resets charactersUsed to 0 and updates the stored month.
   */
  checkMonthRollover() {
    const now = new Date().toISOString().slice(0, 7);

    if (now !== this.currentMonth) {
      this.charactersUsed = 0;
      this.currentMonth = now;
      this._warningEmitted = false;
    }
  }
}

/** Singleton instance configured from application config */
export const usageTracker = new UsageTracker(config.elevenLabsMonthlyQuota);
