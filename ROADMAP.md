# Public roadmap

`vocal-stack` 2.2.0 is the current stable release. It includes opt-in playback-aware completion,
turn deadlines, bounded event queues, metadata-only trace recording, and deterministic replay.
The priority now is helping developers reach a working integration with their own audio player.
See the [2.2.0 release](https://github.com/Gaurav890/vocal-stack/releases/tag/v2.2.0).

## Now

- Keep the zero-key README quickstart executable against the packed package in CI.
- Maintain the [key-free demos](https://gaurav890.github.io/vocal-stack/) for audible playback
  and trace replay.
- Use the [browser playback starter](examples/browser-playback) to dogfood the published package
  with a real TTS provider. The fixture suite exercises real browser playback, barge-in, late
  audio, and an acknowledgement timeout. Capture the same outcomes with live synthesis.
- Exercise the [Twilio playback recipe](recipes/twilio-media-streams) on a staging call. Measure
  how quickly barge-in stops queued audio and compare confirmed text with the caller's audio.
- Run the package in three external TypeScript voice projects and collect integration feedback.
  Use the first correctly cancelled reply with a confirmed playback prefix as a candidate
  integration milestone. Track the count of successful setups out of the pilots attempted,
  time to first confirmed playback, and where developers needed help.

## Next

- Automate the fresh-install smoke test for each public npm release. Explore trusted publishing
  with provenance and a maintainer approval step.
- Convert integration failures into small, synthetic scenarios or chunk-boundary fixtures.

## Later: feedback-driven capabilities

Potential work must be justified by multiple real integrations:

- Additional playback acknowledgement strategies for audio players with coarse progress events.
- More reusable failure and interruption scenarios.
- Additional generic telemetry exporters that preserve the content-free default.
- Segmentation policies for languages and providers not covered by current fixtures.

Keep provider SDKs in recipes and starters to preserve the dependency-free core.

## Ninety-day proof targets

- Three external working integrations with structured feedback.
- 250 monthly npm downloads and 15 GitHub stars.
- Three substantive external issues or discussions.
- One merged external code, documentation, scenario, or recipe contribution.

## Scope

Applications supply their own VAD, STT, TTS, audio transport, telephony, and model orchestration.
Vocal Stack owns text preparation, turn lifecycle, playback accounting, and replay.
