/**
 * AC13 — keyboard navigation (↑/↓ move the active row, Enter opens it,
 * Delete/Backspace delete the active row via the confirm dialog) and the
 * responsive layout (two-pane ≥1024px; single-pane <1024px with a Back button).
 * Two mails are seeded so arrow movement is observable; the delete cases seed
 * their own dedicated mails so the shared pair stays intact.
 */
import { expect, test, type Page } from '@playwright/test';
import { seedMail } from '../helpers/portal';
import { rowByToken, rows, searchBox } from '../helpers/ui';

test.beforeAll(async () => {
  await seedMail({ subjectText: 'Keyboard one' });
  await seedMail({ subjectText: 'Keyboard two' });
});

test('AC13: ↑/↓ move the active row and Enter opens it', async ({ page }) => {
  await page.goto('/');

  const list = page.getByRole('list', { name: 'Messages' });
  await expect(list).toBeVisible();

  const row0Button = rows(page).nth(0).locator('[data-row-control="primary"]');
  const row1Button = rows(page).nth(1).locator('[data-row-control="primary"]');

  await row0Button.focus();
  await expect(row0Button).toBeFocused();

  // ↓ moves DOM focus to the second row's primary button, Enter opens it.
  await page.keyboard.press('ArrowDown');
  await expect(row1Button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row1Button).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('article', { name: 'Message' })).toBeVisible();

  // ↑ moves back to the first row's primary button, Enter opens that one.
  await row1Button.focus();
  await page.keyboard.press('ArrowUp');
  await expect(row0Button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row0Button).toHaveAttribute('aria-current', 'true');
});

/**
 * Seed a fresh mail (it sorts newest → row 0 → the initial active row), focus
 * its primary button, and press `key`. Returns the seeded token.
 */
async function seedAndPressOnActiveRow(page: Page, key: 'Delete' | 'Backspace'): Promise<string> {
  const mail = await seedMail({ subjectText: `Keyboard ${key}` });
  await page.goto('/');
  await expect(rows(page).nth(0)).toContainText(mail.token); // newest-first ⇒ ours
  await rows(page).nth(0).locator('[data-row-control="primary"]').focus();
  await page.keyboard.press(key);
  return mail.token;
}

test('Delete key deletes the active row after confirmation', async ({ page }) => {
  const token = await seedAndPressOnActiveRow(page, 'Delete');

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Delete this message?')).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(rowByToken(page, token)).toHaveCount(0);
});

test('Backspace opens the same delete confirmation (and Cancel keeps the mail)', async ({
  page,
}) => {
  const token = await seedAndPressOnActiveRow(page, 'Backspace');

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Delete this message?')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(rowByToken(page, token)).toBeVisible();
});

test('Backspace while typing in search never opens the delete dialog', async ({ page }) => {
  await page.goto('/');
  const box = searchBox(page);
  await box.click();
  await box.fill('abc');
  await page.keyboard.press('Backspace');
  await expect(box).toHaveValue('ab');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('AC13: two-pane layout on desktop (≥1024px)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');

  await expect(page.locator('section[aria-label="Message list"]')).toBeVisible();
  await expect(page.locator('section[aria-label="Reading pane"]')).toBeVisible();
});

test('AC13: single-pane with Back on mobile (<1024px)', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 900 });
  await page.goto('/');

  const list = page.locator('section[aria-label="Message list"]');
  const reading = page.locator('section[aria-label="Reading pane"]');

  // Only the list is shown initially.
  await expect(list).toBeVisible();
  await expect(reading).not.toBeVisible();

  // Opening a mail swaps to the reading pane with a Back control.
  await rows(page).first().click();
  await expect(reading).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back' })).toBeVisible();
  await expect(list).not.toBeVisible();

  // Back returns to the list.
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(list).toBeVisible();
});

test('mobile: a reload reopens the mail; Back clears the URL again', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 900 });
  await page.goto('/');

  const list = page.locator('section[aria-label="Message list"]');
  const reading = page.locator('section[aria-label="Reading pane"]');

  await rows(page).first().click();
  await expect(reading).toBeVisible();

  // The reading pane — not the list — is what comes back after a refresh.
  await page.reload();
  await expect(reading).toBeVisible();
  await expect(page.getByRole('article', { name: 'Message' })).toBeVisible();
  await expect(list).not.toBeVisible();

  await page.getByRole('button', { name: 'Back' }).click();
  await expect(list).toBeVisible();
  await expect(page).not.toHaveURL(/#\/mail\//);
});
