import { describe, expect, it } from 'vitest';
import { verificationFailureReason } from '../verification-failure-reason.js';

describe('verification fallback failure messages', () => {
  it('keeps the latest identity reason when the last gateway has insufficient funds', () => {
    expect(verificationFailureReason(['No record found', 'BVN is suspended', 'Insufficient wallet balance']))
      .toBe('This BVN has been suspended. Please contact your bank for assistance.');
    expect(verificationFailureReason(['NIN not found', 'Insufficient balance', 'Insufficient balance']))
      .toBe('Record not found. Please check the details and try again.');
  });
  it('hides gateway failures when no identity reason is available', () => {
    expect(verificationFailureReason(['Insufficient balance', 'Insufficient funds', 'Too many requests']))
      .toBe('Verification is temporarily unavailable. Please try again later.');
  });
  it('preserves a later actionable failure and removes provider branding', () => {
    expect(verificationFailureReason(['No record found', 'Invalid NIN', 'Techhub: insufficient balance']))
      .toBe('Invalid NIN. Please check the number and try again.');
  });
});
