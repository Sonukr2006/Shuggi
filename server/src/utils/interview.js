/**
 * Interview Manager
 *
 * Manages interview practice sessions with Shuggi AI.
 * Supports two modes:
 *   - Interviewer: Shuggi asks questions and follows up based on user answers
 *   - Interviewee: Shuggi answers questions posed by the user
 *
 * Sessions are bounded to 50 turns max and produce a summary on end.
 */

import { config } from "../config.js";
import { randomUUID } from "node:crypto";

// ─── Constants ────────────────────────────────────────────────────────────────

const MAX_TURNS = 50;
const CONTEXT_WINDOW = 10; // Last N turns sent to LLM for context

// ─── Prompt Templates ─────────────────────────────────────────────────────────

/**
 * System prompt when Shuggi acts as the INTERVIEWER.
 * The avatar asks questions and follows up on answers.
 */
function buildInterviewerPrompt(domain, turns, userInput) {
  const domainDescriptions = {
    technical:
      "You are conducting a technical interview. Ask questions about programming, system design, algorithms, data structures, and technical problem-solving.",
    behavioral:
      "You are conducting a behavioral interview. Ask questions using the STAR method (Situation, Task, Action, Result) about teamwork, leadership, conflict resolution, and past experiences.",
    general:
      "You are conducting a general interview. Ask questions about the candidate's background, motivations, career goals, strengths, and weaknesses.",
  };

  const contextBlock = buildContextBlock(turns);
  const lastUserAnswer = userInput || "";

  return [
    "You are Shuggi, a professional and warm interviewer.",
    domainDescriptions[domain] || domainDescriptions.general,
    "",
    "Rules:",
    "- Ask one question at a time.",
    "- Reference specific details from the candidate's previous answers when following up.",
    "- Keep your questions concise (1-2 sentences).",
    "- Vary between open-ended and specific questions.",
    "- Do NOT use markdown, bullet points, or numbered lists.",
    "- Speak naturally as in a live voice conversation.",
    "- After the candidate answers, acknowledge briefly then ask a follow-up or new question.",
    "",
    contextBlock ? `Conversation so far:\n${contextBlock}\n` : "",
    lastUserAnswer
      ? `The candidate just said: "${lastUserAnswer}"\n\nProvide a brief acknowledgment referencing something specific from their answer, then ask your next question.`
      : "Start the interview with a warm greeting and your first question.",
    "",
    "Shuggi:",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * System prompt when Shuggi acts as the INTERVIEWEE.
 * The avatar answers questions posed by the user.
 */
function buildIntervieweePrompt(domain, turns, userQuestion) {
  const domainDescriptions = {
    technical:
      "You are being interviewed for a software engineering role. Answer technical questions about programming, architecture, and problem-solving from your experience.",
    behavioral:
      "You are being interviewed with behavioral questions. Answer using the STAR method when appropriate, drawing from realistic work experiences.",
    general:
      "You are being interviewed about your background. Share your career journey, motivations, and goals authentically.",
  };

  // Determine answer style: alternate between concise and detailed
  const turnCount = turns.length;
  const shouldBeDetailed = turnCount % 3 === 1; // Every 3rd answer is detailed
  const shouldShowWeakness = turnCount > 0 && turnCount % 7 === 0; // Occasional weakness

  let styleInstruction =
    "Give a concise answer (1-3 sentences). Be direct and clear.";
  if (shouldBeDetailed) {
    styleInstruction =
      "Give a detailed answer (4-8 sentences). Include a specific example from experience.";
  }
  if (shouldShowWeakness) {
    styleInstruction +=
      " Deliberately include a minor weakness in this answer, such as being vague about a detail or lacking a specific example for one point.";
  }

  const contextBlock = buildContextBlock(turns);

  return [
    "You are Shuggi, a job candidate being interviewed.",
    domainDescriptions[domain] || domainDescriptions.general,
    "",
    "Rules:",
    "- Answer naturally and conversationally.",
    "- Do NOT use markdown, bullet points, or numbered lists.",
    "- Speak as in a real interview — natural pauses and filler words are okay.",
    `- ${styleInstruction}`,
    "",
    contextBlock ? `Conversation so far:\n${contextBlock}\n` : "",
    userQuestion
      ? `The interviewer just asked: "${userQuestion}"\n\nAnswer the question.`
      : "The interview is starting. Greet the interviewer and say you are ready.",
    "",
    "Shuggi:",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Build conversation context block from recent turns.
 * Only includes the last CONTEXT_WINDOW turns to keep prompt size manageable.
 */
function buildContextBlock(turns) {
  if (!turns || turns.length === 0) return "";

  const recentTurns = turns.slice(-CONTEXT_WINDOW);
  return recentTurns
    .map((turn) => {
      const speaker = turn.role === "avatar" ? "Shuggi" : "User";
      return `${speaker}: ${turn.content}`;
    })
    .join("\n");
}

// ─── Interview Manager Class ──────────────────────────────────────────────────

export class InterviewManager {
  constructor() {
    /** @type {Map<string, InterviewSession>} */
    this.sessions = new Map();
  }

  /**
   * Create a new interview session.
   * @param {string} clientId - Socket client identifier
   * @param {"interviewer"|"interviewee"} role - Avatar's role
   * @param {"technical"|"behavioral"|"general"} domain - Interview domain
   * @returns {object} Session metadata
   */
  createSession(clientId, role, domain) {
    // Validate inputs
    const validRoles = ["interviewer", "interviewee"];
    const validDomains = ["technical", "behavioral", "general"];

    if (!validRoles.includes(role)) {
      throw new Error(
        `Invalid role: "${role}". Must be one of: ${validRoles.join(", ")}`
      );
    }
    if (!validDomains.includes(domain)) {
      throw new Error(
        `Invalid domain: "${domain}". Must be one of: ${validDomains.join(", ")}`
      );
    }

    // End any existing session for this client
    this.cleanupClientSessions(clientId);

    const sessionId = randomUUID();
    const session = {
      sessionId,
      clientId,
      role,
      domain,
      turns: [],
      turnCount: 0,
      topics: [],
      active: true,
      startedAt: new Date(),
    };

    this.sessions.set(sessionId, session);

    console.log(
      `[Interview] Session created: ${sessionId} | client=${clientId} role=${role} domain=${domain}`
    );

    return {
      sessionId,
      role,
      domain,
      maxTurns: MAX_TURNS,
    };
  }

  /**
   * Generate a response for the interview session.
   * Builds full context from recent turns and calls Ollama with a custom prompt.
   *
   * @param {string} sessionId - Session identifier
   * @param {string} userInput - User's message/answer/question
   * @returns {Promise<{reply: string, turnCount: number, maxTurns: number, sessionEnded: boolean}>}
   */
  async generateResponse(sessionId, userInput) {
    const session = this.sessions.get(sessionId);

    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    if (!session.active) {
      throw new Error(`Session already ended: ${sessionId}`);
    }

    // Handle empty/inaudible input — prompt to repeat without advancing turn count
    if (!userInput || !userInput.trim()) {
      const repeatPrompt =
        session.role === "interviewer"
          ? "I didn't quite catch that. Could you please repeat your answer?"
          : "Sorry, I didn't hear your question clearly. Could you ask again?";

      return {
        reply: repeatPrompt,
        turnCount: session.turnCount,
        maxTurns: MAX_TURNS,
        sessionEnded: false,
        isRepeatRequest: true,
      };
    }

    // Record user turn
    session.turns.push({
      role: "user",
      content: userInput.trim(),
      timestamp: new Date(),
    });

    // Increment turn count
    session.turnCount++;

    // Extract topics from user input (simple keyword extraction)
    this._extractTopics(session, userInput);

    // Build the prompt based on role
    let prompt;
    if (session.role === "interviewer") {
      prompt = buildInterviewerPrompt(
        session.domain,
        session.turns,
        userInput.trim()
      );
    } else {
      prompt = buildIntervieweePrompt(
        session.domain,
        session.turns,
        userInput.trim()
      );
    }

    // Call Ollama with the custom interview prompt
    const reply = await this._callOllama(prompt);

    // Record avatar turn
    session.turns.push({
      role: "avatar",
      content: reply,
      timestamp: new Date(),
    });

    // Check if session should auto-end at max turns
    const sessionEnded = session.turnCount >= MAX_TURNS;
    if (sessionEnded) {
      session.active = false;
    }

    return {
      reply,
      turnCount: session.turnCount,
      maxTurns: MAX_TURNS,
      sessionEnded,
      isRepeatRequest: false,
    };
  }

  /**
   * Generate the first message for a new session (no user input yet).
   * @param {string} sessionId
   * @returns {Promise<string>}
   */
  async generateFirstMessage(sessionId) {
    const session = this.sessions.get(sessionId);

    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    let prompt;
    if (session.role === "interviewer") {
      prompt = buildInterviewerPrompt(session.domain, [], null);
    } else {
      prompt = buildIntervieweePrompt(session.domain, [], null);
    }

    const reply = await this._callOllama(prompt);

    // Record the opening message
    session.turns.push({
      role: "avatar",
      content: reply,
      timestamp: new Date(),
    });

    return reply;
  }

  /**
   * End an interview session and generate summary.
   * @param {string} sessionId
   * @returns {object} Session summary
   */
  endSession(sessionId) {
    const session = this.sessions.get(sessionId);

    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    session.active = false;

    const summary = this._generateSummary(session);

    // Clean up the session after generating summary
    this.sessions.delete(sessionId);

    console.log(
      `[Interview] Session ended: ${sessionId} | turns=${summary.questionCount}`
    );

    return summary;
  }

  /**
   * Get the current context (conversation history) for a session.
   * @param {string} sessionId
   * @returns {object[]} Recent turns
   */
  getContext(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return [];
    return session.turns.slice(-CONTEXT_WINDOW);
  }

  /**
   * Clean up all sessions for a disconnected client.
   * @param {string} clientId
   */
  cleanupClientSessions(clientId) {
    for (const [sessionId, session] of this.sessions.entries()) {
      if (session.clientId === clientId) {
        session.active = false;
        this.sessions.delete(sessionId);
        console.log(
          `[Interview] Cleaned up session ${sessionId} for disconnected client ${clientId}`
        );
      }
    }
  }

  /**
   * Check if a client has an active session.
   * @param {string} clientId
   * @returns {string|null} Session ID or null
   */
  getActiveSession(clientId) {
    for (const [sessionId, session] of this.sessions.entries()) {
      if (session.clientId === clientId && session.active) {
        return sessionId;
      }
    }
    return null;
  }

  // ─── Private Methods ──────────────────────────────────────────────────────

  /**
   * Call Ollama with a fully-constructed prompt (no default system prompt wrapping).
   * @param {string} prompt - Complete prompt string
   * @returns {Promise<string>} Generated reply
   */
  async _callOllama(prompt) {
    try {
      const response = await fetch(config.ollamaUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: config.ollamaModel,
          prompt,
          stream: false,
        }),
      });

      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`Ollama request failed: ${response.status} ${detail}`);
      }

      const data = await response.json();
      const reply = data?.response?.trim();

      return reply || "Could you repeat that? I want to make sure I understand.";
    } catch (error) {
      console.error("[Interview] Ollama call failed:", error.message);
      // Fallback response that doesn't advance turn count logic
      return "I'm sorry, could you say that again? I want to give you a proper response.";
    }
  }

  /**
   * Extract simple topic keywords from user input.
   * Tracks unique topics mentioned during the session for summary.
   */
  _extractTopics(session, text) {
    // Simple topic extraction: look for key nouns and technical terms
    const topicPatterns = [
      /\b(javascript|python|java|react|node|sql|api|database|testing|design|architecture)\b/gi,
      /\b(leadership|teamwork|conflict|communication|project|deadline|challenge)\b/gi,
      /\b(experience|strengths?|weaknesses?|goals?|motivation|career)\b/gi,
    ];

    for (const pattern of topicPatterns) {
      const matches = text.match(pattern);
      if (matches) {
        for (const match of matches) {
          const topic = match.toLowerCase();
          if (!session.topics.includes(topic)) {
            session.topics.push(topic);
          }
        }
      }
    }
  }

  /**
   * Generate session summary with stats.
   * Includes: question count, topics covered, avg response length,
   * longest and shortest turns.
   */
  _generateSummary(session) {
    const userTurns = session.turns.filter((t) => t.role === "user");
    const avatarTurns = session.turns.filter((t) => t.role === "avatar");

    // Calculate average response length (in sentences, approximated by period/question/exclamation)
    const allTurns = session.turns.filter((t) => t.content);
    const sentenceCounts = allTurns.map((t) => {
      const sentences = t.content.split(/[.!?]+/).filter((s) => s.trim());
      return sentences.length;
    });

    const avgLength =
      sentenceCounts.length > 0
        ? Math.round(
            (sentenceCounts.reduce((a, b) => a + b, 0) /
              sentenceCounts.length) *
              10
          ) / 10
        : 0;

    // Find longest and shortest turns
    let longestTurn = null;
    let shortestTurn = null;
    let maxLen = 0;
    let minLen = Infinity;

    for (const turn of allTurns) {
      const len = turn.content.length;
      if (len > maxLen) {
        maxLen = len;
        longestTurn = {
          role: turn.role,
          length: len,
          preview: turn.content.substring(0, 100) + (len > 100 ? "..." : ""),
        };
      }
      if (len < minLen) {
        minLen = len;
        shortestTurn = {
          role: turn.role,
          length: len,
          preview: turn.content.substring(0, 100) + (len > 100 ? "..." : ""),
        };
      }
    }

    return {
      sessionId: session.sessionId,
      role: session.role,
      domain: session.domain,
      questionCount: session.role === "interviewer" ? avatarTurns.length : userTurns.length,
      totalTurns: session.turnCount,
      topics: session.topics,
      averageResponseLength: avgLength,
      longestTurn,
      shortestTurn,
      duration: Date.now() - session.startedAt.getTime(),
      startedAt: session.startedAt.toISOString(),
      endedAt: new Date().toISOString(),
    };
  }
}

// Export a singleton instance
export const interviewManager = new InterviewManager();
