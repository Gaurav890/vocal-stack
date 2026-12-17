import { describe, expect, it, vi } from 'vitest';
import { VirtualClock } from 'vocal-stack/testing';
import { createVoicePipeline } from 'vocal-stack/turn';
import { createTwilioPlayback, type TwilioPlaybackOptions } from './index';

type Frame = {
  event: string;
  streamSid: string;
  mark?: { name: string };
  media?: { payload: string };
};
const streamSid = 'MZ-test-stream';
// One short, synthetic μ-law clip. A real integration supplies its own synthesis.
const payload = Buffer.alloc(160, 0xff).toString('base64');

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let complete!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  return { promise, resolve: complete };
}

function fixture(synthesize: TwilioPlaybackOptions['synthesize'] = () => payload) {
  const clock = new VirtualClock();
  const frames: Frame[] = [];
  const marks = [deferred<Frame>(), deferred<Frame>()] as const;
  let markCount = 0;
  const pipeline = createVoicePipeline({
    clock,
    text: { minChars: 4 },
    playback: { timeoutMs: 1_000 },
    limits: { timeoutMs: 2_000, maxQueuedEvents: 16 },
  });
  const onSend = vi.fn<(frame: Frame) => void>();
  const transport = createTwilioPlayback({
    streamSid,
    synthesize,
    send: (raw) => {
      const frame = JSON.parse(raw) as Frame;
      frames.push(frame);
      onSend(frame);
      if (frame.event === 'mark') marks[markCount++]?.resolve(frame);
    },
  });
  const start = (id = 'reply', signal?: AbortSignal) =>
    pipeline.startTurn({
      id,
      ...(signal ? { signal } : {}),
      source: async function* () {
        yield 'First reply. Second reply.';
      },
    });
  const receive = (frame: Frame, sid = frame.streamSid) => {
    if (!frame.mark) throw new Error('Expected a playback mark');
    transport.receiveMark({ streamSid: sid, mark: frame.mark });
  };
  return { clock, frames, marks, onSend, transport, start, receive };
}

describe('Twilio Media Streams playback', () => {
  it('queues each mark after its media and completes after matching playback', async () => {
    const { clock, frames, marks, transport, start, receive } = fixture();
    const run = transport.play(start());
    const first = await marks[0].promise;
    expect(frames).toEqual([{ event: 'media', streamSid, media: { payload } }, first]);
    receive(first, 'MZ-other-stream');
    expect(frames).toHaveLength(2);
    receive(first);
    const second = await marks[1].promise;
    receive(first);
    receive(second);
    expect(await run).toMatchObject({
      outcome: 'completed',
      heardText: 'First reply. Second reply.',
    });
    expect(frames.map(({ event }) => event)).toEqual(['media', 'mark', 'media', 'mark']);
    expect(clock.pendingTimerCount).toBe(0);
  });

  it('discards clear echoes and retains marks received before barge-in', async () => {
    const { marks, frames, onSend, transport, start, receive } = fixture();
    const turn = start();
    const run = transport.play(turn);
    const first = await marks[0].promise;
    receive(first);
    const second = await marks[1].promise;
    onSend.mockImplementation((frame) => {
      if (frame.event === 'clear') receive(second);
    });
    turn.interrupt({ reason: 'barge-in' });
    const interrupted = await run;
    receive(second);
    expect(interrupted).toMatchObject({ outcome: 'interrupted', heardText: 'First reply. ' });
    expect(frames.at(-1)).toEqual({ event: 'clear', streamSid });

    const third = deferred<Frame>();
    onSend.mockImplementation((frame) => {
      if (frame.event === 'mark') third.resolve(frame);
    });
    const nextTurn = start(turn.id);
    const next = transport.play(nextTurn);
    const nextMark = await third.promise;
    expect(nextMark.mark?.name).not.toBe(first.mark?.name);
    receive(first);
    receive(second);
    nextTurn.interrupt({ reason: 'barge-in' });
    expect(await next).toMatchObject({ outcome: 'interrupted', heardText: '' });
  });

  it('clears on an acknowledgement deadline and ignores subsequent echoed marks', async () => {
    const { clock, frames, marks, transport, start, receive } = fixture();
    const run = transport.play(start());
    const mark = await marks[0].promise;
    for (let index = 0; index < 15; index++) await Promise.resolve();
    clock.advanceBy(1_000);
    expect(await run).toMatchObject({
      outcome: 'failed',
      heardText: '',
      error: { code: 'VOICE_PLAYBACK_TIMEOUT' },
    });
    receive(mark);
    expect(frames.map(({ event }) => event)).toEqual(['media', 'mark', 'clear']);
    expect(clock.pendingTimerCount).toBe(0);
  });

  it('settles a disconnected session while synthesis is pending and ignores late bytes', async () => {
    const started = deferred<void>();
    const clip = deferred<string>();
    const { clock, frames, transport, start } = fixture(() => {
      started.resolve();
      return clip.promise;
    });
    const call = new AbortController();
    const run = transport.play(start('disconnect', call.signal));
    await started.promise;
    call.abort();
    expect(await run).toMatchObject({ outcome: 'interrupted', heardText: '' });
    clip.resolve(payload);
    await Promise.resolve();
    expect(frames).toEqual([]);
    expect(clock.pendingTimerCount).toBe(0);
  });

  it('keeps a confirmed segment if barge-in follows its mark in the same callback', async () => {
    const { clock, onSend, start, transport, receive, frames } = fixture();
    const turn = start('mark-and-barge-in');
    onSend.mockImplementation((frame) => {
      if (frame.event !== 'mark') return;
      receive(frame);
      turn.interrupt({ reason: 'barge-in' });
    });
    expect(await transport.play(turn)).toMatchObject({
      outcome: 'interrupted',
      heardText: 'First reply. ',
    });
    expect(frames.map(({ event }) => event)).toEqual(['media', 'mark']);
    expect(clock.pendingTimerCount).toBe(0);
  });

  it('refuses a second playback after a send error', async () => {
    const { onSend, start, transport } = fixture();
    const cause = new Error('socket closed');
    onSend.mockImplementation((frame) => {
      if (frame.event === 'mark') throw cause;
    });
    expect(await transport.play(start())).toMatchObject({
      outcome: 'failed',
      error: { code: 'VOICE_PLAYBACK_FAILED', cause },
    });
    expect(await transport.play(start('next'))).toMatchObject({
      outcome: 'failed',
      error: { code: 'VOICE_PLAYBACK_FAILED', cause: { message: 'Media transport failed' } },
    });
  });
});
