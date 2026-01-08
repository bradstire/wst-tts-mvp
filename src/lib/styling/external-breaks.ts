/**
 * Helpers for handling scripts that already include external <break> tags.
 */

/**
 * Detects whether the incoming text contains caller-provided <break> tags.
 */
export function isExternalBreaksMode(text: string): boolean {
  if (!text) {
    return false;
  }
  return text.includes('<break ');
}

/**
 * Wraps caller-provided SSML/text with <speak> tags if needed, without altering <break> tags.
 */
export function wrapExternalBreaksSSML(text: string): string {
  const trimmedLeading = text.trimStart();

  if (!trimmedLeading) {
    return '<speak></speak>';
  }

  if (trimmedLeading.startsWith('<speak')) {
    return text;
  }

  return `<speak>${text}</speak>`;
}


