export const TURN_STOPPED = Symbol('turn-stopped');

export function cancellable<T>(work: Promise<T>): {
  readonly result: Promise<T | typeof TURN_STOPPED>;
  stop(): void;
} {
  let resolveResult: ((value: T | typeof TURN_STOPPED) => void) | undefined;
  let rejectResult: ((error: unknown) => void) | undefined;
  const result = new Promise<T | typeof TURN_STOPPED>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  void work.then(
    (value) => resolveResult?.(value),
    (error: unknown) => rejectResult?.(error)
  );
  return {
    result,
    stop() {
      resolveResult?.(TURN_STOPPED);
      resolveResult = undefined;
      rejectResult = undefined;
    },
  };
}
