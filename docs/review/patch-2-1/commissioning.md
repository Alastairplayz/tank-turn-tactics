# Patch 2.1 commissioning

The patch was branched from the merged Patch 2 commit (`c6ee701`). Tests and screenshots used a disposable local MongoDB instance with fictional players.

## Regression results

- Jest passed 15 suites and 125 tests, with one existing TODO. The added Council test verifies campaign-configured jury minimums, the strict minor and inclusive major thresholds, the odd-roster collective victory threshold, and the absence of other participants' votes from the player view.
- The public onboarding regression checks that the written guide precedes the video references and that both existing embeds and the rules link remain available.

## Browser acceptance

Chromium was exercised at 1366 × 768 and 390 × 844.

| Perspective | Workflows verified |
| --- | --- |
| Living participant | Opened Industry and the public supply-drop inspector. Proposed collective victory, recorded refusal, changed to consent, and confirmed the game remained active before the boundary. |
| Eliminated participant | Used the Council navigation, recorded and revised a jury ballot, published and supported a bill, saw its effect and duration, and retained the incomplete proposal across a live revision. Used Planning, saved after reconnecting, and received an administrator notification while Planning remained open. |
| Sandbox controller | Switched fictional jurors and verified each actor's own recorded response. Submitted the last survivor's consent in the endgame scenario, advanced the real sandbox clock, and verified the resolved outcome. |
| Administrator | Accessed the mobile administration drawer, edited the disposable campaign and paused it. As an eligible participant, saw only their own Victory response. |

The browser run checked absence of document overflow in both viewport sizes and uncaught page errors. Notifications displayed a Victory reminder for an eligible survivor and withheld the action from an eliminated participant. The video references were opened locally with external requests blocked.

## Screenshots

- [Legislation and battlefield, desktop](legislation-desktop.png)
- [Bill proposal effect preview, desktop](proposal-desktop.png)
- [Published bill and saved support, mobile](legislation-mobile.png)
- [Confidential Victory vote, mobile](victory-mobile.png)
- [Victory after the sandbox round boundary, mobile](resolved-mobile.png)

## Implementation details and limits

- Proposal drafts are kept in the current tab per campaign epoch and actor. They survive background refreshes and reconnection. Loading a new page starts a new draft.
- Windows always show the authoritative closing round. An available next-boundary timestamp is shown for deadlines at the next round. Manual timing and windows farther away are displayed as round numbers.
- The browser pass used Chromium and mobile emulation. Native mobile browsers, external video playback and production data were outside this verification.
