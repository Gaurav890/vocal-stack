# Browser playback starter

Play an audible reply in the browser, interrupt it, and see which text the next turn receives.
This standalone TypeScript example uses the published `vocal-stack@2.2.0`. Use Node.js 24 or newer.

[Try the key-free browser demo](https://gaurav890.github.io/vocal-stack/) or run the local starter
below to see the WebSocket transport and use ElevenLabs synthesis.

```sh
cd examples/browser-playback
npm ci
npm start
```

Open `http://127.0.0.1:4174` or use the address printed by the server if you set `PORT`.
Select **Play reply**, wait for **Playing segment 2**, then select **Interrupt**.
**Generated text** shows both sentences. **Confirmed playback** shows the first. Select
**Play reply** again to see this prefix in **History used in this turn**. The scripted reply then
resumes the update. Reload the page to reset the session.

## Try your ElevenLabs voice

Fixture mode is the default and works offline after installation. To send the same synthetic
sentences to ElevenLabs, copy `.env.example` to `.env`, set `ELEVENLABS_API_KEY` and
`ELEVENLABS_VOICE_ID`, and restart with `npm start`. The server reads the credentials and sends a
synthesis request per speech segment to the [ElevenLabs streaming endpoint](https://elevenlabs.io/docs/api-reference/text-to-speech/stream).
Those requests use your account's quota.

The server binds to loopback, serves a fixed list of browser assets, and accepts WebSockets from
the same origin. Keep this example local. A deployed version needs authenticated sessions and
per-user usage limits. The bundled audio clips contain the synthetic sentences in `src/reply.ts`.

## Adapt the playback loop

1. [Reply source](src/reply.ts) streams scripted deltas. Replace it with a model stream and pass
   the playback-confirmed history and abort signal when you create the request.
2. [Turn and session](src/session.ts) forwards each speech segment to synthesis. It assigns audio
   to a turn and segment ID, and accepts acknowledgements in the order the clips were sent.
3. [Synthesis](src/synthesis.ts) produces one complete audio clip per segment. This makes playback
   confirmation straightforward and adds a clip buffer before playback. For chunk-by-chunk
   synthesis and alignment, see the [streaming TTS recipe](../../recipes/ai-sdk-elevenlabs).
4. [Browser player](src/player.ts) queues each clip and acknowledges its natural end. **Interrupt**
   disconnects and stops active audio, clears the queue, and tells the server to interrupt the
   turn. Both the decoder and the socket handler check that audio still belongs to the active turn.

The starter confirms whole segments. When interrupted mid-segment, it keeps the previous
confirmed prefix. A player with reliable alignment can report a partial segment in grapheme
units. A turn whose audio finished but whose acknowledgement never arrived ends with
`VOICE_PLAYBACK_TIMEOUT`. The next reply can still use the text confirmed before the timeout.
See the [production integration guide](../../docs/PRODUCTION.md) for playback and privacy details.

## Share an integration result

Record roughly how long it took to hear the first confirmed reply, whether interrupting segment
two stopped playback, and where you needed help. Share the result through the
[integration feedback form](https://github.com/Gaurav890/vocal-stack/issues/new?template=integration-feedback.yml).
