/**
 * Sends one synthetic test email through 1Send to an address the developer approves:
 *
 *   npm run onesend:test -- --to you@example.com --approve
 *
 * Reads ONESEND_KEY from the environment (or from .env, which the npm script passes
 * with tsx --env-file). The message holds no project, customer or account content:
 * only a fixed sentence and the request id that 1Send answers with.
 *
 * The script refuses to run without `--to` and `--approve`, so a test send is always
 * an explicit choice. The onboarding sender reaches team members only and uses the
 * free trial emails. Print the request id and its status; nothing else.
 */
import { ONESEND_ONBOARDING_FROM, createOneSendMailer } from '../src/lib/mailer/onesend.js';

const SUBJECT = '1Send test from NEXORA';

function readFlag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) {
    return undefined;
  }
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

const recipient = readFlag('to');
const approved = process.argv.includes('--approve');

if (!recipient || !approved) {
  console.error(
    'Usage: npm run onesend:test -- --to <your approved address> --approve\n' +
      'The address must be your own and a team member address that 1Send recognises.',
  );
  process.exitCode = 1;
} else {
  const mailer = createOneSendMailer({ apiKey: process.env.ONESEND_KEY });

  if (mailer.mode === 'mock') {
    console.error('ONESEND_KEY is empty or "mock". Add a real key to .env (see .env.example) and run again.');
    process.exitCode = 1;
  } else {
    try {
      const sent = await mailer.sendEmail({
        from: ONESEND_ONBOARDING_FROM,
        to: [recipient],
        subject: SUBJECT,
        text: 'This is a synthetic test message from the NEXORA backend integration. No action is needed.',
        html: '<p>This is a synthetic test message from the NEXORA backend integration. No action is needed.</p>',
      });

      if (!sent.success) {
        console.error(`1send refused the message: ${sent.code ?? 'no code'} (${sent.error})`);
        process.exitCode = 1;
      } else if (sent.message === 'mock') {
        console.error('Mock mode: no HTTP call was made.');
        process.exitCode = 1;
      } else {
        console.log(`1send accepted the test email. Request id: ${sent.message}`);
        if (sent.suppressed && sent.suppressed.length > 0) {
          console.log(`Suppressed recipients: ${sent.suppressed.length} (nothing was sent to them).`);
        }
        const status = await mailer.getStatus(sent.message);
        console.log(`Delivery status: ${String(status.status ?? 'unknown')}`);
      }
    } catch (error) {
      console.error(`1send request failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      process.exitCode = 1;
    }
  }
}
