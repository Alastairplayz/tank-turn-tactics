# Planning Intelligence commissioning

The patch starts from master `d533b7b`, including PRs #19, #20, and #21. It changes the Planning and Live interfaces and uses the existing plan and intelligence APIs. Existing campaigns and saved records need no migration.

## Behavior

- Clicking a participant in inspection mode opens Planning Intelligence. Move, Attack, and Give still use their existing actor and target selection.
- The estimate controls display the manual saved value and the current scenario estimate separately. Valid input is batched per participant and saved automatically with the existing revision check. A concurrent conflict leaves the server's value intact and shows **Save failed**. Changing an estimate also adds a local scenario checkpoint. Simulation, Undo, Redo and importing a saved estimate never write to the private store.
- Historical checkpoints and observer review are read-only. Opening baselines keep their recorded assumptions. Explicit manual changes affect subsequent scenario checkpoints. If persistent intelligence is unavailable to the viewer or the target is no longer a living participant, editing an otherwise editable scenario remains local.
- Existing and new plans have named tabs. Rename updates the tab immediately. Save, including Ctrl+S, is explicit. A saved plan updates by ID. Delete works on saved and local drafts and leaves other plans and intelligence intact.

## Verification

- Full regression suite on isolated MongoDB 7.0.24. 186 tests passed across 20 suites, with one pre-existing TODO.
- Desktop Chromium at 1366×768 and mobile Chromium at 390×844 used a disposable closed campaign. Checks covered map inspection, action targeting, exact inputs and both steppers, automatic persistence, two-session conflict handling, simulation isolation, snapshot seeding, manual import, toolbar renaming, explicit save and update, unsaved and saved deletion, the empty state, and enrolled observer review.
- [Desktop Planning toolbar and Intelligence](desktop-planning.png)
- [Mobile Intelligence controls](mobile-intelligence.png)

Production deployment and data were outside commissioning.
