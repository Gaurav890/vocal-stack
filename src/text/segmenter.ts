import { VoicePipelineError } from '../errors';
import { MAX_TIMER_DELAY_MS } from '../telemetry/clock';
import { codeUnitIndexAtGrapheme, graphemeLength, validateSpeechLocale } from './graphemes';
import { normalizeSpeechStream } from './normalizer';
import type {
  SpeechBoundary,
  SpeechSegment,
  SpeechSegmenterOptions,
  SpeechTextConfig,
  SpeechTextInput,
} from './types';

const DEFAULTS = {
  locale: 'en',
  mode: 'balanced',
  minChars: 24,
  targetChars: 120,
  maxChars: 240,
  maxWaitMs: 250,
  idPrefix: 'segment',
} as const;

export class SpeechSegmenter {
  private readonly options: Required<SpeechSegmenterOptions>;
  private buffer = '';
  private sequence = 0;

  constructor(options: SpeechSegmenterOptions = {}) {
    this.options = { ...DEFAULTS, ...options };
    try {
      validateSpeechLocale(this.options.locale);
    } catch (error) {
      throw new VoicePipelineError('Speech locale is invalid', 'VOICE_TEXT_INVALID_CONFIG', {
        cause: error,
      });
    }
    if (
      !['balanced', 'source'].includes(this.options.mode) ||
      !Number.isInteger(this.options.minChars) ||
      !Number.isInteger(this.options.targetChars) ||
      !Number.isInteger(this.options.maxChars) ||
      !Number.isFinite(this.options.maxWaitMs) ||
      this.options.minChars < 1 ||
      this.options.targetChars < this.options.minChars ||
      this.options.maxChars < this.options.targetChars ||
      this.options.maxWaitMs < 0 ||
      (this.options.maxWaitMs > MAX_TIMER_DELAY_MS &&
        this.options.maxWaitMs !== Number.MAX_SAFE_INTEGER)
    ) {
      throw new VoicePipelineError(
        'Text limits or speech mode are invalid',
        'VOICE_TEXT_INVALID_CONFIG'
      );
    }
  }

  get pendingText(): string {
    return this.buffer;
  }

  push(text: string): SpeechSegment[] {
    if (!text) return [];
    if (this.options.mode === 'source') return [this.createSegment(text, 'source', false)];

    this.buffer += text;
    return this.drainBalanced();
  }

  flushTimeout(): SpeechSegment[] {
    if (!this.buffer) return [];
    const wordBoundary = this.lastWhitespaceAtOrBefore(
      Math.min(graphemeLength(this.buffer, this.options.locale), this.options.maxChars)
    );
    const end = wordBoundary > 0 ? wordBoundary : this.buffer.length;
    return [this.take(end, 'timeout', false)];
  }

  finish(): SpeechSegment[] {
    if (!this.buffer) return [];
    return [this.take(this.buffer.length, 'flush', true)];
  }

  private drainBalanced(): SpeechSegment[] {
    const segments: SpeechSegment[] = [];
    while (this.buffer) {
      const limit = codeUnitIndexAtGrapheme(
        this.buffer,
        this.options.maxChars,
        this.options.locale
      );
      const window = this.buffer.slice(0, limit);
      const length = graphemeLength(window, this.options.locale);
      if (length < this.options.minChars) break;

      const sentence = this.findSentenceBoundary(window);
      if (sentence > 0) {
        segments.push(
          this.take(this.includeFollowingWhitespace(sentence, limit), 'sentence', false)
        );
        continue;
      }

      if (length >= this.options.targetChars) {
        const clause = this.findClauseBoundary(window);
        if (clause > 0) {
          segments.push(this.take(this.includeFollowingWhitespace(clause, limit), 'clause', false));
          continue;
        }
      }

      if (length < this.options.maxChars) break;

      const word = this.lastWhitespace(window);
      if (word > 0) {
        segments.push(this.take(word, 'word', false));
      } else {
        segments.push(this.take(limit, 'max-length', false));
      }
    }
    return segments;
  }

