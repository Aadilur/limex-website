import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { env } from "../../config/env.js";
import {
  deleteLocalObject,
  getLocalObject,
  resolveLocalStorageRoot,
  uploadLocalObject,
} from "./local-object-storage.js";

export const MAX_TEAM_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_LANDING_LOGO_BYTES = 5 * 1024 * 1024;
export const MAX_BLOG_IMAGE_BYTES = 5 * 1024 * 1024;
export const SIGNED_IMAGE_TTL_SECONDS = 60 * 60;
export const LANDING_LOGO_CACHE_CONTROL = "public, max-age=31536000, immutable";
export const BLOG_MEDIA_CACHE_CONTROL = "public, max-age=31536000, immutable";
export const MEDIA_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";
export const MEDIA_REDIRECT_CACHE_CONTROL = "no-store, max-age=0";

export const teamImageTypes = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
} as const;

export type TeamImageContentType = keyof typeof teamImageTypes;

export const landingLogoTypes = teamImageTypes;
export type LandingLogoContentType = keyof typeof landingLogoTypes;
export const blogImageTypes = teamImageTypes;
export type BlogImageContentType = keyof typeof blogImageTypes;

export const brandLogoTypes = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
} as const;
export type BrandLogoContentType = keyof typeof brandLogoTypes;

export function isSupportedBrandLogoType(
  contentType: string,
): contentType is BrandLogoContentType {
  return contentType in brandLogoTypes;
}

export type ImageUpload = {
  body: Buffer;
  contentType: TeamImageContentType;
};

export type BrandLogoUpload = {
  body: Buffer;
  contentType: BrandLogoContentType;
};

export class StorageConfigurationError extends Error {
  public readonly statusCode = 503;

  public constructor() {
    super("Image storage is not configured.");
    this.name = "StorageConfigurationError";
  }
}

const storageConfig =
  env.BUCKET && env.ENDPOINT && env.ACCESS_KEY_ID && env.SECRET_ACCESS_KEY
    ? {
        bucket: env.BUCKET,
        endpoint: env.ENDPOINT,
        region: env.REGION,
        accessKeyId: env.ACCESS_KEY_ID,
        secretAccessKey: env.SECRET_ACCESS_KEY,
      }
    : null;

const storageClient = storageConfig
  ? new S3Client({
      region: storageConfig.region,
      endpoint: storageConfig.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: storageConfig.accessKeyId,
        secretAccessKey: storageConfig.secretAccessKey,
      },
    })
  : null;

const localStorageRoot =
  env.STORAGE_DRIVER === "local"
    ? resolveLocalStorageRoot(env.HOSTINGER_STORAGE_DIR)
    : null;

function requireStorage() {
  if (!storageConfig || !storageClient) throw new StorageConfigurationError();
  return { config: storageConfig, client: storageClient };
}

export function isSupportedTeamImageType(
  value: string,
): value is TeamImageContentType {
  return Object.prototype.hasOwnProperty.call(teamImageTypes, value);
}

export function isSupportedLandingLogoType(
  value: string,
): value is LandingLogoContentType {
  return Object.prototype.hasOwnProperty.call(landingLogoTypes, value);
}

export function isSupportedBlogImageType(
  value: string,
): value is BlogImageContentType {
  return Object.prototype.hasOwnProperty.call(blogImageTypes, value);
}

export function createTeamImageKey(contentType: TeamImageContentType) {
  return `about/team/${randomUUID()}${teamImageTypes[contentType]}`;
}

export function createLandingLogoKey(asset: string) {
  return `landing/logos/${asset}`;
}

export function createLandingLogoAsset(
  hash: string,
  contentType: LandingLogoContentType,
) {
  return `${hash}${landingLogoTypes[contentType]}`;
}

export function createBrandLogoKey(asset: string) {
  return `branding/logos/${asset}`;
}

export function createBrandLogoAsset(
  hash: string,
  contentType: BrandLogoContentType,
) {
  return `${hash}${brandLogoTypes[contentType]}`;
}

export function createBlogMediaKey(
  postId: string,
  hash: string,
  contentType: BlogImageContentType,
) {
  return `blog/${postId}/${hash}${blogImageTypes[contentType]}`;
}

export function createMediaObjectKey(
  folderId: string,
  contentType: TeamImageContentType,
) {
  return "media/" + folderId + "/" + randomUUID() + teamImageTypes[contentType];
}

export async function uploadStoredObject(
  key: string,
  image: ImageUpload | BrandLogoUpload,
  options?: { cacheControl?: string },
) {
  if (localStorageRoot) {
    await uploadLocalObject(localStorageRoot, key, image.body);
    return;
  }

  const { config, client } = requireStorage();

  await client.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      Body: image.body,
      ContentType: image.contentType,
      ContentLength: image.body.byteLength,
      CacheControl: options?.cacheControl ?? "private, no-store",
    }),
  );
}

export async function getStoredObject(key: string) {
  if (localStorageRoot) {
    const stored = await getLocalObject(localStorageRoot, key);
    if (!stored) return null;
    const extension = path.extname(key).toLowerCase();
    const contentType = {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
      ".svg": "image/svg+xml",
    }[extension] ?? "application/octet-stream";
    return {
      body: stored.body,
      contentType,
      contentLength: stored.contentLength,
    };
  }

  const { config, client } = requireStorage();

  try {
    const response = await client.send(
      new GetObjectCommand({ Bucket: config.bucket, Key: key }),
    );
    if (!response.Body) return null;

    return {
      body: response.Body,
      contentType: response.ContentType ?? "application/octet-stream",
      contentLength: response.ContentLength,
    };
  } catch (error) {
    const details =
      error && typeof error === "object"
        ? (error as { name?: string; $metadata?: { httpStatusCode?: number } })
        : {};
    if (
      details.name === "NoSuchKey" ||
      details.name === "NotFound" ||
      details.$metadata?.httpStatusCode === 404
    )
      return null;
    throw error;
  }
}

export async function signStoredObject(key: string) {
  if (env.STORAGE_DRIVER === "local") return null;
  if (!key || !storageConfig || !storageClient) return null;

  try {
    return await getSignedUrl(
      storageClient,
      new GetObjectCommand({ Bucket: storageConfig.bucket, Key: key }),
      { expiresIn: SIGNED_IMAGE_TTL_SECONDS },
    );
  } catch (error) {
    console.error(`Unable to sign stored image ${key}.`, error);
    return null;
  }
}

export async function deleteStoredObject(key: string | null) {
  if (!key) return;

  if (localStorageRoot) {
    await deleteLocalObject(localStorageRoot, key);
    return;
  }

  const { config, client } = requireStorage();
  await client.send(
    new DeleteObjectCommand({ Bucket: config.bucket, Key: key }),
  );
}
