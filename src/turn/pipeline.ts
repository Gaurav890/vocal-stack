import { VoicePipelineError } from '../errors';
import type { ClockTimer, VoiceClock } from '../telemetry/clock';
import { MAX_TIMER_DELAY_MS, systemClock } from '../telemetry/clock';
import { TurnTelemetryRecorder } from '../telemetry/recorder';
import type { StageMarker, TelemetrySinkError, VoiceTurnMetrics } from '../telemetry/types';
import { graphemeLength, sliceGraphemes } from '../text/graphemes';
import { IncrementalSpeechNormalizer } from '../text/normalizer';
import { SpeechSegmenter } from '../text/segmenter';
import type { SpeechDiagnostic, SpeechSegment, SpeechTextTransform } from '../text/types';
import { omitTraceText } from '../trace/recorder';
import type {
  VoiceTraceConfiguration,
  VoiceTraceEvent,
  VoiceTraceEventPayload,
  VoiceTraceSink,
  VoiceTraceSinkError,
} from '../trace/types';
import { AsyncEventQueue } from './async-queue';
import { cancellable, TURN_STOPPED } from './cancellable';
import type {
  PlaybackAcknowledgement,
  StartVoiceTurnOptions,
  VoicePipeline,
  VoicePipelineOptions,
  VoiceTurn,
  VoiceTurnEvent,
  VoiceTurnInterruption,
  VoiceTurnLimits,
  VoiceTurnOutcome,
  VoiceTurnResult,
} from './types';

interface ResolvedPipelineOptions {
  readonly text: VoicePipelineOptions['text'];
  readonly stallCues: {
    readonly enabled: boolean;
    readonly delayMs: number;
    readonly text: string;
    readonly maxPerTurn: number;
  };
  readonly clock: VoiceClock;
  readonly sinks: NonNullable<VoicePipelineOptions['telemetry']>['sinks'];
  readonly onSinkError: (failure: TelemetrySinkError) => void;
  readonly maxStoredMetrics: number;
  readonly maxStageRecords: number;
  readonly traceSinks: readonly VoiceTraceSink[];
  readonly onTraceSinkError: (failure: VoiceTraceSinkError) => void;
  readonly onDiagnostic?: (diagnostic: SpeechDiagnostic) => void;
  readonly playbackTimeoutMs: number | undefined;
  readonly limits: VoiceTurnLimits;
}

interface TextReadResult {
  readonly done?: boolean;
  readonly value?: string | undefined;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolvePromise!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

class VoiceTurnHandle implements VoiceTurn {
  readonly events: AsyncIterable<VoiceTurnEvent>;
  readonly result: Promise<VoiceTurnResult>;
  private readonly eventQueue: AsyncEventQueue<VoiceTurnEvent>;
  private readonly resultDeferred = deferred<VoiceTurnResult>();
  private readonly abortController = new AbortController();
  private readonly normalizer: IncrementalSpeechNormalizer;
  private readonly segmenter: SpeechSegmenter;
  private readonly telemetry: TurnTelemetryRecorder;
  private readonly transforms: readonly SpeechTextTransform[];
  private readonly emittedSegments: SpeechSegment[] = [];
  private readonly segmentPositions = new Map<string, { index: number; length: number }>();
  private readonly diagnostics: SpeechDiagnostic[] = [];
  private readonly acknowledgements = new Map<string, number>();
  private generatedText = '';
  private transformedCodeUnits = 0;
  private emittedCharacters = 0;
  private acknowledgedCharacters = 0;
  private fullyAcknowledgedSegments = 0;
  private sourceCompleted = false;
  private terminal = false;
  private sourceCanceller: (() => void) | undefined;
  private detachParentSignal: (() => void) | undefined;
  private stopPendingWork: (() => void) | undefined;
  private segmentTimer: ClockTimer | undefined;
  private stallTimer: ClockTimer | undefined;
  private deadlineTimer: ClockTimer | undefined;
  private sourceReadTimer: ClockTimer | undefined;
  private playbackTimer: ClockTimer | undefined;
  private cueRequests = 0;
  private lastAcknowledgedSegment = -1;
  private settledResult: VoiceTurnResult | undefined;
  private readonly traceStartedAt: number;
  private traceSequence = 0;

