import { createVoicePipeline, playVoiceTurn } from 'vocal-stack/turn';

async function* modelText(signal: AbortSignal): AsyncIterable<string> {
  for (const delta of ['Let me ', 'check [the guide](https://example.com).']) {
    if (signal.aborted) return;
    yield delta;
  }
}

const pipeline = createVoicePipeline({
  playback: { timeoutMs: 3_000 },
  limits: { timeoutMs: 15_000, maxQueuedEvents: 32, maxTextCodeUnits: 8_192 },
});

export async function runQuickstart(
  playSegment: (text: string, signal: AbortSignal) => Promise<void>,
  sessionSignal?: AbortSignal
): Promise<string> {
  const turn = pipeline.startTurn({
    id: crypto.randomUUID(),
    source: modelText,
    ...(sessionSignal === undefined ? {} : { signal: sessionSignal, abortReason: 'session-ended' }),
  });
  const result = await playVoiceTurn(turn, (segment, signal) => playSegment(segment.text, signal));
  if (result.outcome === 'failed') throw result.error;
  return result.heardText;
}
