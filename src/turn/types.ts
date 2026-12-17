import type { VoicePipelineError } from '../errors';
import type { VoiceTurnOutcome } from '../shared';
import type { VoiceClock } from '../telemetry/clock';
import type { TelemetryConfig, VoiceTurnMetrics } from '../telemetry/types';
import type {
  SpeechDiagnostic,
  SpeechSegment,
  SpeechTextConfig,
  SpeechTextInput,
} from '../text/types';
import type { VoiceTraceConfig } from '../trace/types';

export type { VoiceTurnOutcome } from '../shared';

export type VoiceTextSource = (signal: AbortSignal) => SpeechTextInput;

export interface StallCueConfig {
  readonly enabled?: boolean;
  readonly delayMs?: number;
  readonly text?: string;
  readonly maxPerTurn?: number;
}

export interface VoicePlaybackConfig {
  /** After the source ends, fail if all emitted speech is not acknowledged within this time. */
  readonly timeoutMs: number;
}

export interface VoiceTurnLimits {
  /** Deadline from startTurn, including any time spent waiting for playback. */
  readonly timeoutMs?: number;
  /** Maximum time to wait for each provider read, including the first read. */
  readonly sourceReadTimeoutMs?: number;
  /** Maximum UTF-16 code units for raw input and, separately, for transformed output. */
  readonly maxTextCodeUnits?: number;
  /** Fail if this many undelivered events are buffered and another needs to be sent. */
  readonly maxQueuedEvents?: number;
}

export interface VoicePipelineOptions {
  readonly text?: SpeechTextConfig;
  readonly stallCues?: StallCueConfig;
  /** Opt in to settling successful turns after confirmed playback. */
  readonly playback?: VoicePlaybackConfig;
  readonly limits?: VoiceTurnLimits;
  readonly telemetry?: TelemetryConfig;
  readonly trace?: VoiceTraceConfig;
  readonly clock?: VoiceClock;
  readonly onDiagnostic?: (diagnostic: SpeechDiagnostic) => void;
}

export interface StartVoiceTurnOptions {
  readonly id: string;
  readonly source: VoiceTextSource;
  /** Interrupt this turn when its caller or session aborts. */
  readonly signal?: AbortSignal;
  /** Trace-safe interruption reason for the parent signal. Defaults to `parent-aborted`. */
  readonly abortReason?: string;
}

export interface PlaybackAcknowledgement {
  readonly segmentId: string;
  readonly charactersPlayed: number;
  readonly audioMs?: number;
}

export interface VoiceTurnInterruption {
  readonly reason: string;
}

export type AcknowledgementConfidence = 'none' | 'partial' | 'complete';

export type VoiceTurnEvent =
  | {
      readonly type: 'speech.segment';
      readonly segment: SpeechSegment;
    }
  | {
      /** All segments were emitted. An opt-in playback turn may still be active. */
      readonly type: 'speech.ended';
    }
  | {
      readonly type: 'stall.cue.requested';
      readonly text: string;
      readonly sequence: number;
    }
  | {
      readonly type: 'turn.diagnostic';
      readonly diagnostic: SpeechDiagnostic;
    }
  | {
      readonly type: 'turn.ended';
      readonly outcome: VoiceTurnOutcome;
      readonly errorCode?: string;
    };

export interface VoiceTurnResult {
  readonly id: string;
  readonly outcome: VoiceTurnOutcome;
  readonly generatedText: string;
  readonly acknowledgedText: string;
  readonly heardText: string;
  readonly acknowledgementConfidence: AcknowledgementConfidence;
  readonly emittedSegments: readonly SpeechSegment[];
  readonly diagnostics: readonly SpeechDiagnostic[];
  readonly interruption?: VoiceTurnInterruption;
  readonly error?: VoicePipelineError;
  readonly metrics: VoiceTurnMetrics;
}

export interface VoiceTurn {
  readonly id: string;
  /** Aborted on interruption or failure. Share it with synthesis and playback adapters. */
  readonly signal: AbortSignal;
  readonly events: AsyncIterable<VoiceTurnEvent>;
  readonly result: Promise<VoiceTurnResult>;
  acknowledgePlayback(acknowledgement: PlaybackAcknowledgement): void;
  interrupt(interruption: VoiceTurnInterruption): void;
  /** Report a synthesis or playback failure while the turn is active. */
  failPlayback(cause: unknown): void;
  /** Flushes pending normalized text at the best current boundary. */
  flushSpeech(): void;
  recordStage(marker: import('../telemetry/types').StageMarker): void;
}

export interface VoicePipeline {
  readonly clock: VoiceClock;
  startTurn(options: StartVoiceTurnOptions): VoiceTurn;
  getMetrics(): readonly VoiceTurnMetrics[];
  clearMetrics(): void;
  readonly activeTurnCount: number;
}
