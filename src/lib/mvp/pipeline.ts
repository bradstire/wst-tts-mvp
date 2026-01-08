import path from "node:path";
import { BREAK_MARKER } from "./types";
import { buildChunkSSML, buildChunks } from "./chunker";
import { concatMp3Files, renderSilenceMp3 } from "./audio";
import {
  ensureRunFolders,
  formatChunkFilename,
  readRunJson,
  runPath,
  writeChunkAudio,
  writeInput,
  writeRunJson,
} from "./storage";
import type { MVPSettings, RunSnapshot } from "./types";
import { buildDefaultSettings, generateRunId, hashVoiceId } from "./utils";
import { synthesizeChunkSSML } from "./elevenlabs";

interface GenerateParams {
  text: string;
  settings?: Partial<MVPSettings>;
  chunkTexts?: string[];
}

interface RegenParams {
  runId: string;
  chunkIndexes: number[];
}

function snapshotFromChunks(
  runId: string,
  chunkBuild: ReturnType<typeof buildChunks>,
  settings: MVPSettings,
  createdAt: string
): RunSnapshot {
  return {
    runId,
    createdAt,
    input: {
      chars: chunkBuild.inputChars,
      paragraphs: chunkBuild.paragraphs,
      chunkCount: chunkBuild.chunks.length,
      breaks: chunkBuild.breaks,
    },
    settings: {
      model: settings.model,
      voice_id_hash: hashVoiceId(settings.voiceId),
      voice_settings: {
        stability: 0.55,
        similarity_boost: 0.75,
        style: 0,
        use_speaker_boost: false,
      },
      chunking: settings.chunking,
      request_stitching: settings.requestStitching,
      enforce_terminal_punctuation: settings.enforceTerminalPunctuation,
      break_style: settings.breakStyle,
    },
    chunks: chunkBuild.chunks.map((chunk) => ({
      ...chunk,
      ssml: buildChunkSSML(chunk.text, {
        breakSeconds: settings.chunking.breakSeconds,
        enforceTerminalPunctuation: settings.enforceTerminalPunctuation,
        breakStyle: settings.breakStyle,
      }),
      requestId: undefined,
      outputFile: undefined,
      elapsedMs: undefined,
      error: undefined,
      retryCount: 0,
      kind: chunk.text.trim() === BREAK_MARKER ? "silence" : "synthesized",
      synthesized: chunk.text.trim() !== BREAK_MARKER,
    })),
    history: [],
    errors: [],
  };
}

async function synthesizeAndPersistChunk(
  runId: string,
  chunk: RunSnapshot["chunks"][number],
  settings: MVPSettings,
  requestIds: string[],
  prevText?: string,
  nextText?: string
): Promise<RunSnapshot["chunks"][number]> {
  const isBreakOnly = chunk.text.trim() === BREAK_MARKER;

  if (isBreakOnly) {
    const silenceTarget = runPath(runId, "chunks", formatChunkFilename(chunk.index));
    const logPath = runPath(runId, "logs", "break-silence.log");
    await renderSilenceMp3(settings.chunking.breakSeconds, silenceTarget, logPath);

    return {
      ...chunk,
      outputFile: path.relative(runPath(runId), silenceTarget),
      requestId: undefined,
      elapsedMs: 0,
      retryCount: 0,
      error: undefined,
      kind: "silence",
      synthesized: false,
    };
  }

  const maxAttempts = 2;
  let attempt = 0;
  let lastError: Error | undefined;

  while (attempt < maxAttempts) {
    try {
      const result = await synthesizeChunkSSML({
        ssml: chunk.ssml,
        settings,
        previousRequestIds: settings.requestStitching ? requestIds : [],
        previousText: prevText,
        nextText,
        requestStitching: settings.requestStitching,
      });

      const relativePath = await writeChunkAudio(runId, chunk.index, result.audio);
      const updated = {
        ...chunk,
        outputFile: relativePath,
        requestId: result.requestId,
        elapsedMs: result.elapsedMs,
        retryCount: attempt,
        error: undefined,
        kind: "synthesized",
        synthesized: true,
      };

      if (result.requestId) {
        requestIds.push(result.requestId);
      }

      return updated;
    } catch (error) {
      lastError = error as Error;
      attempt += 1;
      if (attempt >= maxAttempts) {
        break;
      }
    }
  }

  const logPath = runPath(runId, "logs", "fallback-silence.log");
  const silenceTarget = runPath(runId, "chunks", formatChunkFilename(chunk.index));
  await renderSilenceMp3(settings.chunking.breakSeconds, silenceTarget, logPath);

  return {
    ...chunk,
    outputFile: path.relative(runPath(runId), silenceTarget),
    error: lastError?.message || "Unknown synthesis error",
    retryCount: maxAttempts,
    kind: "silence",
    synthesized: false,
  };
}

