/**
 * Refresh Signaling Patterns Module
 *
 * Implements the three refresh trigger signaling patterns:
 * - CBR (CAS-before-RAS): Automatic timing-based trigger with internal counter
 * - RAS-Only: Controller supplies bank/row address on address bus
 * - Hidden: Extends READ cycle to perform refresh (piggyback)
 *
 * ALL methods are managed automatically by the Memory Controller.
 * The CPU NEVER participates in refresh decisions regardless of trigger method.
 *
 * Requirements: 10.1-10.14, 11.1-11.12, 12.1-12.15
 */

import type { ControlSignals, RefreshState, RefreshTriggerMethod } from "@/src/lib/types";
import type { BankIndex, RowIndex } from "@/src/lib/branded-types";
import { unsafeBankIndex } from "@/src/lib/branded-types";

// ============================================================================
// SIGNALING PATTERN TYPES
// ============================================================================

/**
 * Represents the signaling state during a refresh operation.
 * Different trigger methods produce different signal patterns.
 */
export interface RefreshSignalingState {
  /** Control signals for the current refresh phase */
  controlSignals: ControlSignals;

  /** Whether address bus is used (RAS-Only) or internal counter (CBR) */
  usesAddressBus: boolean;

  /** Bank address on address bus (only for RAS-Only) */
  addressBusBank: BankIndex | null;

  /** Row address on address bus (only for RAS-Only) */
  addressBusRow: RowIndex | null;

  /** Description of current signaling phase for UI display */
  signalingPhase: string;

  /** Active components during this signaling phase */
  activeComponents: string[];
}

/**
 * Per-bank refresh state for Hidden refresh mode.
 * Each bank maintains its own refresh counter and debt.
 */
export interface HiddenRefreshBankState {
  /** Current row counter for this bank (0-15) */
  currentRow: RowIndex;

  /** Number of rows behind schedule (refresh debt) */
  debt: number;

  /** Last tick when this bank was refreshed */
  lastRefreshTick: number;
}

// ============================================================================
// SHARED SIGNALING INFRASTRUCTURE
// ============================================================================

/** Configuration for a signaling phase */
interface SignalingPhaseConfig {
  controlSignals: ControlSignals;
  signalingPhase: string;
  activeComponents: string[];
}

/** Creates a RefreshSignalingState from phase config and base properties */
function createSignalingState(
  config: SignalingPhaseConfig,
  usesAddressBus: boolean,
  addressBusBank: BankIndex | null,
  addressBusRow: RowIndex | null
): RefreshSignalingState {
  return {
    controlSignals: config.controlSignals,
    usesAddressBus,
    addressBusBank,
    addressBusRow,
    signalingPhase: config.signalingPhase,
    activeComponents: config.activeComponents,
  };
}

/** Common control signal patterns */
const SIGNALS = {
  IDLE: { RAS_N: 1, CAS_N: 1, WE_N: 1, CS_N: 0 } as ControlSignals,
  CAS_LOW: { RAS_N: 1, CAS_N: 0, WE_N: 1, CS_N: 0 } as ControlSignals,
  RAS_LOW: { RAS_N: 0, CAS_N: 1, WE_N: 1, CS_N: 0 } as ControlSignals,
  BOTH_LOW: { RAS_N: 0, CAS_N: 0, WE_N: 1, CS_N: 0 } as ControlSignals,
} as const;

/** Common component groups */
const COMPONENTS: Record<string, string[]> = {
  COUNTER_ONLY: ["REFRESH_COUNTER"],
  FULL_REFRESH: ["REFRESH_COUNTER", "ROW_DECODER", "MEMORY_ARRAY", "SENSE_AMPS"],
  ADDRESS_SETUP: ["ADDRESS_REG", "REFRESH_COUNTER"],
  RAS_ONLY_ACTIVE: ["ADDRESS_REG", "ROW_DECODER", "MEMORY_ARRAY", "SENSE_AMPS"],
  HIDDEN_HOLD: ["DATA_OUTPUT_REG", "SENSE_AMPS", "REFRESH_COUNTER"],
  HIDDEN_ACTIVE: ["DATA_OUTPUT_REG", "ROW_DECODER", "MEMORY_ARRAY", "SENSE_AMPS"],
  HIDDEN_COMPLETE: ["DATA_OUTPUT_REG", "REFRESH_COUNTER"],
};

