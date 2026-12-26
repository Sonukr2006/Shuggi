import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Scene from "./Scene";
import useVoiceChat from "./hooks/useVoiceChat";
import useInterview from "./hooks/useInterview";

const MAX_HISTORY_ITEMS = 8;

const emotionTtsStyle = {
  happy: { rate: 1.02, pitch: 1.18 },
  excited: { rate: 1.08, pitch: 1.2 },
  calm: { rate: 0.95, pitch: 1.05 },
  concerned: { rate: 0.94, pitch: 1.0 },
  sad: { rate: 0.92, pitch: 0.95 },
  angry: { rate: 1.0, pitch: 0.88 },
  curious: { rate: 1.0, pitch: 1.12 },
  neutral: { rate: 1.0, pitch: 1.08 },
};

function detectSpeechLanguage(text) {
  if (/[\u0900-\u097F]/.test(text)) return "hi-IN";
  return "en-US";
}

function pickRecordingMimeType() {
  if (typeof MediaRecorder === "undefined") return "";

  const preferred = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  return preferred.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

export default function App() {
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const streamRef = useRef(null);

  const [isRecording, setIsRecording] = useState(false);
  const [isBrowserSpeaking, setIsBrowserSpeaking] = useState(false);
  const [headLookAtEnabled, setHeadLookAtEnabled] = useState(true);
  const [voicePlaybackEnabled, setVoicePlaybackEnabled] = useState(true);
  const [history, setHistory] = useState([]);
  const [demoText, setDemoText] = useState("Namaste! Main Shuggi hoon. Kaise help karun?");
  const [currentTranscript, setCurrentTranscript] = useState("");
  const [showMetrics, setShowMetrics] = useState(false);
  const [latestReply, setLatestReply] = useState("");

  // Interview setup UI state
  const [showInterviewSetup, setShowInterviewSetup] = useState(false);
  const [setupRole, setSetupRole] = useState("interviewer");
  const [setupDomain, setSetupDomain] = useState("technical");

  // Silence detection refs and state
  const silenceTimerRef = useRef(null);
  const [userPaused, setUserPaused] = useState(false);

  // WebSocket hook
  const {
    isConnected,
    status: wsProcessingStatus,
    error: wsError,
    currentEmotion,
    emotionConfidence,
    emotionSecondary,
    metrics,
    usageWarning,
    audioAnalyzer,
    socketRef,
    sendVoiceAudio,
    sendTextMessage,
    stopTTSPlayback,
    requestMetrics,
  } = useVoiceChat((response) => {
    if (response.type === "transcript") {
      setCurrentTranscript(response.content);
    } else if (response.type === "response") {
      const turnId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `turn-${Date.now()}`;
      const conversationTurn = {
        id: turnId,
        timestamp: Date.now(),
        transcript: currentTranscript,
        reply: response.content,
        emotion: response.emotion,
        emotionConfidence: response.emotionConfidence,
        emotionSecondary: response.emotionSecondary,
        fromCache: response.fromCache,
      };

      setLatestReply(response.content);
      setHistory((current) =>
        [conversationTurn, ...current].slice(0, MAX_HISTORY_ITEMS)
      );
      // Always speak via browser TTS on response when ElevenLabs is not streaming
      // (If ElevenLabs was streaming, audio would play through TTSManager instead)
      if (!audioAnalyzer || !audioAnalyzer.isActive?.()) {
        speakReply(response.content, response.emotion);
      }
      setCurrentTranscript("");
    } else if (response.type === "tts-fallback") {
      // ElevenLabs unavailable — also triggers browser speech synthesis
      speakReply(response.content, response.emotion);
    }
  });

  // Interview hook — uses the same socket connection
  const {
    isInterviewActive,
    interviewRole,
    interviewDomain,
    turnCount,
    maxTurns,
    sessionId: interviewSessionId,
    interviewSummary,
    interviewError,
    startInterview,
    sendInterviewMessage,
    endInterview,
  } = useInterview(socketRef);

  // Listen for interview-response on the socket to feed replies into conversation
  useEffect(() => {
    const socket = socketRef?.current;
    if (!socket) return;

    const handleInterviewResponse = (data) => {
      setLatestReply(data.reply);
      speakReply(data.reply, data.emotion);

      const turnId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `turn-${Date.now()}`;
      const conversationTurn = {
        id: turnId,
        timestamp: Date.now(),
        transcript: currentTranscript || "(interview turn)",
        reply: data.reply,
        emotion: data.emotion,
        emotionConfidence: data.emotionConfidence,
        emotionSecondary: data.emotionSecondary,
        fromCache: false,
      };

      setHistory((current) =>
        [conversationTurn, ...current].slice(0, MAX_HISTORY_ITEMS)
      );
      setCurrentTranscript("");
    };

    socket.on('interview-response', handleInterviewResponse);
    return () => {
      socket.off('interview-response', handleInterviewResponse);
    };
  }, [socketRef?.current]);

  const latest = history[0] || null;

  // Combined status for UI
  const displayStatus = !isConnected ? "disconnected" : wsProcessingStatus;

  const statusLabel = useMemo(() => {
    if (!isConnected) return "Disconnected";
    switch (wsProcessingStatus) {
      case "transcribing":
        return "Listening...";
      case "processing":
      case "analyzing":
        return "Thinking...";
      case "speaking":
        return "Speaking...";
      case "idle":
        return "Ready";
      default:
        return "Processing...";
    }
  }, [isConnected, wsProcessingStatus]);

  const stopStreamTracks = useCallback(() => {
    if (!streamRef.current) return;
    for (const track of streamRef.current.getTracks()) {
      track.stop();
    }
    streamRef.current = null;
  }, []);

  // ─── Silence Detection Logic ──────────────────────────────────────────
  useEffect(() => {
    if (isRecording) {
      setUserPaused(false);
      if (silenceTimerRef.current) {
        clearTimeout(silenceTimerRef.current);
        silenceTimerRef.current = null;
      }
    } else if (!isRecording && mediaRecorderRef.current) {
      silenceTimerRef.current = setTimeout(() => {
        setUserPaused(true);
      }, 2000);
    }

    return () => {
      if (silenceTimerRef.current) {
        clearTimeout(silenceTimerRef.current);
        silenceTimerRef.current = null;
      }
    };
  }, [isRecording]);

  useEffect(() => {
    return () => {
      stopStreamTracks();
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [stopStreamTracks]);

  const speakReply = useCallback(
    (text, emotion) => {
      if (!voicePlaybackEnabled || !("speechSynthesis" in window) || !text) {
        return;
      }

      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      const style = emotionTtsStyle[emotion] || emotionTtsStyle.neutral;
      utterance.rate = style.rate;
      utterance.pitch = style.pitch;
      utterance.lang = detectSpeechLanguage(text);
      utterance.onstart = () => { console.log('[TTS] Browser speaking started'); setIsBrowserSpeaking(true); };
      utterance.onend = () => { console.log('[TTS] Browser speaking ended'); setIsBrowserSpeaking(false); };
      utterance.onerror = () => { console.log('[TTS] Browser speaking error'); setIsBrowserSpeaking(false); };
      window.speechSynthesis.speak(utterance);
    },
    [voicePlaybackEnabled]
  );

  const playFrontendDemo = useCallback(() => {
    const message = demoText.trim();
    if (!message) {
      return;
    }

    const turnId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `turn-${Date.now()}`;
    const conversationTurn = {
      id: turnId,
      timestamp: Date.now(),
      transcript: "(Frontend demo mode)",
      reply: message,
      emotion: "happy",
    };

    setHistory((current) =>
      [conversationTurn, ...current].slice(0, MAX_HISTORY_ITEMS)
    );
    speakReply(message, "happy");
  }, [demoText, speakReply]);

  const stopSpeechPlayback = useCallback(() => {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  const handleRecordingStop = useCallback(async () => {
    try {
      setIsRecording(false);
      const mimeType = mediaRecorderRef.current?.mimeType || "audio/webm";
      const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
      audioChunksRef.current = [];

      if (!audioBlob.size) {
        throw new Error("No audio was captured. Please try again.");
      }

      // If interview is active, route voice through interview system
      if (isInterviewActive && interviewSessionId) {
        // Still send voice for transcription — the server will handle it
        // For now we send via the regular voice path; the transcript
        // will come back and we forward it as an interview message
        await sendVoiceAudio(audioBlob);
      } else {
        await sendVoiceAudio(audioBlob);
      }
    } catch (requestError) {
      console.error(requestError);
    } finally {
      stopStreamTracks();
    }
  }, [sendVoiceAudio, stopStreamTracks, isInterviewActive, interviewSessionId]);

  // When we get a transcript during interview mode, forward it as interview message
  useEffect(() => {
    if (isInterviewActive && interviewSessionId && currentTranscript) {
      sendInterviewMessage(currentTranscript);
    }
  }, [currentTranscript, isInterviewActive, interviewSessionId, sendInterviewMessage]);

  const startRecording = useCallback(async () => {
    try {
      if (isRecording || !isConnected) {
        return;
      }

      if (typeof MediaRecorder === "undefined") {
        throw new Error("MediaRecorder is not supported in this browser.");
      }

      // Stop TTS playback when user starts speaking (interruption)
      stopTTSPlayback();

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = pickRecordingMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };
      recorder.onstop = handleRecordingStop;

      mediaRecorderRef.current = recorder;
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      recorder.start();
      setIsRecording(true);
    } catch (recordError) {
      console.error(recordError);
      stopStreamTracks();
    }
  }, [isRecording, isConnected, handleRecordingStop, stopStreamTracks, stopTTSPlayback]);

  const stopRecording = useCallback(() => {
    if (!mediaRecorderRef.current || mediaRecorderRef.current.state !== "recording") {
      return;
    }
    mediaRecorderRef.current.stop();
    setIsRecording(false);
  }, []);

  // ─── Interview UI Handlers ──────────────────────────────────────────────

  const handleStartInterview = useCallback(() => {
    startInterview(setupRole, setupDomain);
    setShowInterviewSetup(false);
  }, [startInterview, setupRole, setupDomain]);

  const handleEndInterview = useCallback(() => {
    endInterview();
  }, [endInterview]);

  const dismissSummary = useCallback(() => {
    // Allow user to dismiss the summary card
  }, []);

  // Format duration for display
  const formatDuration = (ms) => {
    if (!ms) return "0s";
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
  };

  return (
    <div className="appRoot">
      <Scene
        headLookAtEnabled={headLookAtEnabled}
        speaking={isBrowserSpeaking || wsProcessingStatus === "analyzing" || wsProcessingStatus === "speaking"}
        emotion={currentEmotion}
        confidence={emotionConfidence}
        userSpeaking={isRecording}
        responseText={latestReply}
        interviewMode={isInterviewActive}
        audioAnalyzer={null}
      />

      <section className="controlPanel">
        <h1>Shuggi AI</h1>
        <p className="tagline">Real-time local avatar assistant (WebSocket v2.0)</p>

        <div className="statusRow">
          <span className={`statusDot status-${displayStatus}`} />
          <span>
            {statusLabel}
            {isConnected && (
              <span style={{ marginLeft: "8px", fontSize: "0.85em", opacity: 0.7 }}>
                ({currentEmotion})
              </span>
            )}
          </span>
        </div>

        {wsError && (
          <div style={{ color: "#d32f2f", fontSize: "0.9em", marginBottom: "8px", padding: "4px" }}>
            ⚠️ {wsError.error}: {wsError.message}
          </div>
        )}

        {usageWarning && (
          <div style={{ color: "#f57c00", fontSize: "0.9em", marginBottom: "8px", padding: "4px" }}>
            ⚠️ {usageWarning.message} ({usageWarning.remainingCharacters} chars remaining)
          </div>
        )}

        {/* ─── Interview Status Badge ─────────────────────────────────── */}
        {isInterviewActive && (
          <div className="interviewBadge">
            <span className="interviewBadgeDot" />
            <span>
              Interview Active — Turn {turnCount}/{maxTurns} — {interviewDomain} — {interviewRole === "interviewer" ? "Interviewer" : "Interviewee"}
            </span>
          </div>
        )}

        <div className="buttonRow">
          {!isRecording ? (
            <button
              className="primaryButton"
              onClick={startRecording}
              disabled={!isConnected}
            >
              {isConnected ? "🎤 Start Voice" : "Connecting..."}
            </button>
          ) : (
            <button className="primaryButton stopButton" onClick={stopRecording}>
              ⏹️ Stop & Send
            </button>
          )}
        </div>

        <textarea
          className="demoInput"
          rows={3}
          value={demoText}
          onChange={(event) => setDemoText(event.target.value)}
          placeholder="Type text to make Shuggi speak from frontend"
        />

        <div className="buttonGrid">
          <button
            className="primaryButton"
            type="button"
            onClick={playFrontendDemo}
            disabled={!isConnected}
          >
            💬 Speak Frontend
          </button>
          <button className="secondaryButton" type="button" onClick={stopSpeechPlayback}>
            🔇 Stop Voice
          </button>
        </div>

        <label className="switchRow">
          <input
            type="checkbox"
            checked={headLookAtEnabled}
            onChange={(event) => setHeadLookAtEnabled(event.target.checked)}
          />
          👀 Head look-at
        </label>

        <label className="switchRow">
          <input
            type="checkbox"
            checked={voicePlaybackEnabled}
            onChange={(event) => setVoicePlaybackEnabled(event.target.checked)}
          />
          🔊 Browser voice playback
        </label>

        <button
          className="secondaryButton"
          onClick={() => {
            setShowMetrics(!showMetrics);
            if (!showMetrics) requestMetrics();
          }}
          style={{ width: "100%", marginTop: "8px" }}
        >
          {showMetrics ? "📊 Hide Metrics" : "📊 Show Metrics"}
        </button>

        {showMetrics && metrics && (
          <div
            style={{
              fontSize: "0.8em",
              marginTop: "8px",
              padding: "8px",
              backgroundColor: "#f5f5f5",
              borderRadius: "4px",
              fontFamily: "monospace",
            }}
          >
            <p><strong>Cache Hit Rate:</strong> {metrics.responseCache?.cacheHitRate}%</p>
            <p><strong>Active Connections:</strong> {metrics.serverMetrics?.activeConnections}</p>
            <p><strong>Messages Processed:</strong> {metrics.serverMetrics?.messagesProcessed}</p>
            <p><strong>Cloud Queries:</strong> {metrics.queryRouter?.cloudQueries}</p>
            <p><strong>Local Queries:</strong> {metrics.queryRouter?.localQueries}</p>
          </div>
        )}

        {/* ─── Interview Mode Section ──────────────────────────────────── */}
        {!isInterviewActive && !interviewSummary && (
          <button
            className="secondaryButton interviewToggleButton"
            onClick={() => setShowInterviewSetup(!showInterviewSetup)}
            style={{ width: "100%", marginTop: "8px" }}
            disabled={!isConnected}
          >
            {showInterviewSetup ? "✕ Close Setup" : "🎯 Interview Mode"}
          </button>
        )}

        {/* Interview Setup Dialog (inline) */}
        {showInterviewSetup && !isInterviewActive && (
          <div className="interviewSetup">
            <h3 className="interviewSetupTitle">Interview Setup</h3>

            <div className="interviewSetupGroup">
              <span className="interviewSetupLabel">Shuggi's Role</span>
              <div className="interviewRadioGroup">
                <label className={`interviewRadio ${setupRole === "interviewer" ? "selected" : ""}`}>
                  <input
                    type="radio"
                    name="role"
                    value="interviewer"
                    checked={setupRole === "interviewer"}
                    onChange={() => setSetupRole("interviewer")}
                  />
                  🎙️ Interviewer
                </label>
                <label className={`interviewRadio ${setupRole === "interviewee" ? "selected" : ""}`}>
                  <input
                    type="radio"
                    name="role"
                    value="interviewee"
                    checked={setupRole === "interviewee"}
                    onChange={() => setSetupRole("interviewee")}
                  />
                  🙋 Interviewee
                </label>
              </div>
            </div>

            <div className="interviewSetupGroup">
              <span className="interviewSetupLabel">Domain</span>
              <div className="interviewRadioGroup">
                <label className={`interviewRadio ${setupDomain === "technical" ? "selected" : ""}`}>
                  <input
                    type="radio"
                    name="domain"
                    value="technical"
                    checked={setupDomain === "technical"}
                    onChange={() => setSetupDomain("technical")}
                  />
                  💻 Technical
                </label>
                <label className={`interviewRadio ${setupDomain === "behavioral" ? "selected" : ""}`}>
                  <input
                    type="radio"
                    name="domain"
                    value="behavioral"
                    checked={setupDomain === "behavioral"}
                    onChange={() => setSetupDomain("behavioral")}
                  />
                  🤝 Behavioral
                </label>
                <label className={`interviewRadio ${setupDomain === "general" ? "selected" : ""}`}>
                  <input
                    type="radio"
                    name="domain"
                    value="general"
                    checked={setupDomain === "general"}
                    onChange={() => setSetupDomain("general")}
                  />
                  💼 General
                </label>
              </div>
            </div>

            <button
              className="primaryButton interviewStartButton"
              onClick={handleStartInterview}
              disabled={!isConnected}
            >
              ▶️ Start Interview
            </button>
          </div>
        )}

        {/* End Interview Button (shown when active) */}
        {isInterviewActive && (
          <button
            className="primaryButton stopButton interviewEndButton"
            onClick={handleEndInterview}
            style={{ width: "100%", marginTop: "8px" }}
          >
            ⏹️ End Interview
          </button>
        )}

        {/* Interview Error */}
        {interviewError && (
          <div style={{ color: "#d32f2f", fontSize: "0.9em", marginTop: "8px", padding: "4px" }}>
            ⚠️ {interviewError.error}: {interviewError.message}
          </div>
        )}

        {/* ─── Interview Summary Card ─────────────────────────────────── */}
        {interviewSummary && !isInterviewActive && (
          <div className="interviewSummaryCard">
            <div className="interviewSummaryHeader">
              <h3>📋 Interview Summary</h3>
              <button
                className="interviewSummaryDismiss"
                onClick={() => setShowInterviewSetup(false)}
                title="Start new interview"
              >
                New
              </button>
            </div>

            <div className="interviewSummaryMeta">
              <span className="interviewSummaryTag">{interviewSummary.domain}</span>
              <span className="interviewSummaryTag">{interviewSummary.role === "interviewer" ? "Interviewer" : "Interviewee"}</span>
              <span className="interviewSummaryTag">{formatDuration(interviewSummary.duration)}</span>
            </div>

            <div className="interviewSummaryMetrics">
              <div className="interviewMetric">
                <span className="interviewMetricValue">{interviewSummary.questionCount}</span>
                <span className="interviewMetricLabel">Questions</span>
              </div>
              <div className="interviewMetric">
                <span className="interviewMetricValue">{interviewSummary.totalTurns}</span>
                <span className="interviewMetricLabel">Turns</span>
              </div>
              <div className="interviewMetric">
                <span className="interviewMetricValue">{interviewSummary.averageResponseLength}</span>
                <span className="interviewMetricLabel">Avg Sentences</span>
              </div>
            </div>

            {interviewSummary.topics && interviewSummary.topics.length > 0 && (
              <div className="interviewSummaryTopics">
                <span className="interviewSetupLabel">Topics Covered</span>
                <div className="interviewTopicsList">
                  {interviewSummary.topics.map((topic) => (
                    <span key={topic} className="interviewTopic">{topic}</span>
                  ))}
                </div>
              </div>
            )}

            {interviewSummary.longestTurn && (
              <div className="interviewSummaryFeedback">
                <p><strong>Longest response:</strong> {interviewSummary.longestTurn.preview}</p>
              </div>
            )}

            {interviewSummary.reason && (
              <p className="interviewSummaryReason">
                Ended: {interviewSummary.reason === "max_turns_reached" ? "Max turns reached" : "Session ended by user"}
              </p>
            )}
          </div>
        )}

        <div className="latestCard">
          <h2>Latest Turn</h2>
          <p>
            <strong>You:</strong> {latest?.transcript || currentTranscript || "Waiting..."}
          </p>
          <p>
            <strong>Shuggi:</strong> {latest?.reply || "No reply yet"}
          </p>
          <p>
            <strong>Emotion:</strong> {latest?.emotion || "neutral"}
          </p>
          {latest?.fromCache && (
            <p style={{ fontSize: "0.85em", color: "#2196f3", marginTop: "4px" }}>
              💾 Response from cache
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
