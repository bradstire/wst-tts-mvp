import { describe, it, expect } from "vitest";
import { sanitizeAscii } from "../sanitizeAscii";

describe("sanitizeAscii dash handling", () => {
  it("converts em dash between words to comma with spacing", () => {
    const input = "juggling — literally trying to keep everything balanced";
    const { text } = sanitizeAscii(input);
    expect(text).toBe("juggling , literally trying to keep everything balanced");
  });

  it("preserves common hyphenated compounds", () => {
    const cases = ["self-sufficient", "long-term", "pre-existing", "re-enter"];
    for (const word of cases) {
      const { text } = sanitizeAscii(word);
      expect(text).toBe(word);
    }
  });
});

