# CreatorsHelp SMM Panel

A mobile-friendly Node.js + SQLite starter with customer registration/login, wallet, manual UPI deposit requests, service catalogue/order submission through SMMXPERT, order history, and admin deposit/user/order management.

## Important before launch
- This is a starter implementation, not yet a verified production deployment.
- Do not commit `.env`, API keys, passwords, database files, or session files to GitHub.
- SMMXPERT API integration expects the API v2 form fields shown in the supplied documentation screenshot: `key`, `action`, and action-specific parameters. Verify the exact endpoint and API key in the provider account before live orders.
- UPI deposits are manual: users submit UTR; admin must independently verify payment before approving. Never auto-credit based only on a typed UTR.
- Use HTTPS hosting, strong secrets, backups, and test with small amounts before launch.

## Local run
1. Install Node.js 20+.
2. Copy `.env.example` to `.env`.
3. Set a strong `SESSION_SECRET`, unique `ADMIN_PASSWORD`, and private `SMMXPERT_API_KEY`.
4. Confirm `SMMXPERT_API_URL` with SMMXPERT. The screenshot indicates `https://smmxpert.com/api/v2`.
5. Run `npm install` then `npm start`.
6. Open `http://localhost:3000`.

## Hosting
Deploy this as a Node web service on a host that supports persistent disk storage. Configure all `.env` values as host environment variables. Attach the domain only after the app is running with HTTPS. GitHub Pages alone cannot run this backend or safely store the provider API key.

## First admin
At startup, if `ADMIN_EMAIL` and `ADMIN_PASSWORD` are configured and the email does not exist, the app creates the admin account. Change the sample password before deployment. The admin login uses the same login screen.
