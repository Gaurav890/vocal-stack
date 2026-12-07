# AI SDK + ElevenLabs

Pass the turn's `AbortSignal` into AI SDK `streamText`, then send only `speech.segment` events to
ElevenLabs. This lets barge-in cancel model generation and prevents arbitrary model deltas from
becoming TTS boundaries.

```ts
const turn = pipeline.startTurn({
  id: crypto.randomUUID(),
  source: sourceFromAiSdk(model, prompt),
});

await sendSegmentsToElevenLabs(turn, elevenLabsSocket);
```

Use `createVoicePipeline({ playback: { timeoutMs: 3_000 } })` for playback-aware completion. Connect
the socket's audio receiver and the player before starting the turn. The player calls
`turn.acknowledgePlayback(...)` after it confirms playback. The adapter should stop and clear old
audio on `turn.signal` and ignore late audio for that turn ID.

The sender uses `speech.ended` to send the empty-text message after the last segment. The receiver
can then drain final audio while the turn waits for playback. Interruption or failure closes the
socket without sending an end-of-input flush. The application owns the audio receiver, alignment,
and playback queue. This recipe assumes one initialized socket per turn.

Reference: [ElevenLabs realtime TTS](https://elevenlabs.io/docs/eleven-api/guides/how-to/websockets/realtime-tts).
