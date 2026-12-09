import type { EventBus } from '../../core/events';
import type { GameEvents } from '../../core/events';
import type { PlayerEconomy, Transaction, BikeId, BookingType, TripReceipt } from '../../core/types';
import { receipt as buildReceipt } from './fuel';
import { getBikeDef, calculateNetBikePurchaseCost } from './bikes';
import { BALANCE } from '../../config/balance';
import {
  type RepairItem,
  type UpgradeDef,
  calculateRepairCost,
  calculateUpgradeCost,
  conditionWear,
} from './maintenance';

export interface TripSettlement {
  requestId: string;
  fare: number;
  tip: number;
  bonus: number;
  bookingType: BookingType;
  fuelLiters: number;
  otherCosts: number;
  penalties: number;
  compensation: number;
  durationMin: number;
  distanceKm: number;
  rating: number;
  day: number;
  minute: number;
  consequences: string[];
}

// ponytail: oldest rows drop past this cap; a rolling archive is a save-v2 (T11.4) concern.
const LEDGER_CAP = 5000;

export class EconomyManager {
  private ledger: Transaction[] = [];
  private readonly settled = new Set<string>();
  private readonly bus: EventBus<GameEvents>;
  private txSeq = 0;
  cash: number;
  debt: number;
  /** Family advances taken this career (see BALANCE.LIVING.advanceCap). */
  advancesTaken = 0;
  /** Rent moved to the next rent day by a delay; added to that day's bill. */
  deferredRent = 0;
  dailyRevenue: number;
  dailyExpenses: number;
  fuelLevel: number;
  motorcycleCondition: number;
  appBalance: number;
  savings: number;
  reputation: number;
  phoneBattery: number;
  rentMissedCount: number = 0;
  engineCondition: number = 85;
  tiresCondition: number = 80;
  brakesCondition: number = 85;
  kmSinceOilChange: number = 15;
  ownedUpgrades: string[] = [];
  installedCosmetics: { paint?: string; seatCover?: string } = {};
  currentBikeId: BikeId = 'old100';
  ownedBikes: BikeId[] = ['old100'];
  private batteryDrainMultiplier: number = 1;
  private readonly wearScratch: Record<string, never> = {};

  constructor(
    bus: EventBus<GameEvents>,
    initial?: Partial<PlayerEconomy>
  ) {
    this.bus = bus;
    this.cash = initial?.cash ?? BALANCE.LIVING.startCash;
    this.debt = initial?.debt ?? 0;
    this.advancesTaken = initial?.advancesTaken ?? 0;
    this.deferredRent = initial?.deferredRent ?? 0;
    this.dailyRevenue = initial?.dailyRevenue ?? 0;
    this.dailyExpenses = initial?.dailyExpenses ?? 0;
    this.fuelLevel = initial?.fuelLevel ?? BALANCE.FUEL.startL;
    this.motorcycleCondition = initial?.motorcycleCondition ?? 100;
    this.appBalance = initial?.appBalance ?? 0;
    this.savings = initial?.savings ?? 0;
    this.reputation = initial?.reputation ?? 5.0;
    this.phoneBattery = initial?.phoneBattery ?? 100;
    this.engineCondition = initial?.engineCondition ?? 85;
    this.tiresCondition = initial?.tiresCondition ?? 80;
    this.brakesCondition = initial?.brakesCondition ?? 85;
    this.kmSinceOilChange = initial?.kmSinceOilChange ?? 15;
    this.ownedUpgrades = initial?.ownedUpgrades ? [...initial.ownedUpgrades] : [];
    this.installedCosmetics = initial?.installedCosmetics ? { ...initial.installedCosmetics } : {};
    this.currentBikeId = initial?.currentBikeId ?? 'old100';
    this.ownedBikes = initial?.ownedBikes ? [...initial.ownedBikes] : ['old100'];
    if (!this.ownedBikes.includes(this.currentBikeId)) {
      this.ownedBikes.push(this.currentBikeId);
    }
    this.motorcycleCondition = this.getOverallCondition();
    this.syncUpgradeEffects();

    // Normalize any invalid initial state
    if (!Number.isFinite(this.cash)) this.cash = 0;
    if (this.cash < 0) {
      this.debt += Math.abs(this.cash);
      this.cash = 0;
    }
  }

