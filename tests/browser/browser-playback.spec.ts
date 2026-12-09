import { expect, type Page, test } from '@playwright/test';
import type {
  AudioMessage,
  BrowserMessage,
  ServerMessage,
} from '../../examples/browser-playback/src/protocol.js';
import { LINES } from '../../examples/browser-playback/src/reply.js';

const origin = 'http://127.0.0.1:4174';
const initialReply = `${LINES.trail} ${LINES.weather}`;
const playReply = (page: Page) => page.getByRole('button', { name: 'Play reply' }).click();

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const counts = { started: 0, stopped: 0 };
    Object.defineProperty(window, 'testAudio', { value: counts });
    const { start, stop } = AudioBufferSourceNode.prototype;
    AudioBufferSourceNode.prototype.start = function (...args) {
      start.apply(this, args);
      counts.started++;
    };
    AudioBufferSourceNode.prototype.stop = function (...args) {
      stop.apply(this, args);
      counts.stopped++;
    };
  });
});

function audioCounts(page: Page) {
  return page.evaluate(() => {
    return (window as unknown as { testAudio: { started: number; stopped: number } }).testAudio;
  });
}

test('completes after real clip playback ends in the browser', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(origin);
  await playReply(page);
  await expect(page.locator('#playback')).toHaveText('Playing segment 2');
  await expect(page.locator('#confirmed')).toHaveText(LINES.trail);
  await expect(page.getByRole('status')).toHaveText('Turn in progress');
  await expect(page.getByRole('status')).toHaveText('Turn completed', { timeout: 10_000 });
  await expect(page.locator('#generated')).toHaveText(initialReply);
  await expect(page.locator('#confirmed')).toHaveText(initialReply);
  expect(await audioCounts(page)).toEqual({ started: 2, stopped: 0 });
  expect(errors).toEqual([]);
});

test('reports a browser audio device that never starts and allows retry', async ({ page }) => {
  await page.addInitScript(() => {
    const { resume } = AudioContext.prototype;
    AudioContext.prototype.resume = () => {
      AudioContext.prototype.resume = resume;
      return new Promise<never>(() => {});
    };
  });
  await page.goto(origin);
  await playReply(page);
  await expect(page.getByRole('status')).toHaveText('Could not start browser audio. Try again.', {
    timeout: 6_000,
  });
  expect(await audioCounts(page)).toEqual({ started: 0, stopped: 0 });

  await playReply(page);
  await expect(page.getByRole('status')).toHaveText('Turn completed', { timeout: 10_000 });
  await expect(page.locator('#confirmed')).toHaveText(initialReply);
});

test('barge-in stops speech, drops stale audio, and passes only confirmed text to the next turn', async ({
  page,
}) => {
  let oldClip: AudioMessage | undefined;
  const injected: string[] = [];
  await page.routeWebSocket(`${origin.replace('http:', 'ws:')}/turns`, (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((data) => {
      server.send(data);
      const message = JSON.parse(data.toString()) as BrowserMessage;
      if (message.type === 'interrupt' && oldClip) {
        injected.push('after interrupt');
        browser.send(JSON.stringify({ ...oldClip, sequence: 2 }));
      }
    });
    server.onMessage((data) => {
      const message = JSON.parse(data.toString()) as ServerMessage;
      if (message.type === 'audio') oldClip ??= message;
      browser.send(data);
      if (message.type === 'turn.started' && oldClip) {
        injected.push('during the next turn');
        browser.send(JSON.stringify(oldClip));
      }
    });
  });
  await page.goto(origin);
  await playReply(page);
  await expect(page.locator('#playback')).toHaveText('Playing segment 2');
  await expect(page.locator('#confirmed')).toHaveText(LINES.trail);
  await page.getByRole('button', { name: 'Interrupt' }).click();
  await expect(page.locator('#playback')).toHaveText('Idle');
  await expect(page.getByRole('status')).toHaveText('Turn interrupted');
  await expect(page.locator('#generated')).toHaveText(initialReply);
  await expect(page.locator('#confirmed')).toHaveText(LINES.trail);
  expect(await audioCounts(page)).toEqual({ started: 2, stopped: 1 });

  await playReply(page);
  await expect(page.locator('#history')).toHaveText(LINES.trail);
  await expect(page.getByRole('status')).toHaveText('Turn completed', { timeout: 10_000 });
  await expect(page.locator('#confirmed')).toHaveText(`${LINES.resume} ${LINES.weather}`);
  expect(injected).toEqual(['after interrupt', 'during the next turn']);
  expect(await audioCounts(page)).toEqual({ started: 4, stopped: 1 });
});

test('reports a missing playback acknowledgement and lets the browser retry', async ({ page }) => {
  let firstTurnId: string | undefined;
  let acknowledgements = 0;
  await page.routeWebSocket(`${origin.replace('http:', 'ws:')}/turns`, (browser) => {
    const server = browser.connectToServer();
    server.onMessage((data) => {
      const message = JSON.parse(data.toString()) as ServerMessage;
      if (message.type === 'turn.started') firstTurnId ??= message.turnId;
      browser.send(data);
    });
    browser.onMessage((data) => {
      const message = JSON.parse(data.toString()) as BrowserMessage;
      if (message.type === 'playback.ended' && message.turnId === firstTurnId) {
        if (++acknowledgements === 2) return;
      }
      server.send(data);
    });
  });
  await page.goto(origin);
  await playReply(page);
  await expect(page.getByRole('status')).toHaveText('Turn failed · VOICE_PLAYBACK_TIMEOUT', {
    timeout: 13_000,
  });
  await expect(page.locator('#confirmed')).toHaveText(LINES.trail);
  await expect(page.locator('#playback')).toHaveText('Idle');
  expect(acknowledgements).toBe(2);

  await playReply(page);
  await expect(page.locator('#history')).toHaveText(LINES.trail);
  await expect(page.getByRole('status')).toHaveText('Turn completed', { timeout: 10_000 });
  await expect(page.locator('#confirmed')).toHaveText(`${LINES.resume} ${LINES.weather}`);
});
