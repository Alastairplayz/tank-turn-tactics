# Patch 1 commissioning

Baseline `b62cf4f98fbbebda03bcb1aa62908f8c1482833c` on master. Review branch `bop/patch-1-gameplay`. This patch covers 005.4, 005.2 and 005.7. The GitHub draft shows the final head and diff. Tests and screenshots use fictional accounts and disposable MongoDB only.

## Battlefield presets

| Map | Size | Advisory participants | Eligible spawn tiles | Within radius 3 of a factory |
| --- | --- | --- | ---: | ---: |
| Brookfield | 9 × 9 | 4–6 | 55 | 51 |
| Crossford | 11 × 11 | 7–9 | 84 | 78 |
| Timber Reach | 13 × 13 | 10–12 | 123 | 114 |
| Twinford | 15 × 15 | 13–16 | 164 | 152 |
| Riverlands C | 17 × 17 | 17–20 | 230 | 207 |
| Longwater | 19 × 19 | 21–25 | 273 | 252 |

Each fixture checked equal wood and metal counts, connected nonriver terrain and unique legal deployment from seed 51 at the advisory maximum. The geometry checks show access only. Human balance remains unmeasured. Riverlands C is unchanged and remains the default, including demonstration geometry. The roster fit and stale-write checks are authoritative. Recommendations are advisory.

- [Twinford lobby, desktop](twinford-lobby-desktop.png)
- [Twinford recommendation for 15 planned participants, mobile](twinford-setup-mobile.png)

## Council and events

New Standard creation enables Council by default. New Custom and Sandbox games can opt in. The Political Crisis and Endgame demos enable it for their fixed Riverlands C fixtures. Existing campaigns and saved plans keep their prior rules. The first three demonstration presets keep their existing scenarios.

The implementation uses the proposed majority thresholds, proportional jury allocation with unresolvable tied remainders withheld, round-based ballots, cooldown groups, one active law, and unanimous collective victory after at least half the opening roster is eliminated. It accepts political votes outside combat windows while the campaign clock is active. Pause halts political progression and voting. Proposals and outcomes are public. Votes, including abstentions and negative consent, are scoped to the submitting actor. Encryption protects ballot contents in application backups. An infrastructure operator with database and key access remains trusted. Outcomes can reveal information in a small electorate.

Supply drops use a persisted seed and an announced reward and coordinate. An extra shipment takes the next available slot with two rounds' notice. If the calendar is full, that shifts the following regular drop. Live claims use the same transaction as other actions. Public state shows disappearance. The claimant sees a private receipt. The chosen award, drop contents, thresholds and cooldowns remain provisional and need playtesting.

The planner carries a known temporary law through its expiry and keeps existing estimates hypothetical. It does not simulate future voting or unpublished events. Opt-in postgame reporting exposes participant totals only and begins at creation. There is no historical backfill.

- [Juror chamber, desktop](council-juror-desktop.png)
- [Juror chamber, mobile](council-juror-mobile.png)
- [Political Crisis rehearsal](political-crisis-desktop.png)
- [Collective victory after the last survivor consented](collective-victory-desktop.png)

## Account portraits

The same editor is available from the authenticated home, lobby, game header and observer views. Gameplay revision and portrait version are independent. The client propagates changed portrait URLs to the open game and Planning without replacing a draft. Upload validation still normalizes decoded single-raster images to WebP with the existing size and pixel limits.

- [Live header, desktop](portrait-live-desktop.png)
- [Portrait dialog from the juror view, mobile](portrait-juror-mobile.png)

## Verification

- `npm test` with Node 24.22.3 and a cached MongoDB 4.0.25 executable in `MONGOMS_DOWNLOAD_DIR`. **15 suites passed, 115 tests passed, one inherited TODO** for queued legacy actions. Coverage includes all six maps; all five demo presets with repeat resets; proposal, ballot, membership, privacy and recovery checks; timed and session catch-up; manual rounds; an atomic racing drop claim; embargo and demobilization; and collective dissent or unanimous consent.
- Chrome at 1366 × 768 and 390 × 844 used the real local app. Checked Twinford advisory at 14 and 15 and a real roster update, home portrait without membership, lobby portrait, upload replacement and removal with a stationary gameplay revision, invalid raster feedback, Planning draft retention, mobile juror and Planning entry, a private response, observer controls, and the Political Crisis and Endgame scenarios through real ballots and manual round advancement. The tested mobile pages fit the viewport. A separate local MongoDB single-node replica fixture verified snapshot export and recovery.
- Untested: production and failover, a real simultaneous 25-player load, long-running campaign balance, and comprehensive cross-browser or assistive-technology coverage. The audit's existing Internet-facing launch blockers remain open.

## Migration and rollback

No data migration or production configuration change is needed. Preset metadata follows the saved map snapshot. A governance marker distinguishes new games. Existing portrait bytes remain readable and are served under versioned URLs.

To resume a newly governed campaign, use this patch or a compatible later build. An older build will not honor governed ballot and round semantics. Back up affected games before any application rollback and keep them paused or offline until restored to a compatible revision. Sealed backups require the same backup-signing key used to export them. Handle them with the same care as existing confidential backups. Do not roll back by rewriting campaign documents or removing new fields.
