import type { AudioMessage, BrowserMessage, ServerMessage, TurnOutcome } from './protocol.js';

interface PlaybackTurn {
  id: string;
  queue: AudioMessage[];
  nextSequence: number;
  source?: AudioBufferSourceNode;
  decoding: boolean;
  stopped: boolean;
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

export function createPlayer(send: (message: BrowserMessage) => void) {
  let connected = false;
  const playButton = element<HTMLButtonElement>('play');
  const interruptButton = element<HTMLButtonElement>('interrupt');
  const status = element('status');
  const playback = element('playback');
  const generated = element('generated');
  const confirmed = element('confirmed');
  const history = element('history');

  const outcomes: Record<TurnOutcome, string> = {
    completed: 'Turn completed',
    interrupted: 'Turn interrupted',
    failed: 'Turn failed',
  };
  let active: PlaybackTurn | undefined;
  let audio: AudioContext | undefined;

  function stop(turn: PlaybackTurn) {
    turn.stopped = true;
    turn.queue.length = 0;
    if (turn.source) {
      turn.source.onended = null;
      turn.source.disconnect();
      turn.source.stop();
      turn.source = undefined;
    }
    playback.textContent = 'Idle';
    interruptButton.disabled = true;
  }

  function disposeAudio() {
    if (audio) void audio.close().catch(() => {});
    audio = undefined;
  }

  async function playNext(turn: PlaybackTurn, context: AudioContext) {
    if (turn.stopped || turn.source || turn.decoding) return;
    const clip = turn.queue.shift();
    if (!clip) return;

    turn.decoding = true;
    playback.textContent = `Preparing segment ${clip.sequence + 1}`;
    try {
      const bytes =
        typeof clip.data === 'string'
          ? Uint8Array.from(atob(clip.data), (character) => character.charCodeAt(0)).buffer
          : clip.data;
      const buffer = await context.decodeAudioData(bytes);
      if (active !== turn || turn.stopped) return;

      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        source.disconnect();
        if (turn.stopped || active !== turn || turn.source !== source) return;
        turn.source = undefined;
        send({ type: 'playback.ended', turnId: turn.id, segmentId: clip.segmentId });
        playback.textContent = 'Idle';
        void playNext(turn, context);
      };
      source.start();
      turn.source = source;
      playback.textContent = `Playing segment ${clip.sequence + 1}`;
    } catch {
      if (active === turn && !turn.stopped) {
        stop(turn);
        send({ type: 'playback.failed', turnId: turn.id });
      }
    } finally {
      turn.decoding = false;
    }
  }

  async function startPlayback() {
    playButton.disabled = true;
    status.textContent = 'Starting turn…';
    // Unlock audio inside the click handler before the server sends any clips.
    audio ??= new AudioContext();
    const context = audio;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        context.resume(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Audio could not start')), 4_000);
        }),
      ]);
    } catch (error) {
      disposeAudio();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  playButton.addEventListener('click', async () => {
    try {
      await startPlayback();
      send({ type: 'start' });
    } catch {
      if (!connected) return;
      status.textContent = 'Could not start browser audio. Try again.';
      playButton.disabled = false;
    }
  });

  interruptButton.addEventListener('click', () => {
    if (!active) return;
    stop(active);
    status.textContent = 'Stopping turn…';
    send({ type: 'interrupt', turnId: active.id });
  });

  function receive(message: ServerMessage) {
    if (message.type === 'ready') {
      connected = true;
      element('mode').textContent =
        message.mode === 'fixture' ? 'Sample audio' : 'ElevenLabs audio';
      status.textContent = 'Ready to play';
      playButton.disabled = false;
      return;
    }
    if (message.type === 'turn.started') {
      active = {
        id: message.turnId,
        queue: [],
        nextSequence: 0,
        decoding: false,
        stopped: false,
      };
      generated.textContent = '';
      confirmed.textContent = 'No segment confirmed yet.';
      history.textContent = message.previousHeardText.trimEnd() || 'No previous playback.';
      interruptButton.disabled = false;
      status.textContent = 'Turn in progress';
      return;
    }
    if (!active || message.turnId !== active.id) return;
    if (message.type === 'turn.result') {
      stop(active);
      generated.textContent = message.generatedText.trimEnd();
      confirmed.textContent = message.heardText.trimEnd() || 'No segment confirmed.';
      status.textContent = message.errorCode
        ? `${outcomes[message.outcome]} · ${message.errorCode}`
        : outcomes[message.outcome];
      active = undefined;
      playButton.disabled = false;
      return;
    }
    if (active.stopped) return;
    switch (message.type) {
      case 'model.delta':
        generated.append(message.text);
        break;
      case 'playback.confirmed':
        confirmed.textContent = message.heardText.trimEnd();
        break;
      case 'audio':
        if (message.sequence !== active.nextSequence || !audio) return;
        active.nextSequence++;
        active.queue.push(message);
        void playNext(active, audio);
        break;
    }
  }

  function disconnect() {
    connected = false;
    if (active) stop(active);
    active = undefined;
    disposeAudio();
    playButton.disabled = true;
    status.textContent = 'Disconnected. Reload the page to connect again.';
  }

  return { receive, disconnect };
}
