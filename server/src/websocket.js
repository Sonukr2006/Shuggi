/**
 * WebSocket Server Configuration
 * Production-grade Socket.io setup with middleware and connection management
 * Supports streaming pipeline: Gemini → sentence chunking → ElevenLabs TTS → client
 */

import { Server } from 'socket.io';
import { queryRouter } from './utils/queryRouter.js';
import { responseCache } from './utils/responseCache.js';
import { generateAssistantReply } from './llm/ollama.js';
import { detectEmotion } from './utils/emotion.js';
import { transcribeAudioBuffer } from './voice/stt.js';
import { interviewManager } from './utils/interview.js';
import { config } from './config.js';
import { StreamCoordinator } from './stream/coordinator.js';
import { geminiAdapter } from './llm/gemini.js';
import { groqAdapter } from './llm/groq.js';
import { elevenLabsAdapter } from './voice/elevenlabs.js';
import { usageTracker } from './utils/usageTracker.js';

// ─── Module-Level State ──────────────────────────────────────────────────────

/** Whether Gemini is currently available (updated by health checks) */
let geminiAvailable = !!config.geminiApiKey;

/** Whether Groq is currently available */
let groqAvailable = !!config.groqApiKey;

/** Whether any cloud LLM is available (Groq preferred, then Gemini) */
let cloudLLMAvailable = !!(config.groqApiKey || config.geminiApiKey);

/** Whether streaming is fully available (cloud LLM + ElevenLabs configured) */
let streamingAvailable = !!(cloudLLMAvailable && config.elevenLabsApiKey);

/** StreamCoordinator singleton instance (created in initializeWebSocketServer) */
let streamCoordinator = null;

/** Health check interval reference */
let healthCheckInterval = null;

// Production metrics
const metrics = {
  activeConnections: 0,
  totalConnections: 0,
  messagesProcessed: 0,
  errorsEncountered: 0,
};

/**
 * Initialize WebSocket server
 */
