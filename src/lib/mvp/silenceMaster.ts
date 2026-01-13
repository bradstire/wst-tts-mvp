import fs from "node:fs";
import path from "node:path";

const MASTER_PATH = path.join(process.cwd(), "src", "lib", "mvp", "assets", "silence_master.mp3");
let cachedMasterPath: string | null = null;

export function ensureSilenceMaster(): string {
  if (cachedMasterPath) return cachedMasterPath;
  if (!fs.existsSync(MASTER_PATH)) {
    throw new Error(
      `silence_master.mp3 missing. Please add a 20s silence file at ${MASTER_PATH} (tracked in git).`
    );
  }
  cachedMasterPath = MASTER_PATH;
  return MASTER_PATH;
}

export { MASTER_PATH as SILENCE_MASTER_PATH };
