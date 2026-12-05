# Final release candidate commissioning

## Candidate and scope

Base is the verified merged Patch 2.3 at `aaf892d40d0f48b7690282b6f420412c8daf8fc4`. The PR head identifies the review candidate. Changes are grouped in the PR diff across the runtime and authentication layer, state transition and clock layer, browser workspaces, tests and the Twinford preset. Historical audit evidence was left intact. No production campaign or registration settings were changed.

## Regression and dependency results

- Baseline passed 139 tests across 17 suites with one existing TODO. Candidate passed 145 tests across 18 suites with one existing TODO. The candidate used Node 24.22.3, npm 10.9.2, MongoDB 7.0.24 and Windows. Commands were `npm ci` and `npm test` using the checked-in lockfile. CI now requests Node 24 from `.nvmrc`.
- The full and production-only baseline npm audits returned 76 and 29 advisories respectively. Candidate audit returned zero production advisories, with 19 moderate findings in the full graph, all in the development/test tree. Remaining reports concern the Jest filesystem discovery/coverage chains (glob and minimatch) and nodemon's minimatch. The release build uses the production dependency graph. The local checks did not run arbitrary patterns or other evidence payloads. See [Node's LTS schedule](https://nodejs.org/en/about/previous-releases) and [npm audit scope](https://docs.npmjs.com/cli/v10/commands/npm-audit/).
- Explicit migrations covered Passport 0.7, bcrypt 6, Mongoose 6 and Mongo-backed sessions 5. Express 4 and EJS 3 received compatible updates. Sharp kept its pinned release. Tests cover real Mongo role/scoping, duplicate intents, account restrictions, session revocation, scheduler continuity, plan revisions and backup recovery.
- Bootstrap waits for database/index readiness, an authorized admin and the session store. A case-insensitive index blocks ambiguous identities. If an existing case collision prevents index creation, resolve the affected accounts by ID with the owner before retrying. The candidate preserves existing account ownership and never promotes an ordinary matching account.
- Registration defaults to closed in production when an explicit site setting is absent. Fixed-window limits include 50 login attempts per network and eight per account per 15 minutes, 12 registrations per network per hour, eight game creations and 12 portrait writes per account per hour, 90 plan saves per account per hour and eight recovery requests per account per hour. Reauthentication has independent counters. Stored counters expire automatically. Thresholds are conservative operational defaults.

## Desktop and mobile verification

Local Chromium at 1366 × 768 and 390 × 844 used genuine signed-in living and eliminated accounts, a host and a participating global administrator. A disposable fixture supplied positions and reserves. Real workflows tested one confirmation for healing, one-click neutral collection, AP recipient selection and Vote, opening the law catalog and proposing Medical Subsidy, one-click support, independent dirty Plan A/B switching and Save, returning to the original juror response, host closure without a reason prompt, administrator roster filtering and the Twinford preset selector.

- [Industry and live reserves, desktop](industry-desktop.png) and [Industry, mobile](industry-mobile.png)
- [Juror ballot and legislative effect, mobile](juror-mobile.png)
- [Plan A/B and saved branch, desktop](planning-desktop.png)
- [Campaign timing, desktop](host-timing-desktop.png) and [administrator roster, desktop](admin-desktop.png)
- [Twinford selector and battlefield](twinford-desktop.png)
- [Screenshot-ready player guide](player-guide.md)

Direct drop collection, hostile orders, simultaneous action safety, clocks and political boundaries also have engine or HTTP regression coverage. The full click-count matrix, all native mobile browsers, first-time-player feedback, Planning portrait replacement across two browser sessions and every advanced admin control were outside the browser pass.

## 25-account load and recovery

Twenty-five distinct authenticated accounts polled the same game every three seconds for four waves. All 100 reads succeeded (p50 225 ms, p95 272 ms, p99 278 ms). All 25 plan writes succeeded (p95 647 ms). A same-revision 25-order burst was accepted once and returned 24 revision conflicts. Replaying the winning order identifier returned its original receipt. Other clients' shared revisions may still reveal when activity occurred. They reveal neither other players' receipts nor private ballot contents.

A signed export of 407,397 bytes included all 25 plan books and recovered into a paused, separate campaign. The local run measured about 132 MiB peak application working set and about 7.4 CPU seconds during the measured operations. See [raw local metrics](load-results.json). This workload did not approach the application backup limit, simulate long-duration load, or cover hosted TLS, Atlas latency, concurrent schedule boundaries during the load run or fault injection during Mongo restore. Use an approved database snapshot when the signed application backup exceeds the 23 MiB limit. The app rejects oversize exports.

## Baseline disposition

| ID | Disposition and evidence |
| --- | --- |
| SEC-001 | Patched reachable production dependency lines. Production npm audit returned zero. Development findings remain documented above. |
| SEC-002 | Canonical validation, byte-bounded registration passwords, DB unique index, generic auth failure and shared rate windows. Regression tests cover simultaneous canonical registration and throttling. Legacy bcrypt login remains separate from the new-password policy. |
| SEC-003 | Legacy joins and play are contained by the default read-only policy. The optional compatibility path uses Participant as its name fallback. Existing records are preserved. |
| SEC-004 | Private ballot sequence and actor-scoped projection retained. Owner-scoped order receipts are separate from the public log and excluded from backup. Aggregate revision timing remains observable. |
| SEC-005 | Removes raw credential and startup error logging from amended paths. Invitation UX still differentiates invalid code, unavailable game and admission status. Full log-pipeline review unverified. |
| SEC-006 | Legacy action and join paths are read-only by default outside tests. Writable legacy mode remains a compatibility option requiring an explicit owner decision. No repair of its historical cross-document order engine. |
| SEC-007 | Database and session-store readiness awaited. Concurrent bootstrap and refusal to promote a matching ordinary identity tested. The original defect-reproduction test was preserved as historical evidence. |
| SEC-008 | DB-backed thresholds constrain new anonymous sessions, game creation, account operations, portraits and plan/recovery submissions. The measured local workload fit these thresholds. Hosted capacity and distributed abusive traffic unverified. |
| SEC-009 | Session cookies are HTTP-only and SameSite Lax, with Secure in production. Candidate adds same-origin frame protections and a compatible CSP for navigation/embedding. Render TLS, actual forwarded-header trust, security headers at the edge and database privileges remain staging gates. |
| BUG-001 | Existing portrait validation and versioned polling are retained. Existing malformed/oversize tests run. Two-browser live and Planning update commissioning remains open. |
| BUG-002 | Both new daily and existing competitive finite scheduled lobbies revalidate at Start. Tests cover expired and future openings. |
| BUG-003 | Legacy player writes and legacy accrual are disabled by default outside tests. Legacy automatic game deletion was removed. No changes to the modern movement engine. |
| BUG-004 | CI and package metadata target Node 24. Clean install and full local tests passed. Hosted service runtime remains to be verified in staging. |
| BUG-005 | Local 25-account concurrency and signed recovery passed at the measured size. Near-limit recovery, staging durability and load outside this profile remain open. |
| BUG-006 | Valid modern order revisions, scoped bounded receipts and same-intent replay. No silent retries. Browser supports an explicit receipt check for uncertain responses. |
| ABUSE-001 | Reviewed admission, pending refresh, registration switch and revocation retained. Host should match requests to the approved roster before admitting them. A login email does not establish one-person-one-account. |
| ABUSE-002 | Gameplay observation deferred to the private pilot. No new balance rules. |
| ADMIN-001 | Server-generated routine timing/approval/quick-test reasons. Sensitive interventions retain review. Stale pending operator events become unknown and can be checked against campaign history. No single-write guarantee across the two audit records. |
| ADMIN-002 | Existing moderation and recovery retained. If a player loses access, resolve identity with the owner and use account moderation as needed. Account reassignment and password recovery remain unsupported. |
| GUI-001 | Implemented and verified the workflows above. Advanced admin JSON remains available for uncommon fully validated operations. Full acceptance still requires the unverified usability cases listed above. |

## Deployment and rollback gate

- Keep official play and public registration closed pending owner review. Confirm the exact deployed Git SHA and Node 24 runtime on a disposable staging service first. Verify actual TLS, proxy trust boundaries, cookie attributes, no-store, frames and least-privilege Atlas access. Confirm the registration switch is closed, reviewed admission is configured, and the session and dedicated backup keys are available without printing them.
- Run a controlled onboarding pilot and check restoration with the expected campaign and plan sizes. Rehearse the near-limit fallback with an approved confidential database snapshot. Test production-shaped 25-player bursts and the remaining role and browser scenarios.
- Take a signed backup and a database snapshot before any rollout. Preserve the existing backup key so older exports can still be read. Pause daily campaigns before a downgrade and keep them paused until a compatible release is restored. A fallback must preserve daily clock semantics and security controls. Verify legacy requirements before enabling legacy writes.
- **Release decision** stays with the owner after staging and CI verification. Local commissioning does not establish hosted readiness.