  constructor(
    public readonly id: string,
    private readonly source: StartVoiceTurnOptions['source'],
    private readonly options: ResolvedPipelineOptions,
    private readonly onSettled: (metrics: VoiceTurnMetrics) => void
  ) {
    this.traceStartedAt = options.clock.monotonicNow();
    this.eventQueue = new AsyncEventQueue(() => this.handleConsumerCancellation());
    this.events = this.eventQueue;
    this.result = this.resultDeferred.promise;
    this.transforms = options.text?.transforms ?? [];
    this.normalizer = new IncrementalSpeechNormalizer({
      ...(options.text?.maxPendingChars === undefined
        ? {}
        : { maxPendingChars: options.text.maxPendingChars }),
      onDiagnostic: (diagnostic) => this.reportDiagnostic(diagnostic),
    });
    this.segmenter = new SpeechSegmenter({
      ...(options.text?.locale === undefined ? {} : { locale: options.text.locale }),
      ...(options.text?.mode === undefined ? {} : { mode: options.text.mode }),
      ...(options.text?.minChars === undefined ? {} : { minChars: options.text.minChars }),
      ...(options.text?.targetChars === undefined ? {} : { targetChars: options.text.targetChars }),
      ...(options.text?.maxChars === undefined ? {} : { maxChars: options.text.maxChars }),
      ...(options.text?.maxWaitMs === undefined ? {} : { maxWaitMs: options.text.maxWaitMs }),
      idPrefix: `${id}-segment`,
    });
    this.telemetry = new TurnTelemetryRecorder(
      id,
      options.clock,
      options.sinks ?? [],
      options.onSinkError,
      options.maxStageRecords
    );
  }

  get signal(): AbortSignal {
    return this.abortController.signal;
  }

  start(parentSignal?: AbortSignal, abortReason = 'parent-aborted'): void {
    this.emitTrace({
      type: 'turn.started',
      startedAt: this.options.clock.wallNow(),
      configuration: this.traceConfiguration(),
    });

    if (parentSignal) {
      const interrupt = () => this.interrupt({ reason: abortReason });
      parentSignal.addEventListener('abort', interrupt, { once: true });
      this.detachParentSignal = () => parentSignal.removeEventListener('abort', interrupt);
      if (parentSignal.aborted) {
        interrupt();
        return;
      }
    }

    this.scheduleStall();
    const deadline = this.options.limits.timeoutMs;
    if (deadline !== undefined) {
      this.deadlineTimer = this.options.clock.setTimeout(
        () => this.fail(new VoicePipelineError('Voice turn timed out', 'VOICE_TURN_TIMEOUT')),
        deadline
      );
    }
    queueMicrotask(() => void this.consumeSource());
  }

