import jwt from 'jsonwebtoken';
import { getJwtSecret, JWT_EXPIRES_IN } from '../config/jwt.js';

const COOKIE = 'pixx_session';

/** The address of the person signing in. The last one was added by our own web server; the ones before it can be made up. */
export const callerIp = (req) =>
  String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket?.remoteAddress || '';

const cookieOptions = (req) => ({
  httpOnly: true, // page scripts cannot read it
  secure: !['localhost', '127.0.0.1'].includes(req.hostname),
  sameSite: 'lax', // other websites cannot use it
  path: '/api',
});

/**
 * Starts a signed-in session. When the website and this API share one site (the browser says so), the session
 * is kept in a protected cookie and the page never sees it. Browsers block that cookie between two different
 * sites, and inside another site's frame, so there the page still gets a token to send itself.
 */
export const startSession = (req, res, userId) => {
  const token = jwt.sign({ id: userId }, getJwtSecret(), { expiresIn: JWT_EXPIRES_IN });
  const sameSite = ['same-origin', 'same-site'].includes(req.headers['sec-fetch-site']);
  if (!sameSite || req.body?.framed) return { token };
  res.cookie(COOKIE, token, { ...cookieOptions(req), expires: new Date(jwt.decode(token).exp * 1000) });
  return {};
};

export const endSession = (req, res) => res.clearCookie(COOKIE, cookieOptions(req));

/** The session sent with a request, or null. */
export const readSession = (req) => {
  const [scheme, bearer] = String(req.headers.authorization || '').split(' ');
  if (scheme === 'Bearer' && bearer) return bearer;
  // The browser adds the cookie by itself, so a request must also carry this header. Another website cannot
  // add it without permission from this API, which only our own websites have.
  if (req.headers['x-requested-with'] !== 'XMLHttpRequest') return null;
  const cookie = String(req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`));
  return cookie ? decodeURIComponent(cookie.slice(COOKIE.length + 1)) : null;
};
