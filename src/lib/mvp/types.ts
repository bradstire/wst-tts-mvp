import type { AsciiSanitizeReport } from "./sanitizeAscii";
export const BREAK_MARKER = "[[WST_BREAK_1S]]";

export type SplitReason = "PARA" | "SENTENCE" | "CLAUSE" | "SPACE" | "HARD";

export interface ChunkPreview {
  index: number;
  text: string;
  charCount: number;
  splitReason: SplitReason;
  containsBreak: boolean;
  previewStart: string;
  previewEnd: string;
}

export interface ChunkBuildResult {
  chunks: ChunkPreview[];
  inputChars: number;
  paragraphs: number;
  breaks: number;
}

export type BreakStyle = "keep" | "strip_terminal_before_break";

export interface MVPSettings {
  model: "eleven_multilingual_v2" | "eleven_turbo_v2" | "eleven_v3";
  voiceId: string;
  chunking: {
    target: number;
    min: number;
    max: number;
    lookback: number;
    breakSeconds: number;
  };
  enforceTerminalPunctuation: boolean;
  breakStyle: BreakStyle;
}

export interface RunChunkRecord extends ChunkPreview {
  payloadText: string;
  outputFile?: string;
  requestId?: string;
  elapsedMs?: number;
  error?: string;
  retryCount?: number;
  kind?: "synthesized" | "silence";
  synthesized?: boolean;
  requestPayload?: {
    model_id: string;
    voice_id: string;
    voice_settings: {
      stability: number;
      similarity_boost: number;
      style: number;
      use_speaker_boost: boolean;
    };
    text_len: number;
    text_sha256: string;
    context?: {
      previous_request_ids?: string[];
      previous_text?: string;
      next_text?: string;
    };
  };
  boundary?: {
    first20: string;
    last20: string;
    startsWithPunct: boolean;
    endsWithTerminalPunct: boolean;
    startsWithConnectorWord: boolean;
  };
}

export interface RunConcatInfo {
  method: "concat-demuxer" | "reencode";
  logPath?: string;
}

export interface RunSnapshot {
  runId: string;
  createdAt: string;
  sanitize?: AsciiSanitizeReport;
  rawInput?: {
    chars: number;
    paragraphs: number;
  };
  input: {
    chars: number;
    paragraphs: number;
    chunkCount: number;
    breaks: number;
  };
  settings: {
    model: MVPSettings["model"];
    voice_id_hash: string;
    voice_settings: {
      stability: number;
      similarity_boost: number;
      style: number;
      use_speaker_boost: boolean;
    };
    chunking: MVPSettings["chunking"];
    enforce_terminal_punctuation: boolean;
    break_style: BreakStyle;
  };
  chunks: RunChunkRecord[];
  concat?: RunConcatInfo & { outputFile?: string };
  history?: Array<{
    type: "regeneration";
    timestamp: string;
    chunks: number[];
    note?: string;
  }>;
  errors?: string[];
  used_break_silence_indexes?: number[];
  used_failure_fallback_indexes?: number[];
  degraded_run?: boolean;
}

