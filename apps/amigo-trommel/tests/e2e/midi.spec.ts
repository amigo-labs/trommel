import { expect, test } from '@playwright/test';

test('MIDI export and re-import of a pattern', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?writable');
  await page.getByRole('button', { name: 'Demo-Projekt' }).first().click();
  await expect(page.getByTestId('voice-kick')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('mode-pattern').click();
  await page.getByTestId('pattern-intro').click();
  await expect(page.getByTestId('pattern-title')).toHaveText('intro');

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('midi-export').click()]);
  expect(download.suggestedFilename()).toBe('intro.mid');
  const path = info.outputPath('intro.mid');
  await download.saveAs(path);

  await page.getByTestId('midi-import').click();
  await page.getByTestId('midi-file').setInputFiles(path);
  await expect(page.getByText('Kanal 10 – kick (Drums)')).toBeVisible();
  await page.getByTestId('midi-import-confirm').click();

  await expect(page.getByTestId('pattern-title')).toHaveText('intro-2');
  // intro: s('bd ~ ~ bd ~ ~ bd ~') + s('~ sd').gain(0.7) → same grid after the roundtrip.
  await expect(page.locator('[data-testid^="track-"]')).toHaveCount(2);
  for (const step of [0, 6, 12]) await expect(page.getByTestId(`step-0-${step}`)).toHaveClass(/on/);
  await expect(page.getByTestId('step-1-8')).toHaveClass(/on/);
  expect(errors).toEqual([]);
});
