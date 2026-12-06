import { expect, test } from '@playwright/test';

test('auto-analysis shows markers, applies loop suggestions and slices', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?writable');
  await page.getByRole('button', { name: 'Demo-Projekt' }).first().click();
  await page.getByTestId('voice-kick').click();

  // Analysis runs in a Web Worker.
  await expect(page.getByTestId('analysis')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('onset-count')).toHaveText(/^[1-9]\d*$/);
  await expect(page.locator('.onset').first()).toBeAttached();

  await page.getByTestId('loop-suggestion-0').click();
  await expect(page.getByTestId('loop-toggle')).toBeChecked();

  await page.getByTestId('slice-onsets').click();
  await expect(page.getByTestId('voice-kickSlice1')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('status')).toContainText('Slices als Voices angelegt');
  expect(errors).toEqual([]);
});
