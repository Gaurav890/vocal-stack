import { countSpeechCharacters } from '../text/graphemes';
import type { SpeechSegment } from '../text/types';
import { cancellable } from './cancellable';
import type { VoiceTurn, VoiceTurnResult } from './types';

/** Resolve after an entire segment has played. Use the signal to stop in-flight audio. */
export type VoiceSegmentPlayer = (
  segment: SpeechSegment,
  signal: AbortSignal
) => void | Promise<void>;

export interface PlayVoiceTurnOptions {
  /** Use the same locale as the pipeline's text configuration when it is set. */
  readonly locale?: string;
}

async function waitForPlayback(work: Promise<void>, signal: AbortSignal): Promise<void> {
  const pending = cancellable(work);
  signal.addEventListener('abort', pending.stop, { once: true });
  try {
    if (signal.aborted) pending.stop();
    await pending.result;
  } finally {
    signal.removeEventListener('abort', pending.stop);
  }
}

/**
 * Consume a playback-aware turn's events and acknowledge each completed segment.
 * Use this as the turn's only event consumer. The callback stops audio on abort.
 */
export async function playVoiceTurn(
  turn: VoiceTurn,
  play: VoiceSegmentPlayer,
  options: PlayVoiceTurnOptions = {}
): Promise<VoiceTurnResult> {
  const { signal } = turn;
  for await (const event of turn.events) {
    if (event.type !== 'speech.segment' || signal.aborted) continue;
    const { segment } = event;
    try {
      const work = play(segment, signal);
      if (work !== undefined) await waitForPlayback(work, signal);
      if (!signal.aborted) {
        turn.acknowledgePlayback({
          segmentId: segment.id,
          charactersPlayed: countSpeechCharacters(segment.text, options.locale),
        });
      }
    } catch (error) {
      if (!signal.aborted) turn.failPlayback(error);
    }
  }
  return turn.result;
}
