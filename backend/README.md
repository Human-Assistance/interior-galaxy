# INTERIOR GALAXY backend

## Requirements
- Node.js 20 or newer
- PostgreSQL 14 or newer

## Local setup
1. From this folder, install dependencies: `npm install`.
2. Copy `.env.example` to `.env` and set a strong, unique `JWT_SECRET`, PostgreSQL `DATABASE_URL`, and admin credentials. Use an admin password of at least 12 characters. To import photos from shared Google Drive folders in Past Projects, enable the Google Drive API in Google Cloud, create an API key restricted to that API, and set `GOOGLE_DRIVE_API_KEY` in the backend environment. Individual shared file links do not require this key.
3. Create the PostgreSQL database named `interior_galaxy`.
4. Run `npm run db:generate`.
5. Run `npm run db:migrate -- --name init`.
6. Run `npm run db:seed` to create/update the first admin account from the environment variables.
7. Run `npm run dev`. Health check: `http://localhost:4000/api/health`.

Open `../admin/index.html` through a local static server. If the API is hosted elsewhere, set the browser local storage key `ig_api_url` to the API base URL before opening the dashboard. Configure `CORS_ORIGIN` to the exact admin website origin.

## Admin dashboard
Open the admin page and sign in using `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Past Projects accepts individual Google Drive image links and PDF links; importing all images from a Drive folder requires `GOOGLE_DRIVE_API_KEY` and the folder must be shared as Anyone with the link — Viewer. Shared-drive folders are supported. The dashboard also supports product photo uploads, product removal, enquiry status changes and project creation. Product photos are stored as image data URLs in the database; use compressed images under 5 MB.

## API overview
- `GET /api/health`
- `POST /api/auth/login`, `GET /api/auth/me`
- `GET /api/products`
- `POST /api/enquiries`
- Authenticated: `GET /api/admin/overview`
- Authenticated: product CRUD under `/api/admin/products`
- Authenticated: orders under `/api/admin/orders`
- Authenticated: enquiries under `/api/admin/enquiries`
- Authenticated: projects under `/api/admin/projects`
- Authenticated: Razorpay order/signature endpoints under `/api/payments/razorpay`

The public catalogue reads active products from `GET /api/products`. Customers enquire through WhatsApp or visit the store; there is no cart, checkout, buy-now button or payment gateway.

## Production checklist
- Use HTTPS and a managed PostgreSQL database.
- Set strong secrets in the hosting provider's secret manager; never commit `.env`.
- Restrict CORS to the deployed admin/site origins.
- Add email verification/password reset, audit logs, backups, monitoring and a payment webhook before production.
- Add CSRF protections if authentication is ever moved from bearer tokens to cookies.
- Configure the WhatsApp number and store address/map link in the storefront before launch.

This is a starter implementation, not a production-audited commerce system.
