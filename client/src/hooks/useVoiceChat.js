/**
 * useVoiceChat Hook - Production-grade WebSocket integration
 * Handles real-time voice communication with automatic reconnection,
 * ElevenLabs audio streaming via TTSManager, and audio-driven lip sync.
 */

import { useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';
import { TTSManager } from '../audio/ttsManager.js';
import { AudioAnalyzer } from '../audio/audioAnalyzer.js';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';

export const useVoiceChat = (onResponseReceived) => {
  const socketRef = useRef(null);
  const reconnectTimeoutRef = useRef(null);
  const connectionAttemptsRef = useRef(0);
  const onResponseRef = useRef(onResponseReceived);

  // Socket listeners are registered once, so they read the latest callback from a ref
  useEffect(() => {
    onResponseRef.current = onResponseReceived;
  });

  /** @type {React.MutableRefObject<TTSManager | null>} */
  const ttsManagerRef = useRef(null);

  /** @type {React.MutableRefObject<AudioAnalyzer | null>} */
  const audioAnalyzerRef = useRef(null);

  const [isConnected, setIsConnected] = useState(false);
  const [status, setStatus] = useState('disconnected');
  const [currentEmotion, setCurrentEmotion] = useState('neutral');
  const [emotionConfidence, setEmotionConfidence] = useState(1.0);
  const [emotionSecondary, setEmotionSecondary] = useState(null);
  const [routingDecision, setRoutingDecision] = useState(null);
  const [error, setError] = useState(null);
  const [metrics, setMetrics] = useState(null);
  const [usageWarning, setUsageWarning] = useState(null);
  const [audioAnalyzer, setAudioAnalyzer] = useState(null);

  /**
   * Initialize TTSManager and AudioAnalyzer on mount.
   */
  useEffect(() => {
    const manager = new TTSManager();
    ttsManagerRef.current = manager;

    const analyserNode = manager.getAnalyserNode();
    if (analyserNode) {
      const analyzer = new AudioAnalyzer(analyserNode);
      audioAnalyzerRef.current = analyzer;
      setAudioAnalyzer(analyzer);
    }

    // Listen for state changes to update the speaking status
    const unsubscribe = manager.onStateChange((state) => {
      if (state === 'playing') {
        setStatus((prev) => (prev === 'idle' || prev === 'analyzing') ? 'speaking' : prev);
      } else if (state === 'ended' || state === 'idle') {
        setStatus((prev) => (prev === 'speaking') ? 'idle' : prev);
      }
    });

    return () => {
      unsubscribe();
      manager.dispose();
      if (audioAnalyzerRef.current) {
        audioAnalyzerRef.current.dispose();
        audioAnalyzerRef.current = null;
      }
      ttsManagerRef.current = null;
      setAudioAnalyzer(null);
    };
  }, []);

  /**
   * Connect to WebSocket server
   */
  const connect = useCallback(() => {
    if (socketRef.current?.connected) {
      return;
    }

    try {
      const clientId = `client_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      
      socketRef.current = io(API_BASE_URL, {
        query: { clientId },
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        reconnectionAttempts: 10,
        transports: ['websocket', 'polling'],
      });

      /**
       * Connection established
       */
      socketRef.current.on('connected', (data) => {
        console.log('[WS] Connected:', data);
        setIsConnected(true);
        setStatus('idle');
        setError(null);
        connectionAttemptsRef.current = 0;
      });

      /**
       * Status updates
       */
      socketRef.current.on('status', (data) => {
        console.log('[WS] Status:', data.status);
        setStatus(data.status);
      });

      /**
       * Transcript received
       */
      socketRef.current.on('transcript', (data) => {
        console.log('[WS] Transcript:', data.transcript);
        if (onResponseRef.current) {
          onResponseRef.current({
            type: 'transcript',
            content: data.transcript,
          });
        }
      });

      /**
       * Routing decision
       */
      socketRef.current.on('routing-decision', (data) => {
        console.log('[WS] Routing:', data.useCloud ? 'Cloud' : 'Local');
        setRoutingDecision(data);
      });

      /**
       * Response received
       */
      socketRef.current.on('response', (data) => {
        console.log('[WS] Response:', data.reply.substring(0, 50) + '...');
        setCurrentEmotion(data.emotion);
        setEmotionConfidence(data.emotionConfidence ?? 1.0);
        setEmotionSecondary(data.emotionSecondary ?? null);
        
        if (onResponseRef.current) {
          onResponseRef.current({
            type: 'response',
            content: data.reply,
            emotion: data.emotion,
            emotionConfidence: data.emotionConfidence ?? 1.0,
            emotionSecondary: data.emotionSecondary ?? null,
            fromCache: data.fromCache,
            timestamp: data.timestamp,
          });
        }
      });

      /**
       * Audio metadata — signals an incoming audio stream chunk
       */
      socketRef.current.on('audio-metadata', (data) => {
        console.log('[WS] Audio metadata:', data.chunkIndex, data.text?.substring(0, 30));
        // Metadata received before binary audio-chunk; no action needed here
        // but could be used for subtitles or chunk tracking
      });

      /**
       * Audio chunk (binary) — feed to TTSManager for playback
       */
      socketRef.current.on('audio-chunk', (data) => {
        if (!ttsManagerRef.current) return;

        // data may be an ArrayBuffer or a Buffer-like object
        let arrayBuffer;
        if (data instanceof ArrayBuffer) {
          arrayBuffer = data;
        } else if (data?.buffer instanceof ArrayBuffer) {
          // Node Buffer or TypedArray
          arrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        } else if (data?.data instanceof ArrayBuffer) {
          arrayBuffer = data.data;
        } else if (typeof data === 'object' && data.chunkIndex !== undefined && data.audio) {
          // Structured payload { chunkIndex, audio: ArrayBuffer }
          arrayBuffer = data.audio instanceof ArrayBuffer
            ? data.audio
            : data.audio.buffer?.slice(data.audio.byteOffset, data.audio.byteOffset + data.audio.byteLength);
          ttsManagerRef.current.enqueue(arrayBuffer, data.chunkIndex);
          return;
        } else {
          console.warn('[WS] Unknown audio-chunk format');
          return;
        }

        // Use a basic counter as chunkIndex if not provided in structured form
        const chunkIndex = ttsManagerRef.current._chunkCounter ?? 0;
        ttsManagerRef.current._chunkCounter = chunkIndex + 1;
        ttsManagerRef.current.enqueue(arrayBuffer, chunkIndex);
      });

      /**
       * Stream end — all audio chunks have been sent
       */
      socketRef.current.on('stream-end', (data) => {
        console.log('[WS] Stream ended:', data?.totalChunks, 'chunks');
        if (ttsManagerRef.current) {
          ttsManagerRef.current._chunkCounter = 0;
          ttsManagerRef.current.markStreamEnd();
        }
      });

      /**
       * TTS fallback — use browser SpeechSynthesis
       */
      socketRef.current.on('tts-fallback', (data) => {
        console.log('[WS] TTS Fallback:', data.reason);
        if (onResponseRef.current) {
          onResponseRef.current({
            type: 'tts-fallback',
            content: data.text,
            emotion: data.emotion,
            reason: data.reason,
          });
        }
      });

      /**
       * Usage warning — ElevenLabs quota approaching limit
       */
      socketRef.current.on('usage-warning', (data) => {
        console.log('[WS] Usage Warning:', data.message);
        setUsageWarning(data);
      });

      /**
       * Emotion result
       */
      socketRef.current.on('emotion-result', (data) => {
        console.log('[WS] Emotion:', data.emotion);
        setCurrentEmotion(data.emotion);
      });

      /**
       * Metrics
       */
      socketRef.current.on('stats', (data) => {
        console.log('[WS] Stats:', data);
        setMetrics(data);
      });

      /**
       * Error handling
       */
      socketRef.current.on('error-response', (data) => {
        console.error('[WS] Error:', data);
        setError(data);
        setStatus('idle');
      });

      /**
       * Keep-alive ping
       */
      socketRef.current.on('pong', () => {
        // Pong received
      });

      /**
       * Disconnect handler
       */
      socketRef.current.on('disconnect', () => {
        console.log('[WS] Disconnected');
        setIsConnected(false);
        setStatus('disconnected');
        attemptReconnect();
      });

      /**
       * Connection error
       */
      socketRef.current.on('connect_error', (err) => {
        console.error('[WS] Connection error:', err);
        setError({ error: 'connection_failed', message: err.message });
        attemptReconnect();
      });

    } catch (err) {
      console.error('[WS] Failed to initialize socket:', err);
      setError({
        error: 'initialization_failed',
        message: err.message,
      });
      attemptReconnect();
    }
  }, []);

  /**
   * Attempt to reconnect with exponential backoff
   */
  const attemptReconnect = useCallback(() => {
    if (connectionAttemptsRef.current >= 10) {
      console.error('[WS] Max reconnection attempts reached');
      setError({
        error: 'connection_failed',
        message: 'Unable to connect to server',
      });
      return;
    }

    const delay = Math.min(1000 * Math.pow(2, connectionAttemptsRef.current), 5000);
    connectionAttemptsRef.current++;

    console.log(`[WS] Reconnecting in ${delay}ms (attempt ${connectionAttemptsRef.current})`);
    
    reconnectTimeoutRef.current = setTimeout(() => {
      connect();
    }, delay);
  }, [connect]);

  /**
   * Send voice audio — also stops TTS playback (interruption)
   */
  const sendVoiceAudio = useCallback(async (audioBlob) => {
    if (!socketRef.current?.connected) {
      setError({
        error: 'not_connected',
        message: 'Not connected to server',
      });
      return;
    }

    // Stop TTS playback when user starts recording (interruption)
    if (ttsManagerRef.current) {
      ttsManagerRef.current.stop();
    }

    try {
      const arrayBuffer = await audioBlob.arrayBuffer();
      socketRef.current.emit('voice-stream', arrayBuffer);
    } catch (err) {
      console.error('[WS] Failed to send voice:', err);
      setError({
        error: 'send_failed',
        message: err.message,
      });
    }
  }, []);

  /**
   * Stop TTS playback explicitly (e.g., when user starts recording)
   */
  const stopTTSPlayback = useCallback(() => {
    if (ttsManagerRef.current) {
      ttsManagerRef.current.stop();
    }
  }, []);

  /**
   * Send text message
   */
  const sendTextMessage = useCallback((message) => {
    if (!socketRef.current?.connected) {
      setError({
        error: 'not_connected',
        message: 'Not connected to server',
      });
      return;
    }

    socketRef.current.emit('text-message', message);
  }, []);

  /**
   * Request emotion detection
   */
  const requestEmotionDetection = useCallback((text) => {
    if (!socketRef.current?.connected) {
      return;
    }

    socketRef.current.emit('request-emotion', text);
  }, []);

  /**
   * Get routing info
   */
  const getRoutingInfo = useCallback((query) => {
    if (!socketRef.current?.connected) {
      return;
    }

    socketRef.current.emit('query-routing-info', query);
  }, []);

  /**
   * Request server metrics
   */
  const requestMetrics = useCallback(() => {
    if (!socketRef.current?.connected) {
      return;
    }

    socketRef.current.emit('request-stats');
  }, []);

  /**
   * Send keep-alive ping
   */
  const sendPing = useCallback(() => {
    if (socketRef.current?.connected) {
      socketRef.current.emit('ping');
    }
  }, []);

  /**
   * Cleanup on unmount or disconnect
   */
  useEffect(() => {
    return () => {
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
      if (socketRef.current) {
        socketRef.current.disconnect();
      }
    };
  }, []);

  /**
   * Initial connection
   */
  useEffect(() => {
    connect();
  }, []);

  /**
   * Keep-alive ping interval
   */
  useEffect(() => {
    if (!isConnected) return;

    const pingInterval = setInterval(() => {
      sendPing();
    }, 30000); // Ping every 30 seconds

    return () => clearInterval(pingInterval);
  }, [isConnected, sendPing]);

  return {
    isConnected,
    status,
    error,
    currentEmotion,
    emotionConfidence,
    emotionSecondary,
    routingDecision,
    metrics,
    usageWarning,
    audioAnalyzer,
    socketRef,
    sendVoiceAudio,
    sendTextMessage,
    stopTTSPlayback,
    requestEmotionDetection,
    getRoutingInfo,
    requestMetrics,
    reconnect: connect,
  };
};

export default useVoiceChat;
