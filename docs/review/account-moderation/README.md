# Account moderation commissioning

The patch was verified against master `98c37b4e77c7fcbe040cf7e862c9ae2c912c5fbc` (merged PR #17). Commissioning used disposable accounts and MongoDB 7.0.24. The lobby and campaign fixtures had existing invitation codes, participants and actor IDs, with no name-lock field.

## Portrait removal investigation

On the baseline, Chromium completed both moderation prompts and the server returned 403 because the administrator had no recent password verification. The portrait remained. After verifying in the same session, the old workflow removed the portrait and its previous image URL returned 404. This reproduces one failure path. The cause of the reported production attempt remains unknown.

The new dialog verifies the administrator first and asks for one confirmation for the selected identity and portrait version. The removal checks the database result and returns a conflict if a replacement appeared. A later upload is permitted.

## Verification

- Local regression suite. 179 passed across 20 suites, with one pre-existing TODO.
- The HTTP acceptance tests cover literal display-name and email search, combined search filters, pagination, account privacy, expired verification, CSRF, protected accounts, a concurrent portrait replacement, versioned URLs, and audit outcomes.
- The tests verify per-campaign renames for existing lobby, active and paused records, including an eliminated juror with deployed-entry metadata. They cover name-lock release, protection for legacy and terminal games, continued editing of an existing plan, and preservation of an invitation code, map, clock, Council and approved-entry records. A concurrent rename and order submission preserve both the display name and the queued Move path and Attack target.
- Chromium, 1366×768 desktop and 390×844 mobile. Real administrator sessions searched by campaign name and completed removals and renames. A regular host was denied the directory. Portraits disappeared on the same game revision in the lobby, Live, Planning, juror, game administration and account profile. A replacement upload worked, and its old URL also returned 404 after mobile removal. Rename labels propagated to participants in the lobby and to Live, Planning, juror and game administration in the active campaign.

[Desktop portrait confirmation](portrait-desktop.png) · [Mobile rename confirmation](rename-mobile.png)

## Rollout

No database migration is required. Missing name-lock fields are treated as unlocked. The directory aggregation uses MongoDB 5.2 or newer. The production cluster version and production campaign were outside this commissioning run. After an approved deployment, confirm lobby identity, invitation code and roster, then use an authorized test target for any live rename or portrait removal.
