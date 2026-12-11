import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';

// Writes JSON to a temporary file in the same directory and renames it into place; the temporary file is removed on failure.
export async function writeJsonFileAtomic(file: string, value: unknown, mode = 0o644): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value), { mode, flag: 'wx' });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
