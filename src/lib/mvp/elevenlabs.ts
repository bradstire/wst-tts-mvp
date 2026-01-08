import { LOCKED_VOICE_SETTINGS } from "./utils";
import type { MVPSettings } from "./types";

export interface SynthesisOptions {
  ssml: string;
  settings: MVPSettings;
  previousRequestIds?: string[];
  previousText?: string;
  nextText?: string;
  requestStitching?: boolean;
}

export interface SynthesisResult {
  audio: Buffer;
  requestId?: string;
  elapsedMs: number;
}

export async function synthesizeChunkSSML({
  ssml,
  settings,
  previousRequestIds = [],
  previousText,
  nextText,
  requestStitching = true,
}: SynthesisOptions): Promise<SynthesisResult> {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    throw new Error("ELEVENLABS_API_KEY environment variable is required");
  }

  const url = `https://api.elevenlabs.io/v1/text-to-speech/${settings.voiceId}?output_format=mp3_44100_192`;

  const body: Record<string, unknown> = {
    text: ssml,
    model_id: settings.model,
    voice_settings: LOCKED_VOICE_SETTINGS,
    enable_ssml_parsing: true,
  };

  if (requestStitching && previousRequestIds.length > 0) {
    body.previous_request_ids = previousRequestIds.slice(-3);
  }

  if (previousText) {
    body.previous_text = previousText.slice(-300);
  }

  if (nextText) {
    body.next_text = nextText.slice(0, 300);
  }

  const started = Date.now();
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "audio/mpeg",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`ElevenLabs API error (${response.status}): ${errorText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const audio = Buffer.from(arrayBuffer);
  const requestId = response.headers.get("request-id") || undefined;

  return {
    audio,
    requestId,
    elapsedMs: Date.now() - started,
  };
}

