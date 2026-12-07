import { type LanguageModel, streamText } from 'ai';
import type { VoiceTextSource, VoiceTurn } from 'vocal-stack/turn';

export interface ElevenLabsSocket {
  send(data: string): void;
  close(): void;
}

export function sourceFromAiSdk(model: LanguageModel, prompt: string): VoiceTextSource {
  return (signal) =>
    streamText({
      model,
      prompt,
      abortSignal: signal,
    }).textStream;
}

export async function sendSegmentsToElevenLabs(
  turn: VoiceTurn,
  socket: ElevenLabsSocket
): Promise<void> {
  const cancel = () => {
    try {
      socket.close();
    } catch {
      // The provider may already have closed the connection.
    }
  };
  turn.signal.addEventListener('abort', cancel, { once: true });
  try {
    if (turn.signal.aborted) {
      cancel();
      return;
    }
    let endSent = false;
    for await (const event of turn.events) {
      if (turn.signal.aborted) break;
      try {
        if (event.type === 'speech.segment') {
          socket.send(JSON.stringify({ text: event.segment.text }));
        }
        if (
          !endSent &&
          (event.type === 'speech.ended' ||
            (event.type === 'turn.ended' && event.outcome === 'completed'))
        ) {
          socket.send(JSON.stringify({ text: '' }));
          endSent = true;
        }
      } catch (error) {
        turn.failPlayback(error);
        if (!turn.signal.aborted) cancel();
        throw error;
      }
    }
  } finally {
    turn.signal.removeEventListener('abort', cancel);
  }
}
