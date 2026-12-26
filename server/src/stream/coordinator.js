import { geminiAdapter } from '../llm/gemini.js';
import { groqAdapter } from '../llm/groq.js';
import { generateAssistantReply } from '../llm/ollama.js';
import { elevenLabsAdapter } from '../voice/elevenlabs.js';
import { usageTracker } from '../utils/usageTracker.js';

/**
 * @typedef {Object} CoordinatorEvent
 * @property {'text-chunk' | 'audio-chunk' | 'audio-metadata' | 'stream-end' | 'error'} type
 * @property {string} [text] - Sentence text (for text-chunk)
 * @property {Buffer} [audio] - Audio data (for audio-chunk)
 * @property {Object} [metadata] - Chunk metadata (for audio-metadata)
 * @property {number} [chunkIndex] - Sequential chunk number
 * @property {string} [fullText] - Complete response (for stream-end)
 * @property {number} [totalChunks] - Total chunks emitted (for stream-end)
 * @property {string} [emotion] - Emotion applied (for stream-end)
 * @property {string} [provider] - LLM provider used (for stream-end)
 * @property {Error} [error] - Error object (for error type)
 */

/**
 * Sentence boundary regex: period, exclamation, or question mark
 * followed by whitespace or end of string.
 */
const SENTENCE_BOUNDARY_RE = /[.!?](?:\s|$)/;

/** Minimum characters before emitting a sentence chunk */
const MIN_CHUNK_SIZE = 10;

/** Maximum characters before forcing a split */
const MAX_CHUNK_SIZE = 200;

/**
 * StreamCoordinator orchestrates the LLM → sentence chunking → TTS pipeline.
 *
 * It accepts a session object describing the query, routes to the appropriate
 * LLM provider, accumulates tokens into sentence-sized chunks, feeds completed
 * sentences to ElevenLabs for TTS, and yields a unified event stream.
 *
 * The coordinator does NOT know about WebSocket — it only yields events.
 */
export class StreamCoordinator {
  /**
   * @param {import('../llm/gemini.js').GeminiAdapter} gemini - Gemini streaming adapter
   * @param {import('../llm/groq.js').GroqAdapter} groq - Groq streaming adapter
   * @param {Function} ollama - Ollama generateAssistantReply function
   * @param {import('../voice/elevenlabs.js').ElevenLabsAdapter} elevenLabs - ElevenLabs TTS adapter
   * @param {import('../utils/usageTracker.js').UsageTracker} usage - Usage tracker instance
   */
  constructor(gemini, groq, ollama, elevenLabs, usage) {
    this.geminiAdapter = gemini;
    this.groqAdapter = groq;
    this.ollamaAdapter = ollama;
    this.elevenLabsAdapter = elevenLabs;
    this.usageTracker = usage;

    /** @type {Map<string, AbortController>} Active sessions for cancel support */
    this._activeSessions = new Map();
  }

  /**
   * Process a query through the full streaming pipeline.
   *
   * Flow:
   * 1. Route to appropriate LLM (Gemini streaming or Ollama non-streaming)
   * 2. Accumulate tokens into sentence-sized chunks
   * 3. For each completed sentence: yield text-chunk, then stream TTS
   * 4. Yield audio-metadata + audio-chunk events as TTS audio arrives
   * 5. On completion: flush remaining buffer, yield stream-end
   *
   * @param {Object} session
   * @param {string} session.sessionId - Unique session identifier
   * @param {string} session.query - User's query text
   * @param {'gemini' | 'ollama'} session.provider - LLM provider to use
   * @param {Object} session.emotion - Detected emotion
   * @param {string} session.emotion.primary - Primary emotion name
   * @param {number} session.emotion.confidence - Confidence score (0-1)
   * @param {Array<{role: string, content: string}>} [session.history] - Conversation history
   * @yields {CoordinatorEvent}
   */
  async *processQuery(session) {
    const { sessionId, query, provider, emotion, history = [] } = session;

    // Register abort controller for this session
    const abortController = new AbortController();
    this._activeSessions.set(sessionId, abortController);

    let fullText = '';
    let chunkIndex = 0;

    try {
      if (provider === 'groq') {
        // Groq streaming path (same event format as Gemini)
        yield* this._processGroqStream(session, abortController);
      } else if (provider === 'gemini') {
        // Gemini streaming path
        yield* this._processGeminiStream(session, abortController);
      } else {
        // Non-streaming path: get full response, split into sentences, TTS each
        yield* this._processOllamaResponse(session, abortController);
      }
    } catch (err) {
      if (abortController.signal.aborted) {
        // Session was cancelled — don't emit error
        return;
      }
      yield { type: 'error', error: err };
    } finally {
      this._activeSessions.delete(sessionId);
    }
  }

