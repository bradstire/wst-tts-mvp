/**
 * Batch pipeline for long-form scripts (~9k characters per batch).
 * Splits raw text at paragraph/sentence boundaries, runs the existing
 * Angela V2 styling + TTS pipeline per batch, saves per-batch audio files,
 * and produces a stitched master just like ElevenLabs Studio long-form mode.
 */

import { promises as fs } from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import pLimit from 'p-limit';
import {
  loadConfig,
  applyConversationalRealism,
  applyMacros,
  toSSML,
  chunk,
  type TextChunk,
} from '../styling';
import { synthesizeWithRetry } from '../tts/synthesis';
import { DEFAULT_TUNING_SETTINGS, type TuningSettings } from '../types/tuning';
import { stitchSequential, masterAndEncode } from '../audio/ffmpeg-hybrid';

const DEFAULT_BATCH_CHAR_LIMIT = 9000;
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_OUTPUT_DIR = path.join(process.cwd(), 'batch-output');

export interface BatchPipelineOptions {
  inputText: string;
  jobName?: string;
  batchCharLimit?: number;
  concurrency?: number;
  outputDir?: string;
  audioFormat?: 'mp3' | 'wav' | 'aac';
}

export interface BatchChunkResult {
  index: number;
  inputCharacters: number;
  sentenceCount: number;
  ssmlCharCount: number;
  chunkCount: number;
  ssmlPath: string;
  rawTextPath: string;
  audioPath: string;
}

export interface BatchPipelineResult {
  runId: string;
  outputDir: string;
  chunks: BatchChunkResult[];
  stitchedPath: string;
  manifestPath: string;
  summary: {
    totalCharacters: number;
    batchCount: number;
    perChunkCharLimit: number;
  };
}

interface TextUnit {
  text: string;
  separator: string;
  sentenceCount: number;
}

interface PreparedBatch {
  text: string;
  sentenceCount: number;
}

/**
 * Public entry point to run the batch pipeline programmatically.
 */
