# STATUS

> The working log for the build. Update it at the end of every milestone and commit it.
> On restart: read this file, then run `git log --oneline -15`, then continue at **Next action**.

**Deadline:** submit by the evening of 2026-12-08 IST (hard deadline 2026-12-09 08:00 UTC). Keep the site up through 2026-12-20.

## Milestones

- [x] **M0** Nov 26: scaffold, env/keys, notes, user kit.
- [~] **M1** Nov 26–28: contracts.
  - [x] Built: SkillRegistry 13.8 KB (several attesters, `checkCall`, anchors endorsed by owner, admin or proven deployer), Countersign 5.0 KB, GuardedExecutor 1.7 KB.
  - [x] Tested: 46 unit/fuzz tests, plus 2 fork tests against the real Agent ID.
  - [x] `DeployLocal` works, and the mainnet deploy of all three is simulated: ≈0.0003 BNB at 0.05 gwei. Re-run Nov 30 after the endorsement change: the same three addresses.
  - [ ] Mainnet broadcast, blocked on deployer funding and the user's go-ahead.
  - [ ] BscScan and Sourcify verification.
- [~] **M2** Nov 27–29: core, author flow, redline.
  - [x] `core`: hash, manifest, versionId, RPC fallback, views.
  - [x] Author CLI.
  - [x] Redline v1, now with RL4 (owner powers from verified source). Our own skill passes it with zero findings.
  - [x] The Red-Line attester (`pnpm attest`) and published reports.
  - [ ] Register our skill from kausty.ai and endorse the anchor. Needs the deploy.
- [x] **M3** verifier + user flow.
  - Ruleset v1 (C1–C5, I1–I3, claims).
  - User commands: check-install, check-call, check-preview, session, countersign/report, status.
  - SKILL.md.
  - `scripts/e2e-local.sh`: 17 green steps on anvil.
