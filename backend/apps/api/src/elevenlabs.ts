import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';

/**
 * Server-side ElevenLabs client. Never import this from browser code.
 * ELEVENLABS_API_KEY must be in the process environment; when it is not,
 * the repository-root `.env` is loaded (Node does not read env files by itself).
 */
export function createElevenLabsClient(): ElevenLabsClient {
  if (!process.env.ELEVENLABS_API_KEY) {
    for (const candidate of [resolve(process.cwd(), '../.env'), resolve(process.cwd(), '../../.env'), resolve(process.cwd(), '../../../.env')]) {
      if (existsSync(candidate)) {
        process.loadEnvFile(candidate);
        if (process.env.ELEVENLABS_API_KEY) break;
      }
    }
  }
  if (!process.env.ELEVENLABS_API_KEY) {
    throw new Error('ELEVENLABS_API_KEY is not set');
  }
  return new ElevenLabsClient();
}
