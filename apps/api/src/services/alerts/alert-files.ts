import { promises as fs } from 'fs';
import path from 'path';
import { isAlertFileName } from './alerts-config.js';

export async function listAlertFiles(alertsDir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(alertsDir);
    const files = entries.filter(isAlertFileName);
    return files.map((f) => path.join(alertsDir, f)).sort();
  } catch {
    return [];
  }
}

export async function readAlertFile<T>(filePath: string): Promise<T | null> {
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content) as T;
  } catch {
    return null;
  }
}
