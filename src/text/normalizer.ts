import { VoicePipelineError } from '../errors';
import { graphemeLength, sliceGraphemes } from './graphemes';
import type {
  NormalizeSpeechOptions,
  SpeechDiagnostic,
  SpeechTextInput,
  SpeechTextTransform,
} from './types';

const DEFAULT_MAX_PENDING_CHARS = 4_096;
const URL_PREFIX = /^(?:https?:\/\/|www\.)/iu;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+[.!?,;:]?$/u;
const TRAILING_SPEECH_PUNCTUATION = /[.!?,;:]+$/u;

type ParserMode = 'plain' | 'fence' | 'label' | 'after-label' | 'destination' | 'discard-token';

function stripOpeningDelimiters(token: string): string {
  return token.replace(/^[([{<'‘“"*_~]+/u, '');
}

function isUrlOrEmailToken(token: string): boolean {
  const candidate = stripOpeningDelimiters(token);
  return URL_PREFIX.test(candidate) || candidate.includes('@');
}

/** Incremental, chunk-boundary-independent speech text parser. */
export class IncrementalSpeechNormalizer {
  private readonly maxPendingChars: number;
  private readonly onDiagnostic: ((diagnostic: SpeechDiagnostic) => void) | undefined;
  private mode: ParserMode = 'plain';
  private token = '';
  private tokenCodePoints = 0;
  private nextTokenCheck: number;
  private construct = '';
  private constructCodePoints = 0;
  private image = false;
  private destinationDepth = 0;
  private fenceTicks = 0;
  private discardedInConstruct = 0;
  private pendingSpace = false;
  private emittedContent = false;
  private output: string[] = [];

  constructor(options: NormalizeSpeechOptions = {}) {
    this.maxPendingChars = options.maxPendingChars ?? DEFAULT_MAX_PENDING_CHARS;
    this.nextTokenCheck = this.maxPendingChars;
    this.onDiagnostic = options.onDiagnostic;

    if (!Number.isInteger(this.maxPendingChars) || this.maxPendingChars < 32) {
      throw new VoicePipelineError(
        'maxPendingChars must be an integer of at least 32',
        'VOICE_TEXT_INVALID_CONFIG'
      );
    }
  }

  write(chunk: string): string {
    this.output = [];
    for (const character of chunk) this.processCharacter(character);
    return this.output.join('');
  }

  end(): string {
    this.output = [];

    if (this.mode === 'plain' || this.mode === 'discard-token') {
      if (this.mode === 'plain') this.flushToken();
    } else if (this.mode === 'fence') {
      this.reportUnclosed('code-fence', this.discardedInConstruct);
    } else if (this.mode === 'label' || this.mode === 'after-label') {
      if (!this.image) this.emit(this.normalizeToken(this.construct));
      this.reportUnclosed(this.image ? 'image' : 'link', this.construct.length);
    } else if (this.mode === 'destination') {
      if (!this.image) this.emit(this.normalizeToken(this.construct));
      this.reportUnclosed(this.image ? 'image' : 'link', this.discardedInConstruct);
    }

    this.mode = 'plain';
    this.token = '';
    this.construct = '';
    this.pendingSpace = false;
    return this.output.join('');
  }

  private processCharacter(character: string): void {
    switch (this.mode) {
      case 'fence':
        this.processFence(character);
        return;
      case 'label':
        this.processLabel(character);
        return;
      case 'after-label':
        this.processAfterLabel(character);
        return;
      case 'destination':
        this.processDestination(character);
        return;
      case 'discard-token':
        if (/\s/u.test(character)) {
          this.mode = 'plain';
          this.pendingSpace = this.emittedContent;
        }
        return;
      case 'plain':
        this.processPlain(character);
    }
  }

  private processPlain(character: string): void {
    if (/\s/u.test(character)) {
      this.flushToken();
      this.pendingSpace = this.emittedContent;
      return;
    }

    if (character === '[') {
      const isImage = this.token.endsWith('!');
      if (isImage) this.token = this.token.slice(0, -1);
      this.flushToken();
      this.mode = 'label';
      this.image = isImage;
      this.construct = '';
      this.constructCodePoints = 0;
      return;
    }

    this.token += character;
    this.tokenCodePoints++;
    if (this.token.endsWith('```')) {
      this.token = this.token.slice(0, -3);
      this.flushToken();
      this.mode = 'fence';
      this.fenceTicks = 0;
      this.discardedInConstruct = 0;
      return;
    }

    // Keep dots pending until whitespace or EOF. A dot can belong to a
    // decimal, a www prefix, or an email address.
    if (/[?。！？]/u.test(character) && !isUrlOrEmailToken(this.token)) {
      this.flushToken();
      return;
    }

    if (this.tokenCodePoints > this.nextTokenCheck) this.handlePlainOverflow();
  }

  private processFence(character: string): void {
    this.discardedInConstruct++;
    if (character === '`') {
      this.fenceTicks++;
      if (this.fenceTicks === 3) {
        this.mode = 'plain';
        this.fenceTicks = 0;
        this.discardedInConstruct = 0;
        this.pendingSpace = this.emittedContent;
      }
    } else {
      this.fenceTicks = 0;
    }

    if (this.discardedInConstruct >= this.maxPendingChars) {
      this.reportLimit('code-fence', this.discardedInConstruct);
      this.discardedInConstruct = 0;
    }
  }

  private processLabel(character: string): void {
    if (character === ']') {
      this.mode = 'after-label';
      return;
    }
    this.construct += character;
    if (++this.constructCodePoints > this.maxPendingChars) {
      if (!this.image) this.emit(this.normalizeToken(this.construct));
      this.reportLimit(this.image ? 'image' : 'link', this.construct.length);
      this.construct = '';
      this.constructCodePoints = 0;
    }
  }

  private processAfterLabel(character: string): void {
    if (character === '(') {
      this.mode = 'destination';
      this.destinationDepth = 1;
      this.discardedInConstruct = 0;
      return;
    }

    if (!this.image) this.emit(this.normalizeToken(this.construct));
    this.construct = '';
    this.mode = 'plain';
    this.processPlain(character);
  }

  private processDestination(character: string): void {
    this.discardedInConstruct++;
    if (character === '(') this.destinationDepth++;
    if (character === ')') {
      this.destinationDepth--;
      if (this.destinationDepth === 0) {
        if (!this.image) this.emit(this.normalizeToken(this.construct));
        this.construct = '';
        this.mode = 'plain';
        this.discardedInConstruct = 0;
        return;
      }
    }

    if (this.discardedInConstruct >= this.maxPendingChars) {
      this.reportLimit(this.image ? 'image' : 'link', this.discardedInConstruct);
      this.discardedInConstruct = 0;
    }
  }

  private flushToken(): void {
    if (this.token) this.emit(this.normalizeToken(this.token));
    this.resetToken();
  }

  private resetToken(): void {
    this.token = '';
    this.tokenCodePoints = 0;
    this.nextTokenCheck = this.maxPendingChars;
  }

  private normalizeToken(token: string): string {
    if (!token) return '';

    const constructCandidate = stripOpeningDelimiters(token.replaceAll('\x60', '')).replace(
      /[)\]}>"'’”*_~]+(?=[.!?,;:]*$)/u,
      ''
    );
    if (URL_PREFIX.test(constructCandidate) || EMAIL.test(constructCandidate)) {
      const punctuation = constructCandidate.match(TRAILING_SPEECH_PUNCTUATION)?.[0] ?? '';
      return punctuation ? (punctuation.at(-1) ?? '') : '';
    }

    if (/^(?:#{1,6}|[-+*>])$/u.test(token)) return '';

    return token
      .replace(/\*\*|__|~~|`/gu, '')
      .replace(/^\*+(?=\p{L})/u, '')
      .replace(/(?<=\p{L})\*+(?=\p{P}*$)/u, '')
      .replace(/^_+(?=\p{L})/u, '')
      .replace(/(?<=\p{L})_+(?=\p{P}*$)/u, '');
  }

  private emit(text: string): void {
    if (!text) return;
    if (
      this.pendingSpace &&
      this.emittedContent &&
      !/^\s/u.test(text) &&
      !/^[.!?,;:。！？]/u.test(text)
    ) {
      this.output.push(' ');
    }
    this.output.push(text);
    this.pendingSpace = false;
    this.emittedContent = true;
  }

  private handlePlainOverflow(): void {
    if (isUrlOrEmailToken(this.token)) {
      this.reportLimit('url', this.token.length);
      this.resetToken();
      this.mode = 'discard-token';
      return;
    }

    const graphemes = graphemeLength(this.token);
    if (graphemes === 1 && this.tokenCodePoints <= this.maxPendingChars * 4) {
      // A combining sequence can span many code points. Check again only
      // when it reaches the hard guard, even if it is still a single cluster.
      this.nextTokenCheck = this.maxPendingChars * 4;
      return;
    }
    const count = Math.min(Math.max(1, graphemes - 1), this.maxPendingChars);
    const safe = sliceGraphemes(this.token, 0, count);
    this.emit(this.normalizeToken(safe));
    this.token = this.token.slice(safe.length);
    this.tokenCodePoints = Array.from(this.token).length;
    this.nextTokenCheck = this.maxPendingChars;
    this.reportLimit('plain', 0);
  }

  private reportLimit(construct: SpeechDiagnostic['construct'], discardedCharacters: number): void {
    this.onDiagnostic?.({
      code: 'text.buffer.limit',
      message: `Speech text exceeded the ${this.maxPendingChars}-character pending-text limit`,
      discardedCharacters,
      construct,
    });
  }

  private reportUnclosed(
    construct: Exclude<SpeechDiagnostic['construct'], 'plain' | 'url'>,
    discardedCharacters: number
  ): void {
    this.onDiagnostic?.({
      code: 'text.unclosed-construct',
      message: `Source ended inside an unclosed ${construct}`,
      discardedCharacters,
      construct,
    });
  }
}

function applySyncTransforms(text: string, transforms: readonly SpeechTextTransform[]): string {
  let result = text;
  for (const transform of transforms) {
    const next = transform(result, { final: true });
    if (typeof next !== 'string') {
      void Promise.resolve(next).catch(() => {});
      throw new VoicePipelineError(
        'An asynchronous text transform was used with normalizeForSpeech(); use normalizeSpeechStream() instead',
        'VOICE_TEXT_ASYNC_TRANSFORM'
      );
    }
    result = next;
  }
  return result;
}

export function normalizeForSpeech(text: string, options: NormalizeSpeechOptions = {}): string {
  const normalizer = new IncrementalSpeechNormalizer(options);
  const normalized = normalizer.write(text) + normalizer.end();
  return applySyncTransforms(normalized, options.transforms ?? []);
}

export async function* normalizeSpeechStream(
  input: SpeechTextInput,
  options: NormalizeSpeechOptions = {},
  signal?: AbortSignal
): AsyncIterable<string> {
  const normalizer = new IncrementalSpeechNormalizer(options);
  const transforms = options.transforms ?? [];

  for await (const chunk of toAsyncIterable(input, signal)) {
    let normalized = normalizer.write(chunk);
    for (const transform of transforms) {
      if (signal?.aborted) return;
      normalized = await transform(normalized, { final: false, ...(signal ? { signal } : {}) });
    }
    if (normalized) yield normalized;
  }

  if (signal?.aborted) return;
  let final = normalizer.end();
  for (const transform of transforms) {
    if (signal?.aborted) return;
    final = await transform(final, { final: true, ...(signal ? { signal } : {}) });
  }
  if (final) yield final;
}

async function* toAsyncIterable(
  input: SpeechTextInput,
  signal?: AbortSignal
): AsyncIterable<string> {
  const reader =
    typeof (input as ReadableStream<string>).getReader === 'function'
      ? (input as ReadableStream<string>).getReader()
      : undefined;
  const iterator = reader ? undefined : (input as AsyncIterable<string>)[Symbol.asyncIterator]();
  let finished = false;

  const cancel = () => {
    if (finished) return;
    finished = true;
    try {
      const cleanup = reader
        ? reader.cancel(signal?.reason ?? 'speech-text-consumer-cancelled')
        : iterator?.return?.();
      void Promise.resolve(cleanup).catch(() => {});
    } catch {
      // Local iteration can stop even if the provider rejects cancellation.
    }
  };

  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (signal?.aborted) cancel();
    while (!finished) {
      const next = reader ? await reader.read() : await iterator?.next();
      if (!next || next.done) {
        finished = true;
        return;
      }
      if (!finished) yield next.value;
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader?.releaseLock();
  }
}
