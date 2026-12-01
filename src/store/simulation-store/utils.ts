import type { DecomposedAddress, MemoryCell } from "@/src/lib/types";
import { ADDRESS_SHIFTS, ADDRESS_MASKS, MEMORY_ARCHITECTURE } from "./memory-config";

export const createInitialMemoryMatrix = (): MemoryCell[][][] => {
  // Pre-allocate arrays for better performance
  const banks: MemoryCell[][][] = new Array<MemoryCell[][]>(MEMORY_ARCHITECTURE.BANKS);
  
  // Generate all random values in batch (1024 cells × 2 bytes = 2048 bytes)
  const totalCells = MEMORY_ARCHITECTURE.BANKS * MEMORY_ARCHITECTURE.ROWS_PER_BANK * MEMORY_ARCHITECTURE.COLS_PER_ROW;
  const randomValues = crypto.getRandomValues(new Uint8Array(totalCells << 1)); // Use bit shift instead of * 2
  
  let randomIndex = 0;

  for (let b = 0; b < MEMORY_ARCHITECTURE.BANKS; b++) {
    banks[b] = new Array<MemoryCell[]>(MEMORY_ARCHITECTURE.ROWS_PER_BANK);
    for (let r = 0; r < MEMORY_ARCHITECTURE.ROWS_PER_BANK; r++) {
      banks[b][r] = new Array<MemoryCell>(MEMORY_ARCHITECTURE.COLS_PER_ROW);
      for (let c = 0; c < MEMORY_ARCHITECTURE.COLS_PER_ROW; c++) {
        banks[b][r][c] = {
          bank: b,
          row: r,
          column: c,
          value: randomValues[randomIndex++], // 8-bit random value
          charged: randomValues[randomIndex++] > 127, // Random charged state
        };
      }
    }
  }

  return banks;
};

export const decomposeAddress = (linearAddress: number): DecomposedAddress => {
  // Mask to 10 significant bits (ignore upper bits if 16-bit address)
  const maskedAddress = linearAddress & ADDRESS_MASKS.FULL;

  return {
    bank: (maskedAddress >> ADDRESS_SHIFTS.BANK) & ADDRESS_MASKS.BANK, // Bits 9-8: Bank (0-3)
    row: (maskedAddress >> ADDRESS_SHIFTS.ROW) & ADDRESS_MASKS.ROW, // Bits 7-4: Row (0-15)
    column: maskedAddress & ADDRESS_MASKS.COLUMN, // Bits 3-0: Column (0-15)
    fullAddress: linearAddress,
  };
};
