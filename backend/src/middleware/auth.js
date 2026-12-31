import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { getJwtSecret } from '../config/jwt.js';
import { readSession } from '../services/sessionService.js';

/**
 * Middleware to protect private routes via JWT authentication.
 * Single authorized user validation.
 */
export const protect = async (req, res, next) => {
  const token = readSession(req);

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Access denied. Authorization token required.',
    });
  }

  try {
    const secret = getJwtSecret();
    const decoded = jwt.verify(token, secret);

    const user = await User.findById(decoded.id).select('-password');
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid session. Authorized user no longer exists.',
      });
    }

    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Access restricted. User account is deactivated.',
      });
    }

    req.user = user;
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: 'Session invalid or expired. Please sign in again.',
      error: error.message,
    });
  }
};

export default protect;
