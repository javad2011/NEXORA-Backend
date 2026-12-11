/**
 * One-time password detection.
 *
 * NEXORA must never store or forward authentication codes. The phone checks each
 * message before it leaves the device and the server checks again on arrival, so a
 * message is dropped even if an older app build sends it.
 */
const OTP_KEYWORDS =
  /(\botp\b|one[\s-]?time|verification code|verify code|login code|sign[\s-]?in code|security code|authentication code|access code|do not share|never share|2fa|two[\s-]?factor|authenticator)/iu;

const CODE_PATTERN = /(?<!\d)(\d{4,8})(?!\d)/u;

const OTP_SENDER =
  /(otp|verify|verification|2fa|auth|secure|security|bank|alerts?|code|one[\s-]?time)/iu;

export function isOtpMessage(sender: string, body: string): boolean {
  const text = body.trim();
  if (text.length === 0) {
    return false;
  }
  // A message that is only a short numeric code is an authentication code.
  if (/^\d{4,8}$/u.test(text)) {
    return true;
  }
  if (OTP_KEYWORDS.test(text) && CODE_PATTERN.test(text)) {
    return true;
  }
  // A verification sender with a short code and no other long text.
  if (OTP_SENDER.test(sender) && text.length <= 160 && CODE_PATTERN.test(text)) {
    return true;
  }
  return false;
}

/** Short reason for the dashboard, without the message body. */
export function otpFilterLabel(count: number): string {
  return count === 0
    ? 'No authentication codes found.'
    : `${count} authentication code message(s) were not synced. NEXORA never stores one-time passwords.`;
}
