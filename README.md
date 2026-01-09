# wst-tts-mvp

Local-only long-form TTS MVP harness for ElevenLabs v2. Upload a long ASCII `.txt`, preview drift-minimized chunks, synthesize per-chunk MP3s, and stitch a `FULL.mp3` locally in `runs/<run_id>`. This stable cut is intended for drift-free long-form generation.

## Features
- Character-based chunking tuned for drift: target ~300 chars (min 180 / max 420, lookback 120) with sentence/whitespace breaks; blank lines insert a single 1s pause.
- Per-chunk numbered MP3s (`runs/<run_id>/chunks/0001.mp3`, …) plus stitched `runs/<run_id>/FULL.mp3`.
- `run.json` with chunk map, timings, request IDs, settings snapshot, concat method, and regen history.
- Locked voice params: stability 0.55, similarity 0.75, style 0, speaker_boost false. Context chaining is removed; each chunk is synthesized independently.
- Regenerate selected chunks from the run page and rebuild `FULL.mp3`.

## Prerequisites
- Node 18+ and npm.
- ElevenLabs API key and voice ID.
- ffmpeg provided via `ffmpeg-static` (no system install needed).

## Setup
```bash
npm install
```

Create `.env.local`:
```env
ELEVENLABS_API_KEY=your_key
ELEVEN_VOICE_ID=your_voice_id
# Optional; defaults to eleven_multilingual_v2
ELEVEN_MODEL_ID=eleven_multilingual_v2
FFMPEG_PATH=/opt/homebrew/bin/ffmpeg  # optional override
```

Blob tokens are not required; all artifacts are written locally under `runs/`.

## Run
```bash
npm run dev
# open http://localhost:3000/mvp
```

## Using the MVP UI (/mvp)
1) Upload a long ASCII `.txt` (10k+ chars). Chunk preview shows index, char count, split reason, previews, and break marker flag.  
2) Review locked settings display (chunk params, voice settings). Toggles: model (`eleven_multilingual_v2` or `eleven_turbo_v2`), enforce terminal punctuation, break style (remove terminal period before break).  
3) Click **Generate**. Artifacts are written to `runs/<run_id>/input.txt`, per-chunk MP3s, `FULL.mp3`, and `run.json`.  
4) Follow the link to `/mvp/runs/<run_id>` to play/download artifacts, inspect settings, and multi-select chunks to regenerate (rebuilds `FULL.mp3`).  
5) Artifacts stream/download via `/api/mvp/runs/<run_id>/artifact/<relative_path>`.

## Output layout (per run)
```
runs/<run_id>/
  input.txt
  chunks/0001.mp3 ...
  FULL.mp3
  run.json
  logs/concat.log (and optional silence fallback logs)
```

`run.json` includes input stats (chars, paragraphs, chunk count, breaks), settings snapshot (model, voice hash, chunk params, toggles), chunk list (reason, char_count, previews, request_id, elapsed_ms, output file, errors), concat method, and regen history.

Note: Em/en dashes are treated as punctuation (mapped to comma + space) to avoid unintended word-word hyphen joins.

## API (local dev)
- `POST /api/mvp/generate` – `{ text, model?, enforceTerminalPunctuation?, breakStyle? }`
- `GET /api/mvp/runs/:runId` – returns `run.json`
- `GET /api/mvp/runs/:runId/artifact/<path>` – serve any run artifact (mp3/json/txt/log)
- `POST /api/mvp/runs/:runId/regenerate` – `{ chunks: number[] }` (0-based indexes) and rebuild `FULL.mp3`

## Notes
- Input must be ASCII. Paragraphs are separated by blank lines; each blank line becomes a single 1-second break marker (`[[WST_BREAK_1S]]` → `<break time="1s" />`).
- Each chunk is wrapped in `<speak>...</speak>` and synthesized as MP3 (`mp3_44100_192`).
- If synthesis fails after retries, a 1s silence MP3 is generated so `FULL.mp3` is always produced.