  /**
   * Posts a transaction. The only mutator of player money.
   * Cash is never NaN. Any negative cash balance immediately converts to debt.
   */
  post(tx: Transaction): void {
    const rawAmount = tx.amount;
    const safeAmount = Number.isFinite(rawAmount) ? rawAmount : 0;

    if (safeAmount > 0) {
      this.cash += safeAmount;
      if (tx.kind !== 'event') this.dailyRevenue += safeAmount;
    } else if (safeAmount < 0) {
      this.dailyExpenses += Math.abs(safeAmount);
      this.cash += safeAmount;
      if (this.cash < 0) {
        this.debt += Math.abs(this.cash);
        this.cash = 0;
      }
    }

    // Safety guarantee: cash never NaN
    if (!Number.isFinite(this.cash)) {
      this.cash = 0;
    }
    if (!Number.isFinite(this.debt)) {
      this.debt = 0;
    }

    this.record(tx);
  }

  /** The one place a transaction enters the ledger. */
  private record(tx: Transaction): void {
    this.ledger.push(tx);
    if (this.ledger.length > LEDGER_CAP) this.ledger.splice(0, this.ledger.length - LEDGER_CAP);
    this.bus.emit('economy/transaction', { tx });
  }

  /**
   * The single exactly-once path that pays for a trip. Posts one transaction per
   * component (fare +, tip +, bonus +, commission -, other costs -, penalties -,
   * compensation -). Fuel is never posted: the tank was bought at the pump, and the
   * receipt's fuelCost is the value of fuel burned (non-cash), so
   * `receipt.net + receipt.fuelCost === sum(ledgerFor(requestId))`.
   * Returns null, paying nothing, when the request was already settled.
   */
  settleTrip(s: TripSettlement): TripReceipt | null {
    if (this.settled.has(s.requestId)) return null;
    this.settled.add(s.requestId);

    // Accident costs posted while the trip ran are already on the ledger under this requestId;
    // fold them into the receipt (without re-posting) so net + fuelCost still equals the ledger sum.
    let paidCompensation = 0;
    let paidMedical = 0;
    for (const t of this.ledger) {
      if (t.requestId !== s.requestId) continue;
      if (t.kind === 'compensation') paidCompensation -= t.amount;
      else if (t.kind === 'medical') paidMedical -= t.amount;
    }

    const r = buildReceipt({
      requestId: s.requestId,
      fare: s.fare,
      tip: s.tip,
      bonus: s.bonus,
      bookingType: s.bookingType,
      fuelLiters: s.fuelLiters,
      otherCosts: s.otherCosts + paidMedical,
      penalties: s.penalties,
      compensation: s.compensation + paidCompensation,
      durationMin: s.durationMin,
      distanceKm: s.distanceKm,
      rating: s.rating,
      consequences: s.consequences,
    });

    const rows: Array<[Transaction['kind'], number]> = [
      ['fare', r.fare],
      ['tip', r.tip],
      ['bonus', r.bonus],
      ['commission', -r.commission],
      ['maintenance', -(r.otherCosts - paidMedical)],
      ['fine', -r.penalties],
      ['compensation', -(r.compensation - paidCompensation)],
    ];
    for (const [kind, amount] of rows) {
      if (amount === 0) continue;
      this.post({
        id: `tx_${s.requestId}_${kind}`,
        day: s.day,
        minute: s.minute,
        kind,
        amount,
        requestId: s.requestId,
      });
    }
    return r;
  }

  getLedger(): readonly Transaction[] {
    return this.ledger;
  }

  ledgerFor(requestId: string): Transaction[] {
    return this.ledger.filter((t) => t.requestId === requestId);
  }

  getSettledIds(): string[] {
    return [...this.settled];
  }

  restoreLedger(ledger: Transaction[], settled: string[]): void {
    this.ledger = ledger.map((t) => ({ ...t }));
    this.settled.clear();
    for (const id of settled) this.settled.add(id);
  }

  exportMeta(): { rentMissedCount: number; txSeq: number } {
    return {
      rentMissedCount: this.rentMissedCount,
      txSeq: this.txSeq,
    };
  }

  importMeta(meta?: { rentMissedCount?: number; txSeq?: number }): void {
    if (!meta) return;
    if (typeof meta.rentMissedCount === 'number' && Number.isFinite(meta.rentMissedCount)) {
      this.rentMissedCount = Math.max(0, Math.floor(meta.rentMissedCount));
    }
    if (typeof meta.txSeq === 'number' && Number.isFinite(meta.txSeq)) {
      this.txSeq = Math.max(0, Math.floor(meta.txSeq));
    }
  }

