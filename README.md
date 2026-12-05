# Balance of Power

## Workflow
The `master` branch is used for deployment. Open changes from a feature branch for review before merging.

## Setup
1. Copy the `sample.env` file and rename it to `.env` to set up environment variables.
2. Run `npm install` to install dependencies.
3. Start the server with `npm run start:dev` or `npm run start:debug` if you want stack trace.

## Project Structure
```
root
├── config      # setup for libraries
├── controllers # db controllers
├── libs        # utility modules
├── models      # db schema
├── middlewares # routes middlewares
├── public      # static resources
│   ├── css
│   └── js
├── routes      # routes
├── tests       # unit tests
└── views       # ejs and html
```

## Libraries

| Dependency | Description 
|------------|-------------
| express | Framework 
| ejs | Templating engine
| passport | Authentication middleware
| bcryptjs | Password encryption
| mongoose | Database controller
| express-session | Authenticated session
| connect-mongodb-session | MongoDB session storage

| Testing | Description
|------------|-------------
| jest | Framework
| @jest-mock/express | Express mocking
| mongodb-memory-server| Database testing

## Environment Variables

| Key | Value |
|----|-----|
| PORT | Default port |
| DB_URI | MongoDB Uri |
| SESSION_SECRET | Session encryption key |
| INTERVAL_MODE | Legacy scheduler and old game compatibility. New BOP clocks are stored per game. |
| ADMIN_EMAIL | Admin email |
| ADMIN_PASSWORD | Admin password |

## Game rules

New lobbies use the BOP ruleset and the 17 × 17 Riverlands C template. The map includes eight wood sites, eight metal sites, and a two-tile bridge crossing. Create Game also accepts a rectangular map as JSON with `width`, `height`, `terrainRows` and optional `resourceSites`. Dimensions may be 2 through 64. The spawn pool determines lobby capacity. Start requires two participants and chooses unique plains or forest tiles outside factory sites.

| Rule | Default |
| --- | --- |
| HP and AP | 3 starting and maximum HP. 1 starting AP and 1 AP per round, with no game-balance reserve limit. |
| Round interval | 24 hours by default. New timed games store 1–43,200 minutes and accept minutes, hours or days on setup. Existing BOP intervals retain their original stored units. |
| Movement | Orthogonal. Plains, forest and bridge cost 1 AP per entry. Mountain and river cost 2 AP. |
| Combat | 1 AP per damage. For new games, permanent range starts at 2 and caps at 5. Upgrade prices are 2, 4 and 6 AP. Standing on a mountain adds 1 temporary range. |
| Transfers | Euclidean radius 2, regardless of attack range. AP, wood or metal transfer has no extra fee. |
| Industry | Start with zero wood and metal. In new Standard games, each living participant can manually collect one material per round per neutral operational site within Euclidean radius 3, starting at round 0. Owned sites pay their living owner 2 material per credited round at any location. Captures are not immediate payouts. Older factory-stock campaigns retain their own collection and storage rules. |
| Fortifications | Build on land for 5 wood, absorb 1 damage, demolish from the occupied tile for 1 AP. |
| Bridges | Build during river entry for 2 wood and 1 AP. Demolish an unoccupied adjacent bridge or your own tile for 1 AP. |
| Factory work | Demolish on site for 2 AP. Rebuild for 3 wood and 1 metal. |
| Healing | 2 metal and 1 AP for 1 HP, up to the HP cap. |
| Elimination | The unit leaves a wood and metal cache. Its AP is removed. The last survivor wins and production stops. |
| Jury | An admin observer can record a manual AP award. |

Administrators can open a separate, audited Game Administration workspace from the admin list or the live game. Their ordinary participant view retains the same visibility as other players. Ballots remain private in administration. Rate changes are scheduled for the next boundary. Editable prices take effect when saved. Observer corrections require a reason and confirmation. Moving a unit through an administrative correction does not capture a factory because it does not execute a movement action.

Existing games continue using their persisted legacy rules. The invitation code and MongoDB ID remain valid. Player views redact enemy reserves, HP, live range and votes for both rulesets.

## Persistence and tests

BOP maps, participants, deadlines and revisions are stored on each game document. Action, round and observer changes use a MongoDB conditional update on the revision. Each state change and its audit entry commit together, including on a standalone test instance. There is no migration or replica-set transaction requirement. The private audit keeps the newest 200 entries up to 1 MiB per game. Use the observer dashboard to export JSON or CSV.

Run `npm ci` and `npm test`. The Jest suite uses disposable MongoDB. For a local smoke test, point the app at a separate test database and select the Quick test preset or a manual sandbox.

## Command board and Planning

Live Orders send only confirmed requests. A living third unit blocks a shot when its tile interior intersects the segment between attacker and target. Transfer bundles apply AP, wood, and metal together and show quantities only to involved participants. Existing BOP games keep their saved permanent range cap and use a flat upgrade price if no progressive step is present.

Planning is a local hypothetical workspace. Current snapshots use your observed reserves and public assumptions for other players. Resources can be exact, an inclusive interval, or unknown; the interval is an independent set of possibilities. Forecasts show possible and guaranteed AP dates within the estimates but do not advance or execute orders. Advance time separately, then confirm any conditional order. Historical checkpoints are read-only and can be used to fork another plan.

Only explicitly saved plans reach the server. The owner can edit and delete their own plans. Enrolled admin observers can review and export plans saved for that game. The plan store limits each owner to 20 saved plans per game, 500 commands, 256 KiB and 4,000 characters of notes per plan. Export includes the saved baseline, commands and replayed audit of hypothetical effects. Existing games without a stored opening can use starting assumptions on current positions.

Draw movement as explicit orthogonal steps. Click or tap each tile, or drag through adjacent tiles from the actor or route endpoint. The route keeps loops and returns. Choose bridge construction per step, use Undo last step or trim to a specific step, and confirm the displayed route. Reachability highlights never fill in or replace steps. Per-step and combined arrows use the exact stored hypothetical order costs.

Portrait uploads use Sharp to decode PNG, JPEG or WebP and re-encode a 256 × 256 WebP with metadata removed. The maximum upload is 2 MiB. Portraits are served through membership-checked game routes. Use Node.js 20.9 or newer.

## Setup and sandbox

Choose **Standard** for the normal presets, **Custom** to edit lobby rules or upload a map, or **New sandbox** for a separate test game. A host can explicitly switch a Standard lobby to Custom before start. The host and enrolled observer share a revision-checked setup editor. Save pending changes before confirming Start.

New timed games default to 1,440 minutes. The Quick test preset uses one minute. Sandbox starts on a manual clock by default. An enrolled administrator can advance one exceptional round in an active timed game with a reason and confirmation. The operation settles overdue rounds first and uses a fresh deadline; a stale request returns a conflict. Old deadlines, paused time and saved intervals are read in their original units, so no migration is required.

For a solo test, create a quick sandbox with the four fictional actors and confirm the lobby start. Select an actor, open **Test controls** to set reserves, and use **Orders** to draw and confirm a short route. Select a nearby recipient and transfer a resource bundle. Advance rounds in **Test controls**, then confirm **Reset to opening** to restore the starting test state. Invited players must acknowledge the controller powers before joining. Fictional actors are game-local and have no account.

A reset preserves membership and starts a new test epoch. Earlier saved plans remain available as historical projections. Active roster replacement, arbitrary terrain painting and named sandbox checkpoints are outside this release. A mouse drag that skips cells stops at the last valid tile; continue manually from that endpoint.
