import type { NextFunction, Request, Response } from 'express';
import { scrubProviderBrandDeep } from '../lib/provider-brand.js';

/**
 * Hides upstream provider names from everything customers receive as JSON:
 * verification results and messages, transaction descriptions (including rows
 * written before this existed), notifications, error messages.
 *
 * NOT applied to /api/admin (staff need to see providers) or /api/webhooks
 * (those responses go to the providers themselves).
 */
export function brandScrub(req: Request, res: Response, next: NextFunction) {
  const path = req.originalUrl || req.url;
  if (path.startsWith('/api/admin') || path.startsWith('/api/webhooks')) return next();
  const json = res.json.bind(res);
  res.json = ((body?: unknown) => json(scrubProviderBrandDeep(body))) as typeof res.json;
  next();
}