  /**
   * Consumes fuel and emits 'bike/fuelEmpty' when tank reaches 0 L.
   */
  consumeFuel(liters: number): void {
    if (!Number.isFinite(liters) || liters <= 0) return;

    const prev = this.fuelLevel;
    this.fuelLevel = Math.max(0, this.fuelLevel - liters);

    if (this.fuelLevel === 0 && prev > 0) {
      this.bus.emit('bike/fuelEmpty', {});
    }
  }

  /** Tank capacity in litres for the active motorcycle. */
  maxFuelL(): number {
    return getBikeDef(this.currentBikeId).tankCapacityL;
  }

  refuel(liters: number, pricePerL = BALANCE.FUEL.pricePerL, day = 1, minute = 0): number {
    if (!Number.isFinite(liters) || liters <= 0 || !Number.isFinite(pricePerL) || pricePerL < 0) {
      return 0;
    }
    const space = Math.max(0, this.maxFuelL() - this.fuelLevel);
    const added = Math.min(space, liters);
    if (added <= 0) return 0;

    const cost = pricePerL > 0 ? Math.max(1, Math.round(added * pricePerL)) : 0;
    this.fuelLevel += added;
    this.post({
      id: `tx_refuel_${day}_${minute}_${++this.txSeq}`,
      day,
      minute,
      kind: 'fuel',
      amount: -cost,
    });
    return added;
  }

  /** A favour from family: costs money (debt when cash is short) and the caller
   * advances the clock by `timeCostMin`. Never free and never instant. */
  callFriendForFuel(day = 1, minute = 0): { fuelAdded: number; timeCostMin: number } {
    const r = BALANCE.FUEL.rescue;
    this.post({
      id: `tx_friend_${day}_${minute}_${++this.txSeq}`,
      day,
      minute,
      kind: 'family',
      amount: -r.cost,
    });
    this.fuelLevel = Math.min(this.maxFuelL(), this.fuelLevel + r.liters);
    return { fuelAdded: r.liters, timeCostMin: r.waitMin };
  }

  /** T8.3: wear per virtual km ridden. Allocation-free (runs every sim step). */
  applyWear(virtualKm: number): void {
    if (!(virtualKm > 0)) return;
    const prevEngine = Math.round(this.engineCondition);
    const prevTires = Math.round(this.tiresCondition);
    const prevBrakes = Math.round(this.brakesCondition);
    const prevOil = Math.round(this.kmSinceOilChange);
    const w = conditionWear(virtualKm);
    const before = this.getOverallCondition();
    this.engineCondition = Math.max(0, this.engineCondition - w);
    this.tiresCondition = Math.max(0, this.tiresCondition - w);
    this.brakesCondition = Math.max(0, this.brakesCondition - w);
    this.kmSinceOilChange += virtualKm;
    // Subtract only the wear delta so event/collision damage applied directly to
    // motorcycleCondition is not wiped by a recompute from the components.
    this.motorcycleCondition = Math.max(
      0,
      this.motorcycleCondition - (before - this.getOverallCondition())
    );
    if (
      Math.round(this.engineCondition) !== prevEngine ||
      Math.round(this.tiresCondition) !== prevTires ||
      Math.round(this.brakesCondition) !== prevBrakes ||
      Math.round(this.kmSinceOilChange) !== prevOil
    ) {
      this.bus.emit('bike/wearChanged', this.wearScratch);
    }
  }

  private syncUpgradeEffects(): void {
    this.batteryDrainMultiplier = this.hasUpgrade('upgrade_phone_mount') ? 0.5 : 1;
  }

  setBatteryDrainMultiplier(mult: number): void {
    this.batteryDrainMultiplier = Number.isFinite(mult) ? Math.max(0, mult) : 1;
  }

  drainBattery(percent: number): void {
    if (!Number.isFinite(percent) || percent <= 0) return;
    this.phoneBattery = Math.max(0, this.phoneBattery - percent * this.batteryDrainMultiplier);
  }

  chargeBattery(amount: number = 100, cost: number = 10, day = 1, minute = 0): void {
    this.phoneBattery = Math.min(100, Math.max(0, this.phoneBattery + amount));
    if (cost > 0) {
      this.post({
        id: `tx_charge_${day}_${minute}_${++this.txSeq}`,
        day,
        minute,
        kind: 'phoneData',
        amount: -cost,
      });
    }
  }

