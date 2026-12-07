# Telemetry and OpenTelemetry

The core telemetry schema is intentionally generic. It records timing, lifecycle, counts, and
outcomes without prompts, transcripts, tool arguments, or speech text.

Use one monotonic clock for provider markers. Record `playback` with phase `first-output` when
the transport confirms that audio started playing. Received TTS bytes belong to the `tts` stage.
An acknowledgement with a positive `audioMs` can supply a later observation if you lack a first-frame
marker. Use playback-aware completion for terminal metrics that include the final acknowledgements.
The pipeline retains up to 256 stage measurements per turn by default. Configure
`telemetry.maxStageRecords` to change the budget. `droppedStageRecords` indicates that measurements
were skipped while the sink still received individual stage markers.

An OpenTelemetry sink can translate stable events into your chosen convention:

```ts
const sink = {
  record(event) {
    if (event.type === 'stage') {
      span.addEvent(`voice.${event.marker.stage}.${event.marker.phase}`, {
        'voice.turn.id': event.turnId,
        'voice.operation.id': event.marker.operationId,
      });
    } else {
      span.setAttributes({
        'voice.turn.outcome': event.metrics.outcome,
        'voice.chunk.count': event.metrics.chunkCount,
        'voice.segment.count': event.metrics.segmentCount,
      });
      span.end();
    }
  },
};
```

Treat the attribute names above as an application recipe, not a promise that they match evolving
GenAI semantic conventions. Review your telemetry backend's retention and access policies before
enabling any content capture outside this package.
