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
