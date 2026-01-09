import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RunSnapshot } from "./types";

export const RUNS_ROOT =
  process.env.MVP_RUNS_DIR ?? (process.env.VERCEL ? "/tmp/runs" : path.join(process.cwd(), "runs"));

export function runPath(runId: string, ...parts: string[]): string {
  return path.join(RUNS_ROOT, runId, ...parts);
}

export async function ensureRunFolders(runId: string): Promise<void> {
  await mkdir(runPath(runId), { recursive: true });
  await mkdir(runPath(runId, "chunks"), { recursive: true });
  await mkdir(runPath(runId, "logs"), { recursive: true });
}

export async function writeInput(runId: string, content: string): Promise<string> {
  const target = runPath(runId, "input.txt");
  await writeFile(target, content, "utf8");
  return target;
}

export function formatChunkFilename(index: number): string {
  return `${String(index + 1).padStart(4, "0")}.mp3`;
}

export async function writeChunkAudio(
  runId: string,
  index: number,
  buffer: Buffer
): Promise<string> {
  const filename = formatChunkFilename(index);
  const target = runPath(runId, "chunks", filename);
  await writeFile(target, buffer);
  return path.relative(runPath(runId), target);
}

export async function writeRunJson(runId: string, snapshot: RunSnapshot): Promise<void> {
  await writeFile(runPath(runId, "run.json"), JSON.stringify(snapshot, null, 2), "utf8");
}

export async function readRunJson(runId: string): Promise<RunSnapshot | null> {
  try {
    const data = await readFile(runPath(runId, "run.json"), "utf8");
    return JSON.parse(data) as RunSnapshot;
  } catch (error) {
    console.error(`Failed to read run.json for ${runId}:`, error);
    return null;
  }
}

export async function resolveArtifactPath(runId: string, relativePath: string): Promise<string> {
  const normalized = path.normalize(relativePath);
  const base = runPath(runId);
  const target = path.resolve(base, normalized);
  if (!target.startsWith(base)) {
    throw new Error("Invalid artifact path");
  }
  await stat(target); // throws if missing
  return target;
}

export function artifactUrl(runId: string, relativePath: string): string {
  return `/api/mvp/runs/${runId}/artifact/${relativePath}`;
}

