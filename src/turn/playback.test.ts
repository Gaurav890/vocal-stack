import { getEventListeners } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { VirtualClock } from '../testing/virtual-clock';
import { createVoicePipeline } from './pipeline';
import { playVoiceTurn } from './playback';

async function* sampleSpeech() {
  yield 'First reply. Second reply.';
}

function playbackFixture() {
  const clock = new VirtualClock();
  const pipeline = createVoicePipeline({
    clock,
    text: { minChars: 4 },
    playback: { timeoutMs: 500 },
    limits: { timeoutMs: 800 },
  });
  return { clock, pipeline };
}

describe('playVoiceTurn', () => {
  it('plays in order and acknowledges only after each segment finishes', async () => {
    const { pipeline, clock } = playbackFixture();
    const turn = pipeline.startTurn({ id: 'ordered', source: sampleSpeech });
    const started = Promise.withResolvers<void>();
    const finishFirst = Promise.withResolvers<void>();
    const heard: string[] = [];
    const result = playVoiceTurn(turn, async (segment, signal) => {
      expect(signal).toBe(turn.signal);
      if (segment.sequence === 0) {
        started.resolve();
        await finishFirst.promise;
      }
      heard.push(segment.text.trim());
    });
    await started.promise;
    expect(heard).toEqual([]);
    expect(pipeline.activeTurnCount).toBe(1);
    finishFirst.resolve();
    expect(await result).toMatchObject({
      outcome: 'completed',
      heardText: 'First reply. Second reply.',
      acknowledgementConfidence: 'complete',
    });
    expect(heard).toEqual(['First reply.', 'Second reply.']);
    expect(getEventListeners(turn.signal, 'abort')).toEqual([]);
    expect(clock.pendingTimerCount).toBe(0);
  });

  it('preserves confirmed text when a non-cooperative player rejects after interruption', async () => {
    const { pipeline, clock } = playbackFixture();
    const parent = new AbortController();
    const turn = pipeline.startTurn({
      id: 'late-player',
      source: sampleSpeech,
      signal: parent.signal,
      abortReason: 'call-ended',
    });
    const secondStarted = Promise.withResolvers<void>();
    const latePlayback = Promise.withResolvers<void>();
    const run = playVoiceTurn(turn, (segment, signal) => {
      expect(signal).toBe(turn.signal);
      if (segment.sequence === 0) return;
      secondStarted.resolve();
      return latePlayback.promise;
    });
    await secondStarted.promise;
    parent.abort(new Error('private transport information'));
    const result = await run;
    expect(result).toMatchObject({
      outcome: 'interrupted',
      interruption: { reason: 'call-ended' },
      heardText: 'First reply. ',
    });
    expect(turn.signal.reason).toEqual('call-ended');
    latePlayback.reject(new Error('late provider rejection'));
    await Promise.resolve();
    expect(result.heardText).toBe('First reply. ');
    expect(getEventListeners(parent.signal, 'abort')).toEqual([]);
    expect(getEventListeners(turn.signal, 'abort')).toEqual([]);
    expect(clock.pendingTimerCount).toBe(0);
  });

  it('returns the original error from a player failure', async () => {
    const { pipeline } = playbackFixture();
    const error = new Error('speaker disconnected');
    const turn = pipeline.startTurn({ id: 'adapter-failed', source: sampleSpeech });
    expect(
      await playVoiceTurn(turn, () => {
        throw error;
      })
    ).toMatchObject({
      outcome: 'failed',
      error: { code: 'VOICE_PLAYBACK_FAILED', cause: error },
    });
  });

  it('returns a playback timeout even if the adapter never resolves', async () => {
    const { clock, pipeline } = playbackFixture();
    const turn = pipeline.startTurn({ id: 'adapter-hung', source: sampleSpeech });
    const start = Promise.withResolvers<void>();
    const run = playVoiceTurn(turn, () => {
      start.resolve();
      return new Promise<void>(() => {});
    });
    await start.promise;
    for (let index = 0; index < 15; index++) await Promise.resolve();
    clock.advanceBy(500);
    expect(await run).toMatchObject({
      outcome: 'failed',
      heardText: '',
      error: { code: 'VOICE_PLAYBACK_TIMEOUT' },
    });
    expect(clock.pendingTimerCount).toBe(0);
  });

  it('handles cancellation inside the player before it returns its promise', async () => {
    const { pipeline } = playbackFixture();
    const turn = pipeline.startTurn({ id: 'abort-while-starting', source: sampleSpeech });
    expect(
      await playVoiceTurn(turn, () => {
        turn.interrupt({ reason: 'barge-in' });
        return Promise.reject(new Error('interrupted before listener was installed'));
      })
    ).toMatchObject({ outcome: 'interrupted', heardText: '' });
  });
});

describe('turn parent signals', () => {
  it('settles without starting an already-aborted source', async () => {
    const { clock, pipeline } = playbackFixture();
    const source = vi.fn(sampleSpeech);
    const turn = pipeline.startTurn({ id: 'already-ended', source, signal: AbortSignal.abort() });
    expect(await turn.result).toMatchObject({
      outcome: 'interrupted',
      interruption: { reason: 'parent-aborted' },
    });
    expect(source).not.toHaveBeenCalled();
    expect(pipeline.activeTurnCount).toBe(0);
    expect(clock.pendingTimerCount).toBe(0);
  });

  it('detaches the parent when a turn completes', async () => {
    const { pipeline } = playbackFixture();
    const parent = new AbortController();
    const turn = pipeline.startTurn({ id: 'cleanup', source: sampleSpeech, signal: parent.signal });
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(1);
    expect((await playVoiceTurn(turn, () => {})).outcome).toBe('completed');
    expect(getEventListeners(parent.signal, 'abort')).toEqual([]);
    parent.abort();
    expect(turn.signal.aborted).toBe(false);
  });
});
