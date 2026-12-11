/**
 * Makes one narrated video with the splain API from a synthetic code example:
 *
 *   npm run splain:test
 *
 * Reads SPLAIN_API_KEY from the environment (or from .env, which the npm script
 * passes with tsx --env-file). The payload holds only the question and the call
 * options: no project files, customer data or credentials. The fixed idempotency
 * key means a second run returns the video of the first run instead of making a
 * new one, so the test never spends more than one video.
 */
import { createSplainClient, SplainApiError } from '../src/modules/splain/splain.client.js';

// Synthetic example. It is not part of this project.
const SYNTHETIC_CODE_EXAMPLE = `export function withRetry(task, attempts = 3) {
  return async function run(...args) {
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await task(...args);
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** (attempt - 1)));
      }
    }
    throw lastError;
  };
}`;

const QUESTION = [
  'Explain this short piece of example code to a beginner in English.',
  'Say what it does, how the retry delay grows and what the caller must handle.',
  'Use a code example that is not part of any real product.',
  '',
  '```js',
  SYNTHETIC_CODE_EXAMPLE,
  '```',
].join('\n');

const IDEMPOTENCY_KEY = 'nexora-splain-smoke-test-v1';

if (!process.env.SPLAIN_API_KEY) {
  console.error('SPLAIN_API_KEY is not set. Add it to .env (see .env.example) and run again.');
  process.exitCode = 1;
} else {
  const client = createSplainClient({ apiKey: process.env.SPLAIN_API_KEY });

  try {
    const created = await client.createExplainer({
      question: QUESTION,
      length: 0.5,
      audience: 'restricted',
      idempotencyKey: IDEMPOTENCY_KEY,
    });

    console.log(`splain accepted the call: ${created.id} (${created.status})`);
    console.log(`Video page: ${created.url}`);

    const explainer = await client.waitForExplainer(created.id, { timeoutMs: 150_000 });
    if (explainer.status === 'ready') {
      console.log(`Video ready: ${explainer.title ?? created.id}`);
      console.log(`Watch it: ${explainer.url}`);
    } else if (explainer.status === 'failed') {
      console.log(`Video failed: ${explainer.error ?? 'no reason given'}`);
      process.exitCode = 1;
    } else {
      console.log('Video still generating. Open the video page to watch it when it is ready.');
    }
  } catch (error) {
    if (error instanceof SplainApiError) {
      console.error(`splain returned ${error.status || 'no status'} ${error.code}: ${error.message}`);
    } else {
      console.error(error instanceof Error ? error.message : error);
    }
    process.exitCode = 1;
  }
}
