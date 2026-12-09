import { setTimeout as delay } from 'node:timers/promises';

export const LINES = {
  trail: 'The north trail is open.',
  weather: 'Rain is expected after noon, so pack a waterproof jacket.',
  resume: 'Here is the rest of the update.',
  maps: 'The visitor center has free trail maps.',
} as const;

export async function* streamReply(heardText: string, signal: AbortSignal) {
  // A model-backed app would pass the same playback-confirmed prefix in its history.
  const reply = heardText.includes(LINES.weather)
    ? [LINES.maps]
    : [heardText ? LINES.resume : LINES.trail, LINES.weather];
  for (const sentence of reply) {
    const midpoint = sentence.indexOf(' ', Math.floor(sentence.length / 2));
    yield sentence.slice(0, midpoint + 1);
    await delay(75, undefined, { signal });
    yield `${sentence.slice(midpoint + 1)} `;
  }
}
