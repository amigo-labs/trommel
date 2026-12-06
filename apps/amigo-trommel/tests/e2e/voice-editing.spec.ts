import { expect, test, type Page } from '@playwright/test';

async function voiceFile(page: Page, path: string): Promise<string> {
  return page.evaluate(async (p) => {
    const g = globalThis as unknown as { __trommel__: { app: { project: { readText(p: string): Promise<string> } } } };
    return g.__trommel__.app.project.readText(p);
  }, path);
}

test('editing a voice updates the engine and writes TypeScript back', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('/?writable');
  await page.getByRole('button', { name: 'Demo-Projekt' }).first().click();
  await expect(page.getByTestId('voice-kick')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('voice-kick').click();
  await expect(page.getByTestId('spectrogram').or(page.getByTestId('waveform')).first()).toBeVisible();

  // Filter + envelope + FX through the UI.
  await page.getByTestId('filter-type').selectOption('lowpass');
  await expect(page.getByTestId('filter-curve')).toBeVisible();
  await page.getByTestId('add-envelope').click();
  await page.getByTestId('fx-kind').selectOption('delay');
  await page.getByTestId('add-fx').click();
  await expect(page.getByTestId('fx-slot')).toHaveCount(1);

  // Selection on the sample view → loop region.
  const view = page.getByTestId('sample-view');
  await view.scrollIntoViewIfNeeded();
  const box = await view.boundingBox();
  if (!box) throw new Error('no sample view');
  await page.mouse.move(box.x + box.width * 0.2, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + 40, { steps: 5 });
  await page.mouse.up();
  await page.getByTestId('selection-to-loop').click();
  await expect(page.getByTestId('loop-toggle')).toBeChecked();

  await expect(page.getByTestId('save-state')).toHaveText('gespeichert', { timeout: 5_000 });
  const src = await voiceFile(page, 'voices/drums/kick.ts');
  expect(src).toContain("import { defineVoice, delay, envelope, filter, sample } from '@amigo/trommel';");
  expect(src).toContain("filter: filter({ type: 'lowpass', cutoff: 1000 })");
  expect(src).toMatch(/envelope\(\{ target: 'amp', attack: 0\.005, decay: 0\.3, sustain: 0\.5, release: 0\.2 \}\)/);
  expect(src).toMatch(/loop: true,\s+loopStart: 0\.\d+,\s+loopEnd: 0\.\d+/);
  expect(src).toContain("externalParams: ['punch']");

  // The edited voice still plays.
  await page.getByTestId('trigger').click();
  await expect
    .poll(async () => Number(await page.getByTestId('meter').getAttribute('data-peak')), { timeout: 5_000 })
    .toBeGreaterThan(0.01);

  // Reloading from "disk" re-evaluates the written TypeScript.
  await page.getByRole('button', { name: 'Neu laden' }).click();
  await expect(page.getByTestId('status')).toHaveText('2 Voices geladen');
  await expect(page.getByTestId('fx-slot')).toHaveCount(1);
  expect(errors).toEqual([]);
});