  acknowledgePlayback(acknowledgement: PlaybackAcknowledgement): void {
    if (
      this.terminal &&
      (this.options.playbackTimeoutMs !== undefined || this.settledResult?.outcome !== 'completed')
    ) {
      throw this.acknowledgementError('This turn has already ended', acknowledgement);
    }
    if (!Number.isInteger(acknowledgement.charactersPlayed)) {
      throw this.acknowledgementError('charactersPlayed must be an integer', acknowledgement);
    }
    if (
      acknowledgement.audioMs !== undefined &&
      (!Number.isFinite(acknowledgement.audioMs) || acknowledgement.audioMs < 0)
    ) {
      throw this.acknowledgementError('audioMs must be finite and non-negative', acknowledgement);
    }

    const position = this.segmentPositions.get(acknowledgement.segmentId);
    if (!position) {
      throw this.acknowledgementError(
        'The segment has not been emitted by this turn',
        acknowledgement
      );
    }

    const { index, length: segmentLength } = position;
    const previous = this.acknowledgements.get(acknowledgement.segmentId) ?? 0;
    if (acknowledgement.charactersPlayed < previous) {
      throw this.acknowledgementError(
        'Playback acknowledgements must be monotonic',
        acknowledgement
      );
    }
    if (acknowledgement.charactersPlayed < 0 || acknowledgement.charactersPlayed > segmentLength) {
      throw this.acknowledgementError(
        `charactersPlayed must be between 0 and ${segmentLength}`,
        acknowledgement
      );
    }
    if (index < this.lastAcknowledgedSegment) {
      throw this.acknowledgementError(
        'Playback acknowledgements cannot move to an earlier segment',
        acknowledgement
      );
    }
    if (index > this.fullyAcknowledgedSegments) {
      throw this.acknowledgementError(
        'Playback acknowledgements must follow segment order',
        acknowledgement
      );
    }

    this.acknowledgements.set(acknowledgement.segmentId, acknowledgement.charactersPlayed);
    this.lastAcknowledgedSegment = index;
    this.acknowledgedCharacters += acknowledgement.charactersPlayed - previous;
    if (
      index === this.fullyAcknowledgedSegments &&
      acknowledgement.charactersPlayed === segmentLength
    ) {
      this.fullyAcknowledgedSegments++;
    }
    if ((acknowledgement.audioMs ?? 0) > 0) this.telemetry.recordFirstAudio();
    this.telemetry.setAcknowledgedCharacters(this.acknowledgedCharacters);
    this.emitTrace({
      type: 'playback.acknowledged',
      segmentId: acknowledgement.segmentId,
      segmentSequence: index,
      charactersPlayed: acknowledgement.charactersPlayed,
      ...(acknowledgement.audioMs === undefined ? {} : { audioMs: acknowledgement.audioMs }),
    });
    if (this.settledResult) {
      const heardText = this.reconstructHeardText();
      Object.assign(this.settledResult, {
        acknowledgedText: heardText,
        heardText,
        acknowledgementConfidence: this.acknowledgementConfidence(),
      });
    }
    if (this.sourceCompleted && this.fullyAcknowledgedSegments === this.emittedSegments.length) {
      this.settle('completed');
    }
  }

  interrupt(interruption: VoiceTurnInterruption): void {
    this.settle('interrupted', { interruption });
  }

  failPlayback(cause: unknown): void {
    this.fail(new VoicePipelineError('Voice playback failed', 'VOICE_PLAYBACK_FAILED', { cause }));
  }

  flushSpeech(): void {
    if (this.terminal) return;
    this.stopSegmentTimer();
    this.emitSegments(this.segmenter.flushTimeout());
    if (this.segmenter.pendingText) this.scheduleSegmentFlush();
  }

  recordStage(marker: StageMarker): void {
    if (this.terminal) return;
    this.telemetry.recordStage(marker);
    if (this.terminal) return;
    this.emitTrace({
      type: 'stage.recorded',
      marker: {
        stage: marker.stage,
        phase: marker.phase,
        ...(marker.operationId === undefined ? {} : { operationId: marker.operationId }),
      },
    });
  }

  private async consumeSource(): Promise<void> {
    if (this.terminal) return;
    try {
      const input = this.source(this.signal);
      if (typeof (input as ReadableStream<string>).getReader !== 'function') {
        const iterator = (input as AsyncIterable<string>)[Symbol.asyncIterator]();
        this.sourceCanceller = () => {
          try {
            void Promise.resolve(iterator.return?.()).catch(() => {});
          } catch {
            // Cancellation is best-effort; local settlement has already happened.
          }
        };
        if (this.terminal) this.cancelSource();
        else await this.consumeIterator(() => iterator.next());
      } else {
        const reader = (input as ReadableStream<string>).getReader();
        this.sourceCanceller = () => {
          try {
            void reader.cancel(this.signal.reason).catch(() => {});
          } catch {
            // Cancellation is best-effort; local settlement has already happened.
          } finally {
            reader.releaseLock();
          }
        };
        try {
          if (this.terminal) this.cancelSource();
          else await this.consumeIterator(() => reader.read());
        } catch (error) {
          this.handleSourceFailure(error);
        } finally {
          try {
            if (this.sourceCanceller !== undefined) reader.releaseLock();
          } catch {
            // A cancelled reader can already have released its lock.
          }
        }
      }

      if (this.terminal) return;
      this.sourceCanceller = undefined;
      await this.finishText();
    } catch (error) {
      this.handleSourceFailure(error);
    }
  }