// ============================================================================
// 4.1 CBR (CAS-BEFORE-RAS) SIGNALING (Requirements 11.1-11.12)
// ============================================================================

export type CBRSignalingPhase = "CAS_LOW" | "RAS_LOW" | "COMPLETING";

/** CBR phase configurations */
const CBR_PHASES: Record<CBRSignalingPhase, SignalingPhaseConfig> = {
  CAS_LOW: {
    controlSignals: SIGNALS.CAS_LOW,
    signalingPhase: "CBR: CAS LOW (preparing refresh)",
    activeComponents: COMPONENTS['COUNTER_ONLY'],
  },
  RAS_LOW: {
    controlSignals: SIGNALS.BOTH_LOW,
    signalingPhase: "CBR: RAS LOW (refresh active)",
    activeComponents: COMPONENTS['FULL_REFRESH'],
  },
  COMPLETING: {
    controlSignals: SIGNALS.IDLE,
    signalingPhase: "CBR: Completing",
    activeComponents: COMPONENTS['COUNTER_ONLY'],
  },
};

/**
 * Generates CBR signaling state for the given phase.
 * CBR uses internal counter - no address bus involvement.
 * Requirements: 11.2-11.4, 11.8
 */
export function generateCBRSignaling(phase: CBRSignalingPhase): RefreshSignalingState {
  return createSignalingState(CBR_PHASES[phase], false, null, null);
}

/** Phase transition map for CBR */
const CBR_TRANSITIONS: Record<CBRSignalingPhase, CBRSignalingPhase | null> = {
  CAS_LOW: "RAS_LOW",
  RAS_LOW: "COMPLETING",
  COMPLETING: null,
};

export function getNextCBRPhase(currentPhase: CBRSignalingPhase): CBRSignalingPhase | null {
  return CBR_TRANSITIONS[currentPhase];
}

// ============================================================================
// 4.2 RAS-ONLY SIGNALING (Requirements 10.1-10.14)
// ============================================================================

export type RASOnlySignalingPhase = "ADDRESS_SETUP" | "RAS_LOW" | "COMPLETING";

/** Creates RAS-Only phase config with dynamic address info */
function createRASOnlyPhaseConfig(
  phase: RASOnlySignalingPhase,
  bank: BankIndex,
  row: RowIndex
): SignalingPhaseConfig {
  const configs: Record<RASOnlySignalingPhase, SignalingPhaseConfig> = {
    ADDRESS_SETUP: {
      controlSignals: SIGNALS.IDLE,
      signalingPhase: `RAS-Only: Address Setup (Bank ${String(bank)}, Row ${String(row)})`,
      activeComponents: COMPONENTS['ADDRESS_SETUP'],
    },
    RAS_LOW: {
      controlSignals: SIGNALS.RAS_LOW,
      signalingPhase: `RAS-Only: RAS LOW (refreshing Bank ${String(bank)}, Row ${String(row)})`,
      activeComponents: COMPONENTS['RAS_ONLY_ACTIVE'],
    },
    COMPLETING: {
      controlSignals: SIGNALS.IDLE,
      signalingPhase: "RAS-Only: Completing",
      activeComponents: COMPONENTS['COUNTER_ONLY'],
    },
  };
  return configs[phase];
}

/**
 * Generates RAS-Only signaling state for the given phase.
 * Controller supplies bank/row address on address bus.
 * Requirements: 10.5-10.6, 10.9, 10.11
 */
export function generateRASOnlySignaling(
  phase: RASOnlySignalingPhase,
  bank: BankIndex,
  row: RowIndex
): RefreshSignalingState {
  return createSignalingState(createRASOnlyPhaseConfig(phase, bank, row), true, bank, row);
}

/** Phase transition map for RAS-Only */
const RAS_ONLY_TRANSITIONS: Record<RASOnlySignalingPhase, RASOnlySignalingPhase | null> = {
  ADDRESS_SETUP: "RAS_LOW",
  RAS_LOW: "COMPLETING",
  COMPLETING: null,
};

export function getNextRASOnlyPhase(currentPhase: RASOnlySignalingPhase): RASOnlySignalingPhase | null {
  return RAS_ONLY_TRANSITIONS[currentPhase];
}