export async function runBatchPipeline(options: BatchPipelineOptions): Promise<BatchPipelineResult> {
  if (!options.inputText?.trim()) {
    throw new Error('inputText is required');
  }

  const batchCharLimit = options.batchCharLimit ?? DEFAULT_BATCH_CHAR_LIMIT;
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const format = options.audioFormat ?? DEFAULT_TUNING_SETTINGS.export.format;
  const config = await loadConfig();
  const voiceId = process.env.ELEVEN_VOICE_ID || config.voice.voice_id;
  const modelId = process.env.ELEVEN_MODEL_ID || config.voice.model_id;

  if (!process.env.ELEVENLABS_API_KEY) {
    throw new Error('ELEVENLABS_API_KEY must be set in your environment before running batch synthesis.');
  }

  const voiceSettings: TuningSettings['eleven'] = {
    stability: config.voice.settings.stability,
    similarityBoost: config.voice.settings.similarity_boost,
    style: config.voice.settings.style,
    speakerBoost: config.voice.settings.speaker_boost,
    model: (modelId as TuningSettings['eleven']['model']) || 'eleven_v3',
  };

  const batches = splitTextIntoBatches(options.inputText, batchCharLimit);
  if (batches.length === 0) {
    throw new Error('Unable to create any batches from the provided input.');
  }

  const baseOutputDir = options.outputDir
    ? path.resolve(options.outputDir)
    : DEFAULT_OUTPUT_DIR;

  const runId = options.jobName ?? `batch-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const runDir = path.join(baseOutputDir, runId);
  await fs.mkdir(runDir, { recursive: true });

  const chunkResults: BatchChunkResult[] = [];
  const perBatchAudio: Buffer[] = [];

  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    const chunkLabel = `chunk-${String(i + 1).padStart(3, '0')}`;
    const chunkDir = path.join(runDir, chunkLabel);
    await fs.mkdir(chunkDir, { recursive: true });

    const rawTextPath = path.join(chunkDir, `${chunkLabel}-input.txt`);
    await fs.writeFile(rawTextPath, batch.text, 'utf8');

    const {
      conversational,
      withMacros,
      ssml,
      ssmlChunks,
    } = await processTextToChunks(batch.text, config);

    const intermediatePath = path.join(chunkDir, `${chunkLabel}-ssml.xml`);
    await fs.writeFile(intermediatePath, ssml, 'utf8');

    const chunkBuffers = await synthesizeChunks(ssmlChunks, {
      voiceId,
      modelId,
      voiceSettings,
      concurrency,
    });

    const joined = await stitchSequential(chunkBuffers);

    const mastered = await masterAndEncode(joined, {
      ...DEFAULT_TUNING_SETTINGS.mastering,
      format,
      bitrateKbps: DEFAULT_TUNING_SETTINGS.export.bitrateKbps,
    });

    const audioPath = path.join(chunkDir, `${chunkLabel}.${format}`);
    await fs.writeFile(audioPath, mastered);
    perBatchAudio.push(mastered);

    chunkResults.push({
      index: i,
      inputCharacters: batch.text.length,
      sentenceCount: batch.sentenceCount,
      ssmlCharCount: ssml.length,
      chunkCount: ssmlChunks.length,
      ssmlPath: intermediatePath,
      rawTextPath,
      audioPath,
    });

    // Save conversational + macro stages for debugging
    await Promise.all([
      fs.writeFile(path.join(chunkDir, `${chunkLabel}-conversational.txt`), conversational, 'utf8'),
      fs.writeFile(path.join(chunkDir, `${chunkLabel}-with-macros.txt`), withMacros, 'utf8'),
    ]);
  }

  const stitched = await stitchSequential(perBatchAudio);

  const stitchedMaster = await masterAndEncode(stitched, {
    ...DEFAULT_TUNING_SETTINGS.mastering,
    format,
    bitrateKbps: DEFAULT_TUNING_SETTINGS.export.bitrateKbps,
  });

  const stitchedPath = path.join(runDir, `stitched.${format}`);
  await fs.writeFile(stitchedPath, stitchedMaster);

  const manifest = {
    runId,
    createdAt: new Date().toISOString(),
    perChunkCharLimit: batchCharLimit,
    chunkCount: chunkResults.length,
    format,
    stitchedPath,
    chunks: chunkResults.map((chunk) => ({
      index: chunk.index,
      inputCharacters: chunk.inputCharacters,
      sentenceCount: chunk.sentenceCount,
      ssmlCharCount: chunk.ssmlCharCount,
      chunkCount: chunk.chunkCount,
      audioPath: chunk.audioPath,
    })),
  };

  const manifestPath = path.join(runDir, 'batch-manifest.json');
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  return {
    runId,
    outputDir: runDir,
    chunks: chunkResults,
    stitchedPath,
    manifestPath,
    summary: {
      totalCharacters: chunkResults.reduce((sum, chunk) => sum + chunk.inputCharacters, 0),
      batchCount: chunkResults.length,
      perChunkCharLimit: batchCharLimit,
    },
  };
}

/**
 * Converts raw text into conversational/macro/SSML stages plus final chunks.
 */
async function processTextToChunks(
  text: string,
  config: Awaited<ReturnType<typeof loadConfig>>,
): Promise<{
  conversational: string;
  withMacros: string;
  ssml: string;
  ssmlChunks: TextChunk[];
}> {
  const conversational = applyConversationalRealism(text, config);
  const withMacros = applyMacros(conversational, config);
  const ssml = toSSML(withMacros, config);
  const ssmlChunks = chunk(ssml, config);

  if (ssmlChunks.length === 0) {
    throw new Error('Chunking produced no SSML chunks; please verify the input text.');
  }

  return { conversational, withMacros, ssml, ssmlChunks };
}

async function synthesizeChunks(
  chunks: TextChunk[],
  options: {
    voiceId: string;
    modelId: string;
    voiceSettings: TuningSettings['eleven'];
    concurrency: number;
  },
): Promise<Buffer[]> {
  const limit = pLimit(options.concurrency);
  return Promise.all(
    chunks.map((chunk, index) =>
      limit(async () =>
        synthesizeWithRetry(chunk.body, {
          voiceId: options.voiceId,
          modelId: options.modelId,
          voiceSettings: options.voiceSettings,
          format: 'wav',
          previousText: chunks[index - 1]?.body,
          nextText: chunks[index + 1]?.body,
        }),
      ),
    ),
  );
}

function splitTextIntoBatches(text: string, maxChars: number): PreparedBatch[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return [];
  }

  if (normalized.length <= maxChars) {
    return [{
      text: normalized,
      sentenceCount: countSentences(normalized),
    }];
  }

  const units = buildTextUnits(normalized, maxChars);
  const batches: PreparedBatch[] = [];
  let currentText = '';
  let currentSentenceCount = 0;

  const finalize = () => {
    if (!currentText.trim()) {
      return;
    }
    batches.push({
      text: currentText.trim(),
      sentenceCount: currentSentenceCount || countSentences(currentText),
    });
    currentText = '';
    currentSentenceCount = 0;
  };

  for (const unit of units) {
    const candidate = currentText
      ? `${currentText}${unit.separator}${unit.text}`
      : unit.text;

    if (candidate.length > maxChars) {
      if (!currentText) {
        throw new Error(
          `Unable to split sentence without breaking it (~${unit.text.length} chars). Reduce the batchCharLimit or edit the script.`,
        );
      }
      finalize();
      currentText = unit.text;
      currentSentenceCount = unit.sentenceCount;
      continue;
    }

    currentText = candidate;
    currentSentenceCount += unit.sentenceCount;
  }

  finalize();
  return batches;
}

function buildTextUnits(text: string, maxChars: number): TextUnit[] {
  const rawParagraphs = text.split(/\n\s*\n+/);
  const units: TextUnit[] = [];

  for (let i = 0; i < rawParagraphs.length; i++) {
    const paragraph = rawParagraphs[i].trim();
    if (!paragraph) continue;

    if (paragraph.length <= maxChars) {
      units.push({
        text: paragraph,
        separator: units.length === 0 ? '' : '\n\n',
        sentenceCount: countSentences(paragraph),
      });
      continue;
    }

    const sentences = splitParagraphIntoSentences(paragraph);
    sentences.forEach((sentence, sentenceIndex) => {
      if (sentence.length > maxChars) {
        throw new Error(
          `Single sentence exceeds the batchCharLimit (${sentence.length} chars). Please edit the input to add a natural break.`,
        );
      }
      units.push({
        text: sentence,
        separator: units.length === 0
          ? ''
          : sentenceIndex === 0
            ? '\n\n'
            : ' ',
        sentenceCount: 1,
      });
    });
  }

  return units;
}

function splitParagraphIntoSentences(paragraph: string): string[] {
  const regex = /[^.!?]+[.!?]+(?:["'”’)]*)?/g;
  const sentences: string[] = [];
  let match: RegExpExecArray | null;
  let consumedLength = 0;

  while ((match = regex.exec(paragraph)) !== null) {
    const sentence = match[0].trim();
    if (sentence) {
      sentences.push(sentence);
      consumedLength += match[0].length;
    }
  }

  if (consumedLength < paragraph.length) {
    const remainder = paragraph.slice(consumedLength).trim();
    if (remainder) {
      sentences.push(remainder);
    }
  }

  return sentences;
}

function countSentences(text: string): number {
  const matches = text.match(/[.!?](?:\s|$)/g);
  return matches?.length ?? 1;
}

async function runFromCLI(): Promise<void> {
  const [, , inputPathOrText, ...rest] = process.argv;
  if (!inputPathOrText) {
    console.error('Usage: npx tsx src/lib/batch/batchPipeline.ts <input-file> [--out <dir>] [--limit <chars>]');
    process.exit(1);
  }

  let inputText: string;
  const candidatePath = path.resolve(process.cwd(), inputPathOrText);
  try {
    const stats = await fs.stat(candidatePath);
    if (stats.isFile()) {
      inputText = await fs.readFile(candidatePath, 'utf8');
    } else {
      inputText = inputPathOrText;
    }
  } catch {
    inputText = inputPathOrText;
  }

  let outputDir: string | undefined;
  let limit = DEFAULT_BATCH_CHAR_LIMIT;

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token === '--out' && rest[i + 1]) {
      outputDir = rest[i + 1];
      i++;
    } else if (token === '--limit' && rest[i + 1]) {
      limit = Number(rest[i + 1]) || DEFAULT_BATCH_CHAR_LIMIT;
      i++;
    }
  }

  const result = await runBatchPipeline({
    inputText,
    jobName: path.basename(candidatePath, path.extname(candidatePath)) || undefined,
    batchCharLimit: limit,
    outputDir,
  });

  console.log('✅ Batch synthesis complete:', JSON.stringify(result.summary, null, 2));
  console.log(`📁 Output directory: ${result.outputDir}`);
  console.log(`🎧 Stitched audio: ${result.stitchedPath}`);
  console.log(`🗒️ Manifest: ${result.manifestPath}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  runFromCLI().catch((error) => {
    console.error('❌ Batch pipeline failed:', error);
    process.exit(1);
  });
}

