/**
 * Small DOM helpers shared by the specs. The header search controls are
 * rendered twice (an inline desktop copy and a stacked mobile copy, one hidden
 * by CSS), so we always target the `:visible` instance to avoid strict-mode
 * violations.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export type Field = 'All' | 'To' | 'From' | 'Subject';

/** The visible search input. */
export function searchBox(page: Page): Locator {
  return page.locator('input[aria-label="Search mail"]:visible');
}

/** Pick a search field via the toolbar Filter menu ("Search in" radio group). */
export async function selectField(page: Page, field: Field): Promise<void> {
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('menuitemradio', { name: field, exact: true }).click();
  // Close the menu (Radix keeps it open after a radio select).
  await page.keyboard.press('Escape');
}

/** Switch the list filter (All mail / Starred) via the toolbar Filter menu. */
export async function setFilter(page: Page, name: 'All mail' | 'Starred'): Promise<void> {
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
  // Close the menu (Radix keeps it open after a radio select).
  await page.keyboard.press('Escape');
}

/** Toggle "Show spam" via the toolbar Filter menu. */
export async function toggleShowSpam(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show spam' }).click();
  await page.keyboard.press('Escape');
}

/** Type a query into the visible search box (debounced 300ms in the app). */
export async function typeQuery(page: Page, q: string): Promise<void> {
  const box = searchBox(page);
  await box.click();
  await box.fill(q);
}

/** All message-list rows (`<li>` inside the Messages list). */
export function rows(page: Page): Locator {
  return page.getByRole('list', { name: 'Messages' }).getByRole('listitem');
}

/** The one row whose text contains `token` (tokens are unique per seeded mail). */
export function rowByToken(page: Page, token: string): Locator {
  return rows(page).filter({ hasText: token });
}

/** Open the seeded mail identified by `token` and wait for its detail to render. */
export async function openMailByToken(page: Page, token: string): Promise<void> {
  const row = rowByToken(page, token);
  await expect(row).toBeVisible();
  await row.locator('[data-row-control="primary"]').click();
  await expect(page.getByRole('article', { name: 'Message' })).toBeVisible();
}

/** The sandboxed reading-pane iframe as a FrameLocator. */
export function mailFrame(page: Page) {
  return page.frameLocator('iframe[sandbox=""]');
}
