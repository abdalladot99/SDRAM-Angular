/**
 * Branded Types for SDRAM Simulator
 *
 * These types prevent primitive obsession by creating distinct types
 * for domain-specific values like bank indices, row indices, etc.
 */

// ============================================================================
// BRANDED TYPE DEFINITIONS (using type branding pattern)
// ============================================================================

/** Brand symbol for type safety */
declare const brand: unique symbol;

/** Generic branded type */
type Brand<T, B extends string> = T & { readonly [brand]: B };

/** Bank index (0-3) */
export type BankIndex = Brand<number, "BankIndex">;

/** Row index (0-15) */
export type RowIndex = Brand<number, "RowIndex">;

/** Column index (0-15) */
export type ColumnIndex = Brand<number, "ColumnIndex">;

/** Simulation tick counter */
export type Tick = Brand<number, "Tick">;

/** Duration in ticks */
export type TickDuration = Brand<number, "TickDuration">;

/** Row count for refresh operations */
export type RowCount = Brand<number, "RowCount">;

/** Union of all branded numeric types */
type BrandedNumeric =
  | BankIndex
  | RowIndex
  | ColumnIndex
  | Tick
  | TickDuration
  | RowCount;

// ============================================================================
// BRANDED TYPE FACTORY
// ============================================================================

interface RangeConfig {
  readonly min: number;
  readonly max: number;
  readonly name: string;
}

const BANK_CONFIG: RangeConfig = { min: 0, max: 3, name: "Bank index" };
const ROW_CONFIG: RangeConfig = { min: 0, max: 15, name: "Row index" };
const COLUMN_CONFIG: RangeConfig = { min: 0, max: 15, name: "Column index" };

/** Centralized factory for creating and validating branded types */
export const BrandedTypes = {
  bankIndex(value: number): BankIndex {
    this.validateRange(value, BANK_CONFIG);
    return value as BankIndex;
  },

  rowIndex(value: number): RowIndex {
    this.validateRange(value, ROW_CONFIG);
    return value as RowIndex;
  },

  columnIndex(value: number): ColumnIndex {
    this.validateRange(value, COLUMN_CONFIG);
    return value as ColumnIndex;
  },

  tick(value: number): Tick {
    this.validateNonNegative(value, "Tick");
    return value as Tick;
  },

  tickDuration(value: number): TickDuration {
    this.validateNonNegative(value, "Duration");
    return value as TickDuration;
  },

  rowCount(value: number): RowCount {
    this.validateNonNegative(value, "Row count");
    return value as RowCount;
  },

  validateRange(value: number, config: RangeConfig): void {
    if (value < config.min || value > config.max) {
      throw new RangeError(
        `${config.name} must be ${String(config.min)}-${String(config.max)}, got ${String(value)}`
      );
    }
  },

  validateNonNegative(value: number, name: string): void {
    if (value < 0) {
      throw new RangeError(`${name} must be non-negative, got ${String(value)}`);
    }
  },
} as const;

/** Unsafe casts for internal use when validation is already done */
export const UnsafeBrandedTypes = {
  bankIndex: (value: number): BankIndex => value as BankIndex,
  rowIndex: (value: number): RowIndex => value as RowIndex,
  columnIndex: (value: number): ColumnIndex => value as ColumnIndex,
  tick: (value: number): Tick => value as Tick,
  tickDuration: (value: number): TickDuration => value as TickDuration,
  rowCount: (value: number): RowCount => value as RowCount,
} as const;

// ============================================================================
// LEGACY EXPORTS (for backward compatibility)
// ============================================================================

export const createBankIndex = BrandedTypes.bankIndex.bind(BrandedTypes);
export const createRowIndex = BrandedTypes.rowIndex.bind(BrandedTypes);
export const createColumnIndex = BrandedTypes.columnIndex.bind(BrandedTypes);
export const createTick = BrandedTypes.tick.bind(BrandedTypes);
export const createTickDuration = BrandedTypes.tickDuration.bind(BrandedTypes);
export const createRowCount = BrandedTypes.rowCount.bind(BrandedTypes);

export const unsafeBankIndex = UnsafeBrandedTypes.bankIndex;
export const unsafeRowIndex = UnsafeBrandedTypes.rowIndex;
export const unsafeColumnIndex = UnsafeBrandedTypes.columnIndex;
export const unsafeTick = UnsafeBrandedTypes.tick;
export const unsafeTickDuration = UnsafeBrandedTypes.tickDuration;
export const unsafeRowCount = UnsafeBrandedTypes.rowCount;

// ============================================================================
// TYPE UTILITIES
// ============================================================================

/** Extract raw number from branded type */
export function toNumber(branded: BrandedNumeric): number {
  return branded as number;
}

/** Increment bank index with wrapping (0-3) */
export function incrementBankIndex(bank: BankIndex): BankIndex {
  return ((bank + 1) & 0x3) as BankIndex;
}

/** Increment row index with wrapping (0-15) */
export function incrementRowIndex(row: RowIndex): RowIndex {
  return ((row + 1) & 0xf) as RowIndex;
}

/** Add ticks to get new tick value */
export function addTicks(tick: Tick, duration: TickDuration): Tick {
  return (tick + duration) as Tick;
}

/** Subtract ticks (returns duration) */
export function subtractTicks(a: Tick, b: Tick): TickDuration {
  return Math.max(0, a - b) as TickDuration;
}
