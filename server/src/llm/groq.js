/**
 * Groq LLM Adapter — Ultra-fast cloud inference via Groq API.
 *
 * Groq provides Llama 3.1 70B at ~300ms latency with a generous free tier
 * (14,400 requests/day). Uses the OpenAI-compatible API format.
 *
 * Endpoint: https://api.groq.com/openai/v1/chat/completions
 *
 * @module llm/groq
 */

import { config } from '../config.js';

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';

const SHUGGI_SYSTEM_PROMPT = [
  'You are Shuggi, a warm, natural, human-like female AI assistant.',
  'Keep responses concise (1 to 4 short sentences), empathetic, and practical.',
  'Avoid markdown, avoid bullet points, and speak as if in a live voice conversation.',
  'You can speak Hindi, Hinglish, and English naturally.',
].join('\n');

/**
 * @typedef {Object} GroqStreamEvent
 * @property {'token' | 'done' | 'error'} type
 * @property {string} [content] - Token text (for 'token' type)
 * @property {string} [fullText] - Complete response (for 'done' type)
 * @property {Error} [error] - Error object (for 'error' type)
 */

export class GroqAdapter {
  /**
   * @param {string} apiKey - Groq API key
   * @param {Object} [options]
   * @param {string} [options.model] - Model name
   * @param {number} [options.timeoutMs] - Request timeout in ms
   */
  constructor(apiKey, options = {}) {
    this.apiKey = apiKey || '';
    this.model = options.model || config.groqModel || 'llama-3.3-70b-versatile';
    this.timeoutMs = options.timeoutMs || config.groqTimeoutMs || 15000;
  }

  /**
   * Stream response tokens from Groq (SSE streaming).
   *
   * @param {Object} options
   * @param {string} options.userMessage - User's query
   * @param {string} [options.systemPrompt] - Override system prompt
   * @param {Array<{role: string, content: string}>} [options.history] - Conversation history
   * @param {number} [options.timeoutMs] - Override timeout
   * @yields {GroqStreamEvent}
   */
  async *streamResponse(options = {}) {
    const {
      userMessage,
      systemPrompt = SHUGGI_SYSTEM_PROMPT,
      history = [],
      timeoutMs = this.timeoutMs,
    } = options;

    if (!this.apiKey) {
      yield { type: 'error', error: new Error('Groq API key not configured. Set GROQ_API_KEY.') };
      return;
    }

    if (!userMessage || !userMessage.trim()) {
      yield { type: 'error', error: new Error('User message cannot be empty') };
      return;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      // Build messages array
      const messages = [
        { role: 'system', content: systemPrompt },
        ...history.map(h => ({
          role: h.role === 'avatar' || h.role === 'assistant' ? 'assistant' : 'user',
          content: h.content,
        })),
        { role: 'user', content: userMessage.trim() },
      ];

      const response = await fetch(GROQ_API_URL, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          stream: true,
          temperature: 0.7,
          max_tokens: 256,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');
        yield { type: 'error', error: new Error(`Groq API error (${response.status}): ${errorText}`) };
        return;
      }

      // Parse SSE stream
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let fullText = '';
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // Process complete SSE lines
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // Keep incomplete line in buffer

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed === 'data: [DONE]') continue;
          if (!trimmed.startsWith('data: ')) continue;

          try {
            const json = JSON.parse(trimmed.slice(6));
            const content = json.choices?.[0]?.delta?.content;
            if (content) {
              fullText += content;
              yield { type: 'token', content };
            }
          } catch {
            // Skip malformed JSON lines
          }
        }
      }

      yield { type: 'done', fullText };
    } catch (error) {
      if (error.name === 'AbortError') {
        yield { type: 'error', error: new Error(`Groq request timed out after ${timeoutMs}ms`) };
      } else {
        yield { type: 'error', error };
      }
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Non-streaming response (simpler, single response).
   *
   * @param {string} message - User message
   * @param {Array<{role: string, content: string}>} [history] - Conversation history
   * @returns {Promise<string>}
   */
  async generateResponse(message, history = []) {
    if (!this.apiKey) {
      throw new Error('Groq API key not configured. Set GROQ_API_KEY.');
    }

    if (!message || !message.trim()) {
      return 'I did not catch that clearly. Please try again.';
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const messages = [
        { role: 'system', content: SHUGGI_SYSTEM_PROMPT },
        ...history.map(h => ({
          role: h.role === 'avatar' || h.role === 'assistant' ? 'assistant' : 'user',
          content: h.content,
        })),
        { role: 'user', content: message.trim() },
      ];

      const response = await fetch(GROQ_API_URL, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          stream: false,
          temperature: 0.7,
          max_tokens: 256,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        throw new Error(`Groq API error (${response.status}): ${errorText}`);
      }

      const data = await response.json();
      const reply = data.choices?.[0]?.message?.content?.trim();
      return reply || 'I am here. Could you repeat that one more time?';
    } catch (error) {
      if (error.name === 'AbortError') {
        throw new Error(`Groq request timed out after ${this.timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Health check — verifies API key and connectivity.
   * @returns {Promise<boolean>}
   */
  async isAvailable() {
    if (!this.apiKey) return false;

    try {
      const response = await fetch('https://api.groq.com/openai/v1/models', {
        headers: { 'Authorization': `Bearer ${this.apiKey}` },
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}

// Singleton instance
export const groqAdapter = new GroqAdapter(config.groqApiKey, {
  model: config.groqModel,
  timeoutMs: config.groqTimeoutMs,
});
