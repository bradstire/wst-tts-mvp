import {
  BREAK_MARKER,
  type BreakStyle,
  type ChunkBuildResult,
  type ChunkPreview,
  type MVPSettings,
  type SplitReason,
} from "./types";

export const DEFAULT_CHUNKING: MVPSettings["chunking"] = {
  target: 300,
  min: 180,
  max: 420,
  lookback: 120,
  breakSeconds: 1,
};

const splitPriority: Array<{
  reason: SplitReason;
  matcher: (char: string) => boolean;
}> = [
  { reason: "SENTENCE", matcher: (c) => c === "." || c === "?" || c === "!" },
  { reason: "CLAUSE", matcher: (c) => c === "," || c === ";" || c === ":" },
  { reason: "SPACE", matcher: (c) => /\s/.test(c) },
];

interface ChunkerOptions {
  chunking?: Partial<MVPSettings["chunking"]>;
}

interface ParagraphChunk {
  text: string;
  reason: SplitReason;
}

function mergeOptions(
  overrides?: Partial<MVPSettings["chunking"]>
): MVPSettings["chunking"] {
  return { ...DEFAULT_CHUNKING, ...(overrides || {}) };
}

function parseSegments(input: string): Array<{ type: "paragraph"; text: string } | { type: "break" }> {
  const normalized = input.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");

  const segments: Array<{ type: "paragraph"; text: string } | { type: "break" }> = [];
  let current: string[] = [];
  let pendingBreaks = 0;

  for (const line of lines) {
    if (line.trim().length === 0) {
      if (current.length > 0) {
        segments.push({ type: "paragraph", text: current.join("\n").trim() });
        current = [];
      }
      pendingBreaks += 1;
      continue;
    }

    if (pendingBreaks > 0) {
      for (let i = 0; i < pendingBreaks; i++) {
        segments.push({ type: "break" });
      }
      pendingBreaks = 0;
    }

    current.push(line);
  }

  if (current.length > 0) {
    segments.push({ type: "paragraph", text: current.join("\n").trim() });
  }

  // trailing blank lines turn into breaks as well
  if (pendingBreaks > 0) {
    for (let i = 0; i < pendingBreaks; i++) {
      segments.push({ type: "break" });
    }
  }

  return segments;
}

function chooseSplitPoint(
  text: string,
  pos: number,
  opts: MVPSettings["chunking"]
): { index: number; reason: SplitReason } {
  const remaining = text.length - pos;
  if (remaining <= opts.max) {
    return { index: text.length, reason: "PARA" };
  }

  const targetPos = Math.min(pos + opts.target, text.length);
  const maxPos = Math.min(pos + opts.max, text.length);
  const searchEnd = Math.min(targetPos, maxPos);
  const searchStart = Math.max(pos + opts.min, searchEnd - opts.lookback);

  for (const priority of splitPriority) {
    for (let i = searchEnd; i >= searchStart; i--) {
      const char = text[i];
      if (!char) continue;
      if (priority.matcher(char)) {
        const splitIndex = i + 1;
        if (splitIndex - pos >= opts.min) {
          return { index: splitIndex, reason: priority.reason };
        }
      }
    }
  }

  // Hard split at max if nothing suitable found
  return { index: maxPos, reason: "HARD" };
}

function chunkParagraph(
  paragraph: string,
  opts: MVPSettings["chunking"]
): ParagraphChunk[] {
  const chunks: ParagraphChunk[] = [];
  const text = paragraph.trim();
  if (!text) return chunks;

  let pos = 0;
  while (text.length - pos > opts.max) {
    const { index, reason } = chooseSplitPoint(text, pos, opts);
    const slice = text.slice(pos, index).trim();
    if (slice.length === 0) break;

    chunks.push({ text: slice, reason });
    pos = index;

    // skip whitespace after split
    while (pos < text.length && /\s/.test(text[pos] ?? "")) {
      pos += 1;
    }
  }

  const remaining = text.slice(pos).trim();
  if (remaining) {
    if (remaining.length < opts.min && chunks.length > 0) {
      const last = chunks[chunks.length - 1];
      chunks[chunks.length - 1] = {
        ...last,
        text: `${last.text} ${remaining}`.trim(),
      };
    } else {
      chunks.push({ text: remaining, reason: "PARA" });
    }
  }

  return chunks;
}

