# Twilio Media Streams playback

Use this recipe when a TypeScript voice agent sends audio over a bidirectional Twilio Media
Stream. Each reply starts a Vocal Stack turn. The recipe sends one segment of audio and a
unique `mark`. It records that segment as heard when Twilio returns the matching mark.
Use `vocal-stack@2.2.0` or later with playback-aware completion enabled.

Provide an authenticated bidirectional stream, an ordered socket writer, and a TTS callback
that returns base64-encoded raw mono 8 kHz μ-law audio. Keep audio file headers out of the
payload. A slower synthesizer or network can leave gaps between segments. This one-segment
queue is a starting point for reliable acknowledgement. [Twilio media and mark messages](https://www.twilio.com/docs/voice/media-streams/websocket-messages#send-a-media-message)

```ts
import { createVoicePipeline } from 'vocal-stack/turn';
import { createTwilioPlayback } from './index.js';

const pipeline = createVoicePipeline({
  playback: { timeoutMs: 12_000 },
  limits: { timeoutMs: 20_000, maxTextCodeUnits: 8_192, maxQueuedEvents: 24 },
});

// Use the stream SID from Twilio's start event and route incoming marks to this instance.
const playback = createTwilioPlayback({
  streamSid,
  send: sendFrame,
  synthesize: synthesizeMulaw,
});

const turn = pipeline.startTurn({ id: crypto.randomUUID(), source: streamModelText });
const result = playback.play(turn);
```

- Forward parsed `mark` events to `playback.receiveMark(event)`. The adapter matches both the
  stream SID and the mark name. Unknown, duplicate, and previous-turn marks have no effect.
- On caller barge-in, call `turn.interrupt({ reason: 'barge-in' })`. The adapter invalidates
  the pending mark before sending `clear`. Twilio returns marks for discarded media as well
  as played media. [Twilio clear behavior](https://www.twilio.com/docs/voice/media-streams/websocket-messages#send-a-clear-message)
- On stream stop or disconnect, interrupt the active turn with `reason: 'call-ended'`.
  Give the synthesis callback the turn's signal so it can cancel its request. The turn
  settles even if synthesis ignores the signal.
- In the next model request, use `(await result).heardText` as the preceding assistant
  reply. The mark confirms the full segment. Preserve the previously confirmed prefix
  if the current segment was interrupted before its mark arrived.

Keep one playback routine per stream. If a socket write fails, close the failed stream and
create a new adapter for the next stream. Validate Twilio's request signature on the WebSocket
upgrade and handle the socket's asynchronous error and close events in your server.
[Twilio Media Streams connection requirements](https://www.twilio.com/docs/voice/media-streams)

## Verify the integration

Run `npm test -- recipes/twilio-media-streams/playback.test.ts` from the repository root.
The fixture uses a synthetic μ-law payload and tests mark ordering, clear echoes, disconnects,
missing acknowledgements, and send failures. In staging, also interrupt a real call mid-sentence
and compare the preserved text with what the caller heard.