export function initializeWebSocketServer(httpServer) {
  // Log service configuration at startup
  console.log(`[WS] Groq: ${config.groqApiKey ? '✓ configured' : '✗ not configured'}`);
  console.log(`[WS] Gemini: ${config.geminiApiKey ? '✓ configured' : '✗ not configured'}`);
  console.log(`[WS] ElevenLabs: ${config.elevenLabsApiKey ? '✓ configured' : '✗ not configured'}`);
  console.log(`[WS] Streaming pipeline: ${streamingAvailable ? '✓ available' : '✗ unavailable (fallback mode)'}`);
  console.log(`[WS] Cloud LLM: ${groqAvailable ? 'Groq' : geminiAvailable ? 'Gemini' : 'None (Ollama only)'}`);

  // Instantiate StreamCoordinator
  streamCoordinator = new StreamCoordinator(
    geminiAdapter,
    groqAdapter,
    generateAssistantReply,
    elevenLabsAdapter,
    usageTracker,
  );

  // Start health check polling if in fallback mode
  startHealthCheckIfNeeded();

  const io = new Server(httpServer, {
    cors: {
      origin: process.env.CORS_ORIGIN || true,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    maxHttpBufferSize: config.maxAudioMb * 1024 * 1024,
    pingInterval: 25000,
    pingTimeout: 10000,
  });

  // Connection middleware
  io.use((socket, next) => {
    const clientId = socket.handshake.query.clientId || socket.id;
    socket.clientId = clientId;
    
    console.log(`[WS] Connection: ${clientId}`);
    next();
  });

  // Connection handler
  io.on('connection', (socket) => {
    metrics.activeConnections++;
    metrics.totalConnections++;

    console.log(`[WS] Client connected: ${socket.clientId} (Total: ${metrics.activeConnections})`);
    
    // Emit connection success
    socket.emit('connected', {
      clientId: socket.clientId,
      timestamp: new Date().toISOString(),
    });

    // Voice chat handler
    socket.on('voice-stream', (audioBuffer) => {
      handleVoiceStream(socket, audioBuffer);
    });

    // Text chat handler
    socket.on('text-message', (message) => {
      handleTextMessage(socket, message);
    });

    // Emotion request
    socket.on('request-emotion', (text) => {
      handleEmotionDetection(socket, text);
    });

    // Query routing info
    socket.on('query-routing-info', (query) => {
      const decision = queryRouter.getDecisionWithMetadata(query);
      socket.emit('routing-info', decision);
    });

    // Request stats (sub-task 6.9: include usage stats)
    socket.on('request-stats', () => {
      socket.emit('stats', {
        queryRouter: queryRouter.getStats(),
        responseCache: responseCache.getStats(),
        serverMetrics: metrics,
        usageStats: usageTracker.getStats(),
        streaming: {
          geminiAvailable,
          streamingAvailable,
          provider: streamingAvailable ? 'gemini+elevenlabs' : 'ollama+browser-tts',
        },
      });
    });

    // ─── Interview Event Handlers ─────────────────────────────────────────────

    // Start interview session
    socket.on('interview-start', async (data) => {
      handleInterviewStart(socket, data);
    });

    // Process interview message
    socket.on('interview-message', async (data) => {
      handleInterviewMessage(socket, data);
    });

    // End interview session
    socket.on('interview-end', async (data) => {
      handleInterviewEnd(socket, data);
    });

    // ─── End Interview Event Handlers ─────────────────────────────────────────

    // Ping handler (keep-alive)
    socket.on('ping', () => {
      socket.emit('pong', { timestamp: Date.now() });
    });

    // Disconnect handler
    socket.on('disconnect', () => {
      metrics.activeConnections--;

      // Clean up interview sessions for disconnected client
      interviewManager.cleanupClientSessions(socket.clientId);

      console.log(`[WS] Client disconnected: ${socket.clientId} (Remaining: ${metrics.activeConnections})`);
    });

    // Error handler
    socket.on('error', (error) => {
      metrics.errorsEncountered++;
      console.error(`[WS] Socket error from ${socket.clientId}:`, error);
      socket.emit('error-response', {
        error: 'socket_error',
        message: 'Connection error occurred',
      });
    });
  });

  return io;
}

// ─── Streaming Helpers ────────────────────────────────────────────────────────

/**
 * Determine if we should use the streaming pipeline for a given request.
 * Conditions: streaming is available, some cloud LLM is healthy, ElevenLabs quota not exhausted.
 */
function shouldUseStreaming() {
  if (!streamingAvailable || (!groqAvailable && !geminiAvailable)) {
    return false;
  }
  // Also check if ElevenLabs quota is exhausted
  const stats = usageTracker.getStats();
  if (stats.quotaExhausted) {
    return false;
  }
  return true;
}

/**
 * Determine the LLM provider for a query.
 * Priority: Groq (fastest) → Gemini → Ollama (local fallback)
 * Interview mode always routes to cloud (Groq preferred).
 */
function getProvider(query, isInterviewMode = false) {
  // Interview mode override: always use cloud
  if (isInterviewMode) {
    if (groqAvailable) return 'groq';
    if (geminiAvailable) return 'gemini';
    return 'ollama';
  }
  // Use query router for normal mode
  const useCloud = queryRouter.shouldUseCloud(query);
  if (useCloud) {
    if (groqAvailable) return 'groq';
    if (geminiAvailable) return 'gemini';
  }
  return 'ollama';
}

/**
 * Process a query through the streaming pipeline and emit events to the socket.
 * Emits: audio-metadata, audio-chunk (binary), stream-end, usage-warning, and response (backward compat).
 *
 * @param {import('socket.io').Socket} socket
 * @param {string} text - User query or transcript
 * @param {Object} options
 * @param {boolean} [options.isInterviewMode] - Whether in interview mode
 * @param {Array} [options.history] - Conversation history
 */
async function processWithStreaming(socket, text, options = {}) {
  const { isInterviewMode = false, history = [] } = options;

  const provider = getProvider(text, isInterviewMode);
  const sessionId = `${socket.clientId}-${Date.now()}`;

  // Detect emotion early for voice settings
  // (we use a preliminary emotion — will be refined after full text is available)
  const preliminaryEmotion = detectEmotion(text);

  const session = {
    sessionId,
    query: text,
    provider,
    emotion: preliminaryEmotion,
    history,
  };

  let fullText = '';
  let totalChunks = 0;
  let finalEmotion = preliminaryEmotion;

  try {
    for await (const event of streamCoordinator.processQuery(session)) {
      switch (event.type) {
        case 'audio-metadata':
          // Sub-task 6.2: Emit audio-metadata with chunkIndex, text, emotion, isLast
          socket.emit('audio-metadata', {
            chunkIndex: event.metadata.chunkIndex,
            text: event.metadata.text,
            emotion: event.metadata.emotion,
            isLast: event.metadata.isLast,
            timestamp: new Date().toISOString(),
          });
          break;

        case 'audio-chunk':
          // Sub-task 6.3: Emit audio-chunk as binary ArrayBuffer
          socket.emit('audio-chunk', event.audio);
          break;

        case 'stream-end':
          fullText = event.fullText;
          totalChunks = event.totalChunks;

          // Re-detect emotion on the full response text for accuracy
          finalEmotion = detectEmotion(fullText);

          // Sub-task 6.4: Emit stream-end event
          socket.emit('stream-end', {
            fullText: event.fullText,
            totalChunks: event.totalChunks,
            emotion: finalEmotion.primary,
            provider: event.provider,
            timestamp: new Date().toISOString(),
          });

          // Backward compatibility: also emit `response` event
          socket.emit('response', {
            reply: event.fullText,
            emotion: finalEmotion.primary,
            emotionConfidence: finalEmotion.confidence,
            emotionSecondary: finalEmotion.secondary,
            fromCache: false,
            timestamp: new Date().toISOString(),
          });
          break;

        case 'text-chunk':
          // Text chunks are informational — no special client event needed
          // (audio-metadata already conveys the sentence text)
          break;

        case 'error':
          console.error(`[WS] Stream error for ${socket.clientId}:`, event.error?.message);
          // Fall back to non-streaming on error
          throw event.error;
      }
    }

    // Sub-task 6.6: Check usage after streaming and emit warning if needed
    const usageStats = usageTracker.getStats();
    if (usageStats.warningThreshold) {
      socket.emit('usage-warning', {
        usagePercentage: usageStats.usagePercentage,
        remainingCharacters: usageStats.remainingCharacters,
        message: `ElevenLabs usage at ${Math.round(usageStats.usagePercentage)}%`,
      });
    }

    // Cache the response for future use
    if (fullText) {
      responseCache.set(text, fullText, { useCloud: provider === 'gemini' });
    }

  } catch (streamError) {
    // If streaming fails, fall back to non-streaming path
    console.warn(`[WS] Streaming failed for ${socket.clientId}, falling back:`, streamError.message);
    await processWithoutStreaming(socket, text);
  }
}

/**
 * Process a query without streaming (uses best available LLM + browser TTS fallback).
 * Priority: Groq (non-streaming) → Ollama → error
 *
 * @param {import('socket.io').Socket} socket
 * @param {string} text - User query
 */
async function processWithoutStreaming(socket, text) {
  let reply;

  // Try Groq non-streaming first (if available), then Ollama
  if (groqAvailable) {
    try {
      reply = await groqAdapter.generateResponse(text);
    } catch (groqErr) {
      console.warn(`[WS] Groq non-streaming failed, trying Ollama:`, groqErr.message);
      reply = await generateAssistantReply(text);
    }
  } else {
    reply = await generateAssistantReply(text);
  }

  // Cache the response
  responseCache.set(text, reply, { useCloud: groqAvailable });

  // Detect emotion
  const emotionResult = detectEmotion(reply);

  // Emit response event (backward compatible)
  socket.emit('response', {
    reply,
    emotion: emotionResult.primary,
    emotionConfidence: emotionResult.confidence,
    emotionSecondary: emotionResult.secondary,
    fromCache: false,
    timestamp: new Date().toISOString(),
  });

  // Sub-task 6.5: Emit tts-fallback for browser TTS
  const reason = !config.elevenLabsApiKey
    ? 'not_configured'
    : usageTracker.getStats().quotaExhausted
      ? 'quota_exhausted'
      : !geminiAvailable
        ? 'api_error'
        : 'not_configured';

  socket.emit('tts-fallback', {
    reason,
    text: reply,
    emotion: emotionResult.primary,
  });
}

// ─── Health Check (Sub-task 6.7) ──────────────────────────────────────────────

/**
 * Start health check polling if Gemini is configured but not available,
 * or if we're in fallback mode. Checks every 60 seconds.
 */
function startHealthCheckIfNeeded() {
  // Only poll if Gemini is configured (has API key) but currently unavailable
  if (!config.geminiApiKey) {
    return; // No API key — nothing to check
  }

  // Clear any existing interval
  if (healthCheckInterval) {
    clearInterval(healthCheckInterval);
    healthCheckInterval = null;
  }

  // If already available, no need to poll
  if (geminiAvailable && streamingAvailable) {
    return;
  }

  console.log('[WS] Starting Gemini health check polling (every 60s)');

  healthCheckInterval = setInterval(async () => {
    try {
      const available = await geminiAdapter.isAvailable();

      if (available && !geminiAvailable) {
        // Recovery detected
        geminiAvailable = true;
        streamingAvailable = !!(config.geminiApiKey && config.elevenLabsApiKey);
        console.log('[WS] Gemini recovered — resuming streaming pipeline');

        // Stop polling once recovered
        if (healthCheckInterval) {
          clearInterval(healthCheckInterval);
          healthCheckInterval = null;
          console.log('[WS] Health check polling stopped (service recovered)');
        }
      } else if (!available && geminiAvailable) {
        // Gemini went down
        geminiAvailable = false;
        streamingAvailable = false;
        console.log('[WS] Gemini unavailable — switching to fallback mode');
      }
    } catch (err) {
      console.error('[WS] Health check error:', err.message);
    }
  }, 60000);
}

/**
 * Mark Gemini as unavailable and start health check polling.
 * Called when a Gemini request fails at runtime.
 */
function enterFallbackMode() {
  if (geminiAvailable) {
    geminiAvailable = false;
    streamingAvailable = false;
    console.log('[WS] Entering fallback mode (Gemini unavailable)');
    startHealthCheckIfNeeded();
  }
}

// ─── Voice Stream Handler ─────────────────────────────────────────────────────

/**
 * Handle voice stream processing
 */
async function handleVoiceStream(socket, audioBuffer) {
  try {
    const clientId = socket.clientId;
    console.log(`[WS] Voice stream received from ${clientId}`);

    socket.emit('status', { status: 'transcribing', message: 'Converting speech to text...' });

    // Transcribe audio
    const transcription = await transcribeAudioBuffer(Buffer.from(audioBuffer), 'audio/webm');
    const transcript = transcription.text;

    if (!transcript) {
      socket.emit('transcript', { transcript: '' });
      socket.emit('status', { status: 'idle', message: 'No speech detected' });
      return;
    }

    socket.emit('transcript', { transcript });
    socket.emit('status', { status: 'processing', message: 'Generating response...' });

    // Check routing decision
    const isInterviewMode = !!interviewManager.getActiveSession(clientId);
    const useCloud = isInterviewMode || queryRouter.shouldUseCloud(transcript);
    socket.emit('routing-decision', { useCloud });

    // Check cache first — if cached, skip streaming entirely
    const cachedReply = responseCache.get(transcript);
    if (cachedReply) {
      console.log(`[WS] Cache hit for: "${transcript}"`);

      // Detect emotion
      socket.emit('status', { status: 'analyzing', message: 'Analyzing emotion...' });
      const emotionResult = detectEmotion(cachedReply);

      // Emit response (backward compatible)
      socket.emit('response', {
        reply: cachedReply,
        emotion: emotionResult.primary,
        emotionConfidence: emotionResult.confidence,
        emotionSecondary: emotionResult.secondary,
        fromCache: true,
        timestamp: new Date().toISOString(),
      });

      // Emit tts-fallback for cached responses (no streaming for cached)
      socket.emit('tts-fallback', {
        reason: 'cached',
        text: cachedReply,
        emotion: emotionResult.primary,
      });

      socket.emit('status', { status: 'idle', message: 'Ready' });
      metrics.messagesProcessed++;
      return;
    }

    // Not cached — determine streaming vs fallback path
    if (shouldUseStreaming()) {
      // Sub-task 6.1: Use StreamCoordinator for voice-stream
      socket.emit('status', { status: 'streaming', message: 'Streaming response...' });
      await processWithStreaming(socket, transcript, { isInterviewMode });
    } else {
      // Fallback: Ollama + browser TTS
      await processWithoutStreaming(socket, transcript);
    }

    socket.emit('status', { status: 'idle', message: 'Ready' });
    metrics.messagesProcessed++;

  } catch (error) {
    metrics.errorsEncountered++;
    console.error(`[WS] Voice processing error for ${socket.clientId}:`, error);
    
    // If error suggests Gemini is down, enter fallback mode
    if (error.message?.includes('Gemini') || error.message?.includes('timed out')) {
      enterFallbackMode();
    }

    socket.emit('error-response', {
      error: 'voice_processing_failed',
      message: error.message || 'Failed to process voice',
    });
    socket.emit('status', { status: 'idle', message: 'Error' });
  }
}

// ─── Text Message Handler ─────────────────────────────────────────────────────

/**
 * Handle text message processing
 */
async function handleTextMessage(socket, message) {
  try {
    if (!message || typeof message !== 'string') {
      socket.emit('error-response', {
        error: 'invalid_message',
        message: 'Message must be non-empty string',
      });
      return;
    }

    const clientId = socket.clientId;
    console.log(`[WS] Text message from ${clientId}: "${message.substring(0, 50)}..."`);

    socket.emit('status', { status: 'processing', message: 'Processing...' });

    // Check cache first — if cached, skip streaming entirely
    const cachedReply = responseCache.get(message);
    if (cachedReply) {
      console.log(`[WS] Cache hit for text message`);

      const emotionResult = detectEmotion(cachedReply);

      socket.emit('response', {
        reply: cachedReply,
        emotion: emotionResult.primary,
        emotionConfidence: emotionResult.confidence,
        emotionSecondary: emotionResult.secondary,
        fromCache: true,
        timestamp: new Date().toISOString(),
      });

      // Emit tts-fallback for cached responses (no streaming for cached)
      socket.emit('tts-fallback', {
        reason: 'cached',
        text: cachedReply,
        emotion: emotionResult.primary,
      });

      socket.emit('status', { status: 'idle', message: 'Ready' });
      metrics.messagesProcessed++;
      return;
    }

    // Not cached — determine streaming vs fallback path
    const isInterviewMode = !!interviewManager.getActiveSession(clientId);

    if (shouldUseStreaming()) {
      // Sub-task 6.1: Use StreamCoordinator for text-message
      socket.emit('status', { status: 'streaming', message: 'Streaming response...' });
      await processWithStreaming(socket, message, { isInterviewMode });
    } else {
      // Fallback: Ollama + browser TTS
      await processWithoutStreaming(socket, message);
    }

    socket.emit('status', { status: 'idle', message: 'Ready' });
    metrics.messagesProcessed++;

  } catch (error) {
    metrics.errorsEncountered++;
    console.error(`[WS] Text processing error for ${socket.clientId}:`, error);
    
    // If error suggests Gemini is down, enter fallback mode
    if (error.message?.includes('Gemini') || error.message?.includes('timed out')) {
      enterFallbackMode();
    }

    socket.emit('error-response', {
      error: 'text_processing_failed',
      message: error.message || 'Failed to process message',
    });
    socket.emit('status', { status: 'idle', message: 'Error' });
  }
}

// ─── Emotion Detection Handler ────────────────────────────────────────────────

/**
 * Handle emotion detection
 */
async function handleEmotionDetection(socket, text) {
  try {
    if (!text) {
      socket.emit('error-response', {
        error: 'invalid_input',
        message: 'Text required for emotion detection',
      });
      return;
    }

    const emotionResult = detectEmotion(text);
    socket.emit('emotion-result', {
      emotion: emotionResult.primary,
      emotionConfidence: emotionResult.confidence,
      emotionSecondary: emotionResult.secondary,
    });

  } catch (error) {
    console.error(`[WS] Emotion detection error:`, error);
    socket.emit('error-response', {
      error: 'emotion_detection_failed',
      message: 'Failed to detect emotion',
    });
  }
}

// ─── Interview Handlers ─────────────────────────────────────────────────────

/**
 * Handle interview-start event.
 * Creates a session and sends the avatar's first message (greeting + first question/answer).
 */
async function handleInterviewStart(socket, data) {
  try {
    const { role, domain } = data || {};

    if (!role || !domain) {
      socket.emit('error-response', {
        error: 'invalid_interview_params',
        message: 'Both "role" and "domain" are required to start an interview.',
      });
      return;
    }

    // Create session
    const sessionMeta = interviewManager.createSession(socket.clientId, role, domain);

    socket.emit('status', { status: 'processing', message: 'Starting interview...' });

    // Generate the first message (opening greeting/question)
    const firstMessage = await interviewManager.generateFirstMessage(sessionMeta.sessionId);

    // Detect emotion on the first message
    const emotionResult = detectEmotion(firstMessage);

    // Send interview response with avatar behavior hints
    socket.emit('interview-response', {
      sessionId: sessionMeta.sessionId,
      reply: firstMessage,
      emotion: emotionResult.primary,
      emotionConfidence: emotionResult.confidence,
      emotionSecondary: emotionResult.secondary,
      turnCount: 0,
      maxTurns: sessionMeta.maxTurns,
      role: sessionMeta.role,
      domain: sessionMeta.domain,
      avatarBehavior: {
        delay: 1500, // 1.5s pause before speaking (interview pacing)
        posture: 'attentive',
      },
      timestamp: new Date().toISOString(),
    });

    socket.emit('status', { status: 'idle', message: 'Interview active' });

    metrics.messagesProcessed++;
  } catch (error) {
    metrics.errorsEncountered++;
    console.error(`[WS] Interview start error for ${socket.clientId}:`, error);

    socket.emit('error-response', {
      error: 'interview_start_failed',
      message: error.message || 'Failed to start interview session',
    });
    socket.emit('status', { status: 'idle', message: 'Error' });
  }
}

/**
 * Handle interview-message event.
 * Processes user input through interview context and responds.
 */
async function handleInterviewMessage(socket, data) {
  try {
    const { sessionId, message } = data || {};

    if (!sessionId) {
      socket.emit('error-response', {
        error: 'missing_session_id',
        message: 'Session ID is required for interview messages.',
      });
      return;
    }

    socket.emit('status', { status: 'processing', message: 'Thinking...' });

    // Generate response through interview manager
    const result = await interviewManager.generateResponse(sessionId, message);

    // Detect emotion on the avatar's reply
    const emotionResult = detectEmotion(result.reply);

    // Determine avatar behavior delay (slightly longer for interview pacing)
    const behaviorDelay = result.isRepeatRequest ? 500 : 1000 + Math.random() * 2000;

    // Send interview response
    socket.emit('interview-response', {
      sessionId,
      reply: result.reply,
      emotion: emotionResult.primary,
      emotionConfidence: emotionResult.confidence,
      emotionSecondary: emotionResult.secondary,
      turnCount: result.turnCount,
      maxTurns: result.maxTurns,
      isRepeatRequest: result.isRepeatRequest || false,
      avatarBehavior: {
        delay: Math.round(behaviorDelay),
        posture: 'attentive',
      },
      timestamp: new Date().toISOString(),
    });

    // If session auto-ended at max turns, also send summary
    if (result.sessionEnded) {
      const summary = interviewManager.endSession(sessionId);
      socket.emit('interview-summary', {
        ...summary,
        reason: 'max_turns_reached',
        timestamp: new Date().toISOString(),
      });
    }

    socket.emit('status', { status: 'idle', message: 'Interview active' });

    metrics.messagesProcessed++;
  } catch (error) {
    metrics.errorsEncountered++;
    console.error(`[WS] Interview message error for ${socket.clientId}:`, error);

    socket.emit('error-response', {
      error: 'interview_message_failed',
      message: error.message || 'Failed to process interview message',
    });
    socket.emit('status', { status: 'idle', message: 'Error' });
  }
}

/**
 * Handle interview-end event.
 * Ends the session and sends back a summary.
 */
async function handleInterviewEnd(socket, data) {
  try {
    const { sessionId } = data || {};

    if (!sessionId) {
      socket.emit('error-response', {
        error: 'missing_session_id',
        message: 'Session ID is required to end an interview.',
      });
      return;
    }

    const summary = interviewManager.endSession(sessionId);

    socket.emit('interview-summary', {
      ...summary,
      reason: 'user_ended',
      timestamp: new Date().toISOString(),
    });

    socket.emit('status', { status: 'idle', message: 'Interview ended' });

    console.log(`[WS] Interview ended by ${socket.clientId}: session=${sessionId}`);
  } catch (error) {
    metrics.errorsEncountered++;
    console.error(`[WS] Interview end error for ${socket.clientId}:`, error);

    socket.emit('error-response', {
      error: 'interview_end_failed',
      message: error.message || 'Failed to end interview session',
    });
  }
}

// ─── Exports ──────────────────────────────────────────────────────────────────

/**
 * Get server metrics
 */
export function getServerMetrics() {
  return {
    ...metrics,
    queryRouter: queryRouter.getStats(),
    responseCache: responseCache.getStats(),
    usageStats: usageTracker.getStats(),
    streaming: {
      geminiAvailable,
      streamingAvailable,
    },
  };
}

/**
 * Reset metrics
 */
export function resetMetrics() {
  metrics.messagesProcessed = 0;
  metrics.errorsEncountered = 0;
  queryRouter.resetStats();
}
