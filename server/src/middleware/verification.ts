import { Request, Response, NextFunction } from 'express';
import { getSupabase } from '../config/database.js';
import { Forbidden } from './errorHandler.js';
import { isUserVerified } from '../services/verificationService.js';

/**
 * Middleware to require verified email and approved KYC. Phone OTP is not used.
 * Must be used after `authenticate` middleware.
 * Admin users bypass this check.
 */
export async function requireVerification(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) {
      return next(Forbidden('Authentication required.'));
    }

    // Admins bypass verification checks
    if (req.user.role === 'admin') {
      return next();
    }

    const supabase = getSupabase();
    const verified = await isUserVerified(supabase, req.user.id);

    if (!verified) {
      return next(
        Forbidden('Complete verification required. Please verify your email and complete KYC to access buddy profiles.')
      );
    }

    next();
  } catch (err) {
    next(err);
  }
}
