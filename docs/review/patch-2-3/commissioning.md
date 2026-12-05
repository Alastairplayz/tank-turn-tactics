# Patch 2.3 commissioning

Patch 2.3 starts from the merged Patch 2.2 on `master` (`3db2ad9`). The GUI preview guided the consolidated Sandbox, Politics, Bill library, Activity and timing views. Production uses campaign data and the existing battlefield, Planning and round engines.

## Regression tests

All 17 Jest suites passed, with 139 passing tests and one existing TODO. The added cases cover staged proposals with competing votes and abstentions, actor-specific response visibility, legislation enacted by the normal round engine, roster restoration and ballot cleanup, direct effects, and daily first-opening and reset bookkeeping. Regular and mixed-roster campaigns reject the new fixture commands.

## Desktop and mobile commissioning

Local Chromium at 1366 × 768 and 390 × 844 exercised a real Political demo in a disposable database. Checks covered the single test entry point, the responsive drawer, bill search and tier filters, published effects, a juror's actual proposal, a staged ballot and its resolution, private actor switching, direct law activation, Activity, and access restrictions. The Planning view projected law expiry, saved a plan, and retained the plan through sandbox reset. Host timing opened a fresh daily scenario, the next test boundary advanced its ledger, and scenario reset restored the manual clock. A participating global administrator accessed timing through the privileged drawer in a separate campaign. Document widths stayed within both viewports.

| Interface | Desktop | Mobile |
| --- | --- | --- |
| Sandbox battlefield | [Live Politics](sandbox-live-desktop.png) | [Juror ballots](juror-mobile.png) |
| Sandbox console | [Political tests and effect preview](sandbox-politics-desktop.png) | [Political tests](sandbox-politics-mobile.png) |
| Bill library | [Search and bill effects](bill-library-desktop.png) | |
| Planning | [Saved plan](planning-desktop.png) | |
| Timing | [Host](host-timing-desktop.png), [Administrator](administrator-desktop.png) | |

## Behavior and limits

- New interventions require an authorized controller, a revision check, confirmation, an audit reason and a roster consisting entirely of fictional actors. Advanced reserve, map, rules and backup controls use their existing authorization. The regular participant and administrator interfaces retain their prior data boundaries.
- Staging a ballot replaces only the legislative session and uses real proposals and private vote writes. The competing proposal is an eligible bill chosen from the existing catalog. Using **Resolve at deadline** runs the existing round engine. **Apply effect** bypasses the ballot in the fictional sandbox and uses the same enactment effect as legislation.
- **Reset before first opening** starts a new test epoch at R0. In a manual scenario, that test starts with a UTC 19:00 daily distribution and a closed manual gate. Host timing can change the schedule. An early daily boundary advances the test's ledger while military availability continues to follow real time. A timed or legacy session sandbox can use its existing clock editor to switch to manual rounds before testing on-demand boundaries.
- Chromium emulation covered mobile. Native mobile browsers and production deployment were outside this commissioning run.
