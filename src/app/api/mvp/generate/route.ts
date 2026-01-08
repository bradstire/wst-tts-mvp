import { NextResponse } from "next/server";
import { z } from "zod";
import { DEFAULT_CHUNKING, isAsciiOnly } from "@/lib/mvp/chunker";
import { generateRun } from "@/lib/mvp/pipeline";
import type { MVPSettings } from "@/lib/mvp/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const requestSchema = z.object({
  text: z.string().min(1, "Text is required"),
  model: z.enum(["eleven_multilingual_v2", "eleven_turbo_v2"]).optional(),
  requestStitching: z.boolean().optional(),
  enforceTerminalPunctuation: z.boolean().optional(),
  breakStyle: z.enum(["keep", "strip_terminal_before_break"]).optional(),
  chunkTexts: z.array(z.string()).optional(),
});

export async function POST(req: Request) {
  try {
    const json = await req.json();
    const parsed = requestSchema.parse(json);

    if (!isAsciiOnly(parsed.text)) {
      return NextResponse.json(
        { error: "Input must be ASCII-only text" },
        { status: 400 }
      );
    }

    const settings: Partial<MVPSettings> = {
      model: parsed.model,
      requestStitching: parsed.requestStitching ?? true,
      enforceTerminalPunctuation: parsed.enforceTerminalPunctuation ?? false,
      breakStyle: parsed.breakStyle ?? "keep",
      chunking: {
        ...DEFAULT_CHUNKING,
      },
    };

    const run = await generateRun({
      text: parsed.text,
      settings,
      chunkTexts: parsed.chunkTexts,
    });

    return NextResponse.json({
      runId: run.runId,
      chunkCount: run.chunks.length,
      settings: run.settings,
      link: `/mvp/runs/${run.runId}`,
    });
  } catch (error) {
    console.error("Failed to generate run:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

