import { countSpeechCharacters } from 'vocal-stack/text';
import type { VoiceTurn, VoiceTurnResult } from 'vocal-stack/turn';

export interface TwilioPlaybackOptions {
  readonly streamSid: string;
  /** Enqueue a frame on this call's ordered WebSocket. Throw when it cannot be queued. */
  readonly send: (frame: string) => void;
  /** Produce base64-encoded raw mono 8 kHz μ-law audio for one segment. */
  readonly synthesize: (text: string, signal: AbortSignal) => string | Promise<string>;
  readonly locale?: string;
}

interface PendingMark {
  readonly name: string;
  readonly segmentId: string;
  readonly characters: number;
  readonly confirm: () => void;
}

interface ActivePlayback {
  readonly turn: VoiceTurn;
  pending?: PendingMark;
  stopSynthesis?: () => void;
  needsClear: boolean;
}

type OutboundFrame =
  | { event: 'media'; media: { payload: string } }
  | { event: 'mark'; mark: { name: string } }
  | { event: 'clear' };

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let complete!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  return { promise, resolve: complete };
}

/** Use one instance for an authenticated bidirectional stream with a single writer. */
export function createTwilioPlayback(options: TwilioPlaybackOptions) {
  const { streamSid, send, synthesize, locale } = options;
  let active: ActivePlayback | undefined;
  let transportFailed = false;

  function sendFrame(frame: OutboundFrame) {
    try {
      send(JSON.stringify({ streamSid, ...frame }));
    } catch (error) {
      transportFailed = true;
      throw error;
    }
  }

  async function queueClip(
    state: ActivePlayback,
    text: string,
    segmentId: string,
    payload: string
  ) {
    if (payload.length === 0) throw new Error('Synthesis returned an empty clip');
    const name = crypto.randomUUID();
    const played = deferred<void>();
    state.pending = {
      name,
      segmentId,
      characters: countSpeechCharacters(text, locale),
      confirm: played.resolve,
    };
    state.needsClear = true;
    sendFrame({ event: 'media', media: { payload } });
    if (!state.turn.signal.aborted) sendFrame({ event: 'mark', mark: { name } });
    await played.promise;
  }

  async function playSegment(
    state: ActivePlayback,
    text: string,
    segmentId: string
  ): Promise<void> {
    const { turn } = state;
    try {
      const stopped = deferred<void>();
      state.stopSynthesis = stopped.resolve;
      const payload = await Promise.race([synthesize(text, turn.signal), stopped.promise]);
      if (payload !== undefined && !turn.signal.aborted)
        await queueClip(state, text, segmentId, payload);
    } catch (error) {
      if (!turn.signal.aborted) turn.failPlayback(error);
    } finally {
      delete state.stopSynthesis;
      delete state.pending;
    }
  }

  async function play(turn: VoiceTurn): Promise<VoiceTurnResult> {
    if (active?.turn === turn) throw new Error('Playback already owns this turn');
    if (transportFailed || active) {
      const message = transportFailed
        ? 'Media transport failed'
        : 'Media stream already has a turn';
      turn.failPlayback(new Error(message));
      return turn.result;
    }

    const state: ActivePlayback = { turn, needsClear: false };
    active = state;
    const stop = () => {
      // Clear returns marks for discarded media. Invalidate the mark before sending it.
      const pending = state.pending;
      delete state.pending;
      pending?.confirm();
      state.stopSynthesis?.();
      if (!state.needsClear) return;
      try {
        sendFrame({ event: 'clear' });
      } catch {
        // The turn keeps its outcome. A failed transport cannot play another turn.
      }
    };

    turn.signal.addEventListener('abort', stop, { once: true });
    try {
      for await (const event of turn.events) {
        if (event.type !== 'speech.segment' || turn.signal.aborted) continue;
        await playSegment(state, event.segment.text, event.segment.id);
      }
      return await turn.result;
    } finally {
      turn.signal.removeEventListener('abort', stop);
      active = undefined;
    }
  }

  function receiveMark(event: {
    readonly streamSid: string;
    readonly mark: { readonly name: string };
  }): void {
    const state = active;
    const pending = state?.pending;
    if (!state || !pending || state.turn.signal.aborted) return;
    if (event.streamSid !== streamSid || event.mark.name !== pending.name) return;

    delete state.pending;
    state.needsClear = false;
    try {
      state.turn.acknowledgePlayback({
        segmentId: pending.segmentId,
        charactersPlayed: pending.characters,
      });
    } catch (error) {
      state.turn.failPlayback(error);
    } finally {
      pending.confirm();
    }
  }

  return { play, receiveMark };
}