function makePreview(text: string): { start: string; end: string } {
  const clean = text.replace(/\s+/g, " ").trim();
  const start = clean.slice(0, 80);
  const end = clean.length > 80 ? clean.slice(-80) : clean;
  return { start, end };
}

export function buildChunks(
  input: string,
  options?: ChunkerOptions
): ChunkBuildResult {
  const chunking = mergeOptions(options?.chunking);
  const segments = parseSegments(input);
  const previews: ChunkPreview[] = [];

  let paragraphs = 0;
  let breakCount = 0;
  let index = 0;

  for (const segment of segments) {
    if (segment.type === "break") {
      const preview = makePreview(BREAK_MARKER);
      previews.push({
        index,
        text: BREAK_MARKER,
        charCount: BREAK_MARKER.length,
        splitReason: "PARA",
        containsBreak: true,
        previewStart: preview.start,
        previewEnd: preview.end,
      });
      index += 1;
      breakCount += 1;
      continue;
    }

    paragraphs += 1;
    const paragraphChunks = chunkParagraph(segment.text, chunking);
    paragraphChunks.forEach((chunk) => {
      const preview = makePreview(chunk.text);
      previews.push({
        index,
        text: chunk.text,
        charCount: chunk.text.length,
        splitReason: chunk.reason,
        containsBreak: chunk.text.includes(BREAK_MARKER),
        previewStart: preview.start,
        previewEnd: preview.end,
      });
      index += 1;
    });
  }

  return {
    chunks: previews,
    inputChars: input.length,
    paragraphs,
    breaks: breakCount,
  };
}

function escapeMarker(marker: string): string {
  return marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function applyBreakStyle(
  text: string,
  breakStyle: BreakStyle
): string {
  if (breakStyle === "keep") {
    return text;
  }

  const markerPattern = new RegExp(`([.!?])\\s*${escapeMarker(BREAK_MARKER)}`, "g");
  return text.replace(markerPattern, ` ${BREAK_MARKER}`).trim();
}

export function buildChunkSSML(
  chunkText: string,
  options: {
    breakSeconds: number;
    enforceTerminalPunctuation?: boolean;
    breakStyle?: BreakStyle;
  }
): string {
  const breakSeconds = Number.isFinite(options.breakSeconds)
    ? options.breakSeconds
    : DEFAULT_CHUNKING.breakSeconds;

  const breakStyle = options.breakStyle ?? "keep";
  let working = chunkText.trim();

  const hasTrailingBreak = working.trimEnd().endsWith(BREAK_MARKER);
  const markerRegex = new RegExp(`${escapeMarker(BREAK_MARKER)}\\s*$`);
  const textWithoutTrailingBreak = hasTrailingBreak
    ? working.replace(markerRegex, "").trimEnd()
    : working.trimEnd();

  if (options.enforceTerminalPunctuation) {
    const hasTerminal =
      textWithoutTrailingBreak.length === 0 ||
      /[.?!]$/.test(textWithoutTrailingBreak);

    if (!hasTerminal && textWithoutTrailingBreak.length > 0) {
      if (hasTrailingBreak && breakStyle === "keep") {
        working = `${textWithoutTrailingBreak}. ${BREAK_MARKER}`.trim();
      } else if (!hasTrailingBreak) {
        working = `${textWithoutTrailingBreak}.`;
      }
    }
  }

  // Apply break style after punctuation handling to allow stripping
  working = applyBreakStyle(working, breakStyle);

  const breakTag = `<break time="${breakSeconds}s" />`;
  const ssmlBody = working.replaceAll(BREAK_MARKER, breakTag);
  return `<speak>${ssmlBody}</speak>`;
}

export function isAsciiOnly(text: string): boolean {
  return /^[\x00-\x7F]*$/.test(text);
}

