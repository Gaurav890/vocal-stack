# Operating Vocal Stack in production

Playback-aware completion, overall turn limits, and trace APIs are available in
`vocal-stack` 2.2.0 and later. Confirm your installed version with `npm ls vocal-stack`.
Parent cancellation, source-read deadlines, and `playVoiceTurn()` are staged for the next release.

## Connect the audio transport

The [browser playback starter](https://github.com/Gaurav890/vocal-stack/tree/main/examples/browser-playback)
puts the lifecycle below behind a small browser player. It plays audio locally, stops on
interruption, and feeds confirmed playback into the next scripted reply.

Give each response an opaque, unique turn ID. Pass the source's signal to the model request and
`turn.signal` to synthesis and playback. Keep the transport queue scoped to that turn ID and clear
it on abort. Check the signal before forwarding data that was already in flight. Audio the remote
transport has already buffered requires the transport's own stop or flush command.

```ts
import { createVoicePipeline, playVoiceTurn, type VoiceTextSource } from 'vocal-stack/turn';

const pipeline = createVoicePipeline({
  playback: { timeoutMs: 12_000 },
  limits: {
    sourceReadTimeoutMs: 3_000,
    timeoutMs: 20_000,
    maxQueuedEvents: 32,
    maxTextCodeUnits: 16_384,
  },
});

export async function runVoiceReply(
  source: VoiceTextSource,
  play: (text: string, signal: AbortSignal) => Promise<void>,
  sessionSignal: AbortSignal,
) {
  const turn = pipeline.startTurn({
    id: crypto.randomUUID(),
    source,
    signal: sessionSignal,
    abortReason: 'session-ended',
  });
  return playVoiceTurn(turn, (segment, signal) => play(segment.text, signal));
}
```

The player resolves only once the whole segment has played and stops active audio when the signal
aborts. The helper returns even if the player is still waiting. When you detect barge-in, call
`turn.interrupt({ reason: 'barge-in' })`. Use [the complete
quickstart](https://github.com/Gaurav890/vocal-stack/blob/main/examples/v2-quickstart.ts) for an
executable example, or see the [2.2.0 guide](https://github.com/Gaurav890/vocal-stack/blob/v2.2.0/docs/PRODUCTION.md)
for an installed 2.2.0 package.

The helper plays one segment at a time. For a streaming synthesis socket, submit segments as they
arrive and handle `speech.ended` to flush the provider's input. Record playback progress from the
audio transport in a separate listener so the final acknowledgement can arrive while the event
iterator waits. TTS acceptance and bytes received establish synthesis progress. Record played
characters only from playback progress you can map to segment graphemes. If alignment is unknown,
acknowledge less. The resulting `heardText` describes confirmed playback according to that
transport and is suitable for rebuilding the next turn's conversation history.

If your transport can report a final played offset synchronously, apply it before calling
`turn.interrupt({ reason: 'barge-in' })`. Otherwise retain the last confirmed position and handle
any later provider reconciliation in the application. Keep tool execution and writes on their
own lifecycle and reconcile their operation status before retrying.

For phone calls, the [Twilio Media Streams recipe](https://github.com/Gaurav890/vocal-stack/tree/main/recipes/twilio-media-streams)
shows how to confirm a segment with a playback mark, clear queued audio, and ignore old marks
after an interruption. Apply the same turn ownership rule to browser player callbacks.

## Bound each turn

The example thresholds are starting values. Measure playback drain time, queue depth, and response
length under your actual load before choosing production limits. Enforce session admission and a
concurrency cap in the application.

| Setting | What the caller sees |
| --- | --- |
| `playback.timeoutMs` | `speech.ended` signals that all segments were emitted. A completed turn waits for all acknowledgements. If any are missing by the deadline after the source ends, the result fails with `VOICE_PLAYBACK_TIMEOUT`. |
| `limits.timeoutMs` | `VOICE_TURN_TIMEOUT` if the turn exceeds its overall deadline, including time spent synthesizing or playing. |
| `limits.sourceReadTimeoutMs` | `VOICE_SOURCE_READ_TIMEOUT` when an iterator or reader stops responding. The budget restarts for each read. An empty delta is still a read. |
| `limits.maxQueuedEvents` | `VOICE_TURN_QUEUE_LIMIT` if the consumer falls behind. The queued events are discarded and the adapter signal aborts. |
| `limits.maxTextCodeUnits` | `VOICE_TURN_TEXT_LIMIT` when received or transformed text crosses its separate size budget. |
| `turn.failPlayback(cause)` | `VOICE_PLAYBACK_FAILED` with the original cause. Preserve the safe error code for retry decisions and keep the cause in restricted diagnostics. |

Leaving `playback` unspecified preserves source-completion behavior. Late acknowledgements from
successful legacy turns can update the result object after the terminal event. A sink that has
already serialized those metrics will retain its earlier snapshot. Use playback-aware completion
when final acknowledgement totals must match the single terminal metrics event. For first-audio
latency, record `playback: first-output` at the first known played frame.

On failure, inspect `outcome`, `error.code`, and `heardText`. Clean up old audio before retrying an
eligible read-only action. Start a fresh turn with a new ID. For tool actions that may have
committed, verify the underlying operation before issuing it again.

A playback deadline starts at the end of the text stream. Set its budget for the remaining
audio duration plus provider and transport delays. Track the source-read time, time to first
audible output, interruption-to-stop delay, and confirmed playback separately.

## Trace and telemetry data

- Keep production telemetry and traces metadata-only by default. Use opaque turn IDs, operation
  IDs, stage names, error codes, and interruption reasons. Those fields can still identify users
  if populated with user data.
- Generic trace sinks receive speech-free event metadata. A recorder in `redacted` or `full` mode,
  or a custom sink with `captureContent: true`, receives both generated and normalized speech.
  Treat those sinks, upload paths, and error handlers as sensitive.
- The recorder retains bounded completed history and event counts. Cap concurrent active turns
  separately. Export within your incident retention window and keep trace files access controlled.
- Metadata can be inspected without speech. For exact replay, use a synthetic text-bearing fixture
  or approved incident trace with comparable grapheme positions and segment boundaries. An email
  address or secret can span multiple deltas. A regex applied to individual chunks can miss it.
- Apply size limits before parsing trace files from outside the service. The browser demo accepts
  up to 2 MB. Run replay locally and review the output before adding a trace to a test repository.

## Roll out and review

1. Test and pin a packed version. Run `npm run check` and `npm run test:browser`. Run the three
   complete, interrupted, and failed scenarios plus a trace export and replay.
2. Exercise your actual model, TTS, and audio transport in staging. Verify that the player stops
   during an in-flight segment, that late provider audio is discarded, and that a reconnect or
   source timeout releases resources. The inspector uses simulated playback. The browser
   starter exercises a real player with prerecorded fixture audio.
3. Give one integration owner the rollout and incident response. Start with a small traffic
   cohort. Compare failures by stable error code, provider first-output latency, and acknowledged
   characters against baseline. Track audio overlap after barge-in through the transport.
4. Roll back by restoring the previous pinned package and lockfile and redeploying the previously
   verified build. Rehearse that in staging. Expand after the integration owner has reviewed the
   canary evidence and can confirm that rollback works.
