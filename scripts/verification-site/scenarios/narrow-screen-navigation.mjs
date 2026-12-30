// site.sh --site N run narrow-screen-navigation
import assert from 'node:assert/strict';

import { closeAll, finish, openDevice, step } from './lib.mjs';

try {
  const device = await openDevice('aiwa', '/kiosk/portal');
  const { page } = device;
  page.setDefaultTimeout(8000);
  await page.addInitScript(key => localStorage.setItem('kiosk-client-key', JSON.stringify(key)), device.key);
  for (const [width, height] of [[390, 844], [800, 1280], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    await step(`ポータル ${width}px 全カードに届く`, async () => {
      await device.goto('/kiosk/portal');
      const cards = page.getByLabel('ポータルのカード').locator('a, button');
      await cards.first().waitFor();
      // 文書幅だけでは overflow-hidden の中で見切れたカードを検出できない。
      for (const card of await cards.all()) {
        await card.scrollIntoViewIfNeeded();
        await card.tap({ trial: true });
        const box = await card.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height);
      }
    });
    await step(`配膳日程 ${width}px メニューを開閉できる`, async () => {
      await device.goto('/kiosk/mobile-placement/schedule-seibans');
      await page.getByRole('group', { name: '製番の絞り込み' }).waitFor();
      const handle = page.getByRole('button', { name: 'メニューを開く' });
      await handle.tap();
      await page.locator('#kiosk-dock[aria-hidden="false"]').waitFor();
      await page.keyboard.press('Escape');
      await handle.waitFor();
    });
  }
  await step('データボード 390px 1列で横溢れしない', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await device.goto('/login');
    await page.getByLabel('ユーザー名').fill('admin');
    try {
      await page.getByLabel('パスワード').fill(process.env.ADMIN_PASSWORD);
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'ログイン' }).click();
      await page.waitForURL(url => url.pathname !== '/login');
    } catch { throw new Error('検証場の管理ログインに失敗'); }
    await device.goto('/admin/data-boards');
    await page.getByRole('searchbox', { name: 'ボードを検索' }).waitFor();
    assert.equal(await page.locator('.sh-boards .sh-body').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390));
  });
} finally {
  await closeAll();
  finish('narrow-screen-navigation');
}
