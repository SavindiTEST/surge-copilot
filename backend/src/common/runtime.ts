import { timingSafeEqual } from 'crypto';
import { waitUntil } from '@vercel/functions';

/**
 * True when the backend runs as a Vercel Function (the live site).
 * Vercel sets VERCEL=1 for every deployment.
 */
export const ON_VERCEL = Boolean(process.env.VERCEL);

/**
 * Keeps a Vercel Function running until background work (such as CV
 * processing) has finished, even after the response was sent — up to the
 * function's maximum duration. Outside Vercel it does nothing: the work
 * simply carries on in the running server.
 */
export function keepAlive(work: Promise<unknown>) {
  if (!ON_VERCEL) return;

  try {
    waitUntil(work.catch(() => undefined));
  } catch {
    // No request in progress (e.g. a timer): nothing to extend.
  }
}

/** Constant-time check of an "Authorization: Bearer <secret>" header. */
export function bearerMatches(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || !header) return false;

  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);

  return expected.length === given.length && timingSafeEqual(expected, given);
}