  isPhoneDead(): boolean {
    return this.phoneBattery <= 0;
  }

  postDailyLivingExpenses(
    day: number,
    minute = 0,
    options?: { delayRent?: boolean }
  ): {
    food: number;
    phoneData: number;
    rent: number;
    family: number;
    total: number;
    rentDelayed?: boolean;
    evictionWarning?: boolean;
    rentDebtAdded: number;
  } {
    const food = BALANCE.LIVING.foodPerDay;
    const phoneData = BALANCE.LIVING.phoneDataPerDay;
    let rent = 0;
    let family = 0;
    let rentDelayed = false;
    let evictionWarning = false;
    let rentDebtAdded = 0;

    // 1. Food
    this.post({
      id: `tx_food_${day}_${minute}_${++this.txSeq}`,
      day,
      minute,
      kind: 'food',
      amount: -food,
    });

    // 2. Phone data
    this.post({
      id: `tx_data_${day}_${minute}_${++this.txSeq}`,
      day,
      minute,
      kind: 'phoneData',
      amount: -phoneData,
    });

    // 3. Family payment (e.g. Day 3)
    if (day === 3 && BALANCE.LIVING.familyPaymentDay3 > 0) {
      family = BALANCE.LIVING.familyPaymentDay3;
      this.post({
        id: `tx_family_${day}_${minute}_${++this.txSeq}`,
        day,
        minute,
        kind: 'family',
        amount: -family,
      });
    }

    // 4. Rent (on rent days: 7, 14, 20)
    if (BALANCE.LIVING.rentDueDays.includes(day)) {
      const rentAmount = BALANCE.LIVING.rentAmount;
      rent = rentAmount + this.deferredRent;
      this.deferredRent = 0;

      if (options?.delayRent || this.cash < rent) {
        this.rentMissedCount++;
        if (this.rentMissedCount === 1) {
          rentDelayed = true;
        } else if (this.rentMissedCount >= 2) {
          evictionWarning = true;
        }
      }

      const debtBeforeRent = this.debt;
      this.post({
        id: `tx_rent_${day}_${minute}_${++this.txSeq}`,
        day,
        minute,
        kind: 'rent',
        amount: -rent,
      });
      rentDebtAdded = Math.max(0, this.debt - debtBeforeRent);
    }

    const total = food + phoneData + rent + family;
    return {
      food,
      phoneData,
      rent,
      family,
      total,
      rentDelayed,
      evictionWarning,
      rentDebtAdded,
    };
  }

  /**
   * Takes an advance from family. Granted up to BALANCE.LIVING.advanceCap in
   * total. Returns true if any money was granted.
   */
  askAdvance(
    from: 'char_mintu' | 'char_ma',
    amount: number,
    day = 1,
    minute = 0
  ): boolean {
    if (!Number.isFinite(amount) || amount <= 0) return false;
    const granted = Math.min(amount, BALANCE.LIVING.advanceCap - this.advancesTaken);
    if (granted <= 0) return false;
    this.advancesTaken += granted;
    this.cash += granted;
    this.debt += granted;
    this.record({
      id: `tx_advance_${from}_${day}_${minute}_${++this.txSeq}`,
      day,
      minute,
      kind: 'family',
      amount: granted,
    });
    return true;
  }

  /**
   * The player delays today's rent: any debt created by posting today's rent
   * is reversed first and the remainder returns to cash, while the full bill
   * moves to the next rent day. Returns false when there is nothing to delay.
   */
  delayRent(
    amount: number,
    day: number,
    minute: number,
    debtCreated = 0,
    alreadyCountedMissed = false
  ): boolean {
    if (!Number.isFinite(amount) || amount <= 0) return false;
    if (!alreadyCountedMissed) {
      this.rentMissedCount++;
    }
    const debtRefund = Math.min(this.debt, Math.max(0, debtCreated));
    const cashRefund = amount - debtRefund;
    this.debt = Math.max(0, this.debt - debtRefund);
    this.cash += cashRefund;
    this.deferredRent += amount;
    this.dailyExpenses = Math.max(0, this.dailyExpenses - amount);
    this.record({
      id: `tx_rent_delay_${day}_${minute}_${++this.txSeq}`,
      day,
      minute,
      kind: 'rent',
      amount,
    });
    return true;
  }

