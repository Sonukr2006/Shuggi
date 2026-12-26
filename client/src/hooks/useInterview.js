/**
 * useInterview Hook
 *
 * Manages client-side interview session state and communicates
 * with the server via socket.io events:
 *   - Emits 'interview-start' with { role, domain }
 *   - Emits 'interview-message' with { sessionId, message }
 *   - Emits 'interview-end' with { sessionId }
 *   - Listens for 'interview-response' and 'interview-summary'
 *
 * Accepts a socketRef from useVoiceChat to reuse the same connection.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export function useInterview(socketRef) {
  const [isInterviewActive, setIsInterviewActive] = useState(false);
  const [interviewRole, setInterviewRole] = useState(null);
  const [interviewDomain, setInterviewDomain] = useState(null);
  const [turnCount, setTurnCount] = useState(0);
  const [maxTurns, setMaxTurns] = useState(50);
  const [sessionId, setSessionId] = useState(null);
  const [interviewSummary, setInterviewSummary] = useState(null);
  const [interviewError, setInterviewError] = useState(null);

  // Keep track of listener registration to avoid duplicates
  const listenersAttachedRef = useRef(false);

  /**
   * Attach socket listeners for interview events
   */
  useEffect(() => {
    const socket = socketRef?.current;
    if (!socket || listenersAttachedRef.current) return;

    const handleInterviewResponse = (data) => {
      console.log('[Interview] Response received:', data.turnCount, '/', data.maxTurns);
      setTurnCount(data.turnCount || 0);
      setMaxTurns(data.maxTurns || 50);

      if (data.sessionId && !sessionId) {
        setSessionId(data.sessionId);
      }
    };

    const handleInterviewSummary = (data) => {
      console.log('[Interview] Summary received:', data);
      setInterviewSummary(data);
      setIsInterviewActive(false);
      setSessionId(null);
    };

    socket.on('interview-response', handleInterviewResponse);
    socket.on('interview-summary', handleInterviewSummary);
    listenersAttachedRef.current = true;

    return () => {
      socket.off('interview-response', handleInterviewResponse);
      socket.off('interview-summary', handleInterviewSummary);
      listenersAttachedRef.current = false;
    };
  }, [socketRef?.current]);

  /**
   * Start an interview session.
   * @param {"interviewer"|"interviewee"} role - Shuggi's role
   * @param {"technical"|"behavioral"|"general"} domain - Interview domain
   */
  const startInterview = useCallback((role, domain) => {
    const socket = socketRef?.current;
    if (!socket?.connected) {
      setInterviewError({ error: 'not_connected', message: 'Not connected to server' });
      return;
    }

    setInterviewRole(role);
    setInterviewDomain(domain);
    setIsInterviewActive(true);
    setTurnCount(0);
    setInterviewSummary(null);
    setInterviewError(null);

    socket.emit('interview-start', { role, domain });
  }, [socketRef]);

  /**
   * Send a message within the interview session.
   * @param {string} message - The user's message/answer/question
   */
  const sendInterviewMessage = useCallback((message) => {
    const socket = socketRef?.current;
    if (!socket?.connected || !sessionId) {
      setInterviewError({ error: 'not_connected', message: 'No active interview session' });
      return;
    }

    socket.emit('interview-message', { sessionId, message });
  }, [socketRef, sessionId]);

  /**
   * End the current interview session.
   */
  const endInterview = useCallback(() => {
    const socket = socketRef?.current;
    if (!socket?.connected || !sessionId) {
      // Still clear local state even if socket is gone
      setIsInterviewActive(false);
      setSessionId(null);
      return;
    }

    socket.emit('interview-end', { sessionId });
    // State will be cleared when we receive the summary
  }, [socketRef, sessionId]);

  return {
    isInterviewActive,
    interviewRole,
    interviewDomain,
    turnCount,
    maxTurns,
    sessionId,
    interviewSummary,
    interviewError,
    startInterview,
    sendInterviewMessage,
    endInterview,
  };
}

export default useInterview;