export async function generateRun(params: GenerateParams): Promise<RunSnapshot> {
  const clientChunkTexts = params.chunkTexts; // optional client-provided chunk texts for contract alignment
  const settings = buildDefaultSettings(params.settings);
  const runId = generateRunId();
  const createdAt = new Date().toISOString();

  await ensureRunFolders(runId);
  await writeInput(runId, params.text);

  const chunkResult = buildChunks(params.text, { chunking: settings.chunking });
  const snapshot = snapshotFromChunks(runId, chunkResult, settings, createdAt);

  const requestIds: string[] = [];
  const updatedChunks = [];
  for (const chunk of snapshot.chunks) {
    const prevText = chunk.index > 0 ? snapshot.chunks[chunk.index - 1]?.text : undefined;
    const nextText =
      chunk.index < snapshot.chunks.length - 1 ? snapshot.chunks[chunk.index + 1]?.text : undefined;
    const updated = await synthesizeAndPersistChunk(
      runId,
      chunk,
      settings,
      requestIds,
      prevText,
      nextText
    );
    updatedChunks.push(updated);
  }

  const chunkFiles = updatedChunks.map((chunk) =>
    runPath(runId, chunk.outputFile || path.join("chunks", formatChunkFilename(chunk.index)))
  );
  const fullOutput = runPath(runId, "FULL.mp3");
  const ffmpegLog = runPath(runId, "logs", "concat.log");
  const method = await concatMp3Files(chunkFiles, fullOutput, ffmpegLog);

  const usedBreakSilence = updatedChunks
    .filter((c) => c.kind === "silence" && c.text.trim() === BREAK_MARKER)
    .map((c) => c.index);
  const usedFailureFallback = updatedChunks
    .filter((c) => c.kind === "silence" && c.text.trim() !== BREAK_MARKER)
    .map((c) => c.index);

  const finalSnapshot: RunSnapshot = {
    ...snapshot,
    chunks: updatedChunks,
    concat: {
      method,
      logPath: path.relative(runPath(runId), ffmpegLog),
      outputFile: "FULL.mp3",
    },
    errors: updatedChunks
      .filter((c) => c.error)
      .map((c) => `chunk ${c.index + 1}: ${c.error}`),
    used_break_silence_indexes: usedBreakSilence,
    used_failure_fallback_indexes: usedFailureFallback,
    degraded_run: usedFailureFallback.length > 0,
  };

  await writeRunJson(runId, finalSnapshot);
  return finalSnapshot;
}

export async function regenerateSelectedChunks({
  runId,
  chunkIndexes,
}: RegenParams): Promise<RunSnapshot> {
  const existing = await readRunJson(runId);
  if (!existing) {
    throw new Error(`Run ${runId} not found`);
  }

  const voiceId = process.env.ELEVEN_VOICE_ID;
  if (!voiceId) {
    throw new Error("ELEVEN_VOICE_ID environment variable is required");
  }

  const settings: MVPSettings = {
    model: existing.settings.model,
    voiceId,
    chunking: existing.settings.chunking,
    requestStitching: existing.settings.request_stitching,
    enforceTerminalPunctuation: existing.settings.enforce_terminal_punctuation,
    breakStyle: existing.settings.break_style,
  };

  await ensureRunFolders(runId);

  const requestIds: string[] = [];
  const chunkSet = new Set(chunkIndexes);
  const regeneratedChunks = [];

  for (let i = 0; i < existing.chunks.length; i++) {
    const chunk = existing.chunks[i];
    const prevText = i > 0 ? existing.chunks[i - 1]?.text : undefined;
    const nextText = i < existing.chunks.length - 1 ? existing.chunks[i + 1]?.text : undefined;

    if (!chunkSet.has(chunk.index)) {
      regeneratedChunks.push(chunk);
      if (chunk.requestId) {
        requestIds.push(chunk.requestId);
      }
      continue;
    }

    const updated = await synthesizeAndPersistChunk(
      runId,
      chunk,
      settings,
      requestIds,
      prevText,
      nextText
    );
    regeneratedChunks.push(updated);
    if (updated.requestId) {
      requestIds.push(updated.requestId);
    }
  }

  const chunkFiles = regeneratedChunks.map((chunk) =>
    runPath(runId, chunk.outputFile || path.join("chunks", formatChunkFilename(chunk.index)))
  );
  const fullOutput = runPath(runId, "FULL.mp3");
  const ffmpegLog = runPath(runId, "logs", "concat.log");
  const method = await concatMp3Files(chunkFiles, fullOutput, ffmpegLog);

  const usedBreakSilence = regeneratedChunks
    .filter((c) => c.kind === "silence" && c.text.trim() === BREAK_MARKER)
    .map((c) => c.index);
  const usedFailureFallback = regeneratedChunks
    .filter((c) => c.kind === "silence" && c.text.trim() !== BREAK_MARKER)
    .map((c) => c.index);

  const snapshot: RunSnapshot = {
    ...existing,
    chunks: regeneratedChunks,
    concat: {
      method,
      logPath: path.relative(runPath(runId), ffmpegLog),
      outputFile: "FULL.mp3",
    },
    history: [
      ...(existing.history || []),
      {
        type: "regeneration" as const,
        timestamp: new Date().toISOString(),
        chunks: chunkIndexes,
      },
    ],
    errors: regeneratedChunks
      .filter((c) => c.error)
      .map((c) => `chunk ${c.index + 1}: ${c.error}`),
    used_break_silence_indexes: usedBreakSilence,
    used_failure_fallback_indexes: usedFailureFallback,
    degraded_run: usedFailureFallback.length > 0,
  };

  await writeRunJson(runId, snapshot);
  return snapshot;
}

