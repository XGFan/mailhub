/**
 * Spam handling — the full pipeline: rules created from the UI (row menu, reading
 * pane, settings form) decide at ingest whether mail is archived as spam, sender
 * authentication decides for the rest, and the user can move single mails to and
 * out of spam. Blocked mail is quarantined, never dropped, so `seedMail` (which
 * searches with spam included) always finds it; the specs assert on `isSpam`.
 */
import { expect, test, type Page } from '@playwright/test';
import { searchMails, seedMail } from '../helpers/portal';
import { openMailByToken, rowByToken, toggleShowSpam } from '../helpers/ui';

/** A fresh unique token (same shape the seed helper uses). */
function freshToken(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
}

/** The current spam state of a seeded mail. */
async function isSpam(token: string): Promise<boolean> {
  const res = await searchMails({ q: token, field: 'all', includeSpam: 'true' });
  const hits = res.items.filter((m) => m.subject.includes(token));
  expect(hits).toHaveLength(1);
  return hits[0].isSpam;
}

const dmarcPass = (domain: string) =>
  `mx.cloudflare.net; dkim=pass header.d=${domain} header.s=s1 header.b=abc dmarc=pass header.from=${domain} policy.dmarc=reject; spf=softfail (mx.cloudflare.net: domain of x@${domain} reports soft fail for 192.0.2.1) smtp.mailfrom=x@${domain}; arc=none`;
const dmarcFail = (domain: string) =>
  `mx.cloudflare.net; dmarc=fail (policy not aligned) header.from=${domain} policy.dmarc=none; spf=none (mx.cloudflare.net: no SPF records found for x@${domain}) smtp.mailfrom=x@${domain}; arc=none`;

/** The reading pane. */
const pane = (page: Page) => page.getByRole('article', { name: 'Message' });

/** Pick an item from the reading pane's spam/rules menu. */
async function paneAction(page: Page, name: string | RegExp): Promise<void> {
  await pane(page).getByRole('button', { name: 'Spam and rules' }).click();
  await page.getByRole('menuitem', { name }).click();
}

/** Open the settings dialog and return its locator. */
async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Block and allow rules')).toBeVisible();
  return dialog;
}

test('sender rule from the row menu quarantines mail; removing it lets mail through', async ({
  page,
}) => {
  const first = await seedMail({ subjectText: 'Block address base' });
  await page.goto('/');

  // Block the sender from the row's overflow menu.
  const row = rowByToken(page, first.token);
  await row.hover();
  await row.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Block sender' }).click();
  await expect(page.getByText(`Blocked ${first.fromAddr}`)).toBeVisible();

  // The mail the block was launched from moves to spam with it.
  await expect(row).toHaveCount(0);
  expect(await isSpam(first.token)).toBe(true);

  // Later mail from the sender is archived as spam: hidden, but not lost.
  const later = await seedMail({ subjectText: 'Blocked later', fromAddr: first.fromAddr });
  expect(later.item.isSpam).toBe(true);
  const control = await seedMail({ subjectText: 'Control' });
  await page.reload();
  await expect(rowByToken(page, control.token)).toBeVisible();
  await expect(rowByToken(page, later.token)).toHaveCount(0);
  await toggleShowSpam(page);
  await expect(rowByToken(page, later.token)).toBeVisible();

  // The rule shows up in settings; removing it unblocks the sender.
  const dialog = await openSettings(page);
  const ruleRow = dialog.locator('li').filter({ hasText: first.fromAddr });
  await expect(ruleRow).toBeVisible();
  await ruleRow.getByRole('button', { name: `Remove rule ${first.fromAddr}` }).click();
  await expect(ruleRow).toHaveCount(0);

  const again = await seedMail({ subjectText: 'Unblocked again', fromAddr: first.fromAddr });
  expect(again.item.isSpam).toBe(false);
});

