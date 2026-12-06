# Final targeted fixes

Baseline is merged PR #14 at master commit 891aab95dd2ab74e16fde2261162694a729d2806. Browser checks used the running Express application, an isolated MongoDB instance and test accounts. Baseline images came from a separate checkout of the baseline tree using the same test fixture.

## Compatibility and rollout

Both Live Give actions use the acting unit's effective attack reach when the server processes the order. The stored fixed radius is retained for parsing saves and restores, and is absent from the setup editor. The patch requires no data migration. Plans created under the previous rules keep their recorded radius on replay, including in a branch. New Give commands carry a reach marker so they continue to replay with dynamic reach alongside older commands. A Planning estimate whose bounds straddle the target's distance must be narrowed before the Give can be simulated.

The legacy ruleset retains its existing behavior. Update the detailed player reference's fixed-radius caveat after this code is deployed.

## Verification

- Local regression suite passed 148 tests across 18 suites, with one existing TODO. The range checks cover both transfer actions, entering and leaving a mountain, upgrade, law activation and expiry, Euclidean boundaries, intervening units and the embargo. Planning coverage includes historical replay and estimates whose bounds straddle the target distance.
- Chromium tested ordinary participants, eliminated participants and a sandbox controller. Live attack checks included legal and blocked lines, invalid range, insufficient AP, an amount edit, target change, cancel, successful submission, refresh with a newly blocked line, and a target eliminated during refresh. A second participant and the administrative map had no local attack preview. The movement preview remained available.
- Both participant HTTP transfer actions worked at distance three through an intervening unit. A third participant's public log, activity and access to the sender's reserves were unaffected. Planning simulated and saved a Give against the same position.
- The 17×17 view at 1366×768 measured 24 px before and 40 px at readable zoom. Fit map displayed the full grid at 22 px. The 19×19 view used 44 px at 1644×928. A 44 px manual zoom and the map's scroll position survived a revision update and a Planning round trip. Resizing kept the manual zoom. The 390×844 board used 24 px tiles and kept horizontal scrolling inside the map.

## Screenshots

| Board and viewport | Live | Planning | Eliminated |
| --- | --- | --- | --- |
| 17×17 at 1366×768 | [Before](before-17-live-1366.png) · [After](after-17-live-1366.png) | [Planning](after-17-planning-1366.png) | [Juror](after-17-juror-1366.png) |
| 19×19 at 1644×928 | [Live](after-19-live-1644.png) | [Planning](after-19-planning-1644.png) | [Juror](after-19-juror-1644.png) |
| 15×15 at 390×844 | [Live](after-15-live-390.png) | [Planning](after-15-planning-390.png) | [Juror](after-15-juror-390.png) |

- Live attack [before](before-17-attack-1366.png), [pending](after-17-attack-1366.png) and [blocked](after-17-attack-blocked-1366.png).
- Give at distance three [before](before-17-give-1366.png) and [after](after-17-give-1366.png).
- [Sandbox controller attack preview](after-17-sandbox-1366.png).
