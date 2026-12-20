// Repository-only; nothing here ships with the plugin. The workspace's Nx plugin loads it on every nx command, so it
// imports only Node.js built-ins.
import { readFileSync } from 'node:fs';

export function readJson(path: string): unknown {
  const text = readFileSync(path, 'utf8');

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not JSON`, { cause: error });
  }
}
