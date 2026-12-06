import { expect, test, type Page } from '@playwright/test';

async function file(page: Page, path: string): Promise<string> {
  return page.evaluate(async (p) => {
    const g = globalThis as unknown as { __trommel__: { app: { project: { readText(p: string): Promise<string> } } } };
    return g.__trommel__.app.project.readText(p);
  }, path);
}

test('pattern mode: grid edits write Strudel code, playback produces audio', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?writable');
  await page.getByRole('button', { name: 'Demo-Projekt' }).first().click();
  await expect(page.getByTestId('voice-kick')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('mode-pattern').click();
  await expect(page.getByTestId('pattern-title')).toHaveText('combat-beat');
  await expect(page.locator('[data-testid^="track-"]')).toHaveCount(3);

  // Kick "bd*4" at 16 steps: steps 0,4,8,12 are on.
  await expect(page.getByTestId('step-0-4')).toHaveClass(/on/);
  await expect(page.getByTestId('step-0-2')).not.toHaveClass(/on/);
  await page.getByTestId('step-0-2').click();
  await expect(page.getByTestId('step-0-2')).toHaveClass(/on/);
  await expect.poll(() => file(page, 'patterns/combat-beat.ts')).toContain(`s("bd bd bd ~ bd ~ bd ~").gain(0.9)`);
  // Third track has probability steps from '[sd sd]?'.
  await expect(page.getByTestId('step-2-12')).toHaveText('?');

  // Add a track via the voice picker.
  await page.getByTestId('add-track-voice').selectOption('snare');
  await page.getByTestId('add-track').click();
  await expect(page.locator('[data-testid^="track-"]')).toHaveCount(4);

  // Mute the kick in the mixer → persisted in definePattern({ mixer }).
  await page.getByTestId('mute-kick').click();
  await expect.poll(() => file(page, 'patterns/combat-beat.ts')).toMatch(/kick: \{ gain: 1, mute: true \}/);

  await page.getByTestId('pattern-play').click();
  await expect.poll(async () => Number(await page.getByTestId('meter').getAttribute('data-peak')), { timeout: 5_000 }).toBeGreaterThan(0.01);
  await expect(page.getByTestId('cycle')).toHaveText(/Cycle [1-9]/);
  await page.getByTestId('pattern-stop').click();

  // Whole-file code view with CodeMirror.
  await page.getByTestId('code-view').click();
  await expect(page.getByTestId('code-editor')).toContainText('definePattern');
  await expect(page.getByTestId('pattern-plot')).toBeVisible();
  expect(errors).toEqual([]);
});
