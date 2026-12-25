import { logger } from '../../../../lib/logger.js';
import { chromium, type Browser } from 'playwright';

let browserInstance: Browser | null = null;
let browserLaunchPromise: Promise<Browser> | null = null;

function launchChromium() {
  return chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
}

let signage: Promise<Browser> | undefined;
let users = 0;
let closing = 0;

export function signageBusy() {
  return users > 0 || closing > 0;
}

async function getSignageChromium(): Promise<Browser> {
  if (!signage) {
    const launch = launchChromium();
    signage = launch;
    const clear = () => {
      if (signage === launch) signage = undefined;
    };
    void launch.then(browser => browser.once('disconnected', clear), clear);
  }
  return signage;
}

export async function withSignageChromium<T>(use: (getBrowser: () => Promise<Browser>) => Promise<T>): Promise<T> {
  users++;
  try {
    return await use(getSignageChromium);
  } finally {
    if (--users === 0 && signage) {
      const last = signage;
      signage = undefined;
      closing++;
      try {
        // Playwright kills the browser itself when a graceful close takes too long.
        await (await last).close();
      } catch (error) {
        logger.warn({ err: error }, 'Failed to close signage Chromium');
      } finally {
        closing--;
      }
    }
  }
}

export async function getSharedChromium(): Promise<Browser> {
  if (browserInstance && !browserInstance.isConnected()) {
    browserInstance = null;
  }
  if (browserInstance) {
    return browserInstance;
  }
  if (browserLaunchPromise) {
    return browserLaunchPromise;
  }

  browserLaunchPromise = launchChromium();

  try {
    browserInstance = await browserLaunchPromise;
    return browserInstance;
  } finally {
    browserLaunchPromise = null;
  }
}

export async function closeSharedChromium(): Promise<void> {
  if (browserInstance) {
    try {
      await browserInstance.close();
    } catch {
      // ignore
    }
    browserInstance = null;
  }
  browserLaunchPromise = null;
}