  getOverallCondition(): number {
    const oilFreshness = Math.max(
      0,
      100 - (this.kmSinceOilChange / BALANCE.WEAR.oilEveryKm) * 100
    );
    return Math.round(
      (this.engineCondition +
        this.tiresCondition +
        this.brakesCondition +
        oilFreshness) /
        4
    );
  }

  hasUpgrade(upgradeId: string): boolean {
    return this.ownedUpgrades.includes(upgradeId);
  }

  spendSavings(amount: number): void {
    this.savings -= amount;
  }

  /** Transfers cash into bank savings without altering daily operating revenue/expenses. */
  depositSavings(
    amount: number,
    day = 1,
    minute = 0
  ): { success: boolean; amount: number; reason?: string } {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, amount: 0, reason: 'Invalid amount' };
    }
    if (this.cash < amount) {
      return { success: false, amount: 0, reason: 'Insufficient funds' };
    }
    this.cash -= amount;
    this.savings += amount;
    this.record({
      id: `tx_savings_dep_${day}_${Math.floor(minute)}_${++this.txSeq}`,
      day,
      minute,
      kind: 'savings',
      amount: -amount,
    });
    return { success: true, amount };
  }

  /** Transfers funds from bank savings back to pocket cash without inflating revenue. */
  withdrawSavings(
    amount: number,
    day = 1,
    minute = 0
  ): { success: boolean; amount: number; reason?: string } {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, amount: 0, reason: 'Invalid amount' };
    }
    if (this.savings < amount) {
      return { success: false, amount: 0, reason: 'Insufficient savings' };
    }
    this.savings -= amount;
    this.cash += amount;
    this.record({
      id: `tx_savings_wd_${day}_${Math.floor(minute)}_${++this.txSeq}`,
      day,
      minute,
      kind: 'savings',
      amount,
    });
    return { success: true, amount };
  }

  /** Repays outstanding debt down to 0 using pocket cash. */
  repayDebt(
    amount: number,
    day = 1,
    minute = 0
  ): { success: boolean; amount: number; reason?: string } {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, amount: 0, reason: 'Invalid amount' };
    }
    if (this.debt <= 0) {
      return { success: false, amount: 0, reason: 'No debt to repay' };
    }
    const payable = Math.min(amount, this.debt);
    if (this.cash < payable) {
      return { success: false, amount: 0, reason: 'Insufficient funds' };
    }
    this.cash -= payable;
    this.debt = Math.max(0, this.debt - payable);
    this.record({
      id: `tx_debt_repay_${day}_${Math.floor(minute)}_${++this.txSeq}`,
      day,
      minute,
      kind: 'debt',
      amount: -payable,
    });
    return { success: true, amount: payable };
  }

  /** Resets all economy state to fresh career starting defaults (sole writer). */
  resetCareer(): void {
    this.cash = BALANCE.LIVING.startCash;
    this.debt = 0;
    this.savings = 0;
    this.advancesTaken = 0;
    this.deferredRent = 0;
    this.dailyRevenue = 0;
    this.dailyExpenses = 0;
    this.fuelLevel = BALANCE.FUEL.startL;
    this.appBalance = 0;
    this.reputation = 5.0;
    this.phoneBattery = 100;
    this.rentMissedCount = 0;
    this.engineCondition = 85;
    this.tiresCondition = 80;
    this.brakesCondition = 85;
    this.kmSinceOilChange = 15;
    this.ownedUpgrades = [];
    this.installedCosmetics = {};
    this.currentBikeId = 'old100';
    this.ownedBikes = ['old100'];
    this.motorcycleCondition = this.getOverallCondition();
    this.syncUpgradeEffects();
    this.restoreLedger([], []);
    this.txSeq = 0;
  }

  repair(
    item: RepairItem,
    atKamalBhai = false,
    kamalRelationship = 0,
    day = 1,
    minute = 0
  ): { success: boolean; cost: number; reason?: string } {
    const cost = calculateRepairCost(item, atKamalBhai, kamalRelationship);
    if (this.cash < cost) {
      return { success: false, cost, reason: 'Insufficient funds' };
    }

    switch (item) {
      case 'engine':
        this.engineCondition = 100;
        break;
      case 'tires':
        this.tiresCondition = 100;
        break;
      case 'brakes':
        this.brakesCondition = 100;
        break;
      case 'oil':
        this.kmSinceOilChange = 0;
        break;
      case 'full':
        this.engineCondition = 100;
        this.tiresCondition = 100;
        this.brakesCondition = 100;
        this.kmSinceOilChange = 0;
        break;
    }
    this.motorcycleCondition = this.getOverallCondition();

    this.post({
      id: `tx_repair_${item}_${day}_${minute}_${++this.txSeq}`,
      day,
      minute,
      kind: 'repair',
      amount: -cost,
    });
    return { success: true, cost };
  }

  buyUpgrade(
    upgrade: UpgradeDef,
    atKamalBhai = false,
    kamalRelationship = 0,
    day = 1,
    minute = 0
  ): { success: boolean; cost: number; reason?: string } {
    if (this.ownedUpgrades.includes(upgrade.id)) {
      return { success: false, cost: 0, reason: 'Already owned' };
    }

    const cost = calculateUpgradeCost(upgrade.cost, atKamalBhai, kamalRelationship);
    if (this.cash < cost) {
      return { success: false, cost, reason: 'Insufficient funds' };
    }

    this.post({
      id: `tx_upgrade_${upgrade.id}_${day}_${minute}_${++this.txSeq}`,
      day,
      minute,
      kind: 'upgrade',
      amount: -cost,
    });

    this.ownedUpgrades.push(upgrade.id);
    this.syncUpgradeEffects();

    if (upgrade.category === 'cosmetic') {
      if (upgrade.color) {
        this.installedCosmetics.paint = upgrade.color;
      }
      if (upgrade.type) {
        this.installedCosmetics.seatCover = upgrade.type;
      }
    }

    this.bus.emit('upgrade/purchased', {
      upgradeId: upgrade.id,
      category: upgrade.category,
    });
    return { success: true, cost };
  }

  resetDaily(): void {
    this.dailyRevenue = 0;
    this.dailyExpenses = 0;
  }


  buyBike(
    targetBikeId: BikeId,
    useTradeIn: boolean = true,
    atKamalBhai = false,
    kamalRelationship = 0,
    day = 1,
    minute = 0
  ): { success: boolean; netCost: number; reason?: string } {
    if (this.currentBikeId === targetBikeId) {
      return { success: false, netCost: 0, reason: 'Already riding this bike' };
    }
    if (this.ownedBikes.includes(targetBikeId)) {
      return { success: false, netCost: 0, reason: 'Bike already owned' };
    }

    const currentDef = getBikeDef(this.currentBikeId);
    const targetDef = getBikeDef(targetBikeId);
    if (useTradeIn && targetDef.price < currentDef.price) {
      return { success: false, netCost: 0, reason: 'Cannot trade down to a lower-tier bike' };
    }
    const hasKamalDiscount = atKamalBhai && kamalRelationship >= 20;

    const netCost = useTradeIn
      ? calculateNetBikePurchaseCost(targetDef, currentDef, this.motorcycleCondition, hasKamalDiscount)
      : (hasKamalDiscount ? Math.round(targetDef.price * 0.95) : targetDef.price);

    const availableMoney = this.cash + this.savings;
    if (availableMoney < netCost) {
      return { success: false, netCost, reason: 'Insufficient funds' };
    }

    // T7.5: top up `cash` from `savings` for any shortfall, but leave the
    // actual debit to `post()` below. The old code deducted `netCost` from
    // cash here AND via `post()`'s own `-netCost` transaction — a double
    // deduction that (when cash alone covered the purchase) drove cash
    // negative and incorrectly piled the same amount onto debt.
    if (this.cash < netCost) {
      const remainder = netCost - this.cash;
      this.savings -= remainder;
      this.cash += remainder;
    }

    this.post({
      id: `tx_bike_${targetBikeId}_${day}_${minute}_${++this.txSeq}`,
      day,
      minute,
      kind: 'bike_purchase',
      amount: -netCost,
    });

    const prevBikeId = this.currentBikeId;
    if (useTradeIn) {
      this.ownedBikes = this.ownedBikes.filter((id) => id !== prevBikeId);
    }
    if (!this.ownedBikes.includes(targetBikeId)) {
      this.ownedBikes.push(targetBikeId);
    }
    this.currentBikeId = targetBikeId;
    this.fuelLevel = Math.min(this.fuelLevel, this.maxFuelL());

    if (targetBikeId === 'new150') {
      this.engineCondition = 100;
      this.tiresCondition = 100;
      this.brakesCondition = 100;
      this.kmSinceOilChange = 0;
    } else if (targetBikeId === 'used125') {
      this.engineCondition = Math.max(this.engineCondition, 90);
      this.tiresCondition = Math.max(this.tiresCondition, 85);
      this.brakesCondition = Math.max(this.brakesCondition, 90);
      this.kmSinceOilChange = 5;
    }
    this.motorcycleCondition = this.getOverallCondition();

    this.bus.emit('bike/swapped', { bikeId: targetBikeId, prevBikeId });
    return { success: true, netCost };
  }

  switchBike(targetBikeId: BikeId): { success: boolean; reason?: string } {
    if (!this.ownedBikes.includes(targetBikeId)) {
      return { success: false, reason: 'Bike not owned' };
    }
    const prevBikeId = this.currentBikeId;
    this.currentBikeId = targetBikeId;
    this.fuelLevel = Math.min(this.fuelLevel, this.maxFuelL());
    this.bus.emit('bike/swapped', { bikeId: targetBikeId, prevBikeId });
    return { success: true };
  }

  getSnapshot(): PlayerEconomy {
    return {
      cash: this.cash,
      advancesTaken: this.advancesTaken,
      deferredRent: this.deferredRent,
      debt: this.debt,
      dailyRevenue: this.dailyRevenue,
      dailyExpenses: this.dailyExpenses,
      fuelLevel: Math.round(this.fuelLevel * 100) / 100,
      motorcycleCondition: Math.round(this.motorcycleCondition),
      appBalance: this.appBalance,
      savings: this.savings,
      reputation: this.reputation,
      phoneBattery: Math.round(this.phoneBattery),
      engineCondition: Math.round(this.engineCondition),
      tiresCondition: Math.round(this.tiresCondition),
      brakesCondition: Math.round(this.brakesCondition),
      kmSinceOilChange: Math.round(this.kmSinceOilChange),
      ownedUpgrades: [...this.ownedUpgrades],
      installedCosmetics: { ...this.installedCosmetics },
      currentBikeId: this.currentBikeId,
      ownedBikes: [...this.ownedBikes],
    };
  }

  restoreState(econ: Partial<PlayerEconomy>): void {
    const rawCash = econ.cash ?? BALANCE.LIVING.startCash;
    const rawDebt = econ.debt ?? 0;
    this.debt = Number.isFinite(rawDebt) ? Math.max(0, rawDebt) : 0;
    this.cash = Number.isFinite(rawCash) ? rawCash : 0;
    if (this.cash < 0) {
      this.debt += Math.abs(this.cash);
      this.cash = 0;
    }
    this.advancesTaken = econ.advancesTaken ?? 0;
    this.deferredRent = econ.deferredRent ?? 0;
    this.savings = econ.savings ?? 0;
    this.dailyRevenue = econ.dailyRevenue ?? 0;
    this.dailyExpenses = econ.dailyExpenses ?? 0;
    this.currentBikeId = econ.currentBikeId ?? 'old100';
    this.ownedBikes = econ.ownedBikes ? [...econ.ownedBikes] : ['old100'];
    if (!this.ownedBikes.includes(this.currentBikeId)) {
      this.ownedBikes.push(this.currentBikeId);
    }
    const rawFuel = econ.fuelLevel ?? BALANCE.FUEL.startL;
    this.fuelLevel = Number.isFinite(rawFuel)
      ? Math.max(0, Math.min(this.maxFuelL(), rawFuel))
      : BALANCE.FUEL.startL;
    this.engineCondition = econ.engineCondition ?? 85;
    this.tiresCondition = econ.tiresCondition ?? 80;
    this.brakesCondition = econ.brakesCondition ?? 85;
    this.kmSinceOilChange = econ.kmSinceOilChange ?? 15;
    this.appBalance = econ.appBalance ?? 0;
    this.reputation = econ.reputation ?? 5.0;
    this.phoneBattery = econ.phoneBattery ?? 100;
    this.ownedUpgrades = econ.ownedUpgrades ? [...econ.ownedUpgrades] : [];
    this.installedCosmetics = econ.installedCosmetics ? { ...econ.installedCosmetics } : {};
    if (econ.motorcycleCondition !== undefined) {
      this.motorcycleCondition = econ.motorcycleCondition;
    } else {
      this.motorcycleCondition = this.getOverallCondition();
    }
    this.syncUpgradeEffects();
  }
}