  private handleSourceFailure(error: unknown): void {
    if (this.terminal) return;
    const pipelineError = VoicePipelineError.is(error)
      ? error
      : new VoicePipelineError('Voice text source failed', 'VOICE_SOURCE_FAILED', {
          cause: error,
        });
    this.fail(pipelineError, { type: 'source.failed', errorCode: pipelineError.code });
  }

  private async consumeIterator(read: () => Promise<TextReadResult>): Promise<void> {
    while (!this.terminal) {
      const next = await this.waitForWork(read(), this.options.limits.sourceReadTimeoutMs);
      if (this.terminal || next === TURN_STOPPED || next.done) return;
      if (typeof next.value !== 'string') {
        throw new VoicePipelineError(
          'Voice text sources must yield strings',
          'VOICE_SOURCE_INVALID_CHUNK'
        );
      }

      this.checkTextLimit(this.generatedText.length + next.value.length);
      this.generatedText += next.value;
      const characters = graphemeLength(next.value, this.options.text?.locale);
      this.telemetry.recordInputDelta(characters);
      this.emitTrace({ type: 'input.delta', characters, text: next.value });
      if (this.terminal) return;
      const normalized = this.normalizer.write(next.value);
      const transformed = this.transforms.length
        ? await this.applyTransforms(normalized, false)
        : this.trackTransformedText(normalized);
      if (this.terminal) return;
      this.emitSegments(this.segmenter.push(transformed));
      this.scheduleSegmentFlush();
    }
  }

  private async finishText(): Promise<void> {
    const normalized = this.normalizer.end();
    const finalText = this.transforms.length
      ? await this.applyTransforms(normalized, true)
      : this.trackTransformedText(normalized);
    if (this.terminal) return;
    this.emitSegments(this.segmenter.push(finalText));
    this.emitSegments(this.segmenter.finish());
    if (!this.terminal) this.finishSource();
  }

  private async applyTransforms(text: string, final: boolean): Promise<string> {
    let transformed = text;
    try {
      for (const transform of this.transforms) {
        if (this.terminal) break;
        const output = transform(transformed, { final, signal: this.signal });
        const next =
          typeof output === 'string' ? output : await this.waitForWork(Promise.resolve(output));
        if (next === TURN_STOPPED || this.terminal) return '';
        transformed = next;
        if (typeof transformed !== 'string') throw new TypeError('Transforms must return strings');
      }
    } catch (error) {
      throw new VoicePipelineError('Speech text transform failed', 'VOICE_TRANSFORM_FAILED', {
        cause: error,
      });
    }
    return this.trackTransformedText(transformed);
  }

  private trackTransformedText(text: string): string {
    this.transformedCodeUnits += text.length;
    this.checkTextLimit(this.transformedCodeUnits);
    return text;
  }

  private async waitForWork<T>(
    work: Promise<T>,
    sourceReadTimeoutMs?: number
  ): Promise<T | typeof TURN_STOPPED> {
    const pending = cancellable(work);
    this.stopPendingWork = pending.stop;
    if (this.terminal) {
      pending.stop();
    } else if (sourceReadTimeoutMs !== undefined) {
      this.sourceReadTimer = this.options.clock.setTimeout(
        () =>
          this.handleSourceFailure(
            new VoicePipelineError('Voice text source read timed out', 'VOICE_SOURCE_READ_TIMEOUT')
          ),
        sourceReadTimeoutMs
      );
    }
    try {
      return await pending.result;
    } finally {
      this.stopPendingWork = undefined;
      this.clearSourceReadTimer();
    }
  }

