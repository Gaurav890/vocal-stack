import { expect, test } from '@playwright/test';
import { LINES } from '../../examples/browser-playback/src/reply.js';

const demo = 'http://127.0.0.1:4175/vocal-stack/';

test('the hosted demo plays and interrupts speech without a server session', async ({ page }) => {
  const errors: string[] = [];
  const sockets: string[] = [];
  const requests: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('websocket', (socket) => sockets.push(socket.url()));
  page.on('request', (request) => requests.push(request.url()));

  await page.goto(demo);
  await expect(page.getByRole('status')).toHaveText('Ready to play');
  const play = page.getByRole('button', { name: 'Play reply' });
  await expect(play).toHaveCSS('background-color', 'rgb(148, 234, 217)');
  await play.click();
  await expect(page.locator('#playback')).toHaveText('Playing segment 2');
  await expect(page.locator('#confirmed')).toHaveText(LINES.trail);
  await page.getByRole('button', { name: 'Interrupt' }).click();
  await expect(page.getByRole('status')).toHaveText('Turn interrupted');
  await expect(page.locator('#playback')).toHaveText('Idle');
  await expect(page.locator('#generated')).toHaveText(`${LINES.trail} ${LINES.weather}`);

  await play.click();
  await expect(page.locator('#history')).toHaveText(LINES.trail);
  await expect(page.getByRole('status')).toHaveText('Turn completed', { timeout: 10_000 });
  await expect(page.locator('#confirmed')).toHaveText(`${LINES.resume} ${LINES.weather}`);
  expect(errors).toEqual([]);
  expect(sockets).toEqual([]);
  expect(requests).toContain(`${demo}audio/trail.mp3`);
  expect(requests.every((url) => url.startsWith(demo))).toBe(true);
});

test('the hosted turn inspector replays a trace at the project URL', async ({ page }) => {
  await page.goto(demo);
  await page.getByRole('link', { name: 'Open the turn inspector' }).click();
  await expect(page.getByRole('heading', { name: 'Voice turn inspector' })).toBeVisible();
  await page.getByRole('button', { name: 'Run complete turn' }).click();
  await expect(page.locator('#stat-outcome')).toHaveText('completed');
  await page.getByRole('button', { name: 'Replay last trace' }).click();
  await expect(page.locator('#replay-output')).toContainText('Replay matched · completed');
  await page.getByRole('link', { name: 'Try audible playback' }).click();
  await expect(page.getByRole('status')).toHaveText('Ready to play');
});