  /**
   * Process a Gemini streaming response with sentence chunking and parallel TTS.
   *
   * @param {Object} session - Session object
   * @param {AbortController} abortController - Abort controller for cancellation
   * @yields {CoordinatorEvent}
   * @private
   */
  async *_processGeminiStream(session, abortController) {
    const { sessionId, query, emotion, history = [] } = session;

    let buffer = '';
    let fullText = '';
    let chunkIndex = 0;

    const stream = this.geminiAdapter.streamResponse({
      userMessage: query,
      history,
    });

    for await (const event of stream) {
      // Check if cancelled
      if (abortController.signal.aborted) {
        return;
      }

      if (event.type === 'error') {
        yield { type: 'error', error: event.error };
        return;
      }

      if (event.type === 'token') {
        buffer += event.content;
        fullText += event.content;

        // Extract complete sentences from buffer
        const sentences = this._extractSentences(buffer);
        if (sentences.extracted.length > 0) {
          buffer = sentences.remaining;

          for (const sentence of sentences.extracted) {
            // Yield text chunk immediately
            yield { type: 'text-chunk', text: sentence, chunkIndex };

            // Feed to TTS in parallel — yield audio events as they come
            yield* this._streamTTSForChunk(sentence, chunkIndex, emotion, false);

            chunkIndex++;

            // Check cancellation between chunks
            if (abortController.signal.aborted) {
              return;
            }
          }
        }
      }

      if (event.type === 'done') {
        // Flush remaining buffer (sub-task 5.7)
        if (buffer.trim().length > 0) {
          const flushed = buffer.trim();
          yield { type: 'text-chunk', text: flushed, chunkIndex };
          yield* this._streamTTSForChunk(flushed, chunkIndex, emotion, true);
          chunkIndex++;
        }

        // Yield stream-end event
        yield {
          type: 'stream-end',
          fullText: fullText.trim(),
          totalChunks: chunkIndex,
          emotion: emotion.primary,
          provider: 'gemini',
        };
        return;
      }
    }

    // Edge case: stream ended without a 'done' event — flush remaining
    if (buffer.trim().length > 0) {
      const flushed = buffer.trim();
      yield { type: 'text-chunk', text: flushed, chunkIndex };
      yield* this._streamTTSForChunk(flushed, chunkIndex, emotion, true);
      chunkIndex++;
    }

    yield {
      type: 'stream-end',
      fullText: fullText.trim(),
      totalChunks: chunkIndex,
      emotion: emotion.primary,
      provider: 'gemini',
    };
  }

