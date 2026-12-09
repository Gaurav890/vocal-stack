import { randomUUID } from 'node:crypto';
import { countSpeechCharacters, type SpeechSegment } from 'vocal-stack/text';
import { createVoicePipeline, type VoiceTurn } from 'vocal-stack/turn';
import { WebSocket } from 'ws';
import { parseBrowserMessage, type ServerMessage } from './protocol.js';
import { streamReply } from './reply.js';
import type { Synthesizer } from './synthesis.js';

interface ActiveTurn {
  turn: VoiceTurn;
  sent: SpeechSegment[];
  heardText: string;
}

export function serveSession(socket: WebSocket, synthesizer: Synthesizer) {
  const pipeline = createVoicePipeline({
    text: { minChars: 12, maxWaitMs: Number.MAX_SAFE_INTEGER },
    playback: { timeoutMs: synthesizer.mode === 'fixture' ? 9_000 : 25_000 },
    limits: { timeoutMs: 30_000, maxTextCodeUnits: 1_024, maxQueuedEvents: 16 },
  });
  let active: ActiveTurn | undefined;
  let previousHeardText = '';

  function send(message: ServerMessage) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 1024 * 1024) {
      socket.terminate();
      return;
    }
    socket.send(JSON.stringify(message));
  }

  async function sendAudio({ turn, sent }: ActiveTurn) {
    for await (const event of turn.events) {
      if (event.type !== 'speech.segment' || turn.signal.aborted) continue;
      const { segment } = event;
      try {
        const clip = await synthesizer.synthesize(segment.text.trim(), turn.signal);
        if (turn.signal.aborted) return;
        sent.push(segment);
        send({
          type: 'audio',
          turnId: turn.id,
          segmentId: segment.id,
          sequence: segment.sequence,
          data: clip.toString('base64'),
        });
      } catch (error) {
        turn.failPlayback(error);
        return;
      }
    }
  }

  function startTurn() {
    if (active) return;
    const turnId = randomUUID();
    const history = previousHeardText;
    const turn = pipeline.startTurn({
      id: turnId,
      source: async function* (signal) {
        for await (const text of streamReply(history, signal)) {
          send({ type: 'model.delta', turnId, text });
          yield text;
        }
      },
    });
    active = { turn, sent: [], heardText: '' };
    send({ type: 'turn.started', turnId, previousHeardText: history });
    void sendAudio(active);
    void turn.result.then((result) => {
      active = undefined;
      previousHeardText = result.heardText;
      send({
        type: 'turn.result',
        turnId,
        outcome: result.outcome,
        generatedText: result.generatedText,
        heardText: result.heardText,
        ...(result.error ? { errorCode: result.error.code } : {}),
      });
    });
  }

  socket.on('message', (data, binary) => {
    const message = binary ? undefined : parseBrowserMessage(data.toString());
    if (!message) return;
    if (message.type === 'start') {
      startTurn();
      return;
    }
    if (!active || active.turn.id !== message.turnId || active.turn.signal.aborted) return;
    if (message.type === 'interrupt') {
      active.turn.interrupt({ reason: 'barge-in' });
    } else if (message.type === 'playback.failed') {
      active.turn.failPlayback(new Error('Browser could not play the clip'));
    } else if (message.type === 'playback.ended' && active.sent[0]?.id === message.segmentId) {
      const segment = active.sent[0];
      active.turn.acknowledgePlayback({
        segmentId: segment.id,
        charactersPlayed: countSpeechCharacters(segment.text),
      });
      active.sent.shift();
      active.heardText += segment.text;
      send({ type: 'playback.confirmed', turnId: message.turnId, heardText: active.heardText });
    }
  });
  socket.on('error', () => socket.terminate());
  socket.on('close', () => active?.turn.interrupt({ reason: 'browser-disconnected' }));
  send({ type: 'ready', mode: synthesizer.mode });
}
