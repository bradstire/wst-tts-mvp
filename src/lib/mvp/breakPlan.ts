import crypto from "node:crypto";
import path from "node:path";
import { createWriteStream } from "node:fs";
import { writeFile, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { runPath } from "./storage";
import type { RunSnapshot } from "./types";
import { resolveFfmpegPath, wrapFfmpegError } from "./ffmpeg";

type BreakBucket = "A" | "B" | "C" | "D";

interface BreakPlanEntry {
  breakChunkPipelineIndex: number;
  precedingSpeechIndex: number | null;
  followingSpeechIndex: number | null;
  progress: number;
  bucket: BreakBucket;
  baseSeconds: number;
  jitterSeconds: number;
  finalSeconds: number;
  silenceFilePath: string;
  method: "silence_master_trim";
  source: "master";
  durationSec: number;
  outputPath: string;
}

interface BreakPlanReport {
  totalChunks: number;
  totalSpeechChunks: number;
  totalBreakChunks: number;
  breaks: BreakPlanEntry[];
  totalSeconds: number;
  avgSeconds: number;
  minSeconds: number;
  maxSeconds: number;
  masterSilencePath?: string;
}

function seededJitter(runId: string, breakIndex: number): number {
  const hash = crypto.createHash("sha256").update(`${runId}-${breakIndex}`).digest("hex");
  const intVal = parseInt(hash.slice(0, 8), 16);
  const normalized = intVal / 0xffffffff; // 0..1
  const jitter = (normalized * 0.5 - 0.25).toFixed(3); // -0.25..+0.25
  return Number(jitter);
}

function bucketForProgress(progress: number): { bucket: BreakBucket; base: number } {
  if (progress < 0.33) return { bucket: "A", base: 2.4 };
  if (progress < 0.66) return { bucket: "B", base: 2.0 };
  if (progress < 0.85) return { bucket: "C", base: 1.6 };
  return { bucket: "D", base: 2.2 };
}

function clampBreak(seconds: number): number {
  if (seconds < 1.2) return 1.2;
  if (seconds > 3.2) return 3.2;
  return Number(seconds.toFixed(2));
}

export async function buildBreakPlan(
  runId: string,
  snapshot: RunSnapshot,
  dryRun = false,
  masterSilencePath?: string
): Promise<BreakPlanReport> {
  const speechChunks = snapshot.chunks.filter((c) => c.kind !== "silence");
  const breakChunks = snapshot.chunks.filter((c) => c.kind === "silence");
  const totalSpeechChunks = speechChunks.length;
  const totalBreakChunks = breakChunks.length;

  const breaks: BreakPlanEntry[] = [];
  if (totalBreakChunks === 0 || totalSpeechChunks === 0) {
    return {
      totalChunks: snapshot.chunks.length,
      totalSpeechChunks,
      totalBreakChunks,
      breaks,
      totalSeconds: 0,
      avgSeconds: 0,
      minSeconds: 0,
      maxSeconds: 0,
      masterSilencePath,
    };
  }

  let speechIndex = 0;
  for (let i = 0; i < snapshot.chunks.length; i++) {
    const chunk = snapshot.chunks[i];
    if (chunk.kind !== "silence") {
      speechIndex += 1;
      continue;
    }

    const precedingSpeechIndex = speechIndex > 0 ? speechIndex - 1 : null;
    let followingSpeechIndex: number | null = null;
    for (let j = i + 1; j < snapshot.chunks.length; j++) {
      if (snapshot.chunks[j].kind !== "silence") {
        followingSpeechIndex = speechIndex; // current speechIndex points to next speech (0-based)
        break;
      }
    }
    const denominator = Math.max(1, totalSpeechChunks - 1);
    const progress = precedingSpeechIndex === null ? 0 : precedingSpeechIndex / denominator;
    const { bucket, base } = bucketForProgress(progress);
    const jitter = seededJitter(runId, breaks.length);
    const finalSeconds = clampBreak(base + jitter);

    const silentFileName = `break-${i}-${finalSeconds.toFixed(2)}.mp3`;
    const silenceFilePath = runPath(runId, "logs", silentFileName);

    breaks.push({
      breakChunkPipelineIndex: i,
      precedingSpeechIndex,
      followingSpeechIndex,
      progress,
      bucket,
      baseSeconds: base,
      jitterSeconds: Number(jitter.toFixed(3)),
      finalSeconds,
      silenceFilePath,
      method: "silence_master_trim",
      source: "master",
      durationSec: finalSeconds,
      outputPath: silenceFilePath,
    });
  }

  const totalSeconds = Number(breaks.reduce((sum, b) => sum + b.finalSeconds, 0).toFixed(2));
  const minSeconds = breaks.length ? Math.min(...breaks.map((b) => b.finalSeconds)) : 0;
  const maxSeconds = breaks.length ? Math.max(...breaks.map((b) => b.finalSeconds)) : 0;
  const avgSeconds = breaks.length ? Number((totalSeconds / breaks.length).toFixed(2)) : 0;

  const report: BreakPlanReport = {
    totalChunks: snapshot.chunks.length,
    totalSpeechChunks,
    totalBreakChunks,
    breaks,
    totalSeconds,
    avgSeconds,
    minSeconds,
    maxSeconds,
    masterSilencePath,
  };

  if (!dryRun && breaks.length > 0) {
    await writeFile(runPath(runId, "logs", "break-plan.json"), JSON.stringify(report, null, 2), "utf8");
  }

  return report;
}

async function trimFromMaster(masterPath: string, durationSeconds: number, target: string, logPath: string) {
  const ffmpegPath = resolveFfmpegPath();
  await mkdir(path.dirname(target), { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const logStream = createWriteStream(logPath, { flags: "a" });
    const args = [
      "-hide_banner",
      "-y",
      "-ss",
      "0",
      "-t",
      durationSeconds.toString(),
      "-i",
      masterPath,
      "-ar",
      "44100",
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      target,
    ];
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => logStream.write(d));
    child.stderr.on("data", (d) => logStream.write(d));
    child.on("error", (err) => {
      logStream.end();
      reject(wrapFfmpegError(err));
    });
    child.on("close", (code) => {
      logStream.end();
      if (code === 0) return resolve();
      reject(
        new Error(
          `ffmpeg exited with code ${code}. path=${ffmpegPath} args=${JSON.stringify(args)} log=${logPath}`
        )
      );
    });
  });
}

export async function ensureBreakSlices(
  runId: string,
  plan: BreakPlanReport,
  masterPath: string
): Promise<Record<number, string>> {
  const generated: Record<number, string> = {};
  const cache = new Map<number, string>();

  for (const entry of plan.breaks) {
    if (cache.has(entry.finalSeconds)) {
      generated[entry.breakChunkPipelineIndex] = cache.get(entry.finalSeconds)!;
      continue;
    }
    const target = entry.silenceFilePath;
    const logPath = path.join(path.dirname(target), `ffmpeg-break-${entry.breakChunkPipelineIndex}.log`);
    await trimFromMaster(masterPath, entry.finalSeconds, target, logPath);
    cache.set(entry.finalSeconds, target);
    generated[entry.breakChunkPipelineIndex] = target;
  }

  return generated;
}

export function summarizeBreakPlan(plan: BreakPlanReport): string {
  return `MVP_BREAKS_APPLIED:: breaks=${plan.breaks.length} totalSeconds=${plan.totalSeconds} avg=${plan.avgSeconds} min=${plan.minSeconds} max=${plan.maxSeconds}`;
}

