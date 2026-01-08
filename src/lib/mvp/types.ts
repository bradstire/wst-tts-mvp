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
  model: "eleven_multilingual_v2" | "eleven_turbo_v2";
  voiceId: string;
  chunking: {
    target: number;
    min: number;
    max: number;
    lookback: number;
    breakSeconds: number;
  };
  requestStitching: boolean;
  enforceTerminalPunctuation: boolean;
  breakStyle: BreakStyle;
}

export interface RunChunkRecord extends ChunkPreview {
  ssml: string;
  outputFile?: string;
  requestId?: string;
  elapsedMs?: number;
  error?: string;
  retryCount?: number;
  kind?: "synthesized" | "silence";
  synthesized?: boolean;
}

export interface RunConcatInfo {
  method: "concat-demuxer" | "reencode";
  logPath?: string;
}

export interface RunSnapshot {
  runId: string;
  createdAt: string;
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
    request_stitching: boolean;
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

