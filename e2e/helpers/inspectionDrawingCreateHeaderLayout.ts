import { expect, type Page } from '@playwright/test';

const ROW_TOLERANCE_PX = 4;

export async function mockKioskLayoutApis(page: Page): Promise<void> {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    // Vite ソース（/src/api/client.ts 等）を HTTP API と誤マッチしない
    if (path.startsWith('/src/api/')) {
      await route.continue();
      return;
    }

    if (path.includes('/system/deploy-status')) {
      await route.fulfill({ json: { isMaintenance: false } });
      return;
    }
    if (path.includes('/kiosk/config')) {
      await route.fulfill({
        json: {
          defaultMode: 'tag',
          clientStatus: null
        }
      });
      return;
    }
    if (path.includes('/kiosk/call/targets')) {
      await route.fulfill({ json: { selfClientId: 'e2e', targets: [] } });
      return;
    }

    await route.continue();
  });
}

export async function assertHeaderRowsFit(page: Page): Promise<void> {
  const band = page.getByTestId('inspection-drawing-create-header-band');
  const firstRow = band.getByTestId('inspection-drawing-create-header-first-row');
  const secondRow = band.getByTestId('inspection-drawing-create-toolbar-slot');
  await expect(firstRow).toBeVisible();
  await expect(secondRow).toBeVisible();

  for (const row of [firstRow, secondRow]) {
    const metrics = await row.evaluate((root) => {
      const groups = [root, ...root.querySelectorAll('.flex-wrap')];
      return groups.map((group) => {
        const centers = Array.from(group.children)
          .map((child) => child.getBoundingClientRect())
          .filter(({ width, height }) => width > 0 && height > 0)
          .map(({ y, height }) => y + height / 2);
        return {
          centerSpread: centers.length ? Math.max(...centers) - Math.min(...centers) : 0,
          overflow: group.scrollWidth - group.clientWidth
        };
      });
    });
    for (const { centerSpread, overflow } of metrics) {
      expect(centerSpread).toBeLessThanOrEqual(ROW_TOLERANCE_PX);
      expect(overflow).toBeLessThanOrEqual(1);
    }
  }

  const { bandOverflow, firstRowBottom, secondRowTop } = await band.evaluate((root) => ({
    bandOverflow: root.scrollWidth - root.clientWidth,
    firstRowBottom: root.children[0]!.getBoundingClientRect().bottom,
    secondRowTop: root.children[1]!.getBoundingClientRect().top
  }));
  expect(bandOverflow).toBeLessThanOrEqual(1);
  expect(firstRowBottom).toBeLessThanOrEqual(secondRowTop);

  const chips = firstRow.getByTestId('inspection-drawing-create-meta-chip');
  await expect(chips.and(page.locator('[data-chip-term="検査数"]'))).toBeVisible();
  await expect(chips.and(page.locator('[data-chip-term="品番"]'))).toBeVisible();
}