  private clearSourceReadTimer(): void {
    if (this.sourceReadTimer === undefined) return;
    this.options.clock.clearTimeout(this.sourceReadTimer);
    this.sourceReadTimer = undefined;
  }

  private checkTextLimit(codeUnits: number): void {
    const limit = this.options.limits.maxTextCodeUnits;
    if (limit !== undefined && codeUnits > limit) {
      throw new VoicePipelineError('Voice text exceeded the turn limit', 'VOICE_TURN_TEXT_LIMIT');
    }
  }

  private finishSource(): void {
    this.sourceCompleted = true;
    this.stopSegmentTimer();
    this.stopStallTimer();
    this.emitTrace({ type: 'source.completed' });
    if (this.terminal) return;
    const timeout = this.options.playbackTimeoutMs;
    if (timeout !== undefined) {
      if (!this.hasQueueCapacity()) return;
      this.eventQueue.push({ type: 'speech.ended' });
    }
    if (timeout === undefined || this.fullyAcknowledgedSegments === this.emittedSegments.length) {
      this.settle('completed');
      return;
    }
    this.playbackTimer = this.options.clock.setTimeout(
      () =>
        this.fail(
          new VoicePipelineError('Playback confirmation timed out', 'VOICE_PLAYBACK_TIMEOUT')
        ),
      timeout
    );
  }

  private emitSegments(segments: readonly SpeechSegment[]): void {
    if (this.terminal) return;
    for (const segment of segments) {
      if (this.terminal) return;
      if (!this.hasQueueCapacity()) return;
      const characters = graphemeLength(segment.text, this.options.text?.locale);
      this.segmentPositions.set(segment.id, { index: segment.sequence, length: characters });
      this.emittedCharacters += characters;
      this.emittedSegments.push(segment);
      this.telemetry.recordSegment();
      this.emitTrace({
        type: 'speech.segment',
        segmentId: segment.id,
        segmentSequence: segment.sequence,
        characters,
        boundary: segment.boundary,
        final: segment.final,
        text: segment.text,
      });
      this.eventQueue.push({ type: 'speech.segment', segment });
      this.stopStallTimer();
    }
  }

  private scheduleSegmentFlush(): void {
    if (!this.segmenter.pendingText) {
      this.stopSegmentTimer();
      return;
    }
    if (this.terminal || this.segmentTimer !== undefined) return;
    const delay = this.options.text?.maxWaitMs ?? 250;
    if (delay === Number.MAX_SAFE_INTEGER) return;
    this.segmentTimer = this.options.clock.setTimeout(() => {
      this.segmentTimer = undefined;
      if (this.terminal) return;
      this.emitSegments(this.segmenter.flushTimeout());
      if (this.segmenter.pendingText) this.scheduleSegmentFlush();
    }, delay);
  }

  private scheduleStall(): void {
    if (this.terminal || this.emittedSegments.length > 0 || this.stallTimer !== undefined) return;
    this.stallTimer = this.options.clock.setTimeout(() => {
      this.stallTimer = undefined;
      if (this.terminal || this.emittedSegments.length > 0) return;
      this.telemetry.recordStall();
      if (this.options.stallCues.enabled && this.cueRequests < this.options.stallCues.maxPerTurn) {
        if (!this.hasQueueCapacity()) return;
        this.cueRequests++;
        this.telemetry.recordCueRequest();
        this.emitTrace({
          type: 'stall.cue.requested',
          text: this.options.stallCues.text,
          cueSequence: this.cueRequests - 1,
        });
        this.eventQueue.push({
          type: 'stall.cue.requested',
          text: this.options.stallCues.text,
          sequence: this.cueRequests - 1,
        });
        if (this.cueRequests < this.options.stallCues.maxPerTurn) this.scheduleStall();
      }
    }, this.options.stallCues.delayMs);
  }

  private stopStallTimer(): void {
    if (this.stallTimer === undefined) return;
    this.options.clock.clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
  }

  private cancelSource(): void {
    const cancel = this.sourceCanceller;
    this.sourceCanceller = undefined;
    try {
      cancel?.();
    } catch {
      // A non-cooperative provider cannot prevent local settlement.
    }
  }

