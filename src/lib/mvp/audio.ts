import ffmpeg from "fluent-ffmpeg";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveFfmpegPath, wrapFfmpegError } from "./ffmpeg";

resolveFfmpegPath();

async function runFfmpeg(command: ffmpeg.FfmpegCommand, logPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const logStream = createWriteStream(logPath, { flags: "a" });
    command
      .on("start", (cmd) => {
        logStream.write(`START: ${cmd}\n`);
      })
      .on("stderr", (line) => {
        logStream.write(`${line}\n`);
      })
      .on("error", (error) => {
        logStream.end();
        reject(wrapFfmpegError(error));
      })
      .on("end", () => {
        logStream.end();
        resolve();
      })
      .run();
  });
}

function formatListFileContent(files: string[]): string {
  return files
    .map((file) => `file '${file.replace(/'/g, "'\\''")}'`)
    .join("\n");
}

export async function concatMp3Files(
  chunkFiles: string[],
  outputPath: string,
  logPath: string
): Promise<"reencode"> {
  const listPath = path.join(path.dirname(outputPath), "concat-list.txt");
  await writeFile(listPath, formatListFileContent(chunkFiles), "utf8");

  const reencode = ffmpeg()
    .input(listPath)
    .inputOptions(["-f", "concat", "-safe", "0"])
    .outputOptions(["-ar", "44100", "-ac", "2", "-c:a", "libmp3lame", "-b:a", "192k"])
    .save(outputPath);

  await runFfmpeg(reencode, logPath);
  return "reencode";
}

export async function renderSilenceMp3(
  durationSeconds: number,
  outputPath: string,
  logPath: string
): Promise<void> {
  const ffmpegPath = resolveFfmpegPath();
  const args = [
    "-hide_banner",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=44100:cl=stereo",
    "-t",
    durationSeconds.toString(),
    "-c:a",
    "libmp3lame",
    "-q:a",
    "3",
    outputPath,
  ];

  await new Promise<void>((resolve, reject) => {
    const logStream = createWriteStream(logPath, { flags: "a" });
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "pipe", "pipe"] });

    child.stdout.on("data", (d) => logStream.write(d));
    child.stderr.on("data", (d) => logStream.write(d));

    child.on("error", (err) => {
      logStream.end();
      reject(wrapFfmpegError(err));
    });

    child.on("close", (code) => {
      logStream.end();
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `ffmpeg exited with code ${code}. path=${ffmpegPath} args=${JSON.stringify(
              args
            )} log=${logPath}`
          )
        );
      }
    });
  });
}

