# Patch 2.2 commissioning

The implementation starts from the merged Patch 2.1 on `master` (`7b38e4a`). The approved revised prototype guided the read-only map and Juror layout, the direct ballots, and the timing controls. Production uses the existing board renderer, campaign data, authorization, styles and Planning engine.

## Regression tests

- Full Jest suite: **135 passed across 16 suites**, with one existing TODO.
- Political tests cover a five-vote decision among ten eliminated actors, abstentions, zero substantive votes, ties, direct votes from newly eliminated participants, restoration, and original-window compatibility. The collective victory tests still require every living participant to consent at the round boundary.
- Clock tests cover first manual and scheduled opening, the first-opening collision, manual and timed overrides, repeated reopening, schedule overlap and expiry, timezone edits, both daylight-saving transitions, full pause/resume, and independent AP and economic boundaries. They verify owned factory production, neutral allowance resets, Council and supply events, and MongoDB catch-up with concurrent readers.
- HTTP tests race host and participating-administrator writes, check authorization and CSRF, exercise a newly eligible juror in a military closure, and verify the signed recovery of the daily ledger and the actor's own private ballot.

## Desktop commissioning

Chromium at 1366 × 768 used a disposable local MongoDB instance and actual logged-in players. It verified the public tile inspector, both direct ballots, all 17 bill previews, publication and support during military closure, Planning save and live notification refresh, the host timing panel and the participating administrator's separate drawer. All five flagship demonstrations opened through the normal setup flow. The Political demonstration was advanced to enactment and the Endgame demonstration to resolved collective victory.

- [Living participant](living-desktop.png)
- [Juror and read-only battlefield](juror-desktop.png)
- [Planning](planning-desktop.png)
- [Host timing](host-desktop.png)
- [Participating administrator's timing drawer](administrator-desktop.png)

## Mobile commissioning

Chromium at 390 × 844 verified containment of the page, public map inspection, the inline Juror controls, the published bill, Planning without political controls, and both timing authority paths.

- [Living participant](living-mobile.png)
- [Juror battlefield](juror-map-mobile.png)
- [Juror ballots](juror-mobile.png)
- [Published legislation](legislation-mobile.png)
- [Planning](planning-mobile.png)
- [Host timing](host-mobile.png)
- [Global administrator timing](administrator-mobile.png)

## Compatibility and clock decisions

- A daily campaign stores a versioned timing object with its first-opening instant, latest credited local date, and next absolute deadline. The first actual opening advances R0 to R1 through the existing round engine. It credits that local date, even at the scheduled AP minute. Later boundaries run once per eligible local date. Edit-time reconciliation commits any already due old boundary before applying a timing change.
- A manual open or close persists until cleared. A timed opening extends from the end of an existing timed opening, or from the present. Its expiry follows the current configured mode. Full suspension skips boundaries that passed while suspended, including during recovery. An edited timezone that repeats a credited calendar date uses the next uncredited date. A skipped daily wall time resolves to the first valid minute that day and a repeated wall time uses its first occurrence.
- Existing timed, manual-round and active-window campaigns retain their stored clock semantics. Selecting Daily campaign in a lobby is explicit. Running campaigns have no conversion path. Preexisting open jury and legislative windows keep their original electorate and denominator until their next boundary, then use the new rules.
- Planning maintains its existing workspace and save/branch workflow. For a daily campaign its hypothetical opening baseline has zero AP at R0. The projected first boundary adds the configured daily income.
- A pre-Patch-2.2 build cannot operate the new daily ledger. Before reverting to an older build, pause every daily campaign using this build and take signed backups. Keep daily campaigns paused during the rollback and resume them only after restoring a compatible build. The patch does not convert stored daily campaigns back to a legacy clock.

## Limits

The browser pass used Chromium and mobile emulation. Native browsers, production database replicas and deployment rollback were outside verification. The mobile map keeps the existing pan/zoom behavior and minimum tile size. The prototype's simulated clock jump and fictional permission buttons were left in the reference. Browser scenarios exercised ordinary play, private Planning and selected demo workflows, while the regression suite covered the remaining demo setup and reset assertions.
