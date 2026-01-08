import fs from "node:fs";
import ffmpeg from "fluent-ffmpeg";
import ffmpegStatic from "ffmpeg-static";

type Source = "env" | "static" | "path";

let cachedPath: string | null = null;
let cachedSource: Source | null = null;
let logged = false;

export function resolveFfmpegPath(): string {
  if (cachedPath) {
    return cachedPath;
  }

  // a) Explicit env
  const envPath = process.env.FFMPEG_PATH;
  if (envPath) {
    console.log(`[mvp] env FFMPEG_PATH = ${envPath}`);
    if (!fs.existsSync(envPath)) {
      throw new Error(
        `FFMPEG_PATH is set but not found at ${envPath}. Install ffmpeg or update FFMPEG_PATH.`
      );
    }
    cachedPath = envPath;
    cachedSource = "env";
  } else {
    // b) ffmpeg-static if present and exists
    const staticPath =
      typeof ffmpegStatic === "string" && fs.existsSync(ffmpegStatic) ? ffmpegStatic : null;
    if (staticPath) {
      cachedPath = staticPath;
      cachedSource = "static";
    } else {
      // c) PATH fallback
      cachedPath = "ffmpeg";
      cachedSource = "path";
    }
  }

  if (!logged && cachedPath) {
    console.log(`[mvp] ffmpeg_path=${cachedPath} (source=${cachedSource})`);
    logged = true;
  }

  if (cachedPath) {
    ffmpeg.setFfmpegPath(cachedPath);
  }

  return cachedPath;
}

export function wrapFfmpegError(error: unknown): Error {
  if (error instanceof Error && /ENOENT/.test(error.message)) {
    return new Error("ffmpeg not found. Install ffmpeg or set FFMPEG_PATH.");
  }
  return error instanceof Error ? error : new Error(String(error));
}

