# Task 005.1 commissioning

The approved baseline was `dfd005cacfbad329f914fd60dfaf7d6290f27a59` (merged Task 005). The baseline browser drill confirmed that building a fort returned one point of durability and marked the tile, while the acting card displayed base HP without a shield value. The new card displays the actual tile shield and effective HP.

## Economy and compatibility

Economy version 2 is assigned at game creation. The version is immutable and missing versions retain the previous stock model. New Standard rules use zero starting materials, personal allowance 1, radius 3 and automatic owned production 2. Custom and Sandbox may configure allowance and radius from 1 to 10 and owned production from 1 to 100. A collection grants one unit. Collect all takes one unit per eligible site per action. No production cap or carryover was added. The legacy storage field has no role in the revised economy.

Round 0 grants each eligible actor their first entitlement. For owner review, the boundary payout also consumes that actor's neutral eligibility for the same site until the next round. Ownership changes do not clear this record. Other actors are unaffected. Factory projections use only the viewing actor's real claims. A Planning snapshot leaves a rival's current-round claims unknown until a hypothetical round resets them. Sandbox resets restore the opening economy and start a new epoch. Recovery copies the signed current ledger into the private replacement game. No existing game or saved baseline needs a data rewrite.

## Riverlands C comparison

The unchanged 17×17 map has eight wood and eight metal sites. Of 230 valid opening tiles, 207 are within radius 3 of at least one neutral factory, 157 are within range of wood, 131 of metal and 81 of both.

The local comparison paired two seeded layouts per roster size. Each pair used the same opening positions, the authoritative game engine and the same scripted priorities for six boundaries plus opening round. The script collected neutral material, made adjacent moves toward remaining neutral factories, and attempted legal healing, allied wood transfers, fortification and single-unit damage without intentionally eliminating actors. It used normal AP accrual and no grants. Different legal choices can result as reserves diverge. The sequences below count operational neutral sites at the end of rounds 0–6. First fort and heal columns give earliest and median rounds among actors that performed the action.

| Actors | Layout | Owned rate | Material generated (passive) | Material spent | First fort | First heal | Wood transfers | Forts rebuilt after damage | Largest share of passive income | Neutral sites |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 8 | 11 | 1 | 82 (24) | 41 | 4 / 4 | 2 / 3 | 0 | 0 | 38% | 15/13/13/11/11/9/8 |
| 8 | 11 | 2 | 105 (46) | 56 | 2 / 3 | 2 / 3 | 0 | 1 | 35% | 15/13/13/12/11/9/8 |
| 8 | 29 | 1 | 83 (33) | 31 | 4 / 4 | 2 / 2 | 0 | 0 | 27% | 15/13/13/8/8/6/5 |
| 8 | 29 | 2 | 112 (62) | 53 | 2 / 3 | 2 / 5 | 0 | 1 | 26% | 15/13/13/9/8/7/6 |
| 25 | 11 | 1 | 177 (55) | 87 | 4 / 4 | 2 / 3 | 4 | 0 | 16% | 11/8/8/6/6/2/2 |
| 25 | 11 | 2 | 227 (106) | 117 | 2 / 3 | 2 / 3 | 6 | 4 | 15% | 11/8/8/7/6/3/2 |
| 25 | 29 | 1 | 171 (48) | 76 | 4 / 4 | 2 / 3 | 2 | 0 | 13% | 14/10/10/5/5/4/1 |
| 25 | 29 | 2 | 216 (94) | 111 | 2 / 3 | 2 / 3 | 2 | 4 | 13% | 14/10/10/5/5/5/3 |

Earliest and median first acquisition were round 0 in all eight runs. The [per-actor CSV](economy-comparison.csv) records first acquisition, first fort and heal, material generation and expenditure, transfers, and repeat fortification. Rate 2 moved the first fort two rounds earlier in all four paired layouts and produced 10 rebuilds after absorption versus zero at rate 1. The largest share of passive income did not increase in these specific pairs. The scripted exercises do not measure whether these differences change human diplomacy or combat decisions. Pricing and AP defaults were preserved. Rate 3, human pilots, and worst-case 64×64 database load were not tested.
