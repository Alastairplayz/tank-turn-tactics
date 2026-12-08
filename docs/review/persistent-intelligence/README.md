# Persistent Intelligence commissioning

Base commit `e6dcc71a03f42f84532c174ce4b1251d9cd24a8f` is merged PR #18. This patch is independent of the attack rule proposal in PR #19.

## Behavior

- Living participants can save exact, interval and unknown estimates while orders are closed. Choosing **No saved estimate** clears that field. The roster shows when the target was last saved.
- Records live in a separate MongoDB collection keyed by campaign, owner account and target actor. Individual fields keep their own recorded time and round when other estimates change. A stale save returns a conflict. A clear retains its version so an earlier client cannot write over it.
- New Live snapshots seed estimates for living opponent actors. Verified own reserves and public board state take precedence. Opening baselines never load the current intelligence store.
- **Import latest intelligence** adds one checkpoint to the selected Planning branch. It warns before applying estimates from another round. It includes only fields that still apply to actors and bounds in that scenario. Cleared fields are omitted, and an explicit Unknown overwrites a scenario assumption with Unknown.
- Only estimates copied into an explicitly saved plan are visible in that plan to an enrolled observer. Standalone records do not travel with campaign backup exports. Fictional controller-only sandboxes have no living account membership and keep the existing scenario editor. Eliminated players keep access to existing Planning and juror interfaces.

## Verification

- Full local regression suite on isolated MongoDB 7.0.24. 181 passed across 20 suites, with one pre-existing TODO.
- HTTP checks cover a closed campaign, owner-only access, cross-account and cross-campaign isolation, CSRF and invalid input, concurrent writes, renaming, newly deployed hotjoin actors, clearing, and saved-plan compatibility. Planner tests verify that importing changes neither the historical baseline nor earlier orders and checkpoints.
- Chromium at 1366×768 and 390×844 against a disposable campaign. Verified roster editing with a portrait, mobile Cancel, refresh, sign-out, separate mobile session, process restart with the same database, snapshot import, opening isolation, a different-round warning, saved plan history, enrolled observer review, and access removal after elimination.

## Evidence

- [Live roster on desktop](live-desktop.png)
- [Intelligence editor on mobile](editor-mobile.png)
- [Planning import checkpoint on desktop](planning-desktop.png)

No campaign migration is required. Production deployment and production data were outside commissioning.
