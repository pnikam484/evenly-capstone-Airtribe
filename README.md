# Evenly

Evenly helps friends share the cost of going out without keeping score in their heads, so the person who paid gets paid back, nobody has to chase, and money never becomes the reason a friendship cools.

This is a deployable MVP for the AI First Product Management capstone brief. It is intentionally small: a mobile-first web app with a tiny Node server, no build step, and no external npm dependencies.

## Run locally

```bash
npm start
```

Open `http://localhost:3000`.

## Deploy

### Render

1. Push this folder to GitHub.
2. Create a new Render Web Service from the repo.
3. Build command: leave blank or use `npm install` (there are no dependencies).
4. Start command: `npm start`.
5. Add environment variables if needed:
   - `PORT` is provided by Render.
   - `OPENAI_API_KEY` enables the AI expense-draft parser.
   - `OPENAI_MODEL` is optional; default is `gpt-4o-mini`.

### Railway / Replit / similar Node hosts

Use `npm start` as the start command. The app reads `PORT` from the environment.

## What the MVP does

- Create a group and invite friends with a short invite code.
- Join a group from a mobile browser.
- Log a shared expense before everyone has joined.
- Split by equal amounts, custom amounts, percentages, or shares.
- Show each person only balances involving them.
- Let the person who owes mark “I paid”.
- Count settlement only after the payer confirms.
- Generate a UPI pay link when the payer has saved a UPI ID. Evenly does not hold or move money.
- Report the capstone scoreboard with definitions.
- Draft an expense from messy bill text. With `OPENAI_API_KEY`, this uses an AI API; without it, a local fallback parser still creates an editable draft.

## Privacy and guardrails

- No public rankings of who owes most.
- No group-visible chasing feed.
- Expense details are returned only to the payer and participants.
- Balances are pairwise and shown only to the signed-in member.
- A settlement does not count until the payer confirms it.
- Evenly links to UPI but is not a wallet, lending, credit, or payments product.

## Data note

The MVP stores data in `data/db.json` so it can deploy anywhere with no database setup. For a larger real launch, move storage to Postgres/Supabase and add real authentication. For the capstone, report exactly how the scoreboard was measured and exclude your own/test accounts.

## AI use

AI is used for one narrow job: turning messy bill text such as “Dinner ₹2400, Pravin paid, split with Asha and Rohan” into an editable expense draft. The maths and settlement state remain deterministic rules, because money state should not depend on a model guess.
