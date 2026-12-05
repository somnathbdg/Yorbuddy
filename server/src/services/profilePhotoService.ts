import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getSupabase } from '../config/database.js';
import { BadRequest } from '../middleware/errorHandler.js';

const BUCKET = 'profile-photos';
const MAX_BYTES = 5 * 1024 * 1024;

const IMAGE_TYPES: Record<string, { extension: string; isValid: (bytes: Buffer) => boolean }> = {
  'image/jpeg': {
    extension: 'jpg',
    isValid: bytes => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  },
  'image/png': {
    extension: 'png',
    isValid: bytes => bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  },
  'image/webp': {
    extension: 'webp',
    isValid: bytes => bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP',
  },
};

async function ensureProfilePhotoBucket(): Promise<void> {
  const storage = getSupabase().storage;
  const { data, error } = await storage.getBucket(BUCKET);

  if (!error && data) {
    if (!data.public) {
      throw new Error(`Storage bucket "${BUCKET}" exists but is private. Configure it as a public bucket before uploading profile pictures.`);
    }
    return;
  }

  const { error: createError } = await storage.createBucket(BUCKET, {
    public: true,
    fileSizeLimit: MAX_BYTES,
    allowedMimeTypes: Object.keys(IMAGE_TYPES),
  });

  if (createError) {
    // A concurrent first upload may have created the bucket between get/create.
    const { data: retryData, error: retryError } = await storage.getBucket(BUCKET);
    if (retryError || !retryData?.public) throw createError;
  }
}

/**
 * Authenticated profile-photo upload. Files are validated by MIME and magic
 * bytes, stored under the authenticated user's UUID, and served from a
 * dedicated public bucket. The service-role key remains server-side.
 */
export async function uploadProfilePhoto(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user!.id;
    const mimeType = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const imageType = IMAGE_TYPES[mimeType];

    if (!imageType) throw BadRequest('Only JPG, PNG and WEBP images are supported.');
    if (!Buffer.isBuffer(req.body)) throw BadRequest('Please select an image file.');
    const bytes: Buffer = req.body;

    if (bytes.length < 1 || bytes.length > MAX_BYTES || !imageType.isValid(bytes)) {
      throw BadRequest('Invalid image file. Maximum size is 5 MB.');
    }

    await ensureProfilePhotoBucket();

    const supabase = getSupabase();
    const objectPath = `${userId}/${crypto.randomUUID()}.${imageType.extension}`;
    const { error: uploadError } = await supabase.storage.from(BUCKET).upload(objectPath, bytes, {
      contentType: mimeType,
      cacheControl: '3600',
      upsert: false,
    });
    if (uploadError) throw uploadError;

    const { data } = supabase.storage.from(BUCKET).getPublicUrl(objectPath);
    res.status(201).json({
      data: { photo_url: data.publicUrl, object_path: objectPath },
      message: 'Profile photo uploaded. Save your profile to apply it.',
    });
  } catch (error) {
    next(error);
  }
}
