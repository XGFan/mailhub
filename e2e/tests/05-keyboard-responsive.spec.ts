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

  const listbox = page.locator('[role="listbox"]');
  await expect(listbox).toBeVisible();

  const id0 = await rows(page).nth(0).getAttribute('id');
  const id1 = await rows(page).nth(1).getAttribute('id');
  expect(id0).toBeTruthy();
  expect(id1).toBeTruthy();

  await listbox.focus();
  // Starts on the first row.
  await expect(listbox).toHaveAttribute('aria-activedescendant', id0!);

  // ↓ moves the active descendant to the second row, Enter opens it.
  await page.keyboard.press('ArrowDown');
  await expect(listbox).toHaveAttribute('aria-activedescendant', id1!);
  await page.keyboard.press('Enter');
  await expect(rows(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('article', { name: 'Message' })).toBeVisible();

  // ↑ moves back to the first row, Enter opens that one.
  await listbox.focus();
  await page.keyboard.press('ArrowUp');
  await expect(listbox).toHaveAttribute('aria-activedescendant', id0!);
  await page.keyboard.press('Enter');
  await expect(rows(page).nth(0)).toHaveAttribute('aria-selected', 'true');
});

/**
 * Seed a fresh mail (it sorts newest → row 0 → the initial active row), focus
 * the list, and press `key`. Returns the seeded token.
 */
async function seedAndPressOnActiveRow(page: Page, key: 'Delete' | 'Backspace'): Promise<string> {
  const mail = await seedMail({ subjectText: `Keyboard ${key}` });
  await page.goto('/');
  const listbox = page.locator('[role="listbox"]');
  await expect(rows(page).nth(0)).toContainText(mail.token); // newest-first ⇒ ours
  await listbox.focus();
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

test('keys pressed in a row menu do not reach the list', async ({ page }) => {
  await page.goto('/');
  const row = rows(page).nth(1);
  await row.hover();
  await row.getByRole('button', { name: 'More actions' }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Delete');
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Star' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row.getByRole('button', { name: 'Unstar' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).not.toHaveURL(/#\/mail\//);
});

test('Delete on a row button does not delete the active row', async ({ page }) => {
  await page.goto('/');
  const row = rows(page).nth(1);
  await row.hover();
  const more = row.getByRole('button', { name: 'More actions' });
  await more.click();
  await expect(page.getByRole('menu')).toBeVisible();
  // Escape closes the menu and puts the focus back on the row's button.
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await page.keyboard.press('Delete');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('clicking a control in a row makes that row the active one', async ({ page }) => {
  // Newest first: rows 0, 1 and 2 are c, b and a.
  const a = await seedMail({ subjectText: 'Clicked row a' });
  const b = await seedMail({ subjectText: 'Clicked row b' });
  const c = await seedMail({ subjectText: 'Clicked row c' });
  await page.goto('/');
  await expect(rows(page).nth(0)).toContainText(c.token);

  // The star does not open the mail, but the arrow keys continue from its row.
  await rowByToken(page, b.token).getByRole('button', { name: 'Star' }).click();
  await expect(page).not.toHaveURL(/#\/mail\//);
  await page.keyboard.press('ArrowDown');
  await page.locator('[role="listbox"]').focus();
  await page.keyboard.press('Delete');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();

  await expect(rowByToken(page, a.token)).toHaveCount(0);
  await expect(rowByToken(page, b.token)).toBeVisible();
  await expect(rowByToken(page, c.token)).toBeVisible();
});

test('Delete on a row checkbox deletes the selection', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Select messages' }).click();
  await rows(page).nth(0).getByRole('checkbox').click();
  await rows(page).nth(1).getByRole('checkbox').click();
  await page.keyboard.press('Delete');
  await expect(page.getByRole('dialog').getByText('Delete 2 messages?')).toBeVisible();
});

test('Space on a focused row checkbox toggles that row', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Select messages' }).click();
  await rows(page).nth(1).getByRole('checkbox').focus();
  await page.keyboard.press('Space');
  await expect(rows(page).nth(1).getByRole('checkbox')).toBeChecked();
  await expect(rows(page).nth(0).getByRole('checkbox')).not.toBeChecked();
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
