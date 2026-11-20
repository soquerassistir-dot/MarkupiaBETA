# Markupia Beta — GitHub / Cloudflare Pages

This folder contains the frontend source files required for the Markupia Beta website.

## Deploy on Cloudflare Pages
- Framework preset: Vite
- Build command: `npm run build`
- Build output directory: `dist`
- Root directory: repository root

## Local development
`npm ci` followed by `npm run dev`.

The `server/` Python backend and `database/` SQL migration scripts were intentionally excluded from this frontend-only package. Do not commit private credentials.

**Note:** This is a source-only packaging operation, not a full functionality/security audit. Review API endpoints and credentials before publishing.
