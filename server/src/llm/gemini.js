import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from '../config.js';

const SHUGGI_SYSTEM_PROMPT = [
  'You are Shuggi, a warm, natural, human-like female AI assistant.',
  'Keep responses concise (1 to 4 short sentences), empathetic, and practical.',
  'Avoid markdown, avoid bullet points, and speak as if in a live voice conversation.',
].join('\n');

/**
 * @typedef {Object} GeminiStreamOptions
 * @property {string} [systemPrompt] - Override system prompt (defaults to Shuggi persona)
 * @property {string} userMessage - The user's query
 * @property {Array<{role: string, content: string}>} [history] - Conversation history
 * @property {number} [timeoutMs] - Request timeout in milliseconds
 */

/**
 * @typedef {Object} GeminiStreamEvent
 * @property {'token' | 'done' | 'error'} type
 * @property {string} [content] - Token text (for 'token' type)
 * @property {string} [fullText] - Complete response (for 'done' type)
 * @property {Error} [error] - Error object (for 'error' type)
 */

export class GeminiAdapter {
  /**
   * @param {string} apiKey - Google Gemini API key
   * @param {Object} [options]
   * @param {string} [options.model] - Model name (default: config.geminiModel)
   * @param {number} [options.timeoutMs] - Default timeout (default: config.geminiTimeoutMs)
   */
  constructor(apiKey, options = {}) {
    this.apiKey = apiKey || '';
    this.model = options.model || config.geminiModel || 'gemini-1.5-flash';
    this.timeoutMs = options.timeoutMs || config.geminiTimeoutMs || 15000;
    this.genAI = this.apiKey ? new GoogleGenerativeAI(this.apiKey) : null;
  }

  /**
   * Validates that the adapter is properly configured with an API key.
   * @throws {Error} If API key is missing
   */
  _ensureConfigured() {
    if (!this.apiKey) {
      throw new Error('Gemini API key is not configured. Set GEMINI_API_KEY environment variable.');
    }
    if (!this.genAI) {
      throw new Error('Gemini client not initialized. API key may be invalid.');
    }
  }

  /**
   * Converts conversation history to Gemini API format.
   * @param {Array<{role: string, content: string}>} history
   * @returns {Array<{role: string, parts: Array<{text: string}>}>}
   */
  _formatHistory(history = []) {
    return history.map(msg => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.content }],
    }));
  }

  /**
   * Streams a response from Gemini, yielding token events as they arrive.
   * Includes the Shuggi system persona prompt in every request.
   * Times out after the configured timeout (default 15s) via AbortController.
   *
   * @param {GeminiStreamOptions} options
   * @yields {GeminiStreamEvent}
   */
  async *streamResponse(options = {}) {
    try {
      this._ensureConfigured();

      const {
        systemPrompt = SHUGGI_SYSTEM_PROMPT,
        userMessage,
        history = [],
        timeoutMs = this.timeoutMs,
      } = options;

      if (!userMessage || !userMessage.trim()) {
        yield { type: 'error', error: new Error('User message cannot be empty') };
        return;
      }

      // Set up abort controller for timeout
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const model = this.genAI.getGenerativeModel({
          model: this.model,
          systemInstruction: systemPrompt,
        });

        // Build chat history for conversation context
        const formattedHistory = this._formatHistory(history);

        const chat = model.startChat({
          history: formattedHistory,
        });

        const result = await chat.sendMessageStream(userMessage.trim(), {
          signal: controller.signal,
        });

        let fullText = '';

        for await (const chunk of result.stream) {
          // Check if aborted
          if (controller.signal.aborted) {
            yield { type: 'error', error: new Error('Request timed out after ' + timeoutMs + 'ms') };
            return;
          }

          const text = chunk.text();
          if (text) {
            fullText += text;
            yield { type: 'token', content: text };
          }
        }

        yield { type: 'done', fullText };
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (error) {
      if (error.name === 'AbortError' || error.message?.includes('aborted')) {
        yield { type: 'error', error: new Error('Request timed out after ' + (options.timeoutMs || this.timeoutMs) + 'ms') };
      } else {
        yield { type: 'error', error };
      }
    }
  }

  /**
   * Non-streaming fallback that generates a complete response.
   * Includes the Shuggi system persona prompt and supports conversation history.
   *
   * @param {string} message - The user's message
   * @param {Array<{role: string, content: string}>} [history] - Conversation history for interview mode
   * @returns {Promise<string>} The complete response text
   */
  async generateResponse(message, history = []) {
    this._ensureConfigured();

    if (!message || !message.trim()) {
      return 'I did not catch that clearly. Please try again.';
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const model = this.genAI.getGenerativeModel({
        model: this.model,
        systemInstruction: SHUGGI_SYSTEM_PROMPT,
      });

      const formattedHistory = this._formatHistory(history);

      const chat = model.startChat({
        history: formattedHistory,
      });

      const result = await chat.sendMessage(message.trim(), {
        signal: controller.signal,
      });

      const response = result.response;
      const text = response.text();

      return text?.trim() || 'I am here. Could you repeat that one more time?';
    } catch (error) {
      if (error.name === 'AbortError' || error.message?.includes('aborted')) {
        throw new Error('Gemini request timed out after ' + this.timeoutMs + 'ms');
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Health check to verify the Gemini API is reachable and configured.
   * Returns false if no API key is set, or if a lightweight request fails.
   *
   * @returns {Promise<boolean>}
   */
  async isAvailable() {
    if (!this.apiKey || !this.genAI) {
      return false;
    }

    try {
      const model = this.genAI.getGenerativeModel({ model: this.model });
      const result = await model.generateContent('Hi');
      return !!result?.response?.text();
    } catch {
      return false;
    }
  }
}

// Export singleton instance using config values
export const geminiAdapter = new GeminiAdapter(config.geminiApiKey, {
  model: config.geminiModel,
  timeoutMs: config.geminiTimeoutMs,
});
