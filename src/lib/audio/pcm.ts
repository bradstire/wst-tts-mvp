/**
 * Lightweight PCM helpers for wrapping ElevenLabs PCM output into WAV containers.
 */

/**
 * Convert raw 16-bit PCM audio into a WAV buffer.
 * If the buffer already appears to be a WAV file, it is returned unchanged.
 */
export function pcmToWav(
  pcmBuffer: Buffer,
  sampleRate: number,
  channels: number
): Buffer {
  if (pcmBuffer.slice(0, 4).toString() === 'RIFF') {
    return pcmBuffer;
  }

  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const wavHeader = Buffer.alloc(44);

  wavHeader.write('RIFF', 0);
  wavHeader.writeUInt32LE(36 + pcmBuffer.length, 4);
  wavHeader.write('WAVE', 8);
  wavHeader.write('fmt ', 12);
  wavHeader.writeUInt32LE(16, 16);
  wavHeader.writeUInt16LE(1, 20); // PCM
  wavHeader.writeUInt16LE(channels, 22);
  wavHeader.writeUInt32LE(sampleRate, 24);
  wavHeader.writeUInt32LE(byteRate, 28);
  wavHeader.writeUInt16LE(blockAlign, 32);
  wavHeader.writeUInt16LE(bitsPerSample, 34);
  wavHeader.write('data', 36);
  wavHeader.writeUInt32LE(pcmBuffer.length, 40);

  return Buffer.concat([wavHeader, pcmBuffer]);
}

/**
 * Estimate duration (seconds) for PCM audio.
 */
export function estimatePcmDuration(
  pcmLengthBytes: number,
  sampleRate: number,
  channels: number
): number {
  const bytesPerSample = 2; // 16-bit PCM
  if (sampleRate === 0 || channels === 0) {
    return 0;
  }
  return pcmLengthBytes / (sampleRate * channels * bytesPerSample);
}