// ============================================================================
// 4.3 HIDDEN REFRESH SIGNALING (Requirements 12.1-12.15)
// ============================================================================

export type HiddenRefreshSignalingPhase = "CAS_HOLD" | "RAS_CYCLE" | "COMPLETING";

/** Creates Hidden refresh phase config with dynamic address info */
function createHiddenPhaseConfig(
  phase: HiddenRefreshSignalingPhase,
  bank: BankIndex,
  row: RowIndex
): SignalingPhaseConfig {
  const configs: Record<HiddenRefreshSignalingPhase, SignalingPhaseConfig> = {
    CAS_HOLD: {
      controlSignals: SIGNALS.CAS_LOW,
      signalingPhase: `Hidden: CAS LOW (data valid, preparing refresh Bank ${String(bank)})`,
      activeComponents: COMPONENTS['HIDDEN_HOLD'],
    },
    RAS_CYCLE: {
      controlSignals: SIGNALS.BOTH_LOW,
      signalingPhase: `Hidden: RAS cycle (refreshing Bank ${String(bank)}, Row ${String(row)})`,
      activeComponents: COMPONENTS['HIDDEN_ACTIVE'],
    },
    COMPLETING: {
      controlSignals: SIGNALS.IDLE,
      signalingPhase: "Hidden: Completing",
      activeComponents: COMPONENTS['HIDDEN_COMPLETE'],
    },
  };
  return configs[phase];
}

/**
 * Generates Hidden refresh signaling state for the given phase.
 * Extends READ cycle - CAS stays LOW (data valid), RAS cycles.
 * Requirements: 12.4-12.5, 12.12
 */
export function generateHiddenRefreshSignaling(
  phase: HiddenRefreshSignalingPhase,
  bank: BankIndex,
  row: RowIndex
): RefreshSignalingState {
  return createSignalingState(createHiddenPhaseConfig(phase, bank, row), false, bank, row);
}

/** Phase transition map for Hidden refresh */
const HIDDEN_TRANSITIONS: Record<HiddenRefreshSignalingPhase, HiddenRefreshSignalingPhase | null> = {
  CAS_HOLD: "RAS_CYCLE",
  RAS_CYCLE: "COMPLETING",
  COMPLETING: null,
};

export function getNextHiddenRefreshPhase(
  currentPhase: HiddenRefreshSignalingPhase
): HiddenRefreshSignalingPhase | null {
  return HIDDEN_TRANSITIONS[currentPhase];
}

// ============================================================================
// REFRESH STATE INITIALIZATION
// ============================================================================

/**
 * Creates the initial refresh state for standard refresh modes (CBR, RAS-Only).
 * Sets isRefreshing to true and refreshPhase to "REFRESHING".
 * Requirements: 11.3-11.4 (CBR), 10.2-10.3 (RAS-Only)
 */
function initializeStandardRefresh(refreshState: RefreshState): RefreshState {
  return { ...refreshState, isRefreshing: true, refreshPhase: "REFRESHING" };
}

export function initializeCBRRefresh(refreshState: RefreshState): RefreshState {
  return initializeStandardRefresh(refreshState);
}

export function initializeRASOnlyRefresh(refreshState: RefreshState): RefreshState {
  return initializeStandardRefresh(refreshState);
}

/**
 * Initializes Hidden refresh state for a specific bank.
 * Maintains per-bank refresh counters (Requirements 12.8).
 */
export function initializeHiddenRefresh(
  refreshState: RefreshState,
  accessedBank: BankIndex
): RefreshState {
  return {
    ...refreshState,
    isRefreshing: true,
    refreshPhase: "REFRESHING",
    currentRefreshBank: accessedBank,
    currentRefreshRow: refreshState.hiddenRefreshCounters[accessedBank],
  };
}

// ============================================================================
// HIDDEN REFRESH COUNTER AND DEBT MANAGEMENT
// ============================================================================

/**
 * Increments the per-bank refresh counter for Hidden refresh.
 * Each bank maintains its own counter (Requirements 12.7-12.8).
 */
export function incrementHiddenRefreshCounter(
  hiddenRefreshCounters: [number, number, number, number],
  bank: BankIndex
): [number, number, number, number] {
  const newCounters: [number, number, number, number] = [...hiddenRefreshCounters];
  newCounters[bank] = (newCounters[bank] + 1) & 0xf;
  return newCounters;
}

