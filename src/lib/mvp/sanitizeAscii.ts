export interface AsciiSanitizeReport {
  changed: boolean;
  totalReplacements: number;
  perChar: Array<{
    original: string;
    codepoint: string;
    count: number;
    replacement: string;
  }>;
  removedUnknown: Array<{
    original: string;
    codepoint: string;
    count: number;
  }>;
}

const REPLACEMENTS: Record<number, string> = {
  0x2018: "'",
  0x2019: "'",
  0x02bc: "'",
  0x201c: '"',
  0x201d: '"',
  // Treat en/em dash as punctuation, not a hyphen, to avoid word-word joins.
  0x2013: ", ",
  0x2014: ", ",
  0x2026: "...",
  0x00a0: " ",
};

export function isAscii(input: string): boolean {
  for (let i = 0; i < input.length; i++) {
    if (input.charCodeAt(i) > 0x7f) {
      return false;
    }
  }
  return true;
}

export function sanitizeAscii(input: string): { text: string; report: AsciiSanitizeReport } {
  const newlineCountIn = (input.match(/\n/g) || []).length;
  if (!input) {
    return {
      text: input,
      report: { changed: false, totalReplacements: 0, perChar: [], removedUnknown: [] },
    };
  }

  let changed = false;
  let totalReplacements = 0;
  const perCharMap = new Map<number, { original: string; codepoint: string; count: number; replacement: string }>();
  const removedMap = new Map<number, { original: string; codepoint: string; count: number }>();

  let output = "";
  for (const ch of input) {
    const code = ch.codePointAt(0)!;
    if (code <= 0x7f) {
      output += ch;
      continue;
    }

    const replacement = REPLACEMENTS[code];
    if (replacement !== undefined) {
      changed = true;
      totalReplacements += 1;
      const entry = perCharMap.get(code) || {
        original: ch,
        codepoint: `U+${code.toString(16).toUpperCase().padStart(4, "0")}`,
        count: 0,
        replacement,
      };
      entry.count += 1;
      perCharMap.set(code, entry);
      output += replacement;
    } else {
      changed = true;
      const entry = removedMap.get(code) || {
        original: ch,
        codepoint: `U+${code.toString(16).toUpperCase().padStart(4, "0")}`,
        count: 0,
      };
      entry.count += 1;
      removedMap.set(code, entry);
      // drop character
    }
  }

  // Guardrail: avoid unintended word-word hyphen joins that might slip through.
  const compoundAllowlist = new Set([
    "self-sufficient",
    "long-term",
    "short-term",
    "part-time",
    "full-time",
    "pre-existing",
    "re-enter",
    "re-enact",
    "well-known",
    "well-being",
    "co-operate",
  ]);
  output = output.replace(/([A-Za-z]+)-([A-Za-z]+)/g, (match, left, right) => {
    const candidate = `${left}-${right}`.toLowerCase();
    if (compoundAllowlist.has(candidate)) {
      return match;
    }
    return `${left}, ${right}`;
  });

  if (newlineCountIn !== (output.match(/\n/g) || []).length) {
    throw new Error("sanitizeAscii altered newline structure");
  }

  return {
    text: output,
    report: {
      changed,
      totalReplacements,
      perChar: Array.from(perCharMap.values()),
      removedUnknown: Array.from(removedMap.values()),
    },
  };
}

// Runtime assertion helpers to ensure structure is preserved
export function assertNewlinesPreserved(raw: string, sanitized: string): void {
  const inCount = (raw.match(/\n/g) || []).length;
  const outCount = (sanitized.match(/\n/g) || []).length;
  if (inCount !== outCount) {
    throw new Error("sanitizeAscii altered newline structure");
  }
}

