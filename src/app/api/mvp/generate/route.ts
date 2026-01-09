import { NextResponse } from "next/server";
import { z } from "zod";
import { DEFAULT_CHUNKING } from "@/lib/mvp/chunker";
import { generateRun } from "@/lib/mvp/pipeline";
import { sanitizeAscii, isAscii } from "@/lib/mvp/sanitizeAscii";
import type { MVPSettings } from "@/lib/mvp/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function findNonAscii(input: string) {
  const results: Array<{ char: string; codepoint: string; index: number }> = [];
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code > 127) {
      results.push({
        char: input[i],
        codepoint: `U+${code.toString(16).toUpperCase().padStart(4, "0")}`,
        index: i,
      });
      if (results.length >= 20) break;
    }
  }
  return results;
}

const requestSchema = z.object({
  text: z.string().min(1, "Text is required"),
  rawText: z.string().optional(),
  model: z.enum(["eleven_multilingual_v2", "eleven_turbo_v2", "eleven_v3"]).optional(),
  enforceTerminalPunctuation: z.boolean().optional(),
  breakStyle: z.enum(["keep", "strip_terminal_before_break"]).optional(),
  chunkTexts: z.array(z.string()).optional(),
  clientSanitizedText: z.string().optional(),
});

export async function POST(req: Request) {
  try {
    const json = await req.json();
    const parsed = requestSchema.parse(json);

    const rawText = parsed.rawText ?? parsed.text;
    const sanitized = sanitizeAscii(rawText);
    const rawParagraphs = rawText.split(/\n\s*\n+/).filter(Boolean).length;
    const sanitizedParagraphs = sanitized.text.split(/\n\s*\n+/).filter(Boolean).length;
    const nonAscii = findNonAscii(sanitized.text);

    console.log(
      `[mvp] sanitize rawChars=${rawText.length} rawParas=${rawParagraphs} sanitizedChars=${sanitized.text.length} sanitizedParas=${sanitizedParagraphs} replacements=${sanitized.report.totalReplacements} nonAsciiCount=${nonAscii.length}`
    );

    if (!isAscii(sanitized.text)) {
      return NextResponse.json(
        {
          error: "Input must be ASCII-only text after sanitization",
          diagnostics: {
            nonAscii,
            rawLength: rawText.length,
            sanitizedLength: sanitized.text.length,
            rawParagraphs,
            sanitizedParagraphs,
          },
        },
        { status: 400 }
      );
    }

    const settings: Partial<MVPSettings> = {
      model: parsed.model,
      enforceTerminalPunctuation: parsed.enforceTerminalPunctuation ?? false,
      breakStyle: parsed.breakStyle ?? "keep",
      chunking: {
        ...DEFAULT_CHUNKING,
      },
    };

    const run = await generateRun({
      text: sanitized.text,
      settings,
      chunkTexts: undefined, // always recompute server-side after sanitation
      sanitizeReport: sanitized.report,
      rawStats: { chars: rawText.length, paragraphs: rawParagraphs },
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

