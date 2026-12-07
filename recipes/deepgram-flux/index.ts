import { createVoicePipeline, type VoiceTextSource, type VoiceTurn } from 'vocal-stack/turn';

export const fluxPipeline = createVoicePipeline({
  text: { mode: 'source' },
  stallCues: { enabled: false },
});

export function sourceForFlux(text: AsyncIterable<string>): VoiceTextSource {
  return () => text;
}

export function bindFluxCancellation(
  turn: VoiceTurn,
  cancelFlux: (reason: unknown) => void | Promise<void>,
  onError: (error: unknown) => void
): void {
  const report = (error: unknown) => {
    try {
      onError(error);
    } catch {
      // Keep reporting failures separate from cancellation.
    }
  };
  const abort = () => {
    try {
      void Promise.resolve(cancelFlux(turn.signal.reason)).catch(report);
    } catch (error) {
      report(error);
    }
  };
  if (turn.signal.aborted) {
    abort();
    return;
  }
  turn.signal.addEventListener('abort', abort, { once: true });
  void turn.result.then(() => turn.signal.removeEventListener('abort', abort));
}
