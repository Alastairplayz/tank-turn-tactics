# Queued Move and Attack orders and late entry

## Player changes

During military downtime, living participants can stage up to two ordinary Move or Attack orders in Live. Choose **Queue movement** or **Queue attack** in the preview, then **Save queue** to commit the sequence. The two slots show estimated costs, expected origins and earliest eligibility. A queued attack follows its selected actor only within the normal attack rules. Planning remains hypothetical.

At opening, Live orders are available immediately. The first queued order gets a 60-second grace period. A second order waits at least 120 seconds after the first successful execution. The game does not reserve resources. A failed order cancels the rest of the sequence without undoing a completed earlier order. A successful Live order clears remaining automation. Check Activity for private outcomes.

With hotjoining enabled, invited accounts can request or withdraw late entry and see their own status. Approval grants access at an eligible opening only. New units get one normal AP allocation, with no backdated credits or materials. Spawn separation confers no immunity.

## Hosting an existing campaign

In the lobby's admission panel or the live **Hotjoining** panel, use **Enable hotjoining** or **Disable hotjoining**. Opening eligibility requires a competitive daily or session clock. An always-open daily game can be closed and reopened intentionally. Continuous timed games do not have this feature. Normal pre-start admissions use the existing lobby policy. Early entry in the first three sessions is recommended.

Review each applicant and approve or deny them. You can deny an approval before deployment. Disabling retains outstanding requests and stops approvals and deployments, and enabling again applies to a later opening. An approved request waits if the account is unavailable or no safe tile exists. Global administrators can manage the same settings from Game Administration. Hosts see the names supplied for their campaigns and can verify those applicants through their existing roster process.

All fields are optional on existing `bop-002` documents. No setup edit, map migration, new invitation or lobby recreation is needed. Queued Move and Attack become available after Start while the military gate is closed. Hotjoining defaults off for older and newly created campaigns. Historical games without a recoverable starting roster can still use queued movement on a supported clock, while late approval stays disabled. Legacy ruleset writes retain their existing restrictions.

## Opening and persistence

Queue and late-request writes use a private opening sequence alongside the public revision and Council sequence in the game document. The manager version covers late entry only, and each queue version is visible only to its owner. Retries read the latest state, and a stale replacement or cancellation conflicts.

The resolver follows actual closed-to-open transitions. At an opening it settles due AP, industry and Council work, deploys approved late entrants, and binds sequences with their first eligibility timestamp. Live play starts immediately. An indexed automation deadline supplements the normal clock checks. The scheduler and Live requests use the same CAS against the public revision and both private sequences.

A due batch settles elapsed credits before executing against the current board. One order per actor can execute per batch, with stable randomized priority. The second slot uses the first committed order's actual execution time plus 120 seconds, including after a restart or late wake. Failed actions run on an isolated game draft. A failed or expired queue creates no public order or queue timing signal. Ordinary attack privacy and ordinary movement visibility remain in effect. Full pause, closure, defeat and terminal states clear remaining execution. Daily entrants skip another AP credit on the same local date, without changing incumbent credits.

Starting roster IDs preserve the original collective-victory threshold. New survivors participate in future collective votes, and deployment cancels any ballot with an outdated electorate. An opening Planning baseline continues to show the original roster. Take a new snapshot to model recently admitted units.

Live MongoDB retains executable queues, cooldowns and approvals across app restarts. Portable signed backups retain deployed entrants and the starting roster, and omit pending routes, late requests and the private opening sequence. Players must requeue and reapply when appropriate. Recovered competitive copies stay private and do not permit hotjoining.

## Verification

- Full Jest suite against disposable MongoDB passed 176 tests across 20 suites, with one existing TODO. It included focused coverage for scheduled and manual timing, adjacent session windows, late credits, changed gate configuration, missed openings, CAS retry, concurrent ballot and queue writes, a raced opening cancellation and late spawn blocking a movement route. HTTP checks use an existing-format populated lobby, verify the same invitation and game identity, exercise private withdrawal and deployment, and inspect participant and administrator payloads.
- Headless Chromium checked desktop and touch layouts for Twinford (15×15), Riverlands C (17×17), Longwater (19×19) and a custom 13×11 map. It exercised Move → Attack, edit and reorder, cancellation, refresh, late approval, the opening grace, cooldown and normal Live play. A Riverlands fixture restarted before opening and then during cooldown. The test browser advanced a test-only server clock. Scheduled and manual openings, clock catch-up, adjacent older session windows, delayed wake, private failures and competing writes were exercised in automated tests. Test accounts and databases were disposable.
- [Queued orders on mobile](premove-mobile.png) · [Cooldown on desktop](cooldown-desktop.png) · [Late entry management](manager-desktop.png) · [Applicant status on mobile](applicant-mobile.png)

## Rollout and limitations

Before deployment, have an authorized administrator back up the original lobby and record its identity, invite, roster, admission, map, settings and schedule privately. Drain old application workers before allowing new queue writes. Verify the deployed SHA. Check the original lobby read-only, then use a separate campaign to verify opening settlement once. No production changes are part of this PR.

Account eligibility is rechecked just before a deployment CAS. Because account moderation lives in another document, a ban committed between that check and the game write can leave a newly deployed unit in the roster. Existing session revocation still blocks the account from playing. Review the roster before opening.

A sleeping Render instance resolves work when it wakes in time to observe the opening. Full downtime across that opening expires moves and defers eligible late entries. Before a rollback to code without the opening resolver, pause rollout and review any pending executable state. A database restore from the portable backup does not reactivate pending work. Actual Render restart, Atlas failover and mixed-version rollout have not been exercised. The browser pass covers Chromium and simulated touch input, with security checks and deterministic clock edge cases verified in isolated automated tests.
