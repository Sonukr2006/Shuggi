/**
 * AudioAnalyzer - Extracts frequency data from an AnalyserNode and maps
 * frequency bands to viseme weights for audio-driven lip sync.
 *
 * Frequency → Viseme Mapping:
 *   - Low (80-300 Hz)     → aa, oh  (open mouth vowels)
 *   - Mid-low (300-800 Hz) → ou     (rounded vowels)
 *   - Mid (800-2000 Hz)    → ee, ih (front vowels)
 *   - High (2000-4000 Hz)  → overall amplitude modifier
 *
 * @module audio/audioAnalyzer
 */

/**
 * @typedef {Object} VisemeWeights
 * @property {number} aa - Open mouth (0-1)
 * @property {number} ih - Wide mouth (0-1)
 * @property {number} ou - Rounded mouth (0-1)
 * @property {number} ee - Smile mouth (0-1)
 * @property {number} oh - Open rounded (0-1)
 */

/** Silence threshold for RMS — below this, audio is considered inactive */
const SILENCE_THRESHOLD = 0.01;

/** Sample rate assumed for frequency bin calculations */
const SAMPLE_RATE = 44100;

export class AudioAnalyzer {
  /** @type {AnalyserNode | null} */
  #analyserNode = null;

  /** @type {Uint8Array | null} */
  #frequencyData = null;

  /** @type {Uint8Array | null} */
  #timeDomainData = null;

  /** @type {number} */
  #fftSize = 256;

  /** @type {number} */
  #binCount = 128;

  /** @type {number} */
  #frequencyResolution = 0;

  /**
   * @param {AnalyserNode} analyserNode - The AnalyserNode from TTSManager's signal chain
   */
  constructor(analyserNode) {
    if (!analyserNode) {
      console.warn('[AudioAnalyzer] No AnalyserNode provided');
      return;
    }

    this.#analyserNode = analyserNode;
    this.#analyserNode.fftSize = this.#fftSize;
    this.#binCount = this.#analyserNode.frequencyBinCount; // fftSize / 2 = 128

    // Frequency resolution: sampleRate / fftSize
    const sampleRate = analyserNode.context?.sampleRate || SAMPLE_RATE;
    this.#frequencyResolution = sampleRate / this.#fftSize;

    this.#frequencyData = new Uint8Array(this.#binCount);
    this.#timeDomainData = new Uint8Array(this.#binCount);
  }

  /**
   * Compute the frequency bin index for a given frequency.
   *
   * @param {number} freq - Frequency in Hz
   * @returns {number} Bin index (clamped to valid range)
   */
  #freqToBin(freq) {
    const bin = Math.round(freq / this.#frequencyResolution);
    return Math.max(0, Math.min(bin, this.#binCount - 1));
  }

  /**
   * Get the average amplitude in a frequency range (normalized 0-1).
   *
   * @param {number} lowFreq - Lower bound in Hz
   * @param {number} highFreq - Upper bound in Hz
   * @returns {number} Average amplitude (0-1)
   */
  #getAverageInRange(lowFreq, highFreq) {
    if (!this.#frequencyData) return 0;

    const lowBin = this.#freqToBin(lowFreq);
    const highBin = this.#freqToBin(highFreq);

    if (lowBin >= highBin) return 0;

    let sum = 0;
    for (let i = lowBin; i <= highBin; i++) {
      sum += this.#frequencyData[i];
    }

    // Uint8Array values are 0-255, normalize to 0-1
    return sum / ((highBin - lowBin + 1) * 255);
  }

  /**
   * Get current viseme weights based on real-time audio frequency analysis.
   * Returns weights in range [0, 1] for each viseme.
   *
   * @returns {VisemeWeights}
   */
  getVisemeWeights() {
    /** @type {VisemeWeights} */
    const weights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

    if (!this.#analyserNode || !this.#frequencyData) {
      return weights;
    }

    // Get latest frequency data
    this.#analyserNode.getByteFrequencyData(this.#frequencyData);

    // Frequency band energies
    const low = this.#getAverageInRange(80, 300);      // Fundamental / open vowels
    const midLow = this.#getAverageInRange(300, 800);  // Rounded vowels
    const mid = this.#getAverageInRange(800, 2000);    // Front vowels
    const high = this.#getAverageInRange(2000, 4000);  // Consonant energy / amplitude

    // Overall amplitude modifier from high frequencies
    const amplitudeBoost = 1.0 + high * 0.5;

    // Map frequency bands to visemes with amplitude modulation
    weights.aa = Math.min(1, low * 1.4 * amplitudeBoost);
    weights.oh = Math.min(1, low * 1.1 * amplitudeBoost);
    weights.ou = Math.min(1, midLow * 1.3 * amplitudeBoost);
    weights.ee = Math.min(1, mid * 1.2 * amplitudeBoost);
    weights.ih = Math.min(1, mid * 1.0 * amplitudeBoost);

    return weights;
  }

  /**
   * Check if the audio signal is currently active (above silence threshold).
   * Uses RMS of time-domain data to determine activity.
   *
   * @returns {boolean} True if audio is playing above the silence threshold
   */
  isActive() {
    if (!this.#analyserNode || !this.#timeDomainData) {
      return false;
    }

    this.#analyserNode.getByteTimeDomainData(this.#timeDomainData);

    // Calculate RMS from time-domain data (centered at 128 for Uint8Array)
    let sumOfSquares = 0;
    for (let i = 0; i < this.#timeDomainData.length; i++) {
      const normalized = (this.#timeDomainData[i] - 128) / 128;
      sumOfSquares += normalized * normalized;
    }
    const rms = Math.sqrt(sumOfSquares / this.#timeDomainData.length);

    return rms > SILENCE_THRESHOLD;
  }

  /**
   * Clean up resources.
   */
  dispose() {
    this.#analyserNode = null;
    this.#frequencyData = null;
    this.#timeDomainData = null;
  }
}

export default AudioAnalyzer;
