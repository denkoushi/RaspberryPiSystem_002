import { defineConfig, devices } from '@playwright/test';

/**
 * E2Eテスト設定
 * 
 * テスト実行前に以下を起動する必要があります：
 * 1. PostgreSQLコンテナ: pnpm test:postgres:start
 * 2. APIサーバー: cd apps/api && pnpm dev
 * 3. Webサーバー: cd apps/web && pnpm dev
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI
    ? (() => {
        const n = Number(process.env.PLAYWRIGHT_WORKERS ?? 2);
        return Number.isFinite(n) && n > 0 ? Math.floor(n) : 2;
      })()
    : undefined,
  // CI also writes JSON so scripts/ci/report_playwright_flaky.py can surface
  // tests that only passed after a retry.
  reporter: process.env.CI
    ? [['dot'], ['html', { open: 'never' }], ['json', { outputFile: 'e2e-results/results.json' }]]
    : 'html',
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:4173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  // CI環境ではwebServerを使用して自動的にサーバーを起動
  // ローカル環境では、以下のコマンドでサーバーを起動してからテストを実行してください：
  // 1. pnpm test:postgres:start
  // 2. cd apps/api && pnpm dev
  // 3. cd apps/web && pnpm dev
  webServer: process.env.CI ? [
    {
      command: 'pnpm --filter @raspi-system/api dev',
      port: 8080,
      reuseExistingServer: false,
      timeout: 180000, // 3分に延長（APIサーバーの起動に時間がかかる場合があるため）
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        // apps/api/.env が NODE_ENV=production の場合、CORS が無効化され Web(4173)→API(8080) の preflight が 404 になる。
        // E2E では development に固定し、ローカルでも CI と同様にクロスオリジンを許可する。
        NODE_ENV: 'development',
        DATABASE_URL: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/borrow_return',
        JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET || 'test-access-secret-1234567890',
        JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || 'test-refresh-secret-1234567890',
        BACKUP_CONFIG_PATH: process.env.BACKUP_CONFIG_PATH || '/tmp/e2e-backup.json',
        BACKUP_STORAGE_DIR: process.env.BACKUP_STORAGE_DIR || '/tmp/e2e-backups',
        FILE_STORAGE_ROOT: process.env.FILE_STORAGE_ROOT || '/tmp/e2e-file-storage',
        PDF_STORAGE_DIR: process.env.PDF_STORAGE_DIR || '/tmp/e2e-file-storage',
        PHOTO_STORAGE_DIR: process.env.PHOTO_STORAGE_DIR || '/tmp/e2e-file-storage',
      },
    },
    {
      // vite dev は画面を開くたびに約1300個の未結合モジュールを配り、CI では最初の表示まで
      // 3〜6秒かかって5秒の expect に当たっていた。テストは毎回新しいブラウザで開くので、
      // 結合済みの build を vite preview で配る。NODE_ENV=development で import.meta.env.DEV を
      // 保ち、/dev/ の確認用 route など dev と同じ画面の振る舞いを残す。
      command:
        'pnpm --filter @raspi-system/web exec vite build --outDir dist/e2e-dev' +
        ' && pnpm --filter @raspi-system/web exec vite preview --outDir dist/e2e-dev --port 4173 --strictPort',
      port: 4173,
      reuseExistingServer: false,
      timeout: 180000, // 3分に延長（build を含む）
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        NODE_ENV: 'development',
        VITE_API_BASE_URL: 'http://localhost:8080/api',
        VITE_WS_BASE_URL: 'ws://localhost:8080/ws',
        VITE_DEFAULT_CLIENT_KEY: 'client-key-raspberrypi4-kiosk1',
      },
    },
  ] : undefined,
});