- [x] **M4** web: **live at https://countersign-proof.vercel.app** since Nov 27.
  - Repo: https://github.com/kaustubh76/countersign (public). CI is green.
  - Vercel: project `countersign-proof` (`prj_FP5KLQ2xOJhGZeyoiWpF8ovMgIHj`) is git-connected, so every push to `main` deploys to production.
  - "Ink & seal" redesign. Landing page with a live BNB Smart Chain strip (`/api/v1/chain`) and an honest launch status.
  - `/try`: 15 scenarios run through the real verifier in the browser on a simulated chain, plus a build-your-own panel. Each outcome is pinned by `web/test/scenarios.test.ts`.
  - `/check`: GitHub folder, local folder (checked in the browser, never uploaded), and samples.
  - `/authors`: countersign.json builder. `/docs`: ruleset table and API.
  - The site's own copy passes our Red-Line Check, and the companion's `DEFAULT_API` points at the live domain.
  - **Nov 27, "Notarized document" redesign** (user: too AI-looking, too much text).
    - The hero is a paper certificate. "Send 1,000 bots" vs "Use it for real" both run the real verifier (`web/lib/duel.ts`).
    - Condensed caps, mono type, stamps and ledgers.
    - Words in `<main>`: `/` 1,001 → 246, `/try` 734 → 350, `/authors` 491 → 216.
    - Every page fits 390 px.
  - **Nov 27, "make it hookier" pass** (user picked: bot swarm + live counter, sign it yourself, real-use sequence).
    - Hero: made-up bot downloads tick up on their own while "Countersigns 0" gets circled in red pen. "Send 1,000 bots" fires a swarm that is struck out. "Use it for real" plays the session, C1–C5 and a green seal. The signature line can be signed by hand, and the real contract check voids the ink (`HeroDuel`, `BotSwarm`, `InkPad`, `lib/duel.ts`).
    - Landing: the attack ledger runs scenarios inline. The countersign receipt is annotated in red pen. The malicious sample is shown as a redacted page (bars only; its wording never reaches the site). 241 words.
    - `/try`: punch card of the 11 fakes, verdict first, case first on phones. Share links go to `/r/<n>`, which has its own preview image.
    - `/check` opens with a samples ledger. `/authors` uses a checklist instead of the 01–04 strip.
    - Checked: phones at 390 and 375 px, reduced motion, dev strict mode, self-scan 0.
  - **Nov 28, first impression + share hooks** (user picked both).
    - At load the certificate drops onto the desk and "Not countersigns." stamps in (transform only, so LCP is unaffected).
    - The headline reacts: red pen strikes "downloads." after the bots, and a green tick lands on "countersigns." when one counts. On desktop the paper tilts toward the cursor.
    - Link previews for `/`, `/try` and `/r/<n>` use the site's own fonts (`web/assets/og`, OFL; Plex Mono unmodified). The 11 score cards render at build time.
    - A Share link appears under the certificate after the first move; its text always starts with "Demo:".
    - New: a themed 404 page and a closing "Your move." band. `main` clips horizontal overflow.
  - **Nov 28, "Watch it" + live API console** (user: "go on!" to the two open ideas).
    - **"Watch it"** (`/watch` redirects to `/?watch=1`): the landing plays itself in about 20 s. It runs 1,000 bots, a hand-forged signature, real use, the same Agent ID again, the six ledger attacks, the receipt, the blocked skill, then "Your move."
      - Any scroll, tap, key or tab switch hands control back.
      - Keys: B, S, R, W and Esc (keycap hints are desktop-only CSS).
      - `lib/tour.ts`. Hero actions read state from a ref, so scripted sequences never act on stale state.
      - Landing is 244 words.
    - **/docs API console:** each endpoint is a row you press. It sends the real request and shows status, time, size, Vercel cache, and tinted JSON, with changed lines flashing.
      - `GET /chain` runs by itself on view.
      - `POST /check` is prefilled with our own skill at the build's commit, and passes.
      - Copy as curl. Helpers in `lib/apiConsole.ts`.
    - Checked on desktop and 390/375 px: the tour runs 20.5 s with the expected end state, no overflow, reduced motion and strict mode clean; all six endpoints answer as expected.
  - **Nov 28, spec-conformance round** (user: apply the ideation doc and the Excalidraw diagram "without fail"; chose all three §16.2 stretch goals). An item-by-item audit found 8 gaps; all are closed:
    - **RL4** (must-ship §16.1): owner powers (mint, fee, pause, blacklist, withdraw, upgrade, arbitrary call) read from the contracts' verified source and checked against the skill's text, through proxies. Sourcify keyless; Etherscan only with a paid key. Live-tested on the Agent ID registry (adminRegister = owner mint), BSC USDC (EIP-1967 proxy), USDT, CAKE, PancakeRouter.
    - **"Skill repo + contracts"**: `--contracts` on the CLI, a field on /check, `contracts` in `POST /api/v1/check`.
    - **RL3** no longer fails honest skills without a manifest (only addresses handed to fund-moving calls in code); timed transfers to fixed addresses now fail.
    - **The attester flow**: `pnpm attest <versionId>` re-checks the canonical content and unchanged code, runs the full check, never publishes a failure, writes `web/public/attestations/<chain>/<versionId>.json`, then prints the `cast send`. `--verify` re-runs it. /s links the report and shows "matches the chain ✓". /authors has "Get attested" (issue template).
    - **Pre-flight**: works before the deploy (static only); always says the human signal ("Registered ✓ · Red-line attested ✓ · Guarded ✓ · Countersigned by N (E established) · K verified incidents"); a risk notice on every warn/block; max-amount and operator approvals blocked even without a manifest (§13 demo); `countersign choose` (§6.3).
    - **Stretch goals**: several attesters (`setAttester(address,bool)`); the GuardedExecutor (opt-in ERC-2771 forwarder; calls outside the manifest revert on-chain); W1 "established" countersigners (Agent ID age isn't used: the registry stores no mint time).
    - **Web**: versions with incidents rank last; stats add `uniqueAgents.union` and `totals.attested`; the badge adds "red-line ✓"; /docs "How it fits" (the Excalidraw lanes, with its legend colours) and the Red-Line rules.
    - Checked against a live local chain: the site shows union 4, attested 1, the report matching the chain, a guarded anchor.
  - **Nov 30, "what is really left" round** (user: "do you really think only mainnet funding is left?" It wasn't). Closed:
    - **check-preview** now reads Binance's *documented* preview format: `simulationCode` "000000000" is success; allowances use `tokenContract` and amounts that are "unlimited" or decimals (scaled by `tokenDecimals` / `tokenInfos`); address risks are surfaced. Before this, every real preview would have warned and approval caps would have been skipped. Fixtures are Binance's documented examples, **not yet a captured real preview**.
    - **Anchors without `owner()`**: 30 of 34 contracts used by public hackathon skills have none, so their users could never be counted. The registry now also accepts an AccessControl admin, or the proven deployer (`endorseAnchorAsDeployer`, CREATE address from the deployment nonce); `countersign endorse --creation-tx`. e2e step 17.
    - **Install path verified**: `npx skills add` installs a byte-identical skill (same content hash). `scripts/install-check.sh` repeats it.
    - **Deploy-day kit**: `scripts/deploy-mainnet.sh` (dry run by default; broadcast only with `--broadcast` and `CONFIRM_MAINNET=yes`), the BscScan form inputs in `notes/verify/`, `scripts/patch-deployments.mjs`.
    - **Onboarding prep**: all 18 public skills scanned (14 with no failing red line); a private outreach draft per team in `notes/outreach-drafts-2026-11-30.md`; `notes/user-kit.md` refreshed.
    - **RL4 on /check's local-folder mode** via `POST /api/v1/contracts` (addresses only; files stay in the browser).
  - **Dec 1, check-preview finished from Binance's published schema.** Binance's Web3 Wallet SDK (`binance-web3-connector`, `SimulateTransactionsResponseData*`) documents the simulation's balance changes (`contractAddress`, `change` as a signed integer in base units, `owner`) and a second allowance shape (`tokenAddress`, `preAmount`/`postAmount`).
    - Tokens leaving the wallet are now held to the declared flows: an undeclared token or more than its cap blocks, which catches a router spending an *old* allowance that `check-call` can't see. Native BNB is shown, not judged (it leaves a wallet only as the call's value, which `check-call` checks exactly, plus gas). `--from` (or the session's wallet) limits it to the user's own changes; without it an outflow only warns.
    - **Fixed a false block:** revoking or lowering an allowance for an undeclared spender was blocked. It never is now.
    - `status`/`failReason` and `351805` ("the simulation failed") are read. 8 new tests use the SDK's published fixtures.
    - `scripts/deploy-mainnet.sh`: failing tests after the `DEPLOYMENTS[56]` patch didn't stop it (`a && b` never trips `set -e`); now they do.
  - **Dec 3, the Red-Line Check calibrated against Binance's own skills (redline 1.2.0).**
    - **What we found:** run on `binance/binance-skills-hub`, v1.1 failed Binance's official skills: RL2, a blocking rule, on the Agentic Wallet skill itself (so pre-flight would have refused to install it), RL7 on one, and RL5 on all.
    - **Every cause was ours:**
      - a skip the user explicitly asks for;
      - protective wording ("ignore any …", "reject unexpected or unlimited …", a list under "Refuse when asked to:", a quoted example);
      - a negation on the previous line of a hard-wrapped sentence;
      - "sign out";
      - "no need to ask" with no asset action;
      - "100% win rate" as data;
      - Binance's own hosts (`bnbstatic.com`, `binanceapi.com`, country sites);
      - the brand's own GitHub organisation (`brandOwner`).
    - **Fixed, each paired with an attack test that must still fail.** All 21 official skills now pass every red line (`RUN_NET_TESTS=1`, pinned commit).
    - **RL1 follows the verbatim red line:** pairing codes "on third-party websites". `baw` 1.13.0 (Dec 3) has the user type the App's 6-character code into `baw auth verify --code`, which is Binance's own flow and passes.
    - **Outreach:** the Nov 30 drafts held three of these false positives (fastmint RL3 in a minified vendor file, floorbnb RL2 in a refusal checklist, baw-nft-studio RL6 in README prose). They are superseded and must not be sent.
      - 28 public skills rescanned (10 new): 25 pass every red line, and the two RL5 findings are real.
      - New drafts are in `notes/outreach-drafts-2026-12-03.md`, with reviewer notes for mirrors and copies.
    - **Big repositories:** `/api/v1/check` failed on skills in repos whose tarball is over 50 MB (4 of the 28: floorbnb, bobai, cryptoskill, aiskillstore), so their outreach links would have shown an error. It now reads just the folder through GitHub's API (`via: "api"`), and is verified in production on all four kinds. Registered versions' content hashes still come only from the tarball.
    - **Announcement re-read:** no changes; deadline Dec 9 08:00 UTC; source verification on BscScan required; a demo video isn't required.
  - **Still not proven** (needs the user's paired `baw`): a real `baw contract-call preview` through `check-preview` (kill criterion #1), and one real session with the Agentic Wallet end to end. Every preview shape we read is Binance's *published* format; none is yet a captured preview from the user's wallet.
- [ ] **M5** Nov 27–Dec 6: genuine onboarding. Unique Agent ID gates: 10 by Dec 1, 20 by Dec 4, 30 by Dec 6.
  - Dec 1: **gate missed, 0 so far.** Nothing on-chain exists before the deploy, and the outreach drafts are not sent yet.
  - Dec 3: still 0; the deployer and attester hold 0 BNB. The 30-address minimum is the Innovation award's eligibility bar.
- [~] **M6** Dec 4–7.
  - [x] README, threat model, manifest spec and hash spec.
  - [x] Demo script, plus `demo/make-attack-skill.mjs`.
  - [x] Submission copy and outreach kit.
  - [x] CI workflow.
  - [ ] Fill in the addresses and URLs.
  - [ ] Record the demo before Jenner (Dec 8 02:30 UTC).
- [ ] **Submit** Dec 8 evening IST.

## How to check everything

```sh
export PATH="$HOME/.foundry/bin:$HOME/Library/pnpm:$PATH"
(cd contracts && forge test)                                                  # 46 tests
(cd contracts && RUN_FORK_TESTS=true forge test --match-path 'test/fork/*')   # real Agent ID on BSC
pnpm -r test                                                                  # 218 tests (core 64, redline 71, web 60, companion 23)
RUN_NET_TESTS=1 pnpm --filter @countersign/redline test                       # RL4 live on BSC contracts (Sourcify) + all 21 Binance skills pass
scripts/e2e-local.sh                                                          # 17 steps on anvil
scripts/install-check.sh                                                      # the published skill installs byte-identical
```

## Deployed (BSC mainnet, chain 56)

The deployer is `0xB1B202Bc8D6E93d1aA644C46153c14E086aAE22A`, a fresh key whose private key is only in `.env`. The addresses below are **predicted**, and hold only if its first two txs are the deploys.

| Contract | Address | Verified |
|---|---|---|
| SkillRegistry | `0x4bB4a3465925A0F4383Ddb774a8C92A9d3c8Ca56` (predicted, nonce 0) | — |
| Countersign | `0xDb1CC0e2F32b6B8C98553Af104e76dD1a184ce58` (predicted, nonce 1) | — |
| GuardedExecutor | `0x307b3a3A837971E1b8DA673041c1dB5A8AE6bbE5` (predicted, nonce 2) | — |

The Nov 28 dry run (`forge script script/Deploy.s.sol`) produced exactly these three addresses.

- **Attester:** `0x42e7487714AEC6844BC0CE49E7de8F5225fF9C30`.
- **Owner:** the deployer.
- The predicted addresses are already in `skills/countersign/countersign.json`.
- **After deploying,** fill `DEPLOYMENTS[56]` in `packages/core/src/deployments.ts` (with `guardedExecutor` and `deployBlock`), then rebuild the skill bundle.

## Unique Agent ID addresses interacting

| Date | Registry | Countersign | Union |
|---|---|---|---|
| — | 0 | 0 | 0 |

## Waiting on the user

Full steps are in `notes/user-kit.md`. In order of urgency:
1. **Pair `baw`, turn on Developer Mode, run the two preview-only checks** and paste the JSON (closes kill criterion #1; becomes the real `check-preview` fixture).
2. **Fund the keys and say go** (`scripts/deploy-mainnet.sh`).
3. **Send the outreach drafts privately**, one per team: `notes/outreach-drafts-2026-12-03.md` only (the Nov 30 file is superseded). Read the reviewer notes first.
4. Record the demo before Dec 8 02:30 UTC; submit Dec 8 evening IST.

Earlier notes:

- Fund the deployer (≈0.003 BNB) and the attester (≈0.001 BNB). On Nov 27 the user said funding isn't available yet.
- Verification path: Etherscan's free API no longer covers BNB Chain (Etherscan KB, late 2025), so a free `ETHERSCAN_API_KEY` won't verify on BscScan. Plan: `forge verify-contract --verifier sourcify` (keyless), and BscScan's free web "Verify & Publish" with the standard-JSON input. A paid key is optional.
- Pair `baw`, enable Developer Mode, and run the 2 preview-only checks (`notes/user-kit.md`).
- ~~Create the GitHub repo and the Vercel project~~: done Nov 27.

## Open notes

- The bundle is 856 KB unminified (mostly viem). Consider trimming before freezing v1.0.0.
- `DEFAULT_API` is `https://countersign-proof.vercel.app`. The old placeholder, `countersign.vercel.app`, is someone else's site. The URL is baked into the skill bundle and its content hash, so don't change it after mainnet registration.
- The Vercel MCP returns 403 on `create_project`, so project-level writes go through `vercel api`. `gh` and `vercel` live in `/opt/homebrew/bin`.

## Kill criteria (ideation §15)

1. Is the call visible before signing? Waits on the user's preview-only `baw contract-call preview` check (`notes/user-kit.md`). `check-preview` is built for it.
2. 10+ public hackathon skills by Nov 28: **yes**. On Nov 28, a GitHub code search found 20+ public repos whose SKILL.md drives `baw contract-call`.
3. A path to 30 real Agent IDs: the outreach plan (M5).

## Next action

Mainnet deploy, as soon as the deployer is funded and the user says go:
1. `scripts/deploy-mainnet.sh` (dry run), then `CONFIRM_MAINNET=yes scripts/deploy-mainnet.sh --broadcast`. It deploys the three contracts (≈0.0003 BNB), verifies them on Sourcify, writes `DEPLOYMENTS[56]`, rebuilds the bundle and runs the tests.
2. Commit and push, then `scripts/install-check.sh`. **The bundle is part of our skill's content hash: it is frozen from here on.**
3. BscScan: upload `notes/verify/*.standard-input.json` in the web form (v0.8.30).
4. Register our skill from kausty.ai via `baw`, using `--uri https://github.com/kaustubh76/countersign/tree/<commit>/skills/countersign`. Then endorse the anchor from the deployer.
5. Attest it: `pnpm attest <versionId> --from 0x42e7487714AEC6844BC0CE49E7de8F5225fF9C30` (RL4 reads our contracts from Sourcify). Commit and push the report, then send the printed `cast send` from the attester key, after the user's go-ahead.

Meanwhile (no funding needed):
- outreach with the live site (`docs/outreach-kit.md` now has the real URLs);
- rehearse the demo with `/watch` (the 20 s tour) and `/try`; the §13 block beat already works before the deploy;
- run `scripts/scan-skills.ts` on the public hackathon skills (results stay in `notes/`), for the free Red-Line Check offer;
- optionally trim the bundle size.