  private stopTimers(): void {
    this.stopSegmentTimer();
    this.stopStallTimer();
    this.clearSourceReadTimer();
    for (const timer of [this.deadlineTimer, this.playbackTimer]) {
      if (timer !== undefined) this.options.clock.clearTimeout(timer);
    }
    this.deadlineTimer = undefined;
    this.playbackTimer = undefined;
  }

  private stopSegmentTimer(): void {
    if (this.segmentTimer === undefined) return;
    this.options.clock.clearTimeout(this.segmentTimer);
    this.segmentTimer = undefined;
  }

  private hasQueueCapacity(): boolean {
    if (this.terminal) return false;
    const limit = this.options.limits.maxQueuedEvents;
    if (limit === undefined || this.eventQueue.pendingCount < limit) return true;
    this.fail(
      new VoicePipelineError('Voice event queue reached its limit', 'VOICE_TURN_QUEUE_LIMIT')
    );
    return false;
  }

  private fail(error: VoicePipelineError, traceEvent?: VoiceTraceEventPayload): void {
    this.settle('failed', { error, ...(traceEvent === undefined ? {} : { traceEvent }) });
  }

  private settle(
    outcome: VoiceTurnOutcome,
    options: {
      interruption?: VoiceTurnInterruption;
      error?: VoicePipelineError;
      traceEvent?: VoiceTraceEventPayload;
    } = {}
  ): void {
    if (this.terminal) return;
    this.terminal = true;
    this.detachParentSignal?.();
    this.detachParentSignal = undefined;
    this.stopTimers();
    if (outcome !== 'completed') {
      this.eventQueue.discardPending();
      this.stopPendingWork?.();
      this.abortController.abort(options.interruption?.reason ?? options.error);
      this.cancelSource();
    }
    if (options.traceEvent) this.emitTrace(options.traceEvent);
    if (options.interruption) {
      this.emitTrace({ type: 'turn.interrupted', reason: options.interruption.reason });
    }
    this.telemetry.setGeneratedCharacters(
      graphemeLength(this.generatedText, this.options.text?.locale)
    );
    const metrics = this.telemetry.finish(outcome, options.error?.code);
    const heardText = this.reconstructHeardText();
    const result: VoiceTurnResult = {
      id: this.id,
      outcome,
      generatedText: this.generatedText,
      acknowledgedText: heardText,
      heardText,
      acknowledgementConfidence: this.acknowledgementConfidence(),
      emittedSegments: [...this.emittedSegments],
      diagnostics: [...this.diagnostics],
      ...(options.interruption === undefined ? {} : { interruption: options.interruption }),
      ...(options.error === undefined ? {} : { error: options.error }),
      metrics,
    };
    this.settledResult = result;
    this.eventQueue.push({
      type: 'turn.ended',
      outcome,
      ...(options.error === undefined ? {} : { errorCode: options.error.code }),
    });
    this.emitTrace({
      type: 'turn.ended',
      outcome,
      ...(options.error === undefined ? {} : { errorCode: options.error.code }),
    });
    this.eventQueue.close();
    this.resultDeferred.resolve(result);
    this.onSettled(metrics);
  }

  private reconstructHeardText(): string {
    const heard: string[] = [];
    for (const segment of this.emittedSegments) {
      const count = this.acknowledgements.get(segment.id) ?? 0;
      if (count === 0) break;
      heard.push(
        segment.sequence < this.fullyAcknowledgedSegments
          ? segment.text
          : sliceGraphemes(segment.text, 0, count, this.options.text?.locale)
      );
    }
    return heard.join('');
  }

  private acknowledgementConfidence(): VoiceTurnResult['acknowledgementConfidence'] {
    if (this.acknowledgedCharacters === 0) return 'none';
    return this.acknowledgedCharacters === this.emittedCharacters ? 'complete' : 'partial';
  }

