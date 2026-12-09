export type SynthesisMode = 'fixture' | 'elevenlabs';
export type TurnOutcome = 'completed' | 'interrupted' | 'failed';

export type BrowserMessage =
  | { type: 'start' }
  | { type: 'interrupt' | 'playback.failed'; turnId: string }
  | { type: 'playback.ended'; turnId: string; segmentId: string };

export interface AudioMessage {
  type: 'audio';
  turnId: string;
  segmentId: string;
  sequence: number;
  data: string | ArrayBuffer;
}

export type ServerMessage =
  | { type: 'ready'; mode: SynthesisMode }
  | { type: 'turn.started'; turnId: string; previousHeardText: string }
  | { type: 'model.delta'; turnId: string; text: string }
  | AudioMessage
  | { type: 'playback.confirmed'; turnId: string; heardText: string }
  | {
      type: 'turn.result';
      turnId: string;
      outcome: TurnOutcome;
      generatedText: string;
      heardText: string;
      errorCode?: string;
    };

export function parseBrowserMessage(raw: string): BrowserMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return;
  }
  if (!value || typeof value !== 'object' || !('type' in value)) return;
  if (value.type === 'start') return { type: 'start' };
  if (!('turnId' in value) || typeof value.turnId !== 'string') return;
  const { turnId, type } = value;
  if (type === 'interrupt' || type === 'playback.failed') return { type, turnId };
  if (type === 'playback.ended' && 'segmentId' in value && typeof value.segmentId === 'string') {
    return { type, turnId, segmentId: value.segmentId };
  }
}
