---
"vocal-stack": minor
---

Add opt-in playback-aware turn completion, a shared abort signal, explicit playback failure handling,
and configurable turn deadlines and buffer limits. Discard queued output after interruption or
failure. Custom trace sinks now receive metadata by default. Set `captureContent: true` explicitly
if a custom sink needs speech. Bound stored trace text and retained stage metrics. Improve trace
replay and streaming text normalization, and release legacy flow iterators and auditor IDs when
consumers stop early.
