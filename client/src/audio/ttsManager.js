/**
 * TTSManager - Web Audio API based audio playback manager
 * Handles decoding, queuing, and gapless sequential playback of MP3 audio chunks.
 * Provides an AnalyserNode for real-time audio visualization / lip sync.
 *
 * @module audio/ttsManager
 */

/**
 * @typedef {'idle' | 'playing' | 'ended'} PlaybackState
 */

/**
 * @typedef {Object} QueuedBuffer
 * @property {AudioBuffer} buffer - Decoded audio buffer
 * @property {number} chunkIndex - Sequential chunk index
 */

export class TTSManager {
  /** @type {AudioContext | null} */
  #audioContext = null;

  /** @type {AnalyserNode | null} */
  #analyserNode = null;

  /** @type {GainNode | null} */
  #gainNode = null;

  /** @type {QueuedBuffer[]} */
  #queue = [];

  /** @type {AudioBufferSourceNode[]} */
  #activeSources = [];

  /** @type {number} */
  #nextStartTime = 0;

  /** @type {boolean} */
  #isPlaying = false;

  /** @type {PlaybackState} */
  #state = 'idle';

  /** @type {Set<(state: PlaybackState) => void>} */
  #stateListeners = new Set();

  /** @type {number} */
  #scheduledCount = 0;

  /** @type {number} */
  #finishedCount = 0;

  /** @type {boolean} */
  #streamEnded = false;

  constructor() {
    this.#initAudioContext();
  }

  /**
   * Initializes the AudioContext, AnalyserNode, and GainNode signal chain.
   * AudioContext → Source → GainNode → AnalyserNode → Destination
   */
  #initAudioContext() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.#audioContext = new AudioCtx();

      this.#gainNode = this.#audioContext.createGain();
      this.#gainNode.gain.value = 1.0;

      this.#analyserNode = this.#audioContext.createAnalyser();
      this.#analyserNode.fftSize = 256;
      this.#analyserNode.smoothingTimeConstant = 0.8;