test('domain rule from the reading pane covers subdomains but not lookalike domains', async ({
  page,
}) => {
  const domain = `${freshToken('bd')}.example`;
  const base = await seedMail({
    subjectText: 'Block domain base',
    fromAddr: `alice@${domain}`,
  });
  await page.goto('/');
  await openMailByToken(page, base.token);

  await paneAction(page, `Block domain (${domain})`);
  await expect(page.getByText(`Blocked ${domain}`)).toBeVisible();

  // The open message moves to spam along with the rule, so the pane empties.
  await expect(rowByToken(page, base.token)).toHaveCount(0);
  await expect(pane(page)).toHaveCount(0);
  expect(await isSpam(base.token)).toBe(true);

  const sub = await seedMail({ subjectText: 'Subdomain', fromAddr: `bob@news.${domain}` });
  expect(sub.item.isSpam).toBe(true);
  const lookalike = await seedMail({ subjectText: 'Lookalike', fromAddr: `carol@evil${domain}` });
  expect(lookalike.item.isSpam).toBe(false);
});

test('recipient rule quarantines everything sent to that address', async ({ page }) => {
  const base = await seedMail({ subjectText: 'Leaked address base' });
  await page.goto('/');
  await openMailByToken(page, base.token);

  await paneAction(page, `Block mail to ${base.toAddr}`);
  await expect(page.getByText(`Blocked ${base.toAddr}`)).toBeVisible();
  await expect(rowByToken(page, base.token)).toHaveCount(0);

  // Another sender, same address: spam. Same sender, another address: not.
  const same = await seedMail({ subjectText: 'To leaked address', toAddr: base.toAddr });
  expect(same.item.isSpam).toBe(true);
  const other = await seedMail({ subjectText: 'To other address', fromAddr: base.fromAddr });
  expect(other.item.isSpam).toBe(false);
});

test('allowing a sender overrides a domain block, but only for DMARC-verified mail', async ({
  page,
}) => {
  const domain = `${freshToken('al')}.example`;
  const alice = `alice@${domain}`;

  // Block the domain through the settings form.
  await page.goto('/');
  const dialog = await openSettings(page);
  await dialog.getByRole('radio', { name: 'Domain' }).click();
  await dialog.getByRole('textbox', { name: 'Address or domain' }).fill(domain);
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog.locator('li').filter({ hasText: domain })).toBeVisible();
  await page.keyboard.press('Escape');

  const blocked = await seedMail({
    subjectText: 'Blocked by domain',
    fromAddr: alice,
    authResults: dmarcPass(domain),
  });
  expect(blocked.item.isSpam).toBe(true);

  // Allow the sender from that mail: it leaves spam and the open pane follows.
  await page.reload();
  await toggleShowSpam(page);
  await openMailByToken(page, blocked.token);
  await expect(pane(page).getByText('Spam', { exact: true })).toBeVisible();
  await paneAction(page, 'Allow sender');
  await expect(page.getByText(`Allowed ${alice}`)).toBeVisible();
  await expect(pane(page).getByText('Spam', { exact: true })).toHaveCount(0);
  expect(await isSpam(blocked.token)).toBe(false);

  const verified = await seedMail({
    subjectText: 'Verified',
    fromAddr: alice,
    authResults: dmarcPass(domain),
  });
  expect(verified.item.isSpam).toBe(false);
  const forged = await seedMail({
    subjectText: 'Forged',
    fromAddr: alice,
    authResults: dmarcFail(domain),
  });
  expect(forged.item.isSpam).toBe(true);
  const colleague = await seedMail({
    subjectText: 'Same domain',
    fromAddr: `bob@${domain}`,
    authResults: dmarcPass(domain),
  });
  expect(colleague.item.isSpam).toBe(true);
});

test('blocking from a starred mail keeps that message in place', async ({ page }) => {
  const seeded = await seedMail({ subjectText: 'Starred block base' });
  await page.goto('/');

  const row = rowByToken(page, seeded.token);
  await row.hover();
  await row.getByRole('button', { name: 'Star', exact: true }).click();
  await expect(row.getByRole('button', { name: 'Unstar' })).toBeVisible();

  await row.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Block sender' }).click();
  await expect(page.getByText('starred message was kept')).toBeVisible();

  await expect(row).toBeVisible();
  expect(await isSpam(seeded.token)).toBe(false);
});

