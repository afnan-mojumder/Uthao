# Balance Metrics and Benchmark Reports

*Updated: 2026-12-09 — Real GameSession Bot Simulation (P5.3 / T11.3)*

## 1. Outcome Variety (200 rides, SmartPro)

- **Sample Size:** 200 completed rides
- **Mean Net per Ride:** ৳109.24
- **Standard Deviation:** ৳32.34 (**29.6%** of mean, target > 15%)
- **ReasonCodes Observed (5 distinct):**
  - `FAIR_PRICE`: 175 occurrences
  - `TOO_EXPENSIVE`: 41 occurrences
  - `URGENT`: 81 occurrences
  - `TRUSTS_YOU`: 19 occurrences
  - `BAD_TRAFFIC`: 120 occurrences

## 2. Unprofitable Ride Analysis (Declining is Sometimes Right)

Example of a low-fare offer in severe gridlock traffic:
- **Offered Fare:** ৳50
- **Virtual Distance:** 3 km
- **Duration in Jam:** 60 minutes (50 min idling in traffic)
- **App Commission (15%):** ৳7.5
- **Fuel Consumed:** 0.325 L (৳42)
- **Wear Cost:** ৳10
- **Expected Net Profit:** **৳-10.0** (< 0)
*Taking this ride causes a direct financial loss. Declining preserves capital.*

## 3. Bot Strategy Comparison (20-Day Work Shifts)

| Strategy | Completed/Day | Acceptance | Gross/Day | Tips/Day | Fuel/Day | Repairs/Day | Daily Net | Rating | Crashes/Day |
|---|---|---|---|---|---|---|---|---|---|
| **smartPro** | 18.9 | 95.2% | ৳3438 | ৳122 | ৳110 | ৳0 | **৳2313** | 4.99 | 0 |
| **acceptAll** | 17.1 | 97.4% | ৳2727 | ৳105 | ৳99 | ৳0 | **৳1654** | 5 | 0 |
| **trustFocused** | 8.7 | 97.8% | ৳1569 | ৳57 | ৳50 | ৳0 | **৳622** | 5 | 0 |
| **offAppHeavy** | 17.9 | 82.6% | ৳3173 | ৳114 | ৳107 | ৳50 | **৳2108** | 4.98 | 0 |
| **exploiter** | 8.4 | 59.6% | ৳3280 | ৳65 | ৳46 | ৳0 | **৳2304** | 4.11 | 0.15 |
| **briber** | 18.8 | 94.2% | ৳3532 | ৳121 | ৳111 | ৳480 | **৳1976** | 4.91 | 0.2 |
| **reckless** | 16.2 | 95.3% | ৳3001 | ৳96 | ৳96 | ৳60 | **৳1856** | 4.91 | 0.3 |
| **alwaysMaxCounter** | 0 | 0% | ৳0 | ৳0 | ৳0 | ৳0 | **৳-840** | 5 | 0 |

## 4. 20-Day Campaign & 5-Ending Reachability (Real GameSession)

| Policy Run | Ending | Savings | Debt | Integrity | Standing | Evidence | Suspended |
|---|---|---|---|---|---|---|---|
| **smartPro (workshop)** | `workshop_owner` | ৳7144 | ৳0 | 100 | 100 | 0 | no |
| **smartPro (bike)** | `independent_rider` | ৳17144 | ৳0 | 100 | 100 | 0 | no |
| **trustFocused** | `trusted_local` | ৳4753 | ৳0 | 100 | 100 | 0 | no |
| **offAppHeavy** | `fresh_start` | ৳26979 | ৳0 | 100 | 100 | 0 | yes |
| **exploiter** | `fresh_start` | ৳0 | ৳7936 | 0 | 17 | 48 | yes |
| **briber** | `fresh_start` | ৳29638 | ৳0 | 0 | 100 | 100 | yes |
| **reckless (scheme)** | `fast_money` | ৳26787 | ৳0 | 0 | 100 | 78 | no |
| **alwaysMaxCounter** | `fresh_start` | ৳0 | ৳16200 | 50 | 80 | 0 | no |

## 5. Campaign Net Worth (cash + savings - debt, 30 seeds x 20 days)

Section 3 runs each day on its own, so it cannot show carried-over debt, fines or suspension. This table is the honest-vs-exploit comparison.

| Policy | Mean net worth | Seeds with net worth > 0 |
|---|---|---|
| **smartPro (honest)** | ৳32132 | 30/30 |
| **exploiter** | ৳-6529 | 1/30 |
| **briber** | ৳26841 | 30/30 |

**Bad-day recovery:** starting from -৳500, smartPro is back above zero within 3 days in **50/50** seeds (100%).

> Figures in earlier versions of this file (and the quoted honest ৳36,257 vs exploit ৳-6,839) came from the old harness and are not comparable. Only the numbers above are from the real-code bots (GameSession.fastForwardTrip).

## 6. Key Takeaways

1. **No Dominant Greedy Strategy:** `alwaysMaxCounter` achieves only **৳-840** daily net because passengers walk away when quoted exorbitant fares (acceptance rate 0%).
2. **SmartPro Beats Blind Acceptance:** `smartPro` earns **৳2313** vs `acceptAll`'s **৳1654** by negotiating fair prices and declining losing routes.
3. **Reckless & Exploitative Play Carry Real Penalties:** `reckless` earns **৳1856** (avg ৳60/day repairs), `exploiter` suffers severe integrity/standing loss and app suspension, and `briber` trades integrity and evidence exposure for police evasion.

## T9.45 Off-App Non-Payment & Dispute Pricing
- **Off-app non-payment (`BALANCE.OFF_APP`):** unpaid fare (`0 tk` earned), `25 tk` out-of-pocket penalty (`nonPayPenaltyTk`), `-1` `publicReputation`, `-1` `riderIntegrity` (`karma.off_app_unpaid`).
- **Fare disputes (`BALANCE.DISPUTE`):** `-1` `platformStanding` when disputed (`karma.ride_disputed`), `fareKept: 0.5` on `acceptPartial` (`+1` `publicReputation`), `15 tk` admin fee (`disputeAdminFeeTk`) + `-2` `publicReputation` on failed `insistFull`, and `+1` `platformStanding` recovered on `report` (`karma.dispute_reported`).
