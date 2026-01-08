import { createHash } from "node:crypto";
import { nanoid } from "nanoid";
import { DEFAULT_CHUNKING, isAsciiOnly } from "./chunker";
import type { MVPSettings } from "./types";

export const LOCKED_VOICE_SETTINGS = {
  stability: 0.55,
  similarity_boost: 0.75,
  style: 0,
  use_speaker_boost: false,
};

export const DEFAULT_MODEL: MVPSettings["model"] = "eleven_multilingual_v2";

export function generateRunId(): string {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  return `${ts}-${nanoid(6)}`;
}

export function buildDefaultSettings(
  overrides?: Partial<Omit<MVPSettings, "chunking" | "voiceId">> & {
    chunking?: Partial<MVPSettings["chunking"]>;
    voiceId?: string;
  }
): MVPSettings {
  const voiceId = overrides?.voiceId || process.env.ELEVEN_VOICE_ID || "";
  if (!voiceId) {
    throw new Error("ELEVEN_VOICE_ID environment variable is required");
  }

  return {
    model: overrides?.model || DEFAULT_MODEL,
    voiceId,
    chunking: { ...DEFAULT_CHUNKING, ...(overrides?.chunking || {}) },
    requestStitching: overrides?.requestStitching ?? true,
    enforceTerminalPunctuation: overrides?.enforceTerminalPunctuation ?? false,
    breakStyle: overrides?.breakStyle || "keep",
  };
}

export function assertAscii(text: string): void {
  if (!isAsciiOnly(text)) {
    throw new Error("Input must be ASCII-only text");
  }
}

export function hashVoiceId(voiceId: string): string {
  return createHash("sha256").update(voiceId).digest("hex").slice(0, 16);
}