/**
 * Calculates refresh debt for a bank.
 * Debt = expected refreshes - actual refreshes (Requirements 12.9-12.11).
 */
export function calculateRefreshDebt(
  currentTick: number,
  lastRefreshTick: number,
  refreshInterval: number,
  rowsRefreshed: number
): number {
  const expectedRefreshes = Math.floor((currentTick - lastRefreshTick) / refreshInterval);
  return Math.max(0, expectedRefreshes - rowsRefreshed);
}

/**
 * Updates refresh debt for all banks.
 * Used to track which banks are behind on refresh (Requirements 12.9).
 */
export function updateRefreshDebt(
  refreshDebtPerBank: [number, number, number, number],
  bank: BankIndex,
  debtChange: number
): [number, number, number, number] {
  const newDebt: [number, number, number, number] = [...refreshDebtPerBank];
  newDebt[bank] = Math.max(0, newDebt[bank] + debtChange);
  return newDebt;
}

/**
 * Checks if a bank has critical refresh debt (Requirements 12.10-12.11).
 */
export function hasCriticalRefreshDebt(
  refreshDebtPerBank: [number, number, number, number],
  threshold: number = 10
): { hasCritical: boolean; criticalBank: BankIndex | null } {
  for (let i = 0; i < 4; i++) {
    if (refreshDebtPerBank[i] >= threshold) {
      return { hasCritical: true, criticalBank: unsafeBankIndex(i) };
    }
  }
  return { hasCritical: false, criticalBank: null };
}

/**
 * Checks if any bank has warning-level refresh debt (Requirements 12.10).
 */
export function hasWarningRefreshDebt(
  refreshDebtPerBank: [number, number, number, number],
  warningThreshold: number = 5
): { hasWarning: boolean; warningBanks: BankIndex[] } {
  const warningBanks: BankIndex[] = [];
  for (let i = 0; i < 4; i++) {
    if (refreshDebtPerBank[i] >= warningThreshold) {
      warningBanks.push(unsafeBankIndex(i));
    }
  }
  return { hasWarning: warningBanks.length > 0, warningBanks };
}

// ============================================================================
// UNIFIED SIGNALING INTERFACE
// ============================================================================

/**
 * Gets the appropriate signaling state based on trigger method.
 * This is the main entry point for signaling pattern selection.
 */
export function getRefreshSignaling(
  triggerMethod: RefreshTriggerMethod,
  bank: BankIndex,
  row: RowIndex,
  isStarting: boolean
): RefreshSignalingState {
  switch (triggerMethod) {
    case "CBR":
      return generateCBRSignaling(isStarting ? "CAS_LOW" : "RAS_LOW");
    case "RAS_ONLY":
      return generateRASOnlySignaling(isStarting ? "ADDRESS_SETUP" : "RAS_LOW", bank, row);
    case "HIDDEN":
      return generateHiddenRefreshSignaling(isStarting ? "CAS_HOLD" : "RAS_CYCLE", bank, row);
  }
}

/**
 * Gets the display description for a trigger method.
 * Used in UI to explain the current signaling pattern.
 */
export function getTriggerMethodDescription(triggerMethod: RefreshTriggerMethod): string {
  const descriptions: Record<RefreshTriggerMethod, string> = {
    CBR: "Automatic (Internal Counter) - CAS goes LOW before RAS",
    RAS_ONLY: "External Address - Controller supplies bank/row on address bus",
    HIDDEN: "Opportunistic - Piggybacks on READ operations",
  };
  return descriptions[triggerMethod];
}

/**
 * Gets the status display text for a trigger method.
 * Requirements: 11.11, 10.14, 12.15
 */
export function getTriggerMethodStatus(
  triggerMethod: RefreshTriggerMethod,
  refreshState: RefreshState
): string {
  switch (triggerMethod) {
    case "CBR":
      return "Automatic (Internal Counter)";
    case "RAS_ONLY":
      return `External Counter: Bank ${String(refreshState.currentRefreshBank)}, Row ${String(refreshState.currentRefreshRow)}`;
    case "HIDDEN": {
      const c = refreshState.hiddenRefreshCounters;
      return `Per-Bank: B0:R${String(c[0])}, B1:R${String(c[1])}, B2:R${String(c[2])}, B3:R${String(c[3])}`;
    }
  }
}
