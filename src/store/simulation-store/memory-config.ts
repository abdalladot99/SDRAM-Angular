/**
 * Memory configuration constants for the SDRAM simulator
 * Architecture: 4 banks × 16 rows × 16 columns = 1 KB
 */

export const MEMORY_ARCHITECTURE = {
  BANKS: 4,
  ROWS_PER_BANK: 16,
  COLS_PER_ROW: 16,
  BITS_PER_CELL: 8,
} as const;

export const ADDRESS_LAYOUT = {
  BANK_BITS: 2, // Bits 9-8
  ROW_BITS: 4, // Bits 7-4
  COL_BITS: 4, // Bits 3-0
  TOTAL_BITS: 10, // Total significant bits
} as const;

export const ADDRESS_SHIFTS = {
  BANK: 8,
  ROW: 4,
  COLUMN: 0,
} as const;

export const ADDRESS_MASKS = {
  BANK: 0x3, // 0b11
  ROW: 0xf, // 0b1111
  COLUMN: 0xf, // 0b1111
  FULL: 0x3ff, // 0b1111111111
} as const;

export const MEMORY_LIMITS = {
  MAX_BANK: 3,
  MAX_ROW: 15,
  MAX_COLUMN: 15,
  MAX_ADDRESS: 1023,
  TOTAL_CELLS: 1024,
  TOTAL_BYTES: 1024,
} as const;

// Validation helpers
export const isValidBank = (bank: number): boolean =>
  bank >= 0 && bank <= MEMORY_LIMITS.MAX_BANK;

export const isValidRow = (row: number): boolean =>
  row >= 0 && row <= MEMORY_LIMITS.MAX_ROW;

export const isValidColumn = (col: number): boolean =>
  col >= 0 && col <= MEMORY_LIMITS.MAX_COLUMN;

export const isValidAddress = (address: number): boolean =>
  address >= 0 && address <= MEMORY_LIMITS.MAX_ADDRESS;
