# wst-tts-mvp

Local-only long-form TTS MVP harness for ElevenLabs v3. Upload a long ASCII `.txt`, preview drift-minimized chunks, synthesize per-chunk MP3s, and stitch a `FULL.mp3` locally in `runs/<run_id>`. This stable cut is intended for drift-free long-form generation.

## Features
- Character-based chunking tuned for drift: target ~300 chars (min 180 / max 420, lookback 120) with sentence/whitespace breaks; blank lines insert a single 1s pause. Break tokens (`[[WST_BREAK_1S]]`) render as local silence only and never call ElevenLabs.
- Stateless per-chunk ElevenLabs v3 synthesis (context chaining off), plain-text payloads only, `enable_ssml_parsing=false`.
- Stability for v3 is quantized to allowed values {0, 0.5, 1}; current default is 0.5 (“Natural”).
- Per-chunk numbered MP3s (`runs/<run_id>/chunks/0001.mp3`, …) plus stitched `runs/<run_id>/FULL.mp3`.
- `run.json` with chunk map, timings, request IDs, settings snapshot, concat method, and regen history.
- Regenerate selected chunks from the run page and rebuild `FULL.mp3`.

## Prerequisites
- Node 18+ and npm.
- ElevenLabs API key and voice ID (defaults to `BZgkqPqms7Kj9ulSkVzn` for v3 if not provided).
- ffmpeg provided via `ffmpeg-static` (no system install needed).

## Setup
```bash
npm install
```

Create `.env.local`:
```env
ELEVENLABS_API_KEY=your_key
ELEVEN_VOICE_ID=your_voice_id   # optional; defaults to BZgkqPqms7Kj9ulSkVzn
# Optional; defaults to eleven_v3
MVP_ELEVENLABS_MODEL=eleven_v3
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
2) Review locked settings display (chunk params, voice settings). Toggles: model (`eleven_v3` default, or v2/turbo), enforce terminal punctuation, break style (remove terminal period before break).  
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

Notes:
- Em/en dashes are treated as punctuation (mapped to comma + space) to avoid unintended word-word hyphen joins.
- Break tokens are rendered as local silence; they never call ElevenLabs.

## API (local dev)
- `POST /api/mvp/generate` – `{ text, model?, enforceTerminalPunctuation?, breakStyle? }`
- `GET /api/mvp/runs/:runId` – returns `run.json`
- `GET /api/mvp/runs/:runId/artifact/<path>` – serve any run artifact (mp3/json/txt/log)
- `POST /api/mvp/runs/:runId/regenerate` – `{ chunks: number[] }` (0-based indexes) and rebuild `FULL.mp3`

## Notes
- Input must be ASCII. Paragraphs are separated by blank lines; each blank line becomes a single 1-second break marker (`[[WST_BREAK_1S]]` → `<break time="1s" />`).
- Each chunk is wrapped in `<speak>...</speak>` and synthesized as MP3 (`mp3_44100_192`).
- If synthesis fails after retries, a 1s silence MP3 is generated so `FULL.mp3` is always produced.

