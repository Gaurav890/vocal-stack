import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSynthesizer } from '../dist/synthesis.js';

const synthesize = createSynthesizer({
  TTS_MODE: 'elevenlabs',
  ELEVENLABS_API_KEY: 'synthetic-key',
  ELEVENLABS_VOICE_ID: 'voice-id',
}).synthesize;

test('requests and reads a clip using server-side settings', async ({ mock }) => {
  mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(
      url.href,
      'https://api.elevenlabs.io/v1/text-to-speech/voice-id/stream?output_format=mp3_44100_128'
    );
    assert.equal(request.headers['xi-api-key'], 'synthetic-key');
    assert.equal(request.method, 'POST');
    assert.deepEqual(JSON.parse(request.body), {
      text: 'Sample text.',
      model_id: 'eleven_flash_v2_5',
    });
    return new Response(Uint8Array.of(1, 2, 3));
  });
  assert.deepEqual(
    await synthesize('Sample text.', new AbortController().signal),
    Buffer.from([1, 2, 3])
  );
});

test('aborting a turn cancels the provider request', async ({ mock }) => {
  const controller = new AbortController();
  mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const pending = synthesize('Sample text.', controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('rejects provider errors and clips above the size limit', async ({ mock }) => {
  const fetch = mock.method(
    globalThis,
    'fetch',
    async () => new Response('secret', { status: 429 })
  );
  await assert.rejects(synthesize('Sample text.', new AbortController().signal), {
    message: 'ElevenLabs synthesis failed (HTTP 429)',
  });
  fetch.mock.mockImplementation(async () => new Response(new Uint8Array(512 * 1024 + 1)));
  await assert.rejects(synthesize('Sample text.', new AbortController().signal), {
    message: 'Synthesis response exceeded the clip limit',
  });
});
