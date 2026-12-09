import { createPlayer } from './player.js';
import { LINES } from './reply.js';
import { createPlaybackSession } from './session.js';

const clips = new Map<string, string>(
  Object.entries(LINES).map(([name, text]) => [text, `./audio/${name}.mp3`])
);
const player = createPlayer((message) => session.receive(message));
const session = createPlaybackSession(
  {
    mode: 'fixture',
    async synthesize(text, signal) {
      const clip = clips.get(text);
      if (!clip) throw new Error('No fixture for this speech segment');
      const response = await fetch(clip, { signal });
      if (!response.ok) throw new Error(`Unable to load the fixture (HTTP ${response.status})`);
      return response.arrayBuffer();
    },
  },
  player.receive
);
