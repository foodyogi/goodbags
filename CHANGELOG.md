# Changelog

## 1.0.23

- Crawlers and AI answer engines that don't run JavaScript now see real pages. Before, every URL returned the same empty app shell (0 words, no H1, one shared title). The build now renders Home, How It Works, Features, FAQ, Charities, Food Yoga International, Terms, Privacy and Help to static HTML (`script/prerender.ts`, `client/src/entry-server.tsx`) into `dist/prerender/`, and the server sends that file for its route (`/faq` and `/faq/`). Every other route, including the admin, token and wallet pages, still gets the plain SPA shell. A page that fails to render only logs a warning and keeps the shell, so the build never fails because of it.
- Each of those pages has its own title, description, canonical link and Open Graph/Twitter title and description (`shared/page-meta.ts`), in the static HTML and in the browser tab.
- New `/llms.txt` with a short summary of GoodBags, the fee split and the public pages. It used to return the app's HTML.
- The homepage and the X login error banner no longer read `window` during the first render, so they can render at build time. No visible change.
- The charity directory shows its "onboarded · listed" counts only once the list has loaded, so the static page never claims "0 onboarded".
- No change to fees, launches, Test Mode, the API or the database.

## 1.0.22

- The "Test launch (no wallet, no transaction, nothing on-chain)" toggle is now the first thing in the launch form, above Token Name (same state, data-testids and behaviour; the old toggle near the launch button is gone). While Test Mode is on, a compact banner, "Test Mode: nothing will be launched and no SOL will be spent.", sits at the top of the form and stays in view as you scroll it. No change to fees, the launch or permission-request flows, or what a test launch does.

## 1.0.21