  private reportDiagnostic(diagnostic: SpeechDiagnostic): void {
    if (!this.hasQueueCapacity()) return;
    this.diagnostics.push(diagnostic);
    this.emitTrace({ type: 'turn.diagnostic', diagnostic });
    this.eventQueue.push({ type: 'turn.diagnostic', diagnostic });
    if (!this.options.onDiagnostic) return;
    try {
      const notified: unknown = this.options.onDiagnostic(diagnostic);
      if (notified !== undefined) {
        void Promise.resolve(notified).catch((error: unknown) => this.reportDiagnosticError(error));
      }
    } catch (error) {
      this.reportDiagnosticError(error);
    }
  }

  private reportDiagnosticError(error: unknown): void {
    try {
      const reported: unknown = this.options.onSinkError({ error, source: 'diagnostic-listener' });
      if (reported !== undefined) void Promise.resolve(reported).catch(() => {});
    } catch {
      // Error reporting is isolated from the turn.
    }
  }

  private acknowledgementError(
    message: string,
    acknowledgement: PlaybackAcknowledgement
  ): VoicePipelineError {
    return new VoicePipelineError(message, 'VOICE_PLAYBACK_ACK_INVALID', {
      context: { turnId: this.id, ...acknowledgement },
    });
  }

  private handleConsumerCancellation(): void {
    this.settle('interrupted', {
      interruption: { reason: 'consumer-cancelled' },
      traceEvent: { type: 'consumer.cancelled' },
    });
  }

  private traceConfiguration(): VoiceTraceConfiguration {
    return {
      text: {
        locale: this.options.text?.locale ?? 'en',
        mode: this.options.text?.mode ?? 'balanced',
        minChars: this.options.text?.minChars ?? 24,
        targetChars: this.options.text?.targetChars ?? 120,
        maxChars: this.options.text?.maxChars ?? 240,
        maxWaitMs: this.options.text?.maxWaitMs ?? 250,
        maxPendingChars: this.options.text?.maxPendingChars ?? 4_096,
        hasTransforms: (this.options.text?.transforms?.length ?? 0) > 0,
      },
      stallCues: {
        enabled: this.options.stallCues.enabled,
        delayMs: this.options.stallCues.delayMs,
        maxPerTurn: this.options.stallCues.maxPerTurn,
      },
      ...(this.options.playbackTimeoutMs === undefined
        ? {}
        : { playback: { timeoutMs: this.options.playbackTimeoutMs } }),
      ...(this.options.limits.timeoutMs === undefined
        ? {}
        : { turnTimeoutMs: this.options.limits.timeoutMs }),
    };
  }

  private emitTrace(payload: VoiceTraceEventPayload): void {
    if (this.options.traceSinks.length === 0) return;
    const event = {
      ...payload,
      turnId: this.id,
      atMs: Math.max(0, this.options.clock.monotonicNow() - this.traceStartedAt),
      sequence: this.traceSequence++,
    } as VoiceTraceEvent;
    const metadata = omitTraceText(event);
    for (const sink of this.options.traceSinks) {
      try {
        const recorded = sink.record(sink.captureContent === true ? event : metadata);
        if (recorded !== undefined) {
          void Promise.resolve(recorded).catch((error: unknown) =>
            this.reportTraceSinkError({ error, sink, event: metadata })
          );
        }
      } catch (error) {
        this.reportTraceSinkError({ error, sink, event: metadata });
      }
    }
  }

  private reportTraceSinkError(failure: VoiceTraceSinkError): void {
    try {
      const reported: unknown = this.options.onTraceSinkError(failure);
      if (reported !== undefined) void Promise.resolve(reported).catch(() => {});
    } catch {
      // Error reporting is deliberately isolated from the active turn.
    }
  }
}

class DefaultVoicePipeline implements VoicePipeline {
  private readonly options: ResolvedPipelineOptions;
  private readonly activeTurns = new Map<string, VoiceTurnHandle>();
  private readonly metrics: VoiceTurnMetrics[] = [];

