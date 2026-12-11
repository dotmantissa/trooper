import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { InputError } from './domain/wire.js';

const limit = 4 * 1024 * 1024;

export async function readJson(path: string | URL, label: string): Promise<unknown> {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error();
      const buffer = Buffer.alloc(limit + 1);
      let length = 0;
      while (length <= limit) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(buffer.subarray(0, length))) as unknown;
        length += bytesRead;
      }
      throw new Error();
    } finally {
      await handle.close();
    }
  } catch {
    throw new InputError(`Cannot read ${label} as a regular JSON file (4 MiB limit).`);
  }
}
