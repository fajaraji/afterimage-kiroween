import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The backend workspace root (the folder with `apps/lambdas`). Found by walking up from this file,
 * so the same code works from `lib/*.ts` under vitest and from `dist/lib/*.js` under `cdk synth`.
 */
export function backendRoot(start: string = __dirname): string {
  let dir = start;
  while (!existsSync(join(dir, 'apps', 'lambdas', 'package.json'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Cannot find apps/lambdas above ' + start);
    dir = parent;
  }
  return dir;
}

/** Absolute path of a Lambda entry file in `apps/lambdas/src`. */
export function lambdaEntry(file: string): string {
  return join(backendRoot(), 'apps', 'lambdas', 'src', file);
}