test('a star set from the list is respected when blocking from the open pane', async ({ page }) => {
  const seeded = await seedMail({ subjectText: 'Starred in list' });
  await page.goto('/');
  await openMailByToken(page, seeded.token);

  // Hold the pane's refetch: until it knows about the star, its menu is disabled.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(`**/api/mails/${seeded.item.id}`, async (route) => {
    await held;
    await route.continue();
  });
  const row = rowByToken(page, seeded.token);
  await row.hover();
  await row.getByRole('button', { name: 'Star', exact: true }).click();
  await expect(row.getByRole('button', { name: 'Unstar' })).toBeVisible();
  await expect(pane(page).getByRole('button', { name: 'Spam and rules' })).toBeDisabled();
  await expect(pane(page).getByRole('button', { name: 'Star' })).toBeDisabled();
  release();
  await expect(pane(page).getByRole('button', { name: 'Unstar' })).toBeVisible();

  await paneAction(page, 'Block sender');
  await expect(page.getByText('starred message was kept')).toBeVisible();
  expect(await isSpam(seeded.token)).toBe(false);
});

test('without a rule, DMARC decides: a pass outweighs an SPF softfail, a fail is spam', async () => {
  const passed = await seedMail({
    subjectText: 'Forwarded',
    fromAddr: 'x@auth.example',
    authResults: dmarcPass('auth.example'),
  });
  expect(passed.item.isSpam).toBe(false);
  const failed = await seedMail({
    subjectText: 'Spoofed',
    fromAddr: 'x@auth.example',
    authResults: dmarcFail('auth.example'),
  });
  expect(failed.item.isSpam).toBe(true);
});

test('marking a mail as spam does not close another one opened meanwhile', async ({ page }) => {
  const first = await seedMail({ subjectText: 'Slow spam' });
  const second = await seedMail({ subjectText: 'Opened meanwhile' });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/mails/*/spam', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/');
  await openMailByToken(page, first.token);
  await paneAction(page, 'Mark as spam');
  await openMailByToken(page, second.token);
  release();

  await expect(page.getByText('Moved to spam.')).toBeVisible();
  await expect(rowByToken(page, first.token)).toHaveCount(0);
  await expect(pane(page).getByRole('heading', { level: 1 })).toContainText(second.token);
});

test('mail can be marked as spam and back', async ({ page }) => {
  const mail = await seedMail({ subjectText: 'Manual spam' });
  await page.goto('/');
  const row = rowByToken(page, mail.token);

  // Spam is hidden, so marking the open mail closes it and removes its row.
  await openMailByToken(page, mail.token);
  await paneAction(page, 'Mark as spam');
  await expect(page.getByText('Moved to spam.')).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(pane(page)).toHaveCount(0);
  expect(await isSpam(mail.token)).toBe(true);

  // "Not spam" from the row menu also updates the mail open in the pane.
  await toggleShowSpam(page);
  await openMailByToken(page, mail.token);
  await expect(pane(page).getByText('Spam', { exact: true })).toBeVisible();
  await row.hover();
  await row.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Not spam' }).click();
  await expect(row.getByText('Spam', { exact: true })).toHaveCount(0);
  await expect(pane(page).getByText('Spam', { exact: true })).toHaveCount(0);
  expect(await isSpam(mail.token)).toBe(false);
});

test('settings form adds rules, rejects duplicates, and switches the action', async ({ page }) => {
  const domain = `${freshToken('sf')}.example`;
  await page.goto('/');
  const dialog = await openSettings(page);
  const input = dialog.getByRole('textbox', { name: 'Address or domain' });
  const add = dialog.getByRole('button', { name: 'Add', exact: true });

  // Add a domain rule through the inline form.
  await dialog.getByRole('radio', { name: 'Domain' }).click();
  await input.fill(domain);
  await add.click();
  const ruleRow = dialog.locator('li').filter({ hasText: domain });
  await expect(ruleRow).toContainText('Block · Domain');

  // Adding the same rule again surfaces the duplicate error (server 409).
  await input.fill(domain);
  await add.click();
  await expect(dialog.getByText('This rule already exists')).toBeVisible();

  // The other action switches the rule instead of adding a second one.
  await dialog.getByRole('radio', { name: 'Allow' }).click();
  await expect(dialog.getByRole('radio', { name: 'Recipient' })).toBeDisabled();
  await add.click();
  await expect(ruleRow).toHaveCount(1);
  await expect(ruleRow).toContainText('Allow · Domain');

  await ruleRow.getByRole('button', { name: `Remove rule ${domain}` }).click();
  await expect(ruleRow).toHaveCount(0);
});
