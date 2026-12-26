import dotenv from "dotenv";

dotenv.config({ quiet: true });

function parseNumber(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
  port: parseNumber(process.env.PORT, 5000),
  ollamaUrl: process.env.OLLAMA_URL || "http://127.0.0.1:11434/api/generate",
  ollamaModel: process.env.OLLAMA_MODEL || "llama3.1",
  pythonBin: process.env.PYTHON_BIN || "python3",
  whisperModel: process.env.WHISPER_MODEL || "base",
  whisperComputeType: process.env.WHISPER_COMPUTE_TYPE || "int8",
  whisperLanguage: process.env.WHISPER_LANGUAGE || "",
  maxAudioMb: parseNumber(process.env.MAX_AUDIO_MB, 12),

  // Groq (fast cloud LLM - recommended)
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
  groqTimeoutMs: parseNumber(process.env.GROQ_TIMEOUT_MS, 15000),

  // Gemini Pro (alternative cloud LLM)
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-1.5-flash',
  geminiTimeoutMs: parseNumber(process.env.GEMINI_TIMEOUT_MS, 15000),

  // ElevenLabs
  elevenLabsApiKey: process.env.ELEVENLABS_API_KEY || '',
  elevenLabsVoiceId: process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM',
  elevenLabsMonthlyQuota: parseNumber(process.env.ELEVENLABS_MONTHLY_QUOTA, 10000),
  elevenLabsModel: process.env.ELEVENLABS_MODEL || 'eleven_monolingual_v1',
};