  /**
   * Process an Ollama non-streaming response: get full text, split into sentences,
   * then stream TTS for each sentence sequentially.
   *
   * @param {Object} session - Session object
   * @param {AbortController} abortController - Abort controller for cancellation
   * @yields {CoordinatorEvent}
   * @private
   */
  async *_processGroqStream(session, abortController) {
    const { sessionId, query, emotion, history = [] } = session;

    let buffer = '';
    let fullText = '';
    let chunkIndex = 0;

    const stream = this.groqAdapter.streamResponse({
      userMessage: query,
      history,
    });

    for await (const event of stream) {
      if (abortController.signal.aborted) return;

      if (event.type === 'error') {
        yield { type: 'error', error: event.error };
        return;
      }

      if (event.type === 'token') {
        buffer += event.content;
        fullText += event.content;

        const sentences = this._extractSentences(buffer);
        if (sentences.extracted.length > 0) {
          buffer = sentences.remaining;
          for (const sentence of sentences.extracted) {
            yield { type: 'text-chunk', text: sentence, chunkIndex };
            yield* this._streamTTSForChunk(sentence, chunkIndex, emotion, false);
            chunkIndex++;
            if (abortController.signal.aborted) return;
          }
        }
      }

      if (event.type === 'done') {
        if (buffer.trim().length > 0) {
          const flushed = buffer.trim();
          yield { type: 'text-chunk', text: flushed, chunkIndex };
          yield* this._streamTTSForChunk(flushed, chunkIndex, emotion, true);
          chunkIndex++;
        }
        yield {
          type: 'stream-end',
          fullText: fullText.trim(),
          totalChunks: chunkIndex,
          emotion: emotion.primary,
          provider: 'groq',
        };
        return;
      }
    }

    // Edge case: stream ended without done event
    if (buffer.trim().length > 0) {
      const flushed = buffer.trim();
      yield { type: 'text-chunk', text: flushed, chunkIndex };
      yield* this._streamTTSForChunk(flushed, chunkIndex, emotion, true);
      chunkIndex++;
    }
    yield {
      type: 'stream-end',
      fullText: fullText.trim(),
      totalChunks: chunkIndex,
      emotion: emotion.primary,
      provider: 'groq',
    };
  }

  /**
   * Process an Ollama non-streaming response: get full text, split into sentences,
   * then stream TTS for each sentence sequentially.
   *
   * @param {Object} session - Session object
   * @param {AbortController} abortController - Abort controller for cancellation
   * @yields {CoordinatorEvent}
   * @private
   */
  async *_processOllamaResponse(session, abortController) {
    const { query, emotion } = session;

    // Get full response from Ollama (non-streaming)
    const fullText = await this.ollamaAdapter(query);

    if (abortController.signal.aborted) {
      return;
    }

    // Split full response into sentences
    const sentences = this._splitTextIntoSentences(fullText);

    let chunkIndex = 0;
    for (const sentence of sentences) {
      if (abortController.signal.aborted) {
        return;
      }

      const isLast = chunkIndex === sentences.length - 1;

      // Yield text chunk
      yield { type: 'text-chunk', text: sentence, chunkIndex };

      // Stream TTS for this sentence
      yield* this._streamTTSForChunk(sentence, chunkIndex, emotion, isLast);

      chunkIndex++;
    }

    // Yield stream-end
    yield {
      type: 'stream-end',
      fullText: fullText.trim(),
      totalChunks: chunkIndex,
      emotion: emotion.primary,
      provider: 'ollama',
    };
  }

  /**
   * Stream TTS audio for a single sentence chunk.
   *
   * Handles TTS failures gracefully: logs the error, skips the failed chunk,
   * and allows remaining chunks to continue processing (sub-task 5.5).
   *
   * @param {string} text - Sentence to synthesize
   * @param {number} chunkIndex - Sequential chunk index
   * @param {Object} emotion - Emotion object with primary and confidence
   * @param {boolean} isLast - Whether this is the final chunk
   * @yields {CoordinatorEvent}
   * @private
   */
  async *_streamTTSForChunk(text, chunkIndex, emotion, isLast) {
    // Get emotion-appropriate voice settings
    const voiceSettings = this.elevenLabsAdapter.getVoiceSettings(
      emotion.primary,
      emotion.confidence,
    );

    // Emit audio-metadata before audio data arrives
    yield {
      type: 'audio-metadata',
      metadata: {
        chunkIndex,
        text,
        emotion: emotion.primary,
        isLast,
      },
    };

    try {
      const ttsStream = this.elevenLabsAdapter.streamTTS({
        text,
        voiceSettings,
      });

      for await (const ttsEvent of ttsStream) {
        if (ttsEvent.type === 'audio') {
          yield {
            type: 'audio-chunk',
            audio: ttsEvent.data,
            chunkIndex,
          };
        } else if (ttsEvent.type === 'error') {
          // Sub-task 5.5: Handle TTS chunk failures gracefully
          // Log the error, skip this chunk, continue with remaining
          console.error(
            `[StreamCoordinator] TTS failed for chunk ${chunkIndex}: ${ttsEvent.error.message}`,
          );
          return;
        }
        // 'done' type — streaming complete for this chunk, continue
      }
    } catch (err) {
      // Sub-task 5.5: Catch unexpected TTS errors
      console.error(
        `[StreamCoordinator] TTS error for chunk ${chunkIndex}: ${err.message}`,
      );
      // Skip failed chunk, allow remaining chunks to proceed
    }
  }

