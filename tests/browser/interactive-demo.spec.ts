import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('http://127.0.0.1:4173');
});

async function runCompleteTurn(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Run complete turn' }).click();
  await expect(page.locator('#stat-outcome')).toHaveText('completed');
}

test('completes only after simulated playback is fully confirmed', async ({ page }) => {
  await runCompleteTurn(page);
  await expect(page.locator('#run-status')).toContainText('All speech segments were acknowledged');
  await expect(page.locator('#raw-output')).toContainText('https://example.com');
  await expect(page.locator('#heard-output')).toContainText('Rain is expected after noon.');
  await expect(page.locator('#heard-output')).not.toContainText('https://');

  const counts = await page.locator('#stat-generated, #stat-heard').allTextContents();
  expect(Number(counts[0])).toBeGreaterThan(Number(counts[1]));
  expect(Number(counts[1])).toBeGreaterThan(0);
});

test('preserves a spoken prefix when the listener interrupts', async ({ page }) => {
  await page.getByRole('button', { name: 'Run complete turn' }).click();
  await expect(page.locator('#heard-output')).toContainText('Weekend trail update.');
  await page.getByRole('button', { name: 'Interrupt for barge-in' }).click();
  await expect(page.locator('#stat-outcome')).toHaveText('interrupted');
  await expect(page.locator('#run-status')).toContainText('Acknowledged playback was preserved');
  const counts = await page.locator('#stat-generated, #stat-heard').allTextContents();
  expect(Number(counts[1])).toBeGreaterThan(0);
  expect(Number(counts[0])).toBeGreaterThan(Number(counts[1]));
  await page.getByRole('button', { name: 'Replay last trace' }).click();
  await expect(page.locator('#replay-output')).toContainText('Replay matched · interrupted');
});

test('reports a real playback deadline and recovers on the next turn', async ({ page }) => {
  await page.getByRole('button', { name: 'Simulate playback timeout' }).click();
  await expect(page.locator('#stat-outcome')).toHaveText('failed');
  await expect(page.locator('#run-status')).toContainText('VOICE_PLAYBACK_TIMEOUT');
  await expect(page.locator('#heard-output')).toContainText('Weekend trail update.');
  await expect(page.locator('#heard-output')).not.toContainText('Rain is expected');
  await page.getByRole('button', { name: 'Replay last trace' }).click();
  await expect(page.locator('#replay-output')).toContainText('Replay matched · failed');
  await runCompleteTurn(page);
});

test('distinguishes a model read timeout from playback and replays the failure', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Simulate model stall' }).click();
  await expect(page.locator('#stat-outcome')).toHaveText('failed');
  await expect(page.locator('#run-status')).toContainText('VOICE_SOURCE_READ_TIMEOUT');
  await expect(page.locator('#heard-output')).toHaveText('Weekend trail update.');
  await page.getByRole('button', { name: 'Replay last trace' }).click();
  await expect(page.locator('#replay-output')).toContainText('Replay matched · failed');
  await expect(page.locator('#replay-output')).toContainText('0 pending timers');
  await runCompleteTurn(page);
});

test('exports speech-free metadata and separately downloads, loads and replays a trace', async ({
  page,
}) => {
  await runCompleteTurn(page);
  const metadataDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download metadata' }).click();
  const metadataPath = await (await metadataDownload).path();
  if (!metadataPath) throw new Error('Metadata download did not produce a file');
  const metadata = await readFile(metadataPath, 'utf8');
  expect(JSON.parse(metadata).content).toBe('none');
  expect(metadata).not.toContain('Weekend trail update.');
  expect(metadata).not.toContain('"text": "');

  const replayDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download trace', exact: true }).click();
  const replayPath = await (await replayDownload).path();
  if (!replayPath) throw new Error('Replay download did not produce a file');
  await page.locator('#trace-file').setInputFiles({
    name: 'sample.json',
    mimeType: 'application/json',
    buffer: await readFile(replayPath),
  });
  await expect(page.locator('#trace-summary')).toContainText('Uploaded trace v1');
  await page.getByRole('button', { name: 'Replay last trace' }).click();
  await expect(page.locator('#replay-output')).toContainText('Replay matched · completed');
  await expect(page.locator('#replay-output')).toContainText('0 pending timers');

  await page.locator('#trace-file').setInputFiles({
    name: 'metadata.json',
    mimeType: 'application/json',
    buffer: Buffer.from(metadata),
  });
  await expect(page.getByRole('button', { name: 'Replay last trace' })).toBeDisabled();
  await expect(page.locator('#replay-output')).toContainText(
    'Replay requires a trace containing text'
  );
});
