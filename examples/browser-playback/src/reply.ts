export const LINES = {
  trail: 'The north trail is open.',
  weather: 'Rain is expected after noon, so pack a waterproof jacket.',
  resume: 'Here is the rest of the update.',
  maps: 'The visitor center has free trail maps.',
} as const;

function waitForDelta(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(finish, 75);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
  });
}

export async function* streamReply(heardText: string, signal: AbortSignal) {
  // A model-backed app would pass the same playback-confirmed prefix in its history.
  const reply = heardText.includes(LINES.weather)
    ? [LINES.maps]
    : [heardText ? LINES.resume : LINES.trail, LINES.weather];
  for (const sentence of reply) {
    if (signal.aborted) return;
    const midpoint = sentence.indexOf(' ', Math.floor(sentence.length / 2));
    yield sentence.slice(0, midpoint + 1);
    await waitForDelta(signal);
    if (signal.aborted) return;
    yield `${sentence.slice(midpoint + 1)} `;
  }
}
