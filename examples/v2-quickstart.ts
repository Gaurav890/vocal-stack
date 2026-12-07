import { countSpeechCharacters } from 'vocal-stack/text';
import { createVoicePipeline } from 'vocal-stack/turn';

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
  const turn = pipeline.startTurn({ id: crypto.randomUUID(), source: modelText });
  const interrupt = () => turn.interrupt({ reason: 'session-ended' });
  sessionSignal?.addEventListener('abort', interrupt, { once: true });
  try {
    if (sessionSignal?.aborted) interrupt();
    for await (const event of turn.events) {
      if (event.type !== 'speech.segment' || turn.signal.aborted) continue;
      try {
        // The adapter resolves only after playback confirmation.
        await playSegment(event.segment.text, turn.signal);
        if (!turn.signal.aborted) {
          turn.acknowledgePlayback({
            segmentId: event.segment.id,
            charactersPlayed: countSpeechCharacters(event.segment.text),
          });
        }
      } catch (error) {
        turn.failPlayback(error);
      }
    }
    const result = await turn.result;
    if (result.outcome === 'failed') throw result.error;
    return result.heardText;
  } finally {
    sessionSignal?.removeEventListener('abort', interrupt);
  }
}