  /**
   * Extract complete sentences from a text buffer.
   *
   * Sentence boundaries: `. `, `! `, `? ` followed by whitespace or end.
   * - Minimum chunk size: 10 characters (avoids tiny fragments)
   * - Maximum chunk size: 200 characters (forces a split for long sentences)
   *
   * @param {string} buffer - Accumulated text buffer
   * @returns {{extracted: string[], remaining: string}}
   * @private
   */
  _extractSentences(buffer) {
    const extracted = [];
    let remaining = buffer;

    while (remaining.length > 0) {
      // Force split at max chunk size
      if (remaining.length >= MAX_CHUNK_SIZE) {
        // Try to find a sentence boundary within the max chunk
        const searchRegion = remaining.slice(0, MAX_CHUNK_SIZE);
        const boundaryMatch = this._findLastBoundary(searchRegion);

        if (boundaryMatch !== -1 && boundaryMatch >= MIN_CHUNK_SIZE) {
          // Found a boundary within max — split there
          const sentence = remaining.slice(0, boundaryMatch).trim();
          remaining = remaining.slice(boundaryMatch).trimStart();
          if (sentence.length > 0) {
            extracted.push(sentence);
          }
          continue;
        } else {
          // No boundary found — force split at max
          const sentence = remaining.slice(0, MAX_CHUNK_SIZE).trim();
          remaining = remaining.slice(MAX_CHUNK_SIZE).trimStart();
          if (sentence.length > 0) {
            extracted.push(sentence);
          }
          continue;
        }
      }

      // Look for sentence boundary
      const match = remaining.match(SENTENCE_BOUNDARY_RE);
      if (match) {
        const boundaryEnd = match.index + match[0].length;

        // Only emit if the extracted part meets minimum length
        if (boundaryEnd >= MIN_CHUNK_SIZE) {
          const sentence = remaining.slice(0, boundaryEnd).trim();
          remaining = remaining.slice(boundaryEnd);
          if (sentence.length > 0) {
            extracted.push(sentence);
          }
          continue;
        } else {
          // Boundary found but chunk too short — keep accumulating
          break;
        }
      } else {
        // No boundary found — keep accumulating
        break;
      }
    }

    return { extracted, remaining };
  }

  /**
   * Find the last sentence boundary position within a string.
   *
   * @param {string} text - Text to search
   * @returns {number} Position after the last boundary, or -1 if none found
   * @private
   */
  _findLastBoundary(text) {
    let lastPos = -1;
    const re = /[.!?](?:\s|$)/g;
    let match;

    while ((match = re.exec(text)) !== null) {
      lastPos = match.index + match[0].length;
    }

    return lastPos;
  }

  /**
   * Split a complete text into sentence-sized chunks.
   * Used for Ollama (non-streaming) responses.
   *
   * @param {string} text - Full text to split
   * @returns {string[]} Array of sentence chunks
   * @private
   */
  _splitTextIntoSentences(text) {
    const result = this._extractSentences(text);
    const sentences = [...result.extracted];

    // Include any remaining text as the last chunk
    if (result.remaining.trim().length > 0) {
      sentences.push(result.remaining.trim());
    }

    // If no sentences were extracted, return the full text as a single chunk
    if (sentences.length === 0 && text.trim().length > 0) {
      return [text.trim()];
    }

    return sentences;
  }

  /**
   * Cancel an in-progress stream for a given session.
   *
   * Aborts the AbortController associated with the session, which
   * causes the processQuery generator to stop yielding events.
   *
   * @param {string} sessionId - Session ID to cancel
   */
  cancel(sessionId) {
    const controller = this._activeSessions.get(sessionId);
    if (controller) {
      controller.abort();
      this._activeSessions.delete(sessionId);
      console.log(`[StreamCoordinator] Cancelled session: ${sessionId}`);
    }
  }
}
