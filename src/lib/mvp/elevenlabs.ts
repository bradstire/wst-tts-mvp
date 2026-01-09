import crypto from "node:crypto";
import { LOCKED_VOICE_SETTINGS } from "./utils";
const MVP_VOICE_ID = process.env.MVP_VOICE_ID ?? "BZgkqPqms7Kj9ulSkVzn";
const MVP_MODEL_ID = process.env.MVP_ELEVENLABS_MODEL ?? "eleven_v3";
import type { MVPSettings } from "./types";

export function quantizeV3Stability(value?: number): 0 | 0.5 | 1 {
  if (value === undefined || Number.isNaN(value)) return 0.5;
  if (value < 0.25) return 0;
  if (value > 0.75) return 1;
  return 0.5;
}

export interface SynthesisOptions {
  text: string;
  settings: MVPSettings;
  forceNoContext?: boolean;
}

export interface SynthesisResult {
  audio: Buffer;
  requestId?: string;
  elapsedMs: number;
  payloadSnapshot: {
    url: string;
    model_id: string;
    voice_id: string;
    enable_ssml_parsing: boolean;
    voice_settings: typeof LOCKED_VOICE_SETTINGS;
    text_len: number;
    text_sha256: string;
    body_keys: string[];
    context_present: {
      previous_request_ids: boolean;
      previous_text: boolean;
      next_text: boolean;
    };
  };
}

export async function synthesizeChunkSSML({
  text,
  settings,
  forceNoContext: _forceNoContext = false,
}: SynthesisOptions): Promise<SynthesisResult> {
  void _forceNoContext;
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    throw new Error("ELEVENLABS_API_KEY environment variable is required");
  }

  const resolvedVoiceId = MVP_VOICE_ID || settings.voiceId;
  // TODO REMOVE DEBUG
  console.log("MVP_VOICE_ID_IN_USE:", resolvedVoiceId);
  console.log("MVP_MODEL_AND_CONTEXT::", { model: MVP_MODEL_ID, context: false, voice: resolvedVoiceId });
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${resolvedVoiceId}?output_format=mp3_44100_192`;

  const safeText = String(text).replace(/<[^>]*>/g, "");
  const stability =
    MVP_MODEL_ID === "eleven_v3" ? (0.5 as const) : LOCKED_VOICE_SETTINGS.stability;
  const body: Record<string, unknown> = {
    text: safeText,
    model_id: MVP_MODEL_ID,
    voice_settings: {
      ...LOCKED_VOICE_SETTINGS,
      stability,
    },
    enable_ssml_parsing: false,
  };
  if (MVP_MODEL_ID === "eleven_v3") {
    body.ttd_stability = stability;
  }

  const includeContext = false;

  const textHash = crypto.createHash("sha256").update(String(body.text)).digest("hex");
  // TODO REMOVE DEBUG
  console.log("MVP_ELEVENLABS_CALL::includeContext=", includeContext, "model=", MVP_MODEL_ID);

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
    payloadSnapshot: {
      url,
      model_id: body.model_id as string,
      voice_id: resolvedVoiceId,
      enable_ssml_parsing: Boolean(body.enable_ssml_parsing),
      voice_settings: body.voice_settings as typeof LOCKED_VOICE_SETTINGS,
      text_len: String(body.text).length,
      text_sha256: textHash,
      body_keys: Object.keys(body).sort(),
      context_present: {
        previous_request_ids: Object.prototype.hasOwnProperty.call(body, "previous_request_ids"),
        previous_text: Object.prototype.hasOwnProperty.call(body, "previous_text"),
        next_text: Object.prototype.hasOwnProperty.call(body, "next_text"),
      },
    },
  };
}