- Fee split for NEW launches (approved by the founder): the 3.75% buyback share now goes to the charity. The GoodBags split is charity 8000 BPS plus any donated creator share, creator 2000 BPS minus it, and no buyback claimer (BPS total 10000 between the two). With Bags.fm's 25% deployer share, the charity gets 60% (Donate 0%) to 75% (Donate 100%) of a new coin's shared trading fees; the creator's share at every tier is exactly as before (40% down to 25%). New fee-share configs list only the creator and the charity.
- Coins launched before this keep their on-chain split. Their records are not rewritten, and token pages, the charity portal and verified totals show each coin's own stored split; the buyback line appears only on coins that have one. Older tiers are still recognised (`computeOriginalFeeSplit`). Fix: the charity portal showed a stored 0 BPS share as the default (`||` instead of `??`).
- The new figures come from `shared/feeSplit.ts` (`NEW_LAUNCH_CHARITY_RANGE`, "60% to 75%") on the homepage hero and fee table, launch form and its tiers, How It Works, Features, FAQ (and its JSON-LD), Terms, the Food Yoga International page, the charity invite email text and the charity permission email; the static crawler HTML and the README are checked against it by tests.
- GoodBags is no longer tied to the $FYI token (launched directly on Bags.fm, with fees going to the founder's personal wallet): removed the FYI Buyback Dashboard page and footer link, the homepage's featured $FYI card and its `/api/config/featured-project` endpoint, the $FYI fee disclosure, the "Jupiter (Buyback Swaps)" footer link, all FYI buyback copy, the buyback service and its scheduled job, `/api/buyback/stats`, `/api/buyback/history` and `/api/admin/buyback/execute`, the `@jup-ag/api` dependency, and the unused FYI constants. Food Yoga International stays a normal onboarded charity with its own wallet. The `buybacks` table and `buyback_bps` column are kept, unused, so no migration is needed.
- No change to Test Mode, the creator's share, the 25% Bags.fm deployer share, or how already-launched coins are recorded.

## 1.0.20

- Admin: a search box at the top of the charity page filters the Awaiting Approval, Pending Verification, Approved, Launch requests, Merged and Excluded lists as you type (debounced, case-insensitive). It matches charity name, id, X handle, website, email and EIN (with or without the dash), and for launch requests also the coin name, ticker and creator wallet. It shows a count such as "12 of 296" and a Clear button, and the search stays when you switch tabs. Tab counts show the filtered numbers.

## 1.0.19

- Coin preview: under the launch form's Token Image field, a round coin preview (96px, coin-style border) appears as soon as there is an image, pasted or uploaded, with the token name and ticker beside it. A link that doesn't load shows a placeholder and "This image link didn't load, check the URL" instead of a broken image, and "Remove" clears the image. The charity's approval page and the creator's launch request card use the same preview.
- Admin: a "Launch requests" tab lists permission requests with status, charity, coin, creator wallet, date and whether the charity was emailed. For a pending request the charity was never emailed (no address on file, or the send failed), the admin enters a contact email and clicks "Send approval email": it sends the existing approval email with a fresh secure link (only its hash is stored, and every earlier link stops working), records the address on the request, and writes a `LAUNCH_REQUEST_EMAIL_SENT_BY_ADMIN` audit entry for every send. The admin can also save the address on a local charity record that has none, so future requests reach it. Backed by the admin-only `GET /api/admin/launch-requests` and `POST /api/admin/launch-requests/:id/send-email`. Creators still can't set a charity's email.
- Fix: approving a request now marks a charity's email verified only when the approval link was sent to that same address.
- No database change.

## 1.0.18

- Creators can choose any bona fide nonprofit in the launch form's search again: local directory records and Change API results (which never appeared before, because the form read the wrong field of the search response). Charities that haven't onboarded are marked "Not onboarded yet"; excluded organizations are never shown.
- Permission before launch: choosing a charity that hasn't onboarded turns the final button into "Request permission from this charity". The creator fills in the whole coin (name, symbol, image, description, initial buy, donation tier) and an optional email, and `POST /api/launch-requests` saves a launch request. Nothing happens on-chain and no SOL is spent. Requests are rate limited per IP and per wallet, a duplicate pending request for the same charity, symbol and creator is refused, and excluded organizations can't be requested.
- The charity is emailed (new Resend template) who is asking, the coin details and its share of trading fees in exactly the wording the launch form shows (one shared source, `shared/launch-split-copy.ts`), with a secure link to `/charity-portal/request`. The email address comes only from GoodBags' directory record or the Change API, never from the creator; only hashes of the link token and the creator's key are stored. With no email on file, or no RESEND_API_KEY, the request is saved and the creator is told plainly, with the "invite it to register" link.
- On that page the charity approves or declines (optional note). Approving confirms how it receives its share: a Solana wallet (must be a real public key), or its X account, signed in with the existing X sign-in; an X handle already on file must match the signed-in account. Approval onboards the charity (its directory record, or a new one for a Change API nonprofit), so later creators can choose it without asking. The creator is emailed, and My Impact shows each request's status with "Approved, ready to launch" and a one-click "Launch now". Requests expire after 14 days.
- Server enforcement: a launch that names a request must come from its creator wallet and key while it is approved, unexpired and unused. The server replaces the charity, coin details and tier with the request's, so the fee recipient is the one the charity confirmed, never anything the client sends. The request is marked launched before the coin is saved, so it can't be reused, and the coin starts approved ("Official"). Launches without a request are unchanged, and the launch routes still refuse charities that haven't onboarded. The exclusion check still runs first.
- New table `launch_requests` (migration `migrations/0001_launch_requests.sql`).
- FAQ, help and launch form copy describe approval before launch.
- No change to fee percentages, the fee split, who receives fees, Test Mode, or launches for onboarded charities.

## 1.0.17

- Policy: GoodBags does not list organizations whose main activity is political campaigning or lobbying. One shared list (`shared/excluded-organizations.ts`) covers ACLU, Amnesty International USA, Human Rights Watch, Greenpeace, 350.org, Climate Action Network, NAACP, Southern Poverty Law Center and Planned Parenthood, matched by seed id, EIN, normalized name and X handle.
- They are removed from the seed directory and the admin X-handle sync list. At startup, any matching database record is hidden with the new status `excluded` (never deleted) and gets a `CHARITY_EXCLUDED` audit entry; launched tokens that reference one are logged and left unchanged. The seed never inserts or updates an excluded record, so a restart can't revive one.
- Excluded organizations don't appear in the public directory, the public charity API, or the launch form search, including Change API results and Change detail lookups. They can't be registered or approved: the EIN check and the application show "GoodBags does not list political advocacy organizations". Admins see them in a collapsed "Excluded" list, with any tokens that reference them.
- The launch API (`/api/tokens/prepare`, `/api/tokens/config`, `/api/tokens/launch`) rejects a launch for an excluded organization with a 400 "GoodBags does not list political advocacy organizations…", whether it's chosen as a local record, a Change API id, or matches by EIN or name. Nothing else in the launch flow, fees or Test Mode changes.
- The footer shows the app version (for example "v1.0.17") next to the copyright line, read from package.json at build time.

## 1.0.16

- Admin: duplicates that were approved before 1.0.14 can now be merged. Each charity in the Approved tab has a "Merge into…" action. It shows the matching records (directory record first, selected by default) and, before you confirm, what the target keeps (id, name, X handle and confirmation, wallet, payout method, onboarded state), what will be copied, and which launched tokens will be re-pointed. Backed by the admin-only `POST /api/admin/charities/:id/merge`.
- Merges never downgrade the record that is kept: a confirmed X handle, wallet, payout method and onboarded state are never overwritten. Only what the target lacks, or what improves it, is copied (official email and its verification, EIN, Every.org verification, an X confirmation). The approval-time merge uses the same rules.
- Each merge runs as one database transaction: the target's update, re-pointing `launched_tokens.charity_id` from the merged record to the kept one, hiding the merged record (status `merged`) and the `CHARITY_MERGED` audit entry, which lists every re-pointed token id and mint. If any step fails, nothing changes. Only the charity id reference on a token changes: no mint, fee split, fee recipient, claim, approval or on-chain data.
- Duplicates are also matched by identical organisation name.
- `GET /api/charities/:id` with a merged record's id returns the record it was merged into, so old links keep working. Merged records are hidden from the directory, the launch form and the Approved list, and listed in a collapsed "Merged" list for the audit trail.
- The startup seed never touches a merged record, so a restart can't undo a merge or revive one.

## 1.0.15

- A small, low-contrast lock icon at the end of the footer's bottom row links to the admin page (`/admin/charities`), with "Admin" as its accessible label and tooltip. Admin login is unchanged and still needs ADMIN_SECRET; there is no admin link anywhere else.
- Admin pages stay out of search: `/admin` and `/admin/*` are served with a `<meta name="robots" content="noindex, nofollow">` tag in the HTML and an `X-Robots-Tag: noindex, nofollow` header, and robots.txt now has `Disallow: /admin` (nothing else is blocked). Admin pages are not in the sitemap, and tests check they stay out of it.

## 1.0.14

- Fix: a charity that chose X payout could never become onboarded, because only the admin's hard-coded sync list ever confirmed an X handle. A charity now confirms its handle by signing in with that X account (the existing X sign-in) on a new page, `/charities/<id>/confirm-x`, reached from a new "Confirm X" step in the application, the success screen, and a link in the verification email. Only a signed-in X account matching the handle (ignoring case) sets the confirmation (`POST /api/charities/:id/confirm-x`); a different account is told which account is signed in and which is required, and nothing changes.
- X handles are validated everywhere a charity handle is saved, with one shared `normalizeXHandle` (`shared/x-handle.ts`): it trims, strips a leading @ and x.com/twitter.com links down to the username, and accepts only 1 to 15 letters, numbers or underscores. A website such as "julianasfarm.org" is rejected with "That looks like a website, not an X handle". The admin sync list now skips and reports invalid entries.
- The application's success screen says "X account confirmed" only when the server has confirmed it, and otherwise "X handle entered, not confirmed yet" with the confirm link. The charity status endpoint now reports the handle, its confirmation, the payout method and whether the charity is onboarded.
- Admin: an Edit action (awaiting, pending and a new Approved tab) corrects a charity's X handle (normalized) and/or Solana wallet (must be a real public key), via the admin-protected `POST /api/admin/charities/:id/edit`, with a `CHARITY_EDITED_BY_ADMIN` audit entry. Changing the handle clears its X confirmation. Each X-payout card shows whether the handle is confirmed and the charity's confirm link.
- Admin: approving an application that is the same organisation as a directory charity (same EIN, X handle or website domain) shows the record it will merge into first. Merging keeps the directory record and id (so existing links and coins keep working), copies over the verified email, EIN verification, X handle and confirmation, wallet and payout method, and hides the application (status `merged`, `CHARITY_MERGED` audit entry). The admin can instead approve it separately if it's a different organisation. Approval of an X-payout charity now also needs a valid handle.
- Restarting no longer overwrites the X handle or payout method of a directory charity that has claimed its listing or confirmed its X handle.
- No change to fee percentages, the fee split, who receives fees, Test Mode, or the launch flow for charities that are already onboarded.

## 1.0.13

- Diagnostics for the Phantom "Request blocked" seen while signing the fee configuration transaction. Right before each launch transaction goes to the wallet (each fee config transaction, then the launch transaction), the browser console shows a "[Launch TX check]" block: step, instruction count, every program called with its name where known (System, Compute Budget, Address Lookup Table, SPL Token, Bags fee-share, Meteora and others, UNKNOWN otherwise), fee payer, required signers and whether each has already signed, SOL transfers and account creations (from, to, amount), lookup tables, recent blockhash, durable nonce use and the transaction as base64.
- New read-only `POST /api/tokens/tx-check` resolves lookup tables and simulates the transaction on our RPC (signature check off, fresh blockhash), returning the result, program logs, compute units and each signer's SOL balance before and after. If the check or simulation fails, the console says so and the launch continues to the wallet as before.
- No change to the fee split, who pays, or what any transaction does: the transactions are logged and simulated exactly as received from Bags.fm, never modified, signed or sent by the check.

## 1.0.12

- Fix: "Connect Wallet" on desktop now connects. Choosing a wallet in the wallet modal only selected it (the provider runs with autoConnect off) and nothing then called connect, so no wallet prompt ever opened. The button now connects the wallet you pick, using Phantom through window.phantom.solana, window.solana or Wallet Standard, including Brave with "Extensions (no fallback)".
- Fix: the automatic connect used inside Phantom's mobile browser and after deep links called a stale connect() right after selecting the wallet and failed with WalletNotSelectedError. It now connects once the selection has taken effect. On desktop, an installed Phantom extension no longer triggers a wallet prompt on page load.
- If no Solana wallet is detected, the button shows "No Solana wallet found" with a link to phantom.com instead of doing nothing.
- Removed the wallet button's repeated per-render console logs.

## 1.0.11

- Test Mode is back: a "Test launch (no wallet, no transaction, nothing on-chain)" toggle in the launch form runs the whole flow (validation, charity selection, donation tier, effective fee split) as a dry run on `POST /api/tokens/test-launch`, without login or a wallet. It makes no Bags.fm launch call, no Solana transaction, no SOL is spent and nothing is saved. The result screen is marked TEST and shows the fee split the coin would get on-chain; the form keeps its details for a real launch.
- Test launches are never stored, so they can't appear anywhere. The real launch route now rejects `isTest`, and test tokens stored by earlier versions are filtered out of every public list and page (home stats, trending, leaderboard, dashboard, sitemap, charity share and fee claims, creator pages, token pages, charity portal, name search). Tests fail if a test token leaks into any public endpoint.
- The dashboard's Live/Test filter is removed (there are no test tokens to show).
- `/api/charities` falls back to the seeded charity list if the database is unavailable, so the directory and launch form keep working.
- FAQ and How It Works explain Test Mode.

## 1.0.10

- X login diagnostics: every failure point in both X login flows logs the step, HTTP status, X's error fields (title, detail, type, errors, OAuth error and description) and the x-rate-limit-* headers, and a successful login logs the X username. Nothing secret is logged; three existing log lines that could print token secrets, access tokens or state values were replaced.
- X login requests only what GET /2/users/me needs: scopes `tweet.read users.read` (removed the unused `offline.access`) and `user.fields=profile_image_url` (id, name and username are returned by default).
- Login return addresses must be relative paths on this site and never carry an `error` parameter (also closes an open redirect in the OAuth 2.0 callback).
- The home page shows a dismissible message for each X login error code and removes `?error=` from the URL, and the login prompt no longer pops up over it.

## 1.0.9

- Security: approving or denying coins by charity email address is retired. `/api/charity/tokens`, `/api/charity/tokens/pending` and `/api/charity/tokens/:id/approve|deny` now return 410, and the X-verified charity portal is the only way a charity approves or denies a coin. The old `/charity/tokens` page explains the portal instead. Admin approval is unchanged.
- Security: charity email verification now proves access to the email address. The verification link is emailed through Resend and is never returned by the API or shown in the UI. Links expire after 24 hours (expiry is stored inside the token, no schema change), links issued before this release no longer work, and a rate-limited `POST /api/charities/:id/resend-verification` sends a new one. If the email can't be sent, the application is still saved and the applicant is told to use resend later. The application only continues once the server has recorded the verification.
- New `/verify/email/:token` page for the emailed link.
- The server no longer crashes at startup when `RESEND_API_KEY` is not set (the Resend client is created on first use).
- Security: `POST /api/uploads/request-url` requires a signed-in session and is rate limited, and only accepts PNG, JPG, GIF or WebP images up to 10MB. Stored objects are only served if they are one of those image types within the size limit, with `nosniff` and a sandbox Content-Security-Policy, so an upload can't be served as HTML from our domain.
- Security: `/api/auth/debug` returns 404 in production. `/api/charities/verify-ein` no longer reveals an existing application's ID or status. The EIN check, email and wallet verification and status routes are rate limited, and rate limits now count per route instead of sharing one counter per IP across all routes. Wallet verification requires the email to be verified first.
- The coin-approval email describes a charity coin, the charity's share building up in the coin's Bags.fm fee config and being claimed on Bags.fm with its X account, and links to the X-verified charity portal. Coin details are escaped in the HTML email.

## 1.0.8

- Security: public API responses are built from explicit allowlists in one shared module (`shared/public.ts`). Charity responses no longer include email verification tokens, wallet verification nonces, applicant emails, EINs, submitter wallets or internal verification fields; token responses no longer include the charity email or admin anomaly notes; buyback history no longer includes error details.
- `GET /api/charities/:id` only returns approved charities, so applications in progress are no longer public.
- `GET /api/bags/diagnostic` now requires the admin secret (it echoed part of the Bags API key and raw upstream responses). `GET /api/bags/status?test=true` no longer echoes raw RPC errors.
- Tests fail if a public charity response contains a key matching token, nonce, secret or password, or if a public route sends raw rows.

## 1.0.7

- Honest charity directory: one shared onboarding rule (`isCharityOnboarded` in `shared/charities.ts`: a confirmed X handle or a Solana wallet, the rule the launch form already used). The Charities page is now "Charity directory", with "Onboarded charities" (Verified) first and "Listed, not yet onboarded" below, explaining that those nonprofits are listed from public records and have not joined or endorsed GoodBags.
- The launch form only shows onboarded charities and links to the directory instead of listing the not-yet-available ones. The launch API applies the same rule, so a coin can only be launched for an onboarded charity.
- Token pages show "Verified" for a charity only when it is onboarded. "Verified" and "partner" no longer describe the listed charities anywhere on the site.
- Token endorsement box and share text no longer say a coin is "safe" or "legit"; they say who endorsed it (the charity, or the GoodBags team on its behalf, from the approval record) and that an endorsement is not financial advice.
- Buyback page shows the real number of buybacks executed (0) instead of "undefined".
- Food Yoga International: 63 countries, "one of the world's largest plant-based food relief organizations".
- Terms: "charity coins", and the charity share is described as building up in the coin's Bags.fm fee config until the charity claims it.

## 1.0.6

- GoodBags favicon set (favicon.ico 16/32/48, favicon-32x32.png, apple-touch-icon.png, icon-192.png, icon-512.png) and site.webmanifest, replacing the default Replit favicon. New 1200x630 social share image with the GoodBags logo, "Charity fundraising, built into the token." and "goodbags.tech". All generated from the logo by `npm run generate:brand` (script/generate-brand-assets.ts).
- Open Graph and Twitter image tags point to https://goodbags.tech/og-image.png with size, type and alt text; added theme-color and manifest links.
- Real /robots.txt and /sitemap.xml (public routes plus live token pages; static routes only if the database is unavailable).
- FAQPage JSON-LD on the FAQ page, generated from the same questions and answers the page renders.
- The server now starts listening before the charity seed runs, so "/" answers health checks immediately; the seed runs in the background with errors logged.
- replit.md overview updated to the current fee split, charity registration and buyback status.

## 1.0.5

- New homepage narrative: "Charity fundraising, built into the token.", a live proof strip (charity share earned, verified fee claims by Food Yoga International), "Why GoodBags exists" and a 3-step "How it works". Page title, meta description, Open Graph and Twitter tags updated, and JSON-LD (Organization and WebApplication) added.
- Fee figures corrected everywhere for Bags.fm's September 2026 deployer share: on new coins the charity gets 56.25% to 71.25% of shared trading fees, the creator 40% to 25% (including the 25% deployer share) and the FYI buyback 3.75%. The tier table lives in `shared/feeSplit.ts` with tests. Coins launched before the change keep showing their real on-chain split. Percentages are of the coin's shared fees, never "of every trade".
- Launch form shows the effective on-chain split for every donation tier and explains the deployer share. New FAQ entry on coins launched before and after September 2026.
- Removed false or outdated claims: Test Mode (removed from copy and the launch form), "75+ charities across 9 countries" (registration supports US nonprofits verified by EIN through Every.org), automatic FYI buybacks (a share is reserved, none executed yet), referral credits buying FYI, "anti-rug pull protection", instant wallet transfers to charities, and the home "Estimated Buyback Fees" card.
- Achievements, the impact report, My Impact, public profiles, embeddable widgets and the charity approval page now use the live charity share earned and verified fee claims instead of launch-time donation records.
- README: new fee figures, Food Yoga International linked to ffl.org, removed the reference to a missing LICENSE file.
- Removed the unused donation tracker component and all em dashes from site copy.

## 1.0.4

- New "Verified on-chain fee claims": each transaction in which a charity's wallet claimed its share of a token's Bags.fm fees, with exact amount, date and a Solscan "View TX" link. Source is the Bags `GET /fee-share/token/claim-events` endpoint, with a Solana RPC fallback that counts only transactions signed by the charity wallet that run the Bags fee-share ClaimUser instruction, using the amount from the program's claim event. Cached server-side for 10 minutes; nothing is stored in the database.
- Shown on the home stats (next to "Charity share earned"), token pages, the FYI page and the dashboard. Trending, Token Leaderboard, token cards, the dashboard and token-page impact cards now use the same live figures as the home page instead of launch-time "donated" records.
- Removed a hardcoded SOL-to-USD estimate from the token-page impact card.
- Copy: the charity share is now described accurately (75% of the 1% fee, 0.75% of every trade, more if the creator donates their share). The FYI wallet box explains that the charity's share is claimed on-chain through Bags.fm. The hero example charity is now Food Yoga International. goodbags.io and old X handles replaced with goodbags.tech and @goodbagstech.
- 404 page rewritten in the site theme with a link home (removed the developer "add the page to the router" message).

## 1.0.3

- Creator donation tier now reaches the chain: the launch form sends the selected tier to `/api/tokens/config`, which builds the on-chain fee split from it (previously every token launched at 7500/500/2000). Invalid tiers are rejected. Splits always total 10000 BPS and buyback stays 500 BPS. Existing tokens are unchanged.
- Launch records store the split read back from the token's on-chain Bags fee config, so the database matches the chain.
- New "Charity share earned (via Bags.fm, on-chain)" figure on the home stats, token pages and the FYI page: Bags.fm lifetime fees x the charity BPS in each token's on-chain fee config, cached for 10 minutes, with Solscan links to the fee config or charity wallet. Shows "Live data temporarily unavailable" if the data can't be fetched.
- Shared wallet validation (`isValidSolanaPublicKey`: base58, exactly 32 bytes) for charity applications, the charity seed and fee split wallets.
- Juliana's Animal Sanctuary and The Water Project seed wallets removed; both pay out via their X handles.

## 1.0.2

- Food Yoga International charity wallet corrected to the @fflglobal Bags.fm wallet, held in one shared constant (`FYI_CHARITY_WALLET`) used by the partner page and the charity seed.
- Added a disclosure next to the featured $FYI coin explaining which wallet receives its fees.
- Donation transaction links only render for real Solana transaction signatures (shared `isValidTxSignature`). Other records show "Pending on-chain confirmation" and are never labelled "Verified".
- Public donation totals and counts (platform, per token, per creator) only count donations with a real transaction signature. Token counts only include live tokens with a real launch signature, and creator totals exclude test tokens.
- Relabelled figures that are launch-time records, not on-chain totals: "Trading Volume" is now "Launch Buy Volume" and "FYI Buyback Pool" is now "Estimated Buyback Fees".

## 1.0.1

- All Solscan links now point to Solana mainnet (removed `?cluster=devnet`), built from one shared helper (`shared/solana.ts`).
- Fixed the "View FYI Token" link on the buyback page, which used an incorrect FYI mint.
