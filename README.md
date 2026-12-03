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
| INTERVAL_MODE | Unit of interval (hour/minute) |
| ADMIN_EMAIL | Admin email |
| ADMIN_PASSWORD | Admin password |

## Game rules

New lobbies use the BOP ruleset and the 17 × 17 Riverlands C template. The map includes eight wood sites, eight metal sites, and a two-tile bridge crossing. Create Game also accepts a rectangular map as JSON with `width`, `height`, `terrainRows` and optional `resourceSites`. Dimensions may be 2 through 64. The spawn pool determines lobby capacity. Start requires two participants and chooses unique plains or forest tiles outside factory sites.

| Rule | Default |
| --- | --- |
| HP and AP | 3 starting and maximum HP. 1 starting AP and 1 AP per round, with no game-balance reserve limit. |
| Round interval | 24 hours. Test mode interprets the configured interval in minutes. |
| Movement | Orthogonal. Plains, forest and bridge cost 1 AP per entry. Mountain and river cost 2 AP. |
| Combat | 1 AP per damage. Attack range starts at 2 and can be upgraded to 3 for 2 AP. Standing on a mountain adds 1 temporary range. |
| Transfers | Euclidean radius 2, regardless of attack range. AP, wood or metal transfer has no extra fee. |
| Industry | Start with zero wood and metal. An owned operational factory produces 1 material per round and stores up to 2. Collection is free within one tile. |
| Fortifications | Build on land for 5 wood, absorb 1 damage, demolish from the occupied tile for 1 AP. |
| Bridges | Build during river entry for 2 wood and 1 AP. Demolish an unoccupied adjacent bridge or your own tile for 1 AP. |
| Factory work | Demolish on site for 2 AP. Rebuild for 3 wood and 1 metal. |
| Healing | 2 metal and 1 AP for 1 HP, up to the HP cap. |
| Elimination | The unit leaves a wood and metal cache. Its AP is removed. The last survivor wins and production stops. |
| Jury | An admin observer can record a manual AP award. |

Admins can create a lobby as an observer or enter another BOP lobby through the admin games list. Observing and participating are mutually exclusive within a game. Rate changes are scheduled for the next boundary. Editable prices take effect when saved. Observer corrections require a reason and confirmation. Moving a unit through an administrative correction does not capture a factory because it does not execute a movement action.

Existing games continue using their persisted legacy rules. The invitation code and MongoDB ID remain valid. Player views redact enemy reserves, HP, live range and votes for both rulesets.

## Persistence and tests

BOP maps, participants, deadlines and revisions are stored on each game document. Action, round and observer changes use a MongoDB conditional update on the revision. Each state change and its audit entry commit together, including on a standalone test instance. There is no migration or replica-set transaction requirement. The private audit keeps the newest 200 entries up to 1 MiB per game. Use the observer dashboard to export JSON or CSV.

Run `npm ci` and `npm test`. The Jest suite uses disposable MongoDB. For a local application smoke test, point `DB_URI` at a separate test database, set `INTERVAL_MODE=minute`, and set the lobby's round interval to 1 in the observer dashboard before starting it.
