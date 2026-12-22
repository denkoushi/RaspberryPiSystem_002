import { expect, test } from '@playwright/test';

import { mockKioskLayoutApis } from './helpers/inspectionDrawingCreateHeaderLayout';

// Chromium は window の popstate を capture 指定に関係なく登録順に配る(jsdom は capture 優先)。
// 本番の登録順(main.tsx → BrowserRouter)は実ブラウザでしか確かめられない。
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('kiosk-client-key', JSON.stringify('client-key-raspberrypi4-kiosk1'));
  });
  await mockKioskLayoutApis(page);
  // 端末の設定以外は 404 に固定し、API の有無やデータで結果が変わらないようにする。
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    return /^\/src\/|\/system\/deploy-status|\/kiosk\/(config|call\/targets)/.test(pathname)
      ? route.fallback()
      : route.fulfill({ status: 404, json: {} });
  });
});

test('検査図面の作成中にブラウザの戻るを押すと、保存していない変更を確認する', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.route('**/api/part-measurement/visual-templates**', (route) =>
    route.fulfill({
      json: {
        visualTemplates: [
          {
            id: 'visual-e2e',
            name: 'E2E図面',
            drawingImageRelativePath: '/api/storage/part-measurement-drawings/visual-e2e.png',
            isActive: true,
            createdAt: '2026-12-22T00:00:00.000Z',
            updatedAt: '2026-12-22T00:00:00.000Z'
          }
        ]
      }
    })
  );

  const messages: string[] = [];
  let accept = false;
  page.on('dialog', async (dialog) => {
    messages.push(dialog.message());
    await (accept ? dialog.accept() : dialog.dismiss());
  });

  await page.goto('/kiosk/part-measurement/inspection');
  const createLink = page.getByRole('table', { name: '図面ライブラリ' }).getByRole('link', { name: '切削' });
  await createLink.click();
  await expect(page).toHaveURL(/\/inspection\/create\?/);
  const partNumber = page.getByLabel('品番', { exact: true });
  await partNumber.fill('E2E-BACK');

  // 1回目の取り消しで履歴の位置が戻り、2回目も確認が出ることまで見る。
  for (const count of [1, 2]) {
    await page.evaluate(() => window.history.back());
    await expect.poll(() => messages.length).toBe(count);
    await expect(page).toHaveURL(/\/inspection\/create\?/);
    await expect(partNumber).toHaveValue('E2E-BACK');
  }

  accept = true;
  await page.evaluate(() => window.history.back());
  await expect(page).toHaveURL(/\/kiosk\/part-measurement\/inspection$/);
  await expect(createLink).toBeVisible();
  expect(messages).toEqual(Array(3).fill('保存されていない変更があります。保存せずに移動しますか？'));
});

test('配膳のハブは、ほかのタブから来ても戻るで窓だけを閉じ、ハブに残る', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/kiosk/purchase-order-lookup');
  await page.locator('button, a').filter({ hasText: /^\s*配膳\s*$/ }).click();
  const menuButton = page.getByRole('button', { name: 'ほかの画面', exact: true });
  await expect(menuButton).toBeVisible();

  // 不具合のときは1回目だけ閉じ、2回目は閉じず、3回目でハブから抜ける。
  for (let i = 0; i < 3; i += 1) {
    await menuButton.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.evaluate(() => window.history.back());
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/kiosk\/mobile-placement$/);
  }
});
