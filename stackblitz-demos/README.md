# Browser demos

Try `vocal-stack` in a browser without configuring a model, TTS provider, or API key.

## Start with the v2 reliability demo

Run the [interactive v2 demo](./03-full-pipeline) from the repository checkout.

The demo shows the complete provider-neutral path:

```text
model deltas → speech-safe segments → simulated TTS → playback acknowledgement
```

Run a complete turn, interrupt during playback, or simulate a missing acknowledgement. Compare
generated text with the confirmed prefix, export speech-free metadata, and replay a separate
synthetic text fixture locally.

## Available demos

| Demo | API | What it demonstrates |
| --- | --- | --- |
| [Interactive reliability pipeline](./03-full-pipeline) | v2 | Streaming normalization, barge-in, heard-text accounting, trace download, and deterministic replay |
| [Text sanitizer](./01-basic-sanitizer) | deprecated v1 compatibility | Configurable complete-string sanitization |
| [Flow controller](./02-flow-control) | deprecated v1 compatibility | Legacy stall detection and filler callbacks |

New integrations should use the v2 `/text`, `/turn`, `/telemetry`, and `/testing` entry points. The
legacy demos remain available to help existing v1 applications migrate.

## Run locally

```sh
npm ci
npm run demo
```

The repository validates every demo against a freshly packed local artifact. The v2 demo's complete
interrupted, failure, and trace replay paths run in the Chromium, Firefox, and WebKit matrix.

For provider integrations, see the [compile-checked recipes](../recipes). For the public API, see
the [API reference](../docs/API.md).
