import { publicVerificationMessage } from './public-verification-message.js';

const unavailable = 'Verification is temporarily unavailable. Please try again later.';

// Gateway funding and configuration errors describe our infrastructure. They
// must never be presented as a customer's wallet balance or identity problem.
function isOperationalFailure(message: string) {
  const text = message.toLowerCase().replace(/[_-]+/g, ' ');
  return /\b(?:insuff?icient|insufficent|insuficient|not enough|low|zero)\b.{0,35}\b(?:balance|funds|credits|funding)\b|\b(?:balance|funds|credits)\b.{0,25}\b(?:low|insufficient|exhausted|depleted|too low)\b/.test(text) ||
    /\b(?:rate limit|too many requests|unauthori[sz]ed|forbidden|timed? out|timeout|gateway|not configured|service unavailable|internal server|connection refused|network error|provider could not complete|provider did not return|response could not be confirmed|temporarily unavailable|try again later)\b/.test(text) ||
    /^(?:verification|request|lookup|transaction|operation) (?:has )?(?:failed|unsuccessful|could not be completed)[.!]?$/.test(text);
}

/** Prefer the latest actionable identity failure across the attempted providers. */
export function verificationFailureReason(messages: readonly (string | undefined)[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]?.trim();
    if (!message || isOperationalFailure(message)) continue;
    const safe = publicVerificationMessage(message, unavailable);
    if (safe !== unavailable) return safe;
  }
  return unavailable;
}
