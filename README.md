# Interior Galaxy

**Dream made into reality** · Architecture · Interior · Landscape · Exterior

## Production architecture
- Customer website: React 18 (src/app.js) with responsive styles in assets/react-site.css.
- Admin dashboard: Angular standalone application (admin-modern/src).
- API: Express + Prisma (backend/src/server.js).
- Database: Neon PostgreSQL.
- Hosting: GitHub Pages for the website/admin; Render for the API.

## Main URLs
- Website: https://human-assistance.github.io/interior-galaxy/
- Admin: https://human-assistance.github.io/interior-galaxy/admin/
- Angular admin direct: https://human-assistance.github.io/interior-galaxy/admin-modern/
- API health: https://interior-galaxy-api.onrender.com/api/health

## Local development
Customer website can be served as static files. For the Angular admin:
```bash
npm install
npm run build:admin
```
For the API:
```bash
cd backend
npm install
npm run dev
```
Configure DATABASE_URL, JWT_SECRET (at least 32 characters in production), CORS_ORIGIN, and initial admin environment variables in the Render service. Never commit secrets.

## Admin capabilities
Product management with image/rate library, product code lookup, Coming Soon selection, deleted-product restore, atomic stock deduction on invoices, automatic catalogue quotations for product-coded requests, enquiries, billing, past projects, Google Drive catalogues, system health diagnostics and a Postman-style API Workbench.

## Deployment
GitHub Actions builds the Angular admin and publishes the existing React/static site together to GitHub Pages on pushes to main. Render deploys the API from backend/.

## Notes
The API Workbench is an in-admin HTTP client for testing API endpoints; it is not the official Postman desktop application. The modern Angular admin is the sole admin interface.
