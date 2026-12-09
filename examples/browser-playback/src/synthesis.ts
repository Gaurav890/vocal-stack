import { readFile } from 'node:fs/promises';
import type { SynthesisMode } from './protocol.js';
import { LINES } from './reply.js';

const MAX_AUDIO_BYTES = 512 * 1024;
const fixtures = new Map<string, URL>(
  Object.entries(LINES).map(([name, text]) => [
    text,
    new URL(`../audio/${name}.mp3`, import.meta.url),
  ])
);

export interface Synthesizer {
  mode: SynthesisMode;
  synthesize(text: string, signal: AbortSignal): Promise<Buffer>;
}

export function createSynthesizer(env: NodeJS.ProcessEnv): Synthesizer {
  if (!env.TTS_MODE || env.TTS_MODE === 'fixture') {
    return {
      mode: 'fixture',
      async synthesize(text, signal) {
        const fixture = fixtures.get(text.trim());
        if (!fixture) throw new Error('No fixture for this speech segment');
        return readFile(fixture, { signal });
      },
    };
  }
  const key = env.ELEVENLABS_API_KEY?.trim();
  const voice = env.ELEVENLABS_VOICE_ID?.trim();
  if (env.TTS_MODE !== 'elevenlabs' || !key || !voice) {
    throw new Error(
      'Use TTS_MODE=fixture or set the ElevenLabs key and voice ID for live synthesis'
    );
  }

  const url = new URL(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}/stream`
  );
  url.searchParams.set('output_format', 'mp3_44100_128');

  return {
    mode: 'elevenlabs',
    async synthesize(text, signal) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: 'eleven_flash_v2_5' }),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`ElevenLabs synthesis failed (HTTP ${response.status})`);
      }

      // One bounded, decodable clip per speech segment makes ended events unambiguous.
      const chunks: Uint8Array[] = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.byteLength;
        if (length > MAX_AUDIO_BYTES) throw new Error('Synthesis response exceeded the clip limit');
        chunks.push(chunk);
      }
      if (length === 0) throw new Error('Synthesis produced no audio');
      return Buffer.concat(chunks, length);
    },
  };
}
