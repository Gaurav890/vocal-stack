# Interactive v2 reliability demo

Run `npm ci` and `npm run demo` from the repository root. Open the localhost address printed
by Vite. The demo uses synthetic text, simulated playback, and the local library build.

```text
model deltas → normalizer → segmenter → simulated playback → acknowledgement
```

1. Choose **Run complete turn** to see speech segments and confirmed playback.
2. Start it again. After the first acknowledgement, choose **Interrupt for barge-in**. Compare the
   raw model output with the confirmed prefix.
3. Choose **Simulate model stall** or **Simulate playback timeout**. The result identifies which
   deadline expired and shows the speech confirmed before it. Start another turn to confirm recovery.
4. Choose **Download metadata** for a speech-free JSON export. **Download trace** includes the
   built-in synthetic text so you can use **Upload trace** and **Replay last trace**. The replay
   compares outcome, error code, segment text and boundaries, and acknowledged character count.

Playwright runs these paths in Chromium, Firefox, and WebKit. For an application with a real
provider or media transport, use the [production integration guide](../../docs/PRODUCTION.md).