      // Signal chain: gain → analyser → destination
      this.#gainNode.connect(this.#analyserNode);
      this.#analyserNode.connect(this.#audioContext.destination);
    } catch (err) {
      console.error('[TTSManager] Failed to initialize AudioContext:', err);
    }
  }

  /**
   * Ensures the AudioContext is in running state.
   * Must be called after a user gesture if the browser has suspended the context.
   * @returns {Promise<void>}
   */
  async #ensureContextResumed() {
    if (this.#audioContext && this.#audioContext.state === 'suspended') {
      try {
        await this.#audioContext.resume();
      } catch (err) {
        console.warn('[TTSManager] Failed to resume AudioContext:', err);
      }
    }
  }

  /**
   * Decode and enqueue an audio chunk for playback.
   * Corrupted chunks that fail decoding are silently skipped.
   *
   * @param {ArrayBuffer} audioData - Raw MP3 audio data
   * @param {number} chunkIndex - Sequential chunk index for ordering
   * @returns {Promise<void>}
   */
  async enqueue(audioData, chunkIndex) {
    if (!this.#audioContext || !audioData || audioData.byteLength === 0) {
      return;
    }

    await this.#ensureContextResumed();

    try {
      // decodeAudioData requires a copy since it detaches the buffer
      const bufferCopy = audioData.slice(0);
      const audioBuffer = await this.#audioContext.decodeAudioData(bufferCopy);

      this.#queue.push({ buffer: audioBuffer, chunkIndex });

      // Sort queue by chunkIndex to handle out-of-order arrivals
      this.#queue.sort((a, b) => a.chunkIndex - b.chunkIndex);

      // Start playback if not already playing
      if (!this.#isPlaying) {
        this.#schedulePlayback();
      } else {
        // Schedule any new buffers that arrived while playing
        this.#scheduleNextBuffers();
      }
    } catch (err) {
      // Skip corrupted chunks — continue with remaining queue
      console.warn(`[TTSManager] Failed to decode chunk ${chunkIndex}, skipping:`, err.message);
    }
  }

  /**
   * Begins playback by scheduling all queued buffers sequentially.
   */
  #schedulePlayback() {
    if (this.#queue.length === 0) return;

    this.#isPlaying = true;
    this.#nextStartTime = this.#audioContext.currentTime;
    this.#setState('playing');

    this.#scheduleNextBuffers();
  }

  /**
   * Schedules unscheduled buffers from the queue for gapless playback.
   */
  #scheduleNextBuffers() {
    while (this.#queue.length > 0) {
      const { buffer } = this.#queue.shift();
      this.#scheduleBuffer(buffer);
    }
  }

  /**
   * Schedules a single AudioBuffer for playback at the next available time.
   *
   * @param {AudioBuffer} buffer - The decoded audio buffer to schedule
   */
  #scheduleBuffer(buffer) {
    if (!this.#audioContext || !this.#gainNode) return;

    const source = this.#audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#gainNode);

    // Ensure we don't schedule in the past
    const startTime = Math.max(this.#nextStartTime, this.#audioContext.currentTime);
    source.start(startTime);

    // Calculate when this buffer ends for gapless scheduling
    this.#nextStartTime = startTime + buffer.duration;

    this.#activeSources.push(source);
    this.#scheduledCount++;

    source.onended = () => {
      // Remove from active sources
      const idx = this.#activeSources.indexOf(source);
      if (idx !== -1) this.#activeSources.splice(idx, 1);

      this.#finishedCount++;

      // If all scheduled buffers have finished and stream is ended, mark idle
      if (this.#activeSources.length === 0 && this.#queue.length === 0) {
        if (this.#streamEnded || this.#finishedCount >= this.#scheduledCount) {
          this.#isPlaying = false;
          this.#setState('ended');
          // Transition to idle after a brief moment
          setTimeout(() => {
            if (!this.#isPlaying) {
              this.#setState('idle');
            }
          }, 100);
        }
      }
    };
  }

  /**
   * Signals that the audio stream has ended (all chunks received).
   * Allows the manager to transition to 'ended' once all buffers finish playing.
   */
  markStreamEnd() {
    this.#streamEnded = true;
    // If nothing is playing or queued, transition immediately
    if (this.#activeSources.length === 0 && this.#queue.length === 0) {
      this.#isPlaying = false;
      this.#setState('ended');
      setTimeout(() => {
        if (!this.#isPlaying) {
          this.#setState('idle');
        }
      }, 100);
    }
  }

  /**
   * Stop all playback, disconnect active sources, and clear the queue.
   * Used for interruption (e.g., user starts speaking).
   */
  stop() {
    // Stop and disconnect all active source nodes
    for (const source of this.#activeSources) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Source may already be stopped
      }
    }

    this.#activeSources = [];
    this.#queue = [];
    this.#nextStartTime = 0;
    this.#isPlaying = false;
    this.#scheduledCount = 0;
    this.#finishedCount = 0;
    this.#streamEnded = false;
    this.#setState('idle');
  }

  /**
   * Returns the AnalyserNode connected in the audio signal chain.
   * Used by AudioAnalyzer for frequency / amplitude data.
   *
   * @returns {AnalyserNode | null}
   */
  getAnalyserNode() {
    return this.#analyserNode;
  }

  /**
   * Returns the underlying AudioContext.
   * Useful for resuming on user gesture.
   *
   * @returns {AudioContext | null}
   */
  getAudioContext() {
    return this.#audioContext;
  }

  /**
   * Register a callback for playback state changes.
   *
   * @param {(state: PlaybackState) => void} callback
   * @returns {() => void} Unsubscribe function
   */
  onStateChange(callback) {
    this.#stateListeners.add(callback);
    return () => this.#stateListeners.delete(callback);
  }

  /**
   * Returns the current playback state.
   *
   * @returns {PlaybackState}
   */
  getState() {
    return this.#state;
  }

  /**
   * Whether the manager is currently playing audio.
   *
   * @returns {boolean}
   */
  isPlaying() {
    return this.#isPlaying;
  }

  /**
   * Updates the internal state and notifies all listeners.
   *
   * @param {PlaybackState} newState
   */
  #setState(newState) {
    if (this.#state === newState) return;
    this.#state = newState;
    for (const listener of this.#stateListeners) {
      try {
        listener(newState);
      } catch (err) {
        console.warn('[TTSManager] State listener error:', err);
      }
    }
  }

  /**
   * Clean up all resources. Call when the manager is no longer needed.
   */
  dispose() {
    this.stop();
    if (this.#audioContext && this.#audioContext.state !== 'closed') {
      this.#audioContext.close().catch(() => {});
    }
    this.#stateListeners.clear();
    this.#analyserNode = null;
    this.#gainNode = null;
    this.#audioContext = null;
  }
}

export default TTSManager;
