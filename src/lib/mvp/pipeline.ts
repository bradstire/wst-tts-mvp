import path from "node:path";
import fs from "node:fs";
import { BREAK_MARKER } from "./types";
import { buildChunks } from "./chunker";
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
import type { AsciiSanitizeReport } from "./sanitizeAscii";
import { buildDefaultSettings, generateRunId, hashVoiceId } from "./utils";
import { synthesizeChunkSSML } from "./elevenlabs";
import { setTimeout as delay } from "node:timers/promises";
import { buildBreakPlan, ensureBreakSlices, summarizeBreakPlan } from "./breakPlan";
import { ensureSilenceMaster } from "./silenceMaster";

const ttsDelayMs = Number(process.env.MVP_TTS_DELAY_MS ?? "0") || 0;
const ENV_FORCE_NO_CONTEXT = process.env.MVP_FORCE_NO_CONTEXT === "1";
const FORCE_NO_CONTEXT = ENV_FORCE_NO_CONTEXT;

function boundaryDiagnostics(text: string) {
  const trimmedStart = text.trimStart();
  const trimmedEnd = text.trimEnd();
  const first20 = text.slice(0, 20);
  const last20 = text.slice(-20);
  const startsWithPunct = /^[\.\?!,;:]/.test(trimmedStart);
  const endsWithTerminalPunct = /[\.!\?]["']?$/.test(trimmedEnd);
  const firstWordMatch = trimmedStart.match(/^([A-Za-z']+)/);
  const firstWord = firstWordMatch ? firstWordMatch[1].toLowerCase() : "";
  const connectorWords = new Set(["and", "but", "so", "okay", "ok", "however", "then", "also", "or", "yet"]);
  const startsWithConnectorWord = connectorWords.has(firstWord);

  return {
    first20,
    last20,
    startsWithPunct,
    endsWithTerminalPunct,
    startsWithConnectorWord,
  };
}

function sanitizeForWireText(text: string): string {
  return text.replace(/\[\[WST_BREAK_[^\]]+\]\]/g, " ").replace(/<[^>]*>/g, "");
}

function parseBreakToken(text: string): { ms: number } | null {
  const norm = String(text).trim();
  const match = norm.match(/^\[\[WST_BREAK_([0-9]+)(MS|S)\]\]$/);
  if (!match) return null;
  const value = Number(match[1]);
  if (Number.isNaN(value) || value <= 0) return null;
  const unit = match[2];
  const ms = unit === "S" ? value * 1000 : value;
  return { ms };
}

interface GenerateParams {
  text: string;
  settings?: Partial<MVPSettings>;
  chunkTexts?: string[];
  sanitizeReport?: AsciiSanitizeReport;
}

interface RegenParams {
  runId: string;
  chunkIndexes: number[];
}

function snapshotFromChunks(
  runId: string,
  chunkBuild: ReturnType<typeof buildChunks>,
  settings: MVPSettings,
  createdAt: string,
  sanitizeReport?: AsciiSanitizeReport,
  rawStats?: { chars: number; paragraphs: number }
): RunSnapshot {
  return {
    runId,
    createdAt,
    sanitize: sanitizeReport,
    rawInput: rawStats,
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
      enforce_terminal_punctuation: settings.enforceTerminalPunctuation,
      break_style: settings.breakStyle,
    },
    chunks: chunkBuild.chunks.map((chunk) => ({
      ...chunk,
      payloadText: sanitizeForWireText(chunk.text),
      requestId: undefined,
      outputFile: undefined,
      elapsedMs: undefined,
      error: undefined,
      retryCount: 0,
      kind: chunk.text.trim().startsWith("[[WST_BREAK_") ? "silence" : "synthesized",
      synthesized: !chunk.text.trim().startsWith("[[WST_BREAK_"),
      boundary: boundaryDiagnostics(chunk.text),
    })),
    history: [],
    errors: [],
  };
}

async function synthesizeAndPersistChunk(
  runId: string,
  chunk: RunSnapshot["chunks"][number],
  settings: MVPSettings,
  opts?: { forceNoContext?: boolean }
): Promise<RunSnapshot["chunks"][number]> {
  const forceNoContext = opts?.forceNoContext ?? false;
  const breakInfo = parseBreakToken(chunk.text.trim().replace(/\s+/g, " "));
  const isBreakOnly = Boolean(breakInfo);

  if (isBreakOnly) {
    const silenceTarget = runPath(runId, "chunks", formatChunkFilename(chunk.index));
    const logPath = runPath(runId, "logs", "break-silence.log");
    const durationSeconds =
      breakInfo?.ms != null ? breakInfo.ms / 1000 : settings.chunking.breakSeconds;
    // TODO REMOVE DEBUG
    console.log("MVP_SILENCE_ONLY::", { pipelineIndex: chunk.index, previewIndex: chunk.index + 1, token: chunk.text });
    await renderSilenceMp3(durationSeconds, silenceTarget, logPath);

    return {
      ...chunk,
      outputFile: path.relative(runPath(runId), silenceTarget),
      requestId: undefined,
      elapsedMs: 0,
      retryCount: 0,
      error: undefined,
      kind: "silence",
      synthesized: false,
      boundary: chunk.boundary ?? boundaryDiagnostics(chunk.text),
    };
  }

  const maxAttempts = 2;
  let attempt = 0;
  let lastError: Error | undefined;

  while (attempt < maxAttempts) {
    try {
      // TODO REMOVE DEBUG
      console.log("MVP_PATCH_ACTIVE::forceNoContext=", forceNoContext, "runId=", runId, "chunkIndex=", chunk.index);
      const result = await synthesizeChunkSSML({
        text: sanitizeForWireText(chunk.payloadText || chunk.text),
        settings,
        forceNoContext,
      });
      // TODO REMOVE DEBUG
      console.log("MVP_TTS_CALLING::", { pipelineIndex: chunk.index, previewIndex: chunk.index + 1 });

      const relativePath = await writeChunkAudio(runId, chunk.index, result.audio);
      const baseDir = process.env.MVP_RUNS_DIR ?? (process.env.VERCEL ? "/tmp/runs" : path.join(process.cwd(), "runs"));
      const runDir = path.join(baseDir, runId);
      const logsDir = path.join(runDir, "logs");
      fs.mkdirSync(logsDir, { recursive: true });
      const filePath = path.join(logsDir, `chunk-${chunk.index}-request.json`);
      // TODO REMOVE DEBUG
      console.log("WRITING_CHUNK_REQUEST_LOG::", filePath);
      const ttdStabilityValue = result.payloadSnapshot.body_keys.includes("ttd_stability")
        ? result.payloadSnapshot.voice_settings.stability ?? null
        : null;
      const requestPayloadSnapshot = {
        request: result.payloadSnapshot,
        ttd_stability_value: ttdStabilityValue,
        requestId: result.requestId,
        elapsedMs: result.elapsedMs,
      };
      fs.writeFileSync(filePath, JSON.stringify(requestPayloadSnapshot, null, 2), "utf8");

      const updated = {
        ...chunk,
        outputFile: relativePath,
        requestId: result.requestId,
        elapsedMs: result.elapsedMs,
        retryCount: attempt,
        error: undefined,
        kind: "synthesized" as const,
        synthesized: true,
        requestPayload: result.payloadSnapshot,
        boundary: chunk.boundary ?? boundaryDiagnostics(chunk.text),
      };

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
    boundary: chunk.boundary ?? boundaryDiagnostics(chunk.text),
  };
}

export async function generateRun(params: GenerateParams & { rawStats?: { chars: number; paragraphs: number } }): Promise<RunSnapshot> {
  const settings = buildDefaultSettings(params.settings);
  const runId = generateRunId();
  const createdAt = new Date().toISOString();

  await ensureRunFolders(runId);
  await writeInput(runId, params.text);
  // TODO REMOVE DEBUG
  console.log("MVP_CWD::", process.cwd());
  // TODO REMOVE DEBUG
  console.log("MVP_CONTEXT_CHAINING::REMOVED");

  const chunkResult = buildChunks(params.text, { chunking: settings.chunking });
  const snapshot = snapshotFromChunks(
    runId,
    chunkResult,
    settings,
    createdAt,
    params.sanitizeReport,
    params.rawStats
  );

  const updatedChunks = [];
  for (let i = 0; i < snapshot.chunks.length; i++) {
    const chunk = snapshot.chunks[i];
    const pipelineIndex = i;
    const previewIndex = pipelineIndex + 1;
    const rawForLog = chunk.text ?? chunk.payloadText ?? "";
    const norm = String(rawForLog).trim().replace(/\s+/g, " ");
    const head = norm.slice(0, 40);
    const tail = norm.slice(-40);
    const isBreakToken = /^\[\[WST_BREAK_[A-Z0-9_]+\]\]$/.test(norm);
    // TODO REMOVE DEBUG
    console.log("MVP_CHUNK_CLASSIFY::", {
      pipelineIndex,
      previewIndex,
      reason: chunk.splitReason,
      isBreakToken,
      head,
      tail,
      len: norm.length,
    });
    const updated = await synthesizeAndPersistChunk(
      runId,
      chunk,
      settings,
      { forceNoContext: FORCE_NO_CONTEXT }
    );
    updatedChunks.push(updated);
    if (ttsDelayMs > 0 && i < snapshot.chunks.length - 1) {
      await delay(ttsDelayMs);
    }
  }

  let chunkFiles = updatedChunks.map((chunk) =>
    runPath(runId, chunk.outputFile || path.join("chunks", formatChunkFilename(chunk.index)))
  );

  // Post-TTS break injection (durations only; no other behavior changes)
  const dryBreakReport = process.env.MVP_BREAK_PLAN_DRY_RUN === "1";
  const masterPath = ensureSilenceMaster();
  console.log(`MVP_SILENCE_MASTER:: path=${masterPath} exists=true`);
  const breakPlan = await buildBreakPlan(
    runId,
    { ...snapshot, chunks: updatedChunks },
    dryBreakReport,
    masterPath
  );
  console.log("MVP_BREAK_INJECTION::POST_TTS_ONLY enabled=true");

  if (breakPlan.breaks.length > 0 && !dryBreakReport) {
    const silenceMap = await ensureBreakSlices(runId, breakPlan, masterPath);
    chunkFiles = updatedChunks.map((chunk, idx) => {
      if (chunk.kind === "silence" && silenceMap[idx]) {
        return silenceMap[idx];
      }
      return runPath(runId, chunk.outputFile || path.join("chunks", formatChunkFilename(chunk.index)));
    });
  }

  // Log summary
  console.log(summarizeBreakPlan(breakPlan));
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
  // TODO REMOVE DEBUG
  console.log("WRITING_RUN_JSON::", path.join(runPath(runId, "run.json")));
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
    enforceTerminalPunctuation: existing.settings.enforce_terminal_punctuation,
    breakStyle: existing.settings.break_style,
  };

  await ensureRunFolders(runId);

  const chunkSet = new Set(chunkIndexes);
  const regeneratedChunks = [];

  for (let i = 0; i < existing.chunks.length; i++) {
    const chunk = existing.chunks[i];

    if (!chunkSet.has(chunk.index)) {
      regeneratedChunks.push(chunk);
      continue;
    }

    const updated = await synthesizeAndPersistChunk(
      runId,
      chunk,
      settings,
      { forceNoContext: FORCE_NO_CONTEXT }
    );
    regeneratedChunks.push(updated);
    if (ttsDelayMs > 0 && i < existing.chunks.length - 1) {
      await delay(ttsDelayMs);
    }
  }

  const chunkFiles = regeneratedChunks.map((chunk) =>
    runPath(runId, chunk.outputFile || path.join("chunks", formatChunkFilename(chunk.index)))
  );
  const dryBreakReport = process.env.MVP_BREAK_PLAN_DRY_RUN === "1";
  const masterPath = ensureSilenceMaster();
  console.log(`MVP_SILENCE_MASTER:: path=${masterPath} exists=true`);
  const breakPlan = await buildBreakPlan(
    runId,
    { ...existing, chunks: regeneratedChunks },
    dryBreakReport,
    masterPath
  );
  console.log("MVP_BREAK_INJECTION::POST_TTS_ONLY enabled=true");

  let finalChunkFiles = chunkFiles;
  if (breakPlan.breaks.length > 0 && !dryBreakReport) {
    const masterPath = await ensureSilenceMaster();
    const silenceMap = await ensureBreakSlices(runId, breakPlan, masterPath);
    finalChunkFiles = regeneratedChunks.map((chunk, idx) => {
      if (chunk.kind === "silence" && silenceMap[idx]) {
        return silenceMap[idx];
      }
      return runPath(runId, chunk.outputFile || path.join("chunks", formatChunkFilename(chunk.index)));
    });
  }
  console.log(summarizeBreakPlan(breakPlan));
  const fullOutput = runPath(runId, "FULL.mp3");
  const ffmpegLog = runPath(runId, "logs", "concat.log");
  const method = await concatMp3Files(finalChunkFiles, fullOutput, ffmpegLog);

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