  private findSentenceBoundary(window: string): number {
    const expression = /(?:[.!?]+(?=["'’”)\]]*(?:\s|$))|[。！？]+)["'’”)\]]*/gu;
    for (const match of window.matchAll(expression)) {
      const end = (match.index ?? 0) + match[0].length;
      if (!/[。！？]/u.test(match[0]) && end === window.length && this.followedByNonWhitespace(end))
        continue;
      const length = graphemeLength(window.slice(0, end), this.options.locale);
      if (length >= this.options.minChars && length <= this.options.maxChars) {
        return end;
      }
    }
    return 0;
  }

  private findClauseBoundary(window: string): number {
    let bestEnd = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    const expression = /(?:[,;:](?=\s|$)|[，、；：—–])/gu;
    for (const match of window.matchAll(expression)) {
      const end = (match.index ?? 0) + match[0].length;
      if (/[,;:]/u.test(match[0]) && end === window.length && this.followedByNonWhitespace(end))
        continue;
      const length = graphemeLength(window.slice(0, end), this.options.locale);
      if (length >= this.options.minChars && length <= this.options.maxChars) {
        const distance = Math.abs(length - this.options.targetChars);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestEnd = end;
        }
      }
    }
    return bestEnd;
  }

  private lastWhitespaceAtOrBefore(graphemes: number): number {
    const limit = codeUnitIndexAtGrapheme(this.buffer, graphemes, this.options.locale);
    return this.lastWhitespace(this.buffer.slice(0, limit));
  }

  private followedByNonWhitespace(index: number): boolean {
    return /\S/u.test(this.buffer.charAt(index));
  }

  private lastWhitespace(window: string): number {
    let last = 0;
    for (const match of window.matchAll(/\s+/gu)) {
      last = (match.index ?? 0) + match[0].length;
    }
    return last;
  }

  private includeFollowingWhitespace(index: number, limit: number): number {
    const trailing = this.buffer.slice(index, limit).match(/^\s+/u)?.[0] ?? '';
    return index + trailing.length;
  }

  private take(end: number, boundary: SpeechBoundary, final: boolean): SpeechSegment {
    const text = this.buffer.slice(0, end);
    this.buffer = this.buffer.slice(end);
    return this.createSegment(text, boundary, final);
  }

  private createSegment(text: string, boundary: SpeechBoundary, final: boolean): SpeechSegment {
    const sequence = this.sequence++;
    return {
      id: `${this.options.idPrefix}-${sequence + 1}`,
      sequence,
      text,
      boundary,
      final,
    };
  }
}

export async function* segmentSpeechStream(
  input: SpeechTextInput,
  options: SpeechTextConfig = {}
): AsyncIterable<SpeechSegment> {
  const segmenter = new SpeechSegmenter(options);
  const controller = new AbortController();
  const source = normalizeSpeechStream(input, options, controller.signal)[Symbol.asyncIterator]();
  const maxWaitMs = options.maxWaitMs ?? 250;
  let pendingNext: Promise<IteratorResult<string>> | undefined;

  try {
    while (true) {
      pendingNext ??= source.next();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout =
        maxWaitMs !== Number.MAX_SAFE_INTEGER && segmenter.pendingText
          ? new Promise<'timeout'>((resolve) => {
              timer = setTimeout(resolve, maxWaitMs, 'timeout');
            })
          : undefined;
      const next = await (timeout ? Promise.race([pendingNext, timeout]) : pendingNext).finally(
        () => {
          if (timer !== undefined) clearTimeout(timer);
        }
      );

      if (next === 'timeout') {
        yield* segmenter.flushTimeout();
        continue;
      }

      pendingNext = undefined;
      if (next.done) break;
      yield* segmenter.push(next.value);
    }
    yield* segmenter.finish();
  } finally {
    controller.abort('speech-text-consumer-cancelled');
    void Promise.resolve(source.return?.()).catch(() => {});
  }
}
