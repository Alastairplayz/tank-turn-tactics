# Task 005.3 flagship commissioning

Approved baseline `baaf4b8104df2fa2310cb9000df351f4f53698f2` (Task 005.1). Task 005.2 and its council implementation were absent from master and the open PR list during this work. Council UI, laws, drops, ballots, collective victory, and portrait changes must be integrated and tested when that implementation is available. Political crisis and Endgame appear disabled in setup.

## Recording sequence

1. Choose **Flagship Demonstration** in the Sandbox setup, choose a scenario, confirm controller powers, and create a separate lobby. Start it and use **Hide test controls** for the board segment. The staged label stays on screen. The settings and roster are fixed at creation. Reset returns to the same scenario deployment with a new epoch.
2. In **Opening**, use Industry to reveal factories, show the Wood mill at B2, and collect from it as two different actors in range. The actor balances and neutral allowances are real. Walk onto the site to show capture, then advance a manual round to show automatic income.
3. In **Industrial midgame**, display B2 and D2 as owned occupied examples, P2 as disabled, J1 as a bridge, and the fort at B2. The preset creates these with real movement, construction, demolition and a credited round. Any setup grants are recorded as staging details. Advance a manual round to demonstrate income.
4. In **Coordinated offensive**, let Birch Beacon at A2 and Dune Dial at A3 give one AP each to Amber Atlas at A1. Switch to Amber and attack Copper Comet at C1 for two damage. Use a separate disposable participant game for saved Planning branches because the staged sandbox uses fictional actors and is controller-only.
5. Reset between takes. Preserve the original backup when using recovery. Political and endgame footage requires the actual Task 005.2 implementation.

## Evidence

The before and after images show the same disposable 20-actor deployment. The occupied mill and factory, two owners, and a disabled building all use the existing renderer and map data. The extra defeated marker and loot on the mill were a visual stress fixture added to the disposable board only. The compact feature count retains individual names in the tile's accessible text and inspector. Fit and normal zoom are separate captures. At 390 px, the full map still pans inside the existing map viewport.

- Desktop fit [before](before-fit.png) / [after](after-fit.png)
- Desktop normal zoom [before](before-normal.png) / [after](after-normal.png)
- Phone-width minimum zoom [before](before-mobile.png) / [after](after-mobile.png)

Automated tests cover deterministic start and two resets per available scenario, fixed settings, outsider restrictions, an audited industrial board, real offensive orders, and the public video/rules links. Chrome verifies directory filtering and locate/inspect without live revision changes, and a game-specific transfer radius. Production was untouched. Council integration, collective voting, drop and jury payout rehearsal, and the separate Task 006 audit remain pending.
