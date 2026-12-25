# FinVault — personal savings and expense tracker

FastAPI + PostgreSQL (SQLite locally), with the FinVault (Stitch) design. No CDN needed at runtime.

## Run on your computer
    pip install -r requirements.txt
    python finance_tracker.py
Open http://localhost:8000 and create an account. Data is kept in `finvault.db`; back that file up.

## Deploy: frontend on Vercel, backend on Render
`vercel.json` serves the screens from Vercel and forwards `/api/...` to the Render service, so the
browser only ever talks to one address (no CORS setup, and the sign-in cookie works normally).

1. Download any records from your current site as CSV: `https://<your-site>/export`.
2. Create a PostgreSQL database that does not expire (for example Neon, Singapore region) and copy
   its connection string.
3. Push this folder to your GitHub repo.
4. **Render** (backend): set the environment variable `DATABASE_URL` to the connection string.
   Build `pip install -r requirements.txt`, start `python finance_tracker.py`. Deploy it first.
5. **Vercel** (frontend): if your Render address is not `personal-finance-tracker-2-qnb1.onrender.com`,
   change it in `vercel.json`. Import the repo and leave the build settings to `vercel.json`.
6. Open the Vercel address, create your account, then Settings → Import CSV.

A free Render service sleeps after 15 idle minutes and takes about a minute to wake.

## Money rules
- Net savings = income − expenses
- Available balance = opening balance + income − expenses − savings deposits + savings withdrawals
- Savings balance = opening savings + savings deposits − savings withdrawals
- Savings percentage = net savings ÷ income
- Deposits and withdrawals are your own money moving; they are never income or expense.

## Admin
Forgotten password (no email is sent by the app): `python manage.py reset-password you@example.com`
with the same `DATABASE_URL` as the server.

## Development
    pip install -r requirements-dev.txt && python -m pytest -q
Styles: after changing classes in `static/app.js`, rebuild `static/app.css` (Tailwind 3):

    npm i tailwindcss@3 @tailwindcss/forms @tailwindcss/container-queries
    npx tailwindcss -c frontend/tailwind.config.js -i frontend/input.css -o static/app.css --minify

## Limits
- PDF text is rendered for Latin and Devanagari scripts; other scripts may show as boxes.
- One currency (INR).

## Credits
Piyush Jha. Fonts and Chart.js are bundled under their own licences (OFL, DejaVu, Apache 2.0, MIT).
