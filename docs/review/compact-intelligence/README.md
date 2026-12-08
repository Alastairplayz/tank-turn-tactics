# Compact Live Intelligence

This change starts from master `4892536`, which includes both the persistent intelligence release and the attack-through-units rule. The reference patch was unavailable in this checkout and in the accessible attachments. The existing Planning Intelligence panel supplied the interface reference.

## Behavior

Live Intelligence opens with a single participant selector and a collapsed editor. The editor uses the current selection's estimate types, values and per-field update rounds. Switching participants or collapsing the editor keeps each unsaved draft in the current tab. **Save** writes the current participant's estimates. **Cancel** discards only that participant's draft and closes the editor. Unsaved drafts are tab-local, with a browser warning on navigation.

The patch changes Live markup, styling and client behavior. It uses the existing intelligence API, version checks and Planning integration. The asset URLs for the changed script and command stylesheet are versioned. Existing campaigns require no migration.

## Verification

- The local regression suite passed across 20 suites with 186 passing tests and one existing TODO.
- Chromium exercised a disposable campaign with 20 participants at 1366×768 and 390×844. The run covered the closed-session editor, switching across the roster, keyboard expansion, keeping drafts while collapsed, saving, cancelling, clearing, stale save handling, refresh and sign-in. The browser also verified independent estimates, automatic snapshot seeding, and manual import into an existing plan.
- [Desktop with the editor collapsed](desktop-collapsed.png)
- [Mobile with the editor expanded](mobile-expanded.png)

Production deployment and data were outside commissioning.
