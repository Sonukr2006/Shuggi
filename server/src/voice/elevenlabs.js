import { config } from '../config.js';
import { usageTracker } from '../utils/usageTracker.js';

/**
 * Emotion → voice settings mapping.
 * Each emotion maps to ElevenLabs voice parameters that modulate
 * the generated speech to match the intended emotional tone.
 */
const EMOTION_SETTINGS = {
  happy:     { stability: 0.45, similarity_boost: 0.80, style: 0.4 },
  excited:   { stability: 0.35, similarity_boost: 0.85, style: 0.6 },
  sad:       { stability: 0.70, similarity_boost: 0.75, style: 0.3 },
  concerned: { stability: 0.65, similarity_boost: 0.70, style: 0.2 },
  calm:      { stability: 0.80, similarity_boost: 0.70, style: 0.1 },
  angry:     { stability: 0.30, similarity_boost: 0.85, style: 0.5 },
  curious:   { stability: 0.50, similarity_boost: 0.80, style: 0.3 },
  neutral:   { stability: 0.60, similarity_boost: 0.75, style: 0.0 },
};

/**
 * ElevenLabs streaming TTS adapter.
 *
 * Provides streaming text-to-speech via the ElevenLabs API with
 * emotion-aware voice modulation. Integrates with UsageTracker
 * to enforce monthly character quotas.
 */
export class ElevenLabsAdapter {
  /**
   * @param {string} apiKey - ElevenLabs API key
   * @param {string} defaultVoiceId - Default voice ID to use
   */
  constructor(apiKey, defaultVoiceId) {
    this.apiKey = apiKey || '';
    this.defaultVoiceId = defaultVoiceId || '21m00Tcm4TlvDq8ikWAM';
    this.baseUrl = 'https://api.elevenlabs.io/v1';
    this.modelId = config.elevenLabsModel || 'eleven_monolingual_v1';
  }

  /**
   * Stream TTS audio from ElevenLabs.
   *
   * Yields audio chunks as they arrive from the API. Checks usage quota
   * before sending and records consumption after success.
   *
   * @param {Object} options
   * @param {string} options.text - Text to synthesize
   * @param {string} [options.voiceId] - Override voice ID
   * @param {Object} [options.voiceSettings] - Override voice settings
   * @param {string} [options.outputFormat='mp3_44100_128'] - Audio output format
   * @yields {{type: 'audio'|'done'|'error', data?: Buffer, byteLength?: number, error?: Error}}
   */
  async *streamTTS(options) {
    const {
      text,
      voiceId = this.defaultVoiceId,
      voiceSettings,
      outputFormat = 'mp3_44100_128',
    } = options;

    // Validate input
    if (!text || typeof text !== 'string' || text.trim().length === 0) {
      yield { type: 'error', error: new Error('Text is required and must be non-empty') };
      return;
    }

    if (!this.apiKey) {
      yield { type: 'error', error: new Error('ElevenLabs API key is not configured') };
      return;
    }

    // Check usage quota before sending
    if (!usageTracker.canProcess(text)) {
      yield { type: 'error', error: new Error('ElevenLabs monthly quota exhausted') };
      return;
    }

    const url = `${this.baseUrl}/text-to-speech/${voiceId}/stream?output_format=${outputFormat}`;

    const settings = voiceSettings || EMOTION_SETTINGS.neutral;
    const body = {
      text,
      model_id: this.modelId,
      voice_settings: {
        stability: settings.stability,
        similarity_boost: settings.similarity_boost,
        style: settings.style,
        use_speaker_boost: true,
      },
    };

    let totalBytes = 0;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'xi-api-key': this.apiKey,
          'Content-Type': 'application/json',
          'Accept': 'audio/mpeg',
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');
        yield {
          type: 'error',
          error: new Error(`ElevenLabs API error (${response.status}): ${errorText}`),
        };
        return;
      }

      const reader = response.body.getReader();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = Buffer.from(value);
        totalBytes += chunk.byteLength;

        yield {
          type: 'audio',
          data: chunk,
          byteLength: chunk.byteLength,
        };
      }

      // Record usage after successful streaming
      usageTracker.record(text.length);

      yield { type: 'done', byteLength: totalBytes };
    } catch (err) {
      yield {
        type: 'error',
        error: new Error(`ElevenLabs streaming failed: ${err.message}`),
      };
    }
  }

  /**
   * Map an emotion and confidence level to ElevenLabs voice settings.
   *
   * When confidence is below 0.4, neutral settings are used regardless
   * of the detected emotion to avoid incorrect modulation.
   *
   * @param {string} emotion - Detected emotion (happy, sad, calm, etc.)
   * @param {number} confidence - Confidence score (0-1)
   * @returns {{stability: number, similarity_boost: number, style: number}}
   */
  getVoiceSettings(emotion, confidence) {
    // Use neutral when confidence is too low
    if (confidence < 0.4) {
      return { ...EMOTION_SETTINGS.neutral };
    }

    const settings = EMOTION_SETTINGS[emotion];
    if (!settings) {
      return { ...EMOTION_SETTINGS.neutral };
    }

    return { ...settings };
  }

  /**
   * Check if the ElevenLabs adapter is available and ready to process requests.
   *
   * Returns false if the API key is not configured. Otherwise, makes a
   * lightweight request to verify API connectivity.
   *
   * @returns {Promise<boolean>}
   */
  async isAvailable() {
    if (!this.apiKey) {
      return false;
    }

    try {
      const response = await fetch(`${this.baseUrl}/user`, {
        method: 'GET',
        headers: {
          'xi-api-key': this.apiKey,
        },
      });

      return response.ok;
    } catch {
      return false;
    }
  }
}

/** Singleton instance configured from application config */
export const elevenLabsAdapter = new ElevenLabsAdapter(
  config.elevenLabsApiKey,
  config.elevenLabsVoiceId,
);
