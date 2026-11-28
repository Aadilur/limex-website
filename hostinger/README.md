# Limex on Hostinger Web/Cloud

This `hostinger` branch contains the single-process Hostinger runtime and persistent local media adapter. It is isolated from `main`, so Railway continues to build its existing configuration and source.

## Hostinger Web App settings

- Connect `Aadilur/limex-website` and select the `hostinger` branch for the `nothico.com` Web App.
- Node version: 20 or newer.
- Build command: `npm run hostinger:build`
- Start command: `npm run hostinger:start`
- Hostinger supplies `PORT`. The app uses one listener for Next.js pages/assets and Fastify `/api` routes.

## Environment

Create a new MariaDB database and database user in hPanel. Add these values in the app's protected environment settings:

- `DATABASE_URL` using the exact Hostinger database host, database name, and user shown in hPanel. URL-encode any special characters in the password.
- `ADMIN_USERNAME`
- `ADMIN_PASSWORD`
- `ADMIN_SESSION_SECRET` (unique, at least 16 characters)
- `NODE_ENV=production`
- `CORS_ORIGIN=https://nothico.com`.
- `STORAGE_DRIVER=local`
- `HOSTINGER_STORAGE_DIR` is optional. If omitted, media is stored in `limex-media` under the Node account's home directory.

Do not set the Railway `DATABASE_URL` on this app. Do not put passwords or keys in the ZIP or source files.

## Database and media

The Hostinger start command applies pending Prisma migrations and never seeds or truncates the database. It may create the schema on first launch. The new database remains empty until the separate database data export is imported through hPanel.

New uploads are written outside `hbuilds/` and `public_html/`. A redeploy does not clean or replace that directory. Run `npm run hostinger:storage-check` after the first deploy and again after a redeploy; keep the same `HOSTINGER_STORAGE_DIR` value. Do not use a path under the application build, `hbuilds/`, or `public_html/`.

Existing S3 media is migrated separately. Export it from the source S3 bucket, then extract its archive into the exact `HOSTINGER_STORAGE_DIR`, preserving the object-key folder structure. Keep the source bucket intact until the Hostinger preview shows all existing images and the final cutover is verified. The migration export must complete successfully before importing; a partial media export is not safe to use. The ZIP contains no live database data or media.

## Preview checks

1. Confirm the app is healthy on the temporary domain and `/api/health` responds.
2. Confirm admin login, a public page, a blog detail page, and one image upload/read.
3. Run the storage check before and after redeploy; confirm a previously uploaded image still loads.
4. Import the complete database and media exports, then verify record totals and existing media before changing DNS.
5. Keep Railway available for rollback until Hostinger is fully verified. The existing Hostinger placeholder was moved to a temporary domain when `nothico.com` was connected to this app.
