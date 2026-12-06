import { expect, test } from '@playwright/test';

test('demo project: voices load, waveform renders and trigger produces audio', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Demo-Projekt' }).first().click();

  await expect(page.getByTestId('project-name')).toHaveText('demo.trommel');
  await expect(page.getByTestId('voice-kick')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('voice-snare')).toBeVisible();
  await expect(page.getByTestId('status')).toHaveText('2 Voices geladen');

  await page.getByTestId('voice-snare').click();
  await expect(page.getByTestId('voice-title')).toHaveText('snare');
  await expect(page.getByTestId('sample-meta')).toContainText('44100 Hz · 2 Kanäle · 0.250 s');

  await page.getByTestId('voice-kick').click();
  await page.getByTestId('trigger').click();
  await expect
    .poll(async () => Number(await page.getByTestId('meter').getAttribute('data-peak')), { timeout: 5_000 })
    .toBeGreaterThan(0.05);

  expect(errors).toEqual([]);
});
