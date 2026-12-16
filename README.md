# Vocal Stack

**Turn streamed model text into speech segments, stop a turn on barge-in, and track what playback confirmed.**

Vocal Stack is a provider-neutral TypeScript library for voice agents. Use it with your existing
model, text-to-speech (TTS) provider, and audio transport. It ships ESM and CommonJS, supports
Node.js 22+ and modern browsers, and has zero runtime dependencies.

[![npm version](https://img.shields.io/npm/v/vocal-stack)](https://www.npmjs.com/package/vocal-stack)
[![CI](https://github.com/Gaurav890/vocal-stack/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Gaurav890/vocal-stack/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/npm/l/vocal-stack)](https://github.com/Gaurav890/vocal-stack/blob/main/LICENSE)

[Quick start](#quick-start) · [Try in browser](https://gaurav890.github.io/vocal-stack/) · [Production guide](https://github.com/Gaurav890/vocal-stack/blob/main/docs/PRODUCTION.md) · [Star on GitHub](https://github.com/Gaurav890/vocal-stack)

## Quick start

Install the package in a Node.js 22+ project, or start in an empty directory.

```sh
npm install vocal-stack
```

Save the example as `voice-demo.mjs` and run `node voice-demo.mjs`. It uses synthetic text and
simulates playback acknowledgements.

<!-- ci:run quickstart -->
```js
import { countSpeechCharacters } from 'vocal-stack/text';
import { createVoicePipeline } from 'vocal-stack/turn';

const pipeline = createVoicePipeline({ playback: { timeoutMs: 2_000 } });
const turn = pipeline.startTurn({
  id: 'first-turn',
  source: async function* () {
    yield 'Read [the ';
    yield 'guide](https://example.com) before continuing.';
  },
});

for await (const event of turn.events) {
  if (event.type !== 'speech.segment') continue;

  // Simulate a player confirming that it finished this segment.
  turn.acknowledgePlayback({
    segmentId: event.segment.id,
    charactersPlayed: countSpeechCharacters(event.segment.text),
  });
}

const { outcome, heardText } = await turn.result;
console.log(outcome);
console.log(heardText);
```

```text
completed
Read the guide before continuing.
```

For real audio, give your synthesis and playback code `turn.signal`, then acknowledge characters
as the player confirms them. On barge-in, call `turn.interrupt({ reason: 'barge-in' })` and stop or
clear the transport's audio for that turn. The library discards undelivered speech events and
preserves the confirmed playback prefix. [Production integration guide](https://github.com/Gaurav890/vocal-stack/blob/main/docs/PRODUCTION.md)

## Try the demo

**Hear a reply and interrupt it.** Play a sample reply, interrupt the second sentence, and start
a new turn to see the playback-confirmed history. The hosted demo requires no setup or API key.
The local TypeScript starter also supports ElevenLabs with a server-side key.
[Try in browser](https://gaurav890.github.io/vocal-stack/) ·
[Run the starter locally](https://github.com/Gaurav890/vocal-stack/tree/main/examples/browser-playback)

**Inspect a turn.** The inspector uses synthetic input and simulated playback. Use it to explore
streaming, interruption, model stalls, playback timeouts, and trace replay.
[Open the turn inspector](https://gaurav890.github.io/vocal-stack/inspect/)

**Barge-in.** The model generated 116 characters before interruption. Playback confirmed 58, and
the turn retains that confirmed prefix.

![Interrupted Vocal Stack turn showing 116 generated characters and 58 acknowledged characters](.github/assets/vocal-stack-02-interruption.png)

<details>
<summary>Successful streaming turn</summary>

Raw model deltas become normalized speech segments. The turn completes after the simulated player
acknowledges every segment.

![Completed turn showing raw model deltas, speech segments, and confirmed heard text](.github/assets/vocal-stack-01-live-turn.png)

</details>

<details>
<summary>Playback timeout</summary>

The source finishes while acknowledgements are missing. The turn reports `VOICE_PLAYBACK_TIMEOUT`
and keeps the text confirmed before the timeout.

![Failed turn showing the playback timeout error and the prefix confirmed before failure](.github/assets/vocal-stack-03-failure-state.png)

</details>

<details>
<summary>Trace export and replay</summary>

The metadata export omits speech text. A separate file with synthetic text reproduces the completed
turn with a virtual clock. The replay reports matching playback and zero pending timers.

![Trace panel showing a speech-free metadata export and a matching synthetic replay with zero pending timers](.github/assets/vocal-stack-04-trace-replay.png)

</details>

Run the inspector from a repository checkout. Use Node.js 24 for the development toolchain.

```sh
npm ci
npm run demo
```

Open the address Vite prints. [Demo walkthrough](https://github.com/Gaurav890/vocal-stack/tree/main/stackblitz-demos/03-full-pipeline)

## What can I use?

| Entry point | Use it to |
| --- | --- |
| `vocal-stack/text` | Normalize streamed text and emit speech-friendly segments. |
| `vocal-stack/turn` | Cancel a turn, enforce deadlines, and track confirmed playback. |
| `vocal-stack/telemetry` | Measure provider stages, time to first output, and terminal outcomes. |
| `vocal-stack/testing` | Reproduce interruptions and timeouts with a virtual clock. |
| `vocal-stack/trace` | Record and export versioned turn timelines. |

Use `generatedText` to inspect the source output and `heardText` to carry confirmed playback into
the next turn. Trace recording stores timing and counts by default. Use `scenarioFromTrace()` from
`vocal-stack/testing` to replay a trace that includes speech, such as a synthetic test fixture.
[Trace privacy guidance](https://github.com/Gaurav890/vocal-stack/blob/main/docs/PRODUCTION.md#trace-and-telemetry-data)

## Integrate with your stack

| If you're building | Start here |
| --- | --- |
| A browser voice app | Play and interrupt audio, then carry confirmed speech into the next turn. [Browser starter](https://github.com/Gaurav890/vocal-stack/tree/main/examples/browser-playback) |
| A phone agent | Confirm playback from call events and clear queued audio on barge-in. [Twilio Media Streams recipe](https://github.com/Gaurav890/vocal-stack/tree/main/recipes/twilio-media-streams) |
| A custom model and TTS pipeline | Forward speech segments into streaming synthesis and propagate cancellation upstream. [AI SDK and ElevenLabs recipe](https://github.com/Gaurav890/vocal-stack/tree/main/recipes/ai-sdk-elevenlabs) |
| An existing voice stack | Record provider timing and lifecycle events. [Provider recipes](https://github.com/Gaurav890/vocal-stack/tree/main/recipes) |

[Production guide](https://github.com/Gaurav890/vocal-stack/blob/main/docs/PRODUCTION.md) ·
[API reference](https://github.com/Gaurav890/vocal-stack/blob/main/docs/API.md) ·
[v1 migration](https://github.com/Gaurav890/vocal-stack/blob/main/docs/MIGRATION.md)

## Overview video

![Vocal Stack overview poster](https://raw.githubusercontent.com/Gaurav890/vocal-stack/main/.github/assets/vocal-stack-overview.jpg)

https://github.com/user-attachments/assets/ad7e6b0c-5196-4a7b-bf30-2d86a5dad50c

[Watch video](https://github.com/user-attachments/assets/ad7e6b0c-5196-4a7b-bf30-2d86a5dad50c) · [Download MP4](https://github.com/Gaurav890/vocal-stack/blob/main/.github/assets/vocal-stack-overview.mp4?raw=true)

## Feedback and contributions

Share which provider and audio transport you use, roughly how long your first working turn took,
and where you got stuck. [Share integration feedback](https://github.com/Gaurav890/vocal-stack/issues/new?template=integration-feedback.yml)

[Contributing](https://github.com/Gaurav890/vocal-stack/blob/main/CONTRIBUTING.md) · [Roadmap](https://github.com/Gaurav890/vocal-stack/blob/main/ROADMAP.md) · [Changelog](https://github.com/Gaurav890/vocal-stack/blob/main/CHANGELOG.md) · [Security](https://github.com/Gaurav890/vocal-stack/blob/main/SECURITY.md) · [MIT license](https://github.com/Gaurav890/vocal-stack/blob/main/LICENSE)
