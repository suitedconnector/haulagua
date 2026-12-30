import { randomUUID } from 'crypto';
import { NextResponse } from 'next/server';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const ALLOWED_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};
const MAX_SIZE = 10 * 1024 * 1024; // 10 MB
const URL_TTL_SECONDS = 5 * 60;

let client: S3Client | null = null;

function getClient(): S3Client | null {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!accountId || !accessKeyId || !secretAccessKey) return null;

  if (!client) {
    client = new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey },
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });
  }
  return client;
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  }

  const { contentType, size } = (body ?? {}) as { contentType?: unknown; size?: unknown };

  if (typeof contentType !== 'string' || !(contentType in ALLOWED_TYPES)) {
    return NextResponse.json(
      { error: 'Only PDF, JPG, or PNG files are allowed.' },
      { status: 400 },
    );
  }

  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) {
    return NextResponse.json({ error: 'Invalid file size.' }, { status: 400 });
  }

  if (size > MAX_SIZE) {
    return NextResponse.json({ error: 'File must be 10 MB or smaller.' }, { status: 400 });
  }

  const s3 = getClient();
  const bucket = process.env.R2_BUCKET_NAME;
  if (!s3 || !bucket) {
    console.error('[upload] R2 environment variables are not configured');
    return NextResponse.json({ error: 'Upload temporarily unavailable' }, { status: 503 });
  }

  const key = `certificates/${randomUUID()}.${ALLOWED_TYPES[contentType]}`;

  try {
    const uploadUrl = await getSignedUrl(
      s3,
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: size,
      }),
      {
        expiresIn: URL_TTL_SECONDS,
        // Sign these headers so the PUT must match the validated type and size.
        signableHeaders: new Set(['content-type', 'content-length']),
      },
    );

    return NextResponse.json({ uploadUrl, key });
  } catch (err) {
    console.error('[upload] Failed to create presigned URL', err);
    return NextResponse.json({ error: 'Upload failed. Please try again.' }, { status: 500 });
  }
}
