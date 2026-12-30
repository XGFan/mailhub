import { expect, test, type Locator } from '@playwright/test';

const DESKTOP_HEIGHT = 30;
const COARSE_HEIGHT = 44;
const TOLERANCE = 0.5;

async function expectSameHeight(locators: Locator[], expected: number): Promise<void> {
  const heights: number[] = [];
  for (const loc of locators) {
    await expect(loc).toBeVisible();
    await expect
      .poll(async () => {
        const box = await loc.boundingBox();
        return box ? Math.abs(box.height - expected) : Infinity;
      })
      .toBeLessThanOrEqual(TOLERANCE);
    const box = await loc.boundingBox();
    expect(box).not.toBeNull();
    heights.push(box!.height);
  }
  for (let i = 1; i < heights.length; i++) {
    expect(Math.abs(heights[0] - heights[i])).toBeLessThanOrEqual(TOLERANCE);
  }
}

test('同行输入、分段控件与按钮等高（桌面 30px）', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');

  // 顶栏右侧操作按钮
  await expectSameHeight(
    [
      page.getByRole('button', { name: 'Fetch now' }),
      page.getByRole('button', { name: 'Settings' }),
      page.getByRole('button', { name: /^Theme: / }),
    ],
    DESKTOP_HEIGHT,
  );

  // 邮件列表工具栏：搜索框 + Filter / Sort / Select 按钮
  await expectSameHeight(
    [
      page.locator('input[aria-label="Search mail"]'),
      page.getByRole('button', { name: 'Filter' }),
      page.getByRole('button', { name: 'Sort' }),
      page.getByRole('button', { name: 'Select messages' }),
    ],
    DESKTOP_HEIGHT,
  );

  // 设置对话框：拒收规则表单（分段控件 + 输入框 + Add）与 API key 表单（输入框 + Save）
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  await expectSameHeight(
    [
      dialog.getByRole('radiogroup', { name: 'Rule type' }),
      dialog.getByRole('radiogroup', { name: 'Rule action' }),
      dialog.getByRole('textbox', { name: 'Address or domain' }),
      dialog.getByRole('button', { name: 'Add', exact: true }),
    ],
    DESKTOP_HEIGHT,
  );

  await expectSameHeight(
    [
      dialog.getByPlaceholder('Paste your API key'),
      dialog.getByRole('button', { name: 'Save', exact: true }),
    ],
    DESKTOP_HEIGHT,
  );
});

test('触屏兜底（data-pointer="coarse"）同行控件等高放大到 44px', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-pointer', 'coarse');
  });

  await expectSameHeight(
    [
      page.locator('input[aria-label="Search mail"]'),
      page.getByRole('button', { name: 'Filter' }),
      page.getByRole('button', { name: 'Sort' }),
      page.getByRole('button', { name: 'Select messages' }),
    ],
    COARSE_HEIGHT,
  );

  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  await expectSameHeight(
    [
      dialog.getByRole('radiogroup', { name: 'Rule type' }),
      dialog.getByRole('radiogroup', { name: 'Rule action' }),
      dialog.getByRole('textbox', { name: 'Address or domain' }),
      dialog.getByRole('button', { name: 'Add', exact: true }),
    ],
    COARSE_HEIGHT,
  );

  await expectSameHeight(
    [
      dialog.getByPlaceholder('Paste your API key'),
      dialog.getByRole('button', { name: 'Save', exact: true }),
    ],
    COARSE_HEIGHT,
  );
});

test('窄屏（320px）设置弹窗：规则输入与 Add 按钮不超出卡片边界', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  const rulesCard = dialog.locator('div.rounded-lg.border', { hasText: 'Block and allow rules' });
  const cardBox = await rulesCard.boundingBox();
  const inputBox = await dialog.getByRole('textbox', { name: 'Address or domain' }).boundingBox();
  const addBox = await dialog.getByRole('button', { name: 'Add', exact: true }).boundingBox();

  expect(cardBox).not.toBeNull();
  expect(inputBox).not.toBeNull();
  expect(addBox).not.toBeNull();
  expect(inputBox!.x + inputBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 0.5);
  expect(addBox!.x + addBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 0.5);

  const apiCard = dialog.locator('div.rounded-lg.border', { hasText: 'API key' });
  const apiCardBox = await apiCard.boundingBox();
  const apiInputBox = await dialog.getByPlaceholder('Paste your API key').boundingBox();
  const saveBox = await dialog.getByRole('button', { name: 'Save', exact: true }).boundingBox();

  expect(apiCardBox).not.toBeNull();
  expect(apiInputBox).not.toBeNull();
  expect(saveBox).not.toBeNull();
  expect(apiInputBox!.x + apiInputBox!.width).toBeLessThanOrEqual(
    apiCardBox!.x + apiCardBox!.width + 0.5,
  );
  expect(saveBox!.x + saveBox!.width).toBeLessThanOrEqual(
    apiCardBox!.x + apiCardBox!.width + 0.5,
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