  constructor(options: VoicePipelineOptions = {}) {
    const onSinkError = options.telemetry?.onSinkError ?? (() => {});
    this.options = {
      text: options.text,
      stallCues: {
        enabled: options.stallCues?.enabled ?? false,
        delayMs: options.stallCues?.delayMs ?? 600,
        text: options.stallCues?.text ?? 'One moment.',
        maxPerTurn: options.stallCues?.maxPerTurn ?? 1,
      },
      clock: options.clock ?? systemClock,
      sinks: options.telemetry?.sinks ?? [],
      onSinkError,
      maxStoredMetrics: options.telemetry?.maxStoredMetrics ?? 100,
      maxStageRecords: options.telemetry?.maxStageRecords ?? 256,
      traceSinks: options.trace?.sinks ?? [],
      onTraceSinkError: options.trace?.onSinkError ?? (() => {}),
      playbackTimeoutMs: options.playback?.timeoutMs,
      limits: { ...options.limits },
      ...(options.onDiagnostic === undefined ? {} : { onDiagnostic: options.onDiagnostic }),
    };
    if (
      !Number.isFinite(this.options.stallCues.delayMs) ||
      this.options.stallCues.delayMs < 0 ||
      this.options.stallCues.delayMs > MAX_TIMER_DELAY_MS ||
      !Number.isInteger(this.options.stallCues.maxPerTurn) ||
      this.options.stallCues.maxPerTurn < 1
    ) {
      throw new VoicePipelineError(
        'stall cue delayMs must be between 0 and 2147483647 and maxPerTurn must be at least 1',
        'VOICE_TURN_INVALID_CONFIG'
      );
    }
    for (const key of ['maxStoredMetrics', 'maxStageRecords'] as const) {
      if (!Number.isSafeInteger(this.options[key]) || this.options[key] < 1) {
        throw new VoicePipelineError(
          `${key} must be a positive integer`,
          'VOICE_TELEMETRY_INVALID_CONFIG'
        );
      }
    }
    const bounds = [
      ['playback.timeoutMs', this.options.playbackTimeoutMs, MAX_TIMER_DELAY_MS],
      ['limits.timeoutMs', this.options.limits.timeoutMs, MAX_TIMER_DELAY_MS],
      ['limits.sourceReadTimeoutMs', this.options.limits.sourceReadTimeoutMs, MAX_TIMER_DELAY_MS],
      ['limits.maxTextCodeUnits', this.options.limits.maxTextCodeUnits, Number.MAX_SAFE_INTEGER],
      ['limits.maxQueuedEvents', this.options.limits.maxQueuedEvents, Number.MAX_SAFE_INTEGER],
    ] as const;
    for (const [name, value, max] of bounds) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > max)) {
        throw new VoicePipelineError(
          `${name} must be an integer from 1 to ${max}`,
          'VOICE_TURN_INVALID_CONFIG'
        );
      }
    }
  }

  get clock(): VoiceClock {
    return this.options.clock;
  }

  get activeTurnCount(): number {
    return this.activeTurns.size;
  }

  startTurn({ id, source, signal, abortReason }: StartVoiceTurnOptions): VoiceTurn {
    if (!id) {
      throw new VoicePipelineError('A non-empty turn id is required', 'VOICE_TURN_INVALID_ID');
    }
    if (this.activeTurns.has(id)) {
      throw new VoicePipelineError(
        `A turn with id ${id} is already active`,
        'VOICE_TURN_DUPLICATE_ID'
      );
    }

    const turn = new VoiceTurnHandle(id, source, this.options, (metric) => {
      this.activeTurns.delete(id);
      this.metrics.push(metric);
      if (this.metrics.length > this.options.maxStoredMetrics) this.metrics.shift();
    });
    this.activeTurns.set(id, turn);
    turn.start(signal, abortReason);
    return turn;
  }

  getMetrics(): readonly VoiceTurnMetrics[] {
    return [...this.metrics];
  }

  clearMetrics(): void {
    this.metrics.length = 0;
  }
}

export function createVoicePipeline(options: VoicePipelineOptions = {}): VoicePipeline {
  return new DefaultVoicePipeline(options);
}
