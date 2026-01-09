"use client";

import { useMemo, useState } from "react";
import { DEFAULT_CHUNKING, buildChunks, isAsciiOnly } from "@/lib/mvp/chunker";
import type { ChunkPreview } from "@/lib/mvp/types";
import { sanitizeAscii, type AsciiSanitizeReport } from "@/lib/mvp/sanitizeAscii";

const LOCKED_VOICE = {
  stability: 0.55,
  similarity_boost: 0.75,
  style: 0,
  use_speaker_boost: false,
};

type ModelOption = "eleven_multilingual_v2" | "eleven_turbo_v2" | "eleven_v3";

export default function MVPPage() {
  const [text, setText] = useState("");
  const [chunks, setChunks] = useState<ChunkPreview[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [runLink, setRunLink] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [model, setModel] = useState<ModelOption>("eleven_v3");
  const [enforcePunctuation, setEnforcePunctuation] = useState(false);
  const [stripBreakPeriod, setStripBreakPeriod] = useState(false);
  const [previewMeta, setPreviewMeta] = useState({ paragraphs: 0, breaks: 0 });
  const [rawParagraphs, setRawParagraphs] = useState(0);
  const [sanitizedParagraphs, setSanitizedParagraphs] = useState(0);
  const [sanitizedText, setSanitizedText] = useState("");
  const [sanitizeReport, setSanitizeReport] = useState<AsciiSanitizeReport>({
    changed: false,
    totalReplacements: 0,
    perChar: [],
    removedUnknown: [],
  });

  const stats = useMemo(() => {
    return {
      chars: sanitizedText.length,
      chunks: chunks.length,
      paragraphs: previewMeta.paragraphs,
    };
  }, [sanitizedText.length, chunks, previewMeta]);

  const applySanitizeAndPreview = (raw: string) => {
    const sanitized = sanitizeAscii(raw);
    setText(raw);
    setSanitizedText(sanitized.text);
    setSanitizeReport(sanitized.report);
    const rawParas = raw.split(/\n\s*\n+/).filter(Boolean).length;
    setRawParagraphs(rawParas);
    setRunLink(null);

    if (!isAsciiOnly(sanitized.text)) {
      setError("ASCII-only input required");
      setChunks([]);
      setPreviewMeta({ paragraphs: 0, breaks: 0 });
      setSanitizedParagraphs(0);
      return;
    }

    const result = buildChunks(sanitized.text, { chunking: DEFAULT_CHUNKING });
    setChunks(result.chunks);
    setPreviewMeta({ paragraphs: result.paragraphs, breaks: result.breaks });
    setSanitizedParagraphs(result.paragraphs);
    setError(null);
  };

  const handleFile = async (file: File) => {
    const content = await file.text();
    applySanitizeAndPreview(content);
  };

  const handleGenerate = async () => {
    if (!text.trim()) {
      setError("Please upload a .txt script first");
      return;
    }
    if (!isAsciiOnly(sanitizedText)) {
      setError("ASCII-only input required (after sanitization)");
      return;
    }

    setIsGenerating(true);
    setError(null);
    setRunLink(null);

    try {
      console.log("[mvp] generate payload", {
        rawLength: text.length,
        sanitizedLength: sanitizedText.length,
        rawParagraphs,
        sanitizedParagraphs,
      });
      const response = await fetch("/api/mvp/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rawText: text,
          clientSanitizedText: sanitizedText,
          text: sanitizedText,
          model,
          enforceTerminalPunctuation: enforcePunctuation,
          breakStyle: stripBreakPeriod ? "strip_terminal_before_break" : "keep",
          chunkTexts: chunks.map((c) => c.text),
        }),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Generation failed");
      }

      const data = await response.json();
      setRunLink(data.link);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Generation failed");
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-indigo-50 text-slate-900">
      <div className="max-w-6xl mx-auto px-6 py-10 space-y-8">
        <header className="space-y-2">
          <p className="text-sm font-semibold text-indigo-600 uppercase tracking-wide">MVP Lab</p>
          <h1 className="text-4xl font-bold">wst-tts-mvp</h1>
          <p className="text-slate-700">
            Upload long-form ASCII text, preview character-based chunks, then synthesize with ElevenLabs v2.
            Output is stored locally in <code>runs/&lt;run_id&gt;</code>.
          </p>
        </header>

        <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-white shadow-sm border border-slate-200 rounded-xl p-4 space-y-4">
            <div>
              <h2 className="text-xl font-semibold">A) Upload .txt</h2>
              <p className="text-sm text-slate-600">ASCII only · 10k+ chars supported</p>
            </div>
            <label className="flex flex-col items-center justify-center w-full h-32 border-2 border-dashed border-slate-300 rounded-lg cursor-pointer hover:border-indigo-400 transition">
              <span className="text-slate-700 font-medium">Choose .txt file</span>
              <input
                type="file"
                accept=".txt"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleFile(file);
                }}
              />
            </label>
            <textarea
              value={text}
              onChange={(e) => {
                const val = e.target.value;
                if (val) {
                  applySanitizeAndPreview(val);
                } else {
                  setText("");
                  setSanitizedText("");
                  setSanitizeReport({
                    changed: false,
                    totalReplacements: 0,
                    perChar: [],
                    removedUnknown: [],
                  });
                  setChunks([]);
                  setPreviewMeta({ paragraphs: 0, breaks: 0 });
                  setRunLink(null);
                  setError(null);
                }
              }}
              placeholder="Or paste your script here..."
              className="w-full h-48 p-3 border border-slate-200 rounded-lg bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
            <div className="flex items-center gap-4 text-sm text-slate-700">
              <span>Chars: <strong>{stats.chars}</strong></span>
              <span>Chunks: <strong>{stats.chunks}</strong></span>
              <span>Paragraphs: <strong>{stats.paragraphs}</strong></span>
              <span>Breaks: <strong>{previewMeta.breaks}</strong></span>
            </div>
          </div>

          <div className="bg-white shadow-sm border border-slate-200 rounded-xl p-4 space-y-3">
            <div>
              <h2 className="text-xl font-semibold">B) Locked settings</h2>
              <p className="text-sm text-slate-600">Visible, not editable</p>
            </div>
            <div className="text-sm space-y-2">
                      <p><strong>Voice settings:</strong> stability {LOCKED_VOICE.stability} (v3 quantizes to 0/0.5/1), similarity {LOCKED_VOICE.similarity_boost}, style {LOCKED_VOICE.style}, speaker_boost {String(LOCKED_VOICE.use_speaker_boost)}</p>
              <p><strong>Chunking:</strong> target {DEFAULT_CHUNKING.target}, min {DEFAULT_CHUNKING.min}, max {DEFAULT_CHUNKING.max}, lookback {DEFAULT_CHUNKING.lookback}, break {DEFAULT_CHUNKING.breakSeconds}s</p>
            </div>
            <div className="space-y-2 text-sm">
                      <label className="flex items-center gap-2">
                        <span>Model:</span>
                        <select
                          value={model}
                          onChange={(e) => setModel(e.target.value as ModelOption)}
                          className="border border-slate-300 rounded px-2 py-1"
                        >
                          <option value="eleven_v3">eleven_v3 (default)</option>
                          <option value="eleven_multilingual_v2">eleven_multilingual_v2</option>
                          <option value="eleven_turbo_v2">eleven_turbo_v2</option>
                        </select>
                      </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={enforcePunctuation}
                  onChange={(e) => setEnforcePunctuation(e.target.checked)}
                />
                <span>Enforce terminal punctuation</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={stripBreakPeriod}
                  onChange={(e) => setStripBreakPeriod(e.target.checked)}
                />
                <span>Remove terminal period before break (Variant B)</span>
              </label>
            </div>

            <button
              onClick={() => void handleGenerate()}
              disabled={isGenerating || !text.trim()}
              className="w-full py-2 bg-indigo-600 text-white rounded-lg font-semibold hover:bg-indigo-700 disabled:bg-slate-300 disabled:cursor-not-allowed transition"
            >
              {isGenerating ? "Generating..." : "Generate"}
            </button>

            {runLink && (
              <div className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-lg p-3">
                <p className="font-semibold">Run created</p>
                <a className="text-indigo-700 underline" href={runLink}>View run</a>
              </div>
            )}

            {error && (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
                {error}
              </div>
            )}
          </div>
        </section>

        <section className="bg-white shadow-sm border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-xl font-semibold">C) Chunk preview</h2>
              <p className="text-sm text-slate-600">Index · chars · reason · preview · contains break</p>
            </div>
            <div className="text-sm text-slate-600 text-right">
              <div>Total chunks: {chunks.length}</div>
              <div>Sanitized to ASCII: {sanitizeReport.changed ? "Yes" : "No"}</div>
              <div>Replacements: {sanitizeReport.totalReplacements}</div>
              <div>Raw paragraphs: {rawParagraphs}</div>
              <div>Sanitized paragraphs: {sanitizedParagraphs}</div>
              {rawParagraphs !== sanitizedParagraphs && (
                <div className="text-red-600">Warning: Your copy/paste lost blank lines. Paste from the source file to preserve formatting.</div>
              )}
            </div>
          </div>
          <div className="overflow-auto border border-slate-200 rounded-lg">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-100">
                <tr>
                  <th className="px-3 py-2 text-left">#</th>
                  <th className="px-3 py-2 text-left">Chars</th>
                  <th className="px-3 py-2 text-left">Reason</th>
                  <th className="px-3 py-2 text-left">Preview start</th>
                  <th className="px-3 py-2 text-left">Preview end</th>
                  <th className="px-3 py-2 text-left">Break?</th>
                </tr>
              </thead>
              <tbody>
                {chunks.map((chunk) => (
                  <tr key={chunk.index} className="border-t border-slate-200">
                    <td className="px-3 py-2">{chunk.index + 1}</td>
                    <td className="px-3 py-2">{chunk.charCount}</td>
                    <td className="px-3 py-2">{chunk.splitReason}</td>
                    <td className="px-3 py-2 text-slate-700">{chunk.previewStart}</td>
                    <td className="px-3 py-2 text-slate-700">{chunk.previewEnd}</td>
                    <td className="px-3 py-2">{chunk.containsBreak ? "Yes" : "No"}</td>
                  </tr>
                ))}
                {chunks.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                      No preview yet. Upload a .txt file to see chunking.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}

