# Deepgram Flux interruption

Use `fluxPipeline` to preserve source whitespace and forward normalized deltas without sentence
buffering. Pass a source factory that gives your model the turn signal. The pipeline calls
`return()` on its upstream iterator when it cancels. Attach `bindFluxCancellation()` to the turn
as soon as it starts. Use its callback to stop and clear local playback and send Flux's
`Interrupt` message.
Supply the confirmed playback offset in milliseconds from the start of the Flux TTS session when
available. Use the provider's interruption result to reconcile conversation history.

The callback runs on turn failure as well as interruption. Keep it idempotent and give each turn
its own routing ID so late audio is discarded.

Reference: [Deepgram Flux voice-agent integration](https://developers.deepgram.com/docs/flux-tts/voice-agent).
