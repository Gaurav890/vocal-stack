---
"vocal-stack": minor
---

Add parent-signal cancellation, a per-read source deadline with the `VOICE_SOURCE_READ_TIMEOUT`
error code, and `playVoiceTurn()` for sequential playback with acknowledgement and prompt
interruption. Add a Twilio Media Streams recipe that preserves confirmed speech across barge-in.
