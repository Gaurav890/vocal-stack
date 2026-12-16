import { expect, it, vi } from 'vitest';
import { runVoiceScenario, scenarioFromTrace, VirtualClock } from '../testing';
import { createVoiceTraceRecorder, exportVoiceTraceJson, parseVoiceTraceJson } from '../trace';
import { createVoicePipeline } from './pipeline';

it('cancels a stalled first read without waiting for the provider', async () => {
  const clock = new VirtualClock();
  const pending = Promise.withResolvers<IteratorResult<string>>();
  const cancel = vi.fn(() => ({ done: true as const, value: undefined }));
  const pipeline = createVoicePipeline({ clock, limits: { sourceReadTimeoutMs: 30 } });
  const turn = pipeline.startTurn({
    id: 'first-read-timeout',
    source: () => ({
      [Symbol.asyncIterator]: () => ({ next: () => pending.promise, return: async () => cancel() }),
    }),
  });
  await Promise.resolve();
  clock.advanceBy(29);
  expect(turn.signal.aborted).toBe(false);
  clock.advanceBy(1);
  expect(await turn.result).toMatchObject({
    outcome: 'failed',
    error: { code: 'VOICE_SOURCE_READ_TIMEOUT' },
    generatedText: '',
    metrics: { totalDurationMs: 30 },
  });
  expect(cancel).toHaveBeenCalledOnce();
  pending.reject(new Error('late read error'));
  await Promise.resolve();
  expect(clock.pendingTimerCount).toBe(0);
  expect(pipeline.activeTurnCount).toBe(0);
});

it('replays an inter-delta read timeout with the same confirmed text and error', async () => {
  const clock = new VirtualClock();
  const recorder = createVoiceTraceRecorder({ content: 'full' });
  const original = await runVoiceScenario({
    pipeline: createVoicePipeline({
      clock,
      text: { minChars: 4 },
      playback: { timeoutMs: 100 },
      limits: { sourceReadTimeoutMs: 30 },
      trace: { sinks: [recorder] },
    }),
    turnId: 'read-timeout-replay',
    timeline: [
      { atMs: 20, type: 'delta', text: 'First reply. Next ' },
      { atMs: 30, type: 'playback.ack', segment: 0, charactersPlayed: 13 },
      { atMs: 55, type: 'stall' },
    ],
  });
  expect(original.turn).toMatchObject({
    outcome: 'failed',
    heardText: 'First reply. ',
    error: { code: 'VOICE_SOURCE_READ_TIMEOUT' },
    metrics: { totalDurationMs: 50 },
  });
  expect(original.pendingTimerCount).toBe(0);

  const trace = recorder.getTrace(original.turn.id);
  if (!trace) throw new Error('Missing timeout trace');
  const plan = scenarioFromTrace(parseVoiceTraceJson(exportVoiceTraceJson(trace)));
  const replay = await runVoiceScenario({
    pipeline: createVoicePipeline({ ...plan.pipelineOptions, clock: new VirtualClock() }),
    timeline: plan.timeline,
  });
  expect(replay.turn).toMatchObject({
    outcome: original.turn.outcome,
    heardText: original.turn.heardText,
    error: { code: original.turn.error?.code },
    metrics: { totalDurationMs: 50 },
  });
  expect(replay.pendingTimerCount).toBe(0);
});

it('does not count time spent in transforms against the next read', async () => {
  const clock = new VirtualClock();
  const transformStarted = Promise.withResolvers<void>();
  const releaseTransform = Promise.withResolvers<void>();
  const turn = createVoicePipeline({
    clock,
    limits: { sourceReadTimeoutMs: 10 },
    text: {
      transforms: [
        async (text, { final }) => {
          if (!final) {
            transformStarted.resolve();
            await releaseTransform.promise;
          }
          return text;
        },
      ],
    },
  }).startTurn({
    id: 'slow-transform',
    source: async function* () {
      yield 'Transform me.';
    },
  });
  await transformStarted.promise;
  clock.advanceBy(50);
  expect(turn.signal.aborted).toBe(false);
  releaseTransform.resolve();
  expect((await turn.result).outcome).toBe('completed');
  expect(clock.pendingTimerCount).toBe(0);
});

it('releases the read deadline at EOF while playback continues', async () => {
  const clock = new VirtualClock();
  const result = await runVoiceScenario({
    pipeline: createVoicePipeline({
      clock,
      limits: { sourceReadTimeoutMs: 20 },
      playback: { timeoutMs: 100 },
    }),
    timeline: [
      { atMs: 0, type: 'delta', text: 'Hello.' },
      { atMs: 10, type: 'source.complete' },
      { atMs: 60, type: 'playback.ack', segment: 0, charactersPlayed: 6 },
    ],
  });
  expect(result.turn).toMatchObject({ outcome: 'completed', heardText: 'Hello.' });
  expect(result.pendingTimerCount).toBe(0);
});
