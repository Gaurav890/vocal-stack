import { createPlayer } from './player.js';
import type { ServerMessage } from './protocol.js';

const socket = new WebSocket(`ws://${location.host}/turns`);
const player = createPlayer((message) => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
});

socket.addEventListener('message', ({ data }) => {
  player.receive(JSON.parse(data) as ServerMessage);
});
socket.addEventListener('close', player.disconnect);
