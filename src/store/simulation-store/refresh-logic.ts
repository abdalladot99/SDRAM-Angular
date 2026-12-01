/**
 * Core Refresh Logic Module
 *
 * Implements the Memory Controller's refresh management logic.
 * ALL refresh operations are managed automatically by the Memory Controller.
 * The CPU has zero knowledge of refresh timing, state, or counters.
 *
 * Supports three trigger signaling patterns (Requirements 10-12):
 * - CBR (CAS-before-RAS): Automatic timing-based trigger with internal counter
 * - RAS-Only: Controller supplies bank/row address on address bus
 * - Hidden: Extends READ cycle to perform refresh (piggyback)
 */

import type { SimulationState, RefreshConfig, RefreshState, MemoryCell, ControlSignals } from "@/src/lib/types";
import { logger } from "@/src/utils/logger";
import {
  type BankIndex,
  type RowIndex,
  type Tick,
  type TickDuration,
  unsafeBankIndex,
  unsafeRowIndex,
  unsafeTick,
  unsafeTickDuration,
  incrementRowIndex,
  addTicks,
} from "@/src/lib/branded-types";
import { TOTAL_ROWS } from "./refresh-config";
import {
  generateCBRSignaling,
  generateRASOnlySignaling,
  generateHiddenRefreshSignaling,
  type RefreshSignalingState,
} from "./refresh-signaling";

// ============================================================================
// SHARED REFRESH STATE BUILDERS (eliminates code duplication)
// ============================================================================

/** Control signals for idle state */
const IDLE_SIGNALS = { RAS_N: 1, CAS_N: 1, WE_N: 1, CS_N: 1 } as const;

/** Control signals for PRECHARGE_ALL command (Requirements 21.2) */
const PRECHARGE_ALL_SIGNALS = { RAS_N: 0, CAS_N: 1, WE_N: 0, CS_N: 0 } as const;

interface RefreshCompletionState {
  memoryMatrix: MemoryCell[][][];
  refreshState: RefreshState;
  cpuState: "IDLE";
  isRefreshing: false;
  fsmState: "IDLE";
  controlSignals: typeof IDLE_SIGNALS;
  activeComponents: never[];
}

function buildRefreshCompletionState(
  newMatrix: MemoryCell[][][],
  newRefreshState: RefreshState
): RefreshCompletionState {
  return {
    memoryMatrix: newMatrix,
    refreshState: newRefreshState,
    cpuState: "IDLE",
    isRefreshing: false,
    fsmState: "IDLE",
    controlSignals: IDLE_SIGNALS,
    activeComponents: [],
  };
}

interface RefreshStartState {
  cpuState: "STALLED";
  isRefreshing: true;
  refreshState: RefreshState;
  fsmState: "REFRESH";
  controlSignals: ControlSignals;
  currentWaitTicks: number;
  activeComponents: string[];
}

// Note: buildRefreshStartState is kept for backward compatibility but
// buildRefreshStartStateWithSignaling is preferred for trigger-method-aware refresh

// ============================================================================
// BANK PRECHARGE HANDLING (Requirements 21.1-21.6)
// ============================================================================

/**
 * Result of bank idle check for refresh precharge requirements.
 * Requirements: 21.1
 */
export interface BankIdleCheckResult {
  /** Whether all banks are idle (precharged) */
  allBanksIdle: boolean;
  /** List of active bank IDs that need precharge */
  activeBankIds: number[];
  /** Total number of active banks */
  activeBankCount: number;
}

/**
 * Checks if all banks are idle before refresh.
 * Requirements: 21.1
 *
 * @param banks - Array of bank states
 * @returns BankIdleCheckResult with idle status and active bank info
 */
export function checkAllBanksIdle(banks: SimulationState["banks"]): BankIdleCheckResult {
  const activeBankIds: number[] = [];

  for (const bank of banks) {
    if (bank.isActive) {
      activeBankIds.push(bank.id);
    }
  }

  return {
    allBanksIdle: activeBankIds.length === 0,
    activeBankIds,
    activeBankCount: activeBankIds.length,
  };
}

/**
 * State update for PRECHARGE_ALL command.
 * Requirements: 21.2
 */
interface PrechargeAllState {
  cpuState: "STALLED";
  fsmState: "PRECHARGE";
  refreshState: RefreshState;
  controlSignals: typeof PRECHARGE_ALL_SIGNALS;
  currentWaitTicks: number;
  activeComponents: string[];
  banks: SimulationState["banks"];
}

/**
 * Creates state update for issuing PRECHARGE_ALL command before refresh.
 * Requirements: 21.2, 21.3
 *
 * @param refreshState - Current refresh state
 * @param tRP - Precharge time in ticks
 * @param banks - Current bank states
 * @returns State update for PRECHARGE_ALL
 */
export function createPrechargeAllState(
  refreshState: RefreshState,
  tRP: number,
  banks: SimulationState["banks"]
): PrechargeAllState {
  // Mark all banks as precharged (inactive)
  const prechargedBanks = banks.map(bank => ({
    ...bank,
    isActive: false,
    activeRow: null,
  }));

  return {
    cpuState: "STALLED",
    fsmState: "PRECHARGE",
    refreshState: {
      ...refreshState,
      refreshPhase: "PRECHARGE",
    },
    controlSignals: PRECHARGE_ALL_SIGNALS,
    currentWaitTicks: tRP,
    activeComponents: ["precharge-all", "bank-controller"],
    banks: prechargedBanks,
  };
}

/**
 * Checks if precharge phase is complete and refresh can proceed.
 * Requirements: 21.4
 *
 * @param refreshState - Current refresh state
 * @param currentWaitTicks - Remaining wait ticks
 * @returns Whether precharge is complete
 */
export function isPrechargeComplete(
  refreshState: RefreshState,
  currentWaitTicks: number
): boolean {
  return refreshState.refreshPhase === "PRECHARGE" && currentWaitTicks === 0;
}

/**
 * Determines if precharge is needed before refresh.
 * Requirements: 21.1, 21.6
 *
 * For distributed refresh, we try to minimize precharge overhead by
 * checking if banks are already idle.
 *
 * @param banks - Current bank states
 * @param _scheduleMethod - Current refresh schedule method (used for future optimization)
 * @returns Whether precharge is needed
 */
export function needsPrechargeBeforeRefresh(
  banks: SimulationState["banks"],
  _scheduleMethod: RefreshConfig["scheduleMethod"]
): boolean {
  const { allBanksIdle } = checkAllBanksIdle(banks);

  // For distributed refresh, we always need to precharge if any bank is active
  // For burst refresh, we definitely need to precharge all banks
  // Note: _scheduleMethod is available for future optimization where distributed
  // refresh could potentially delay until banks become idle naturally
  // Returns true if any bank is active (needs precharge), false if all idle
  return !allBanksIdle;
}

// ============================================================================
// 3.1 REFRESH TIMER AND SCHEDULING (Requirements 9.1-9.7)
// ============================================================================

/**
 * Checks if refresh is due based on current tick and configuration.
 * This is an internal Memory Controller function - CPU has no visibility.
 */
export function checkRefreshDue(tick: Tick, refreshState: RefreshState): boolean {
  if (refreshState.isRefreshing) {
    return false;
  }
  return tick >= refreshState.nextRefreshTick;
}

/**
 * Calculates the next refresh tick based on schedule method.
 */
export function calculateNextRefreshTick(
  currentTick: Tick,
  config: RefreshConfig
): Tick {
  const interval = config.scheduleMethod === "DISTRIBUTED"
    ? config.distributedInterval
    : config.burstPeriod;
  return addTicks(currentTick, unsafeTickDuration(interval));
}

/**
 * Updates refresh timer countdown.
 */
export function updateRefreshTimer(
  refreshState: RefreshState,
  tick: Tick
): TickDuration {
  const ticksUntilRefresh = refreshState.nextRefreshTick - tick;
  return unsafeTickDuration(Math.max(0, ticksUntilRefresh));
}

/**
 * Determines if we're in distributed or burst scheduling mode
 * and returns appropriate scheduling parameters.
 */
export interface SchedulingParams {
  rowsToRefresh: number;
  ticksRequired: number;
  blockAllOperations: boolean;
}

export function getSchedulingParams(config: RefreshConfig): SchedulingParams {
  if (config.scheduleMethod === "DISTRIBUTED") {
    return { rowsToRefresh: 1, ticksRequired: config.tRFC, blockAllOperations: false };
  }
  return { rowsToRefresh: TOTAL_ROWS, ticksRequired: TOTAL_ROWS * config.tRFC, blockAllOperations: true };
}

// ============================================================================
// 3.2 REFRESH EXECUTION LOGIC (Requirements 13.1-13.10)
// ============================================================================

/**
 * Increments refresh counters with proper wrapping.
 * Bank wraps at 4 (& 0x3), Row wraps at 16 (& 0xF).
 */
export function incrementRefreshCounters(
  currentBank: BankIndex,
  currentRow: RowIndex
): { bank: BankIndex; row: RowIndex } {
  const newRow = incrementRowIndex(currentRow);
  if (newRow === 0) {
    const newBank = unsafeBankIndex((currentBank + 1) & 0x3);
    return { bank: newBank, row: newRow };
  }
  return { bank: currentBank, row: newRow };
}

/**
 * Marks all cells in a specific row as charged (refreshed).
 */
export function refreshMemoryRow(
  memoryMatrix: MemoryCell[][][],
  bank: BankIndex,
  row: RowIndex
): MemoryCell[][][] {
  return memoryMatrix.map((bankData, bankIdx) => {
    if (bankIdx !== bank) return bankData;
    return bankData.map((rowData, rowIdx) => {
      if (rowIdx !== row) return rowData;
      return rowData.map(cell => ({ ...cell, charged: true }));
    });
  });
}

interface RefreshOperationResult {
  memoryMatrix: MemoryCell[][][];
  refreshState: RefreshState;
}

/**
 * Core refresh operation - refreshes one row and updates counters.
 * Used by both burst and distributed refresh modes.
 */
function executeRowRefresh(
  memoryMatrix: MemoryCell[][][],
  refreshState: RefreshState
): RefreshOperationResult {
  const bank = unsafeBankIndex(refreshState.currentRefreshBank);
  const row = unsafeRowIndex(refreshState.currentRefreshRow);

  const newMemoryMatrix = refreshMemoryRow(memoryMatrix, bank, row);
  const { bank: newBank, row: newRow } = incrementRefreshCounters(bank, row);

  return {
    memoryMatrix: newMemoryMatrix,
    refreshState: {
      ...refreshState,
      currentRefreshBank: newBank,
      currentRefreshRow: newRow,
      totalRefreshesCompleted: refreshState.totalRefreshesCompleted + 1,
    },
  };
}

/**
 * Executes a single refresh operation on the specified bank/row.
 */
export function executeRefreshOperation(
  memoryMatrix: MemoryCell[][][],
  refreshState: RefreshState
): RefreshOperationResult {
  return executeRowRefresh(memoryMatrix, refreshState);
}

// ============================================================================
// 3.3 REFRESH PRIORITY AND CPU BLOCKING (Requirements 8.1-8.14)
// ============================================================================

/**
 * Calculates the estimated duration of an operation in ticks.
 */
export function calculateOperationDuration(
  operationType: "READ" | "WRITE" | "BURST_READ",
  burstLength: number = 1,
  timingConfig: { tRCD: number; CL: number; tRP: number; tWR: number }
): TickDuration {
  const baseTiming = timingConfig.tRCD + timingConfig.tRP;
  const operationTime = operationType === "WRITE"
    ? baseTiming + timingConfig.tWR + burstLength
    : baseTiming + timingConfig.CL + burstLength;
  return unsafeTickDuration(operationTime);
}

/**
 * Predicts if an operation would conflict with upcoming refresh.
 */
export function predictRefreshConflict(
  currentTick: Tick,
  operationDuration: TickDuration,
  nextRefreshTick: Tick
): boolean {
  return currentTick + operationDuration >= nextRefreshTick;
}

/**
 * Creates state update to block CPU for refresh.
 */
export function createCPUBlockState(): Partial<SimulationState> {
  return { cpuState: "STALLED" };
}

/**
 * Creates state update to resume CPU after refresh.
 */
export function createCPUResumeState(): Partial<SimulationState> {
  return { cpuState: "IDLE" };
}

/**
 * Determines if CPU should be blocked for upcoming refresh.
 */
export function shouldBlockCPUForRefresh(
  tick: Tick,
  refreshState: RefreshState,
  pendingRequest: SimulationState["pendingRequest"],
  timingConfig: SimulationState["timingConfig"]
): { shouldBlock: boolean; isRefreshDue: boolean } {
  const isRefreshDue = checkRefreshDue(tick, refreshState);
  if (isRefreshDue) {
    return { shouldBlock: true, isRefreshDue: true };
  }

  if (pendingRequest) {
    const operationType = pendingRequest.type === "READ" ? "READ" : "WRITE";
    const operationDuration = calculateOperationDuration(
      operationType,
      pendingRequest.burstLength,
      timingConfig
    );
    const wouldConflict = predictRefreshConflict(
      tick,
      operationDuration,
      unsafeTick(refreshState.nextRefreshTick)
    );
    if (wouldConflict) {
      return { shouldBlock: true, isRefreshDue: false };
    }
  }

  return { shouldBlock: false, isRefreshDue: false };
}

// ============================================================================
// 3.4 BURST REFRESH MODE (Requirements 5.1-5.4, 6.1-6.7)
// ============================================================================

/**
 * Initializes burst refresh state.
 */
export function initializeBurstRefresh(refreshState: RefreshState): RefreshState {
  return {
    ...refreshState,
    isRefreshing: true,
    refreshPhase: "REFRESHING",
    burstRowsCompleted: 0,
    burstTotalRows: TOTAL_ROWS,
    currentRefreshBank: 0,
    currentRefreshRow: 0,
  };
}

interface BurstRefreshStepResult extends RefreshOperationResult {
  isComplete: boolean;
}

/**
 * Processes one step of burst refresh.
 */
export function processBurstRefreshStep(
  memoryMatrix: MemoryCell[][][],
  refreshState: RefreshState
): BurstRefreshStepResult {
  const { memoryMatrix: newMatrix, refreshState: baseState } = executeRowRefresh(memoryMatrix, refreshState);
  const newBurstRowsCompleted = refreshState.burstRowsCompleted + 1;

  return {
    memoryMatrix: newMatrix,
    refreshState: { ...baseState, burstRowsCompleted: newBurstRowsCompleted },
    isComplete: newBurstRowsCompleted >= TOTAL_ROWS,
  };
}

/**
 * Completes burst refresh and schedules next burst.
 */
export function completeBurstRefresh(
  refreshState: RefreshState,
  currentTick: Tick,
  config: RefreshConfig
): RefreshState {
  return {
    ...refreshState,
    isRefreshing: false,
    refreshPhase: "IDLE",
    burstRowsCompleted: 0,
    nextRefreshTick: currentTick + config.burstPeriod,
    refreshTimer: config.burstPeriod,
  };
}

/**
 * Checks if burst refresh is in progress.
 */
export function isBurstRefreshInProgress(
  refreshState: RefreshState,
  config: RefreshConfig
): boolean {
  return (
    config.scheduleMethod === "BURST" &&
    refreshState.isRefreshing &&
    refreshState.burstRowsCompleted < refreshState.burstTotalRows
  );
}

// ============================================================================
// 3.5 DISTRIBUTED REFRESH MODE (Requirements 5.1-5.4, 7.1-7.12)
// ============================================================================

/**
 * Calculates the distributed refresh interval.
 */
export function calculateDistributedInterval(retentionTime: TickDuration): TickDuration {
  return unsafeTickDuration(Math.floor(retentionTime / TOTAL_ROWS));
}

/**
 * Initializes distributed refresh for a single row.
 */
export function initializeDistributedRefresh(refreshState: RefreshState): RefreshState {
  return { ...refreshState, isRefreshing: true, refreshPhase: "REFRESHING" };
}

/**
 * Processes one distributed refresh operation (single row).
 */
export function processDistributedRefresh(
  memoryMatrix: MemoryCell[][][],
  refreshState: RefreshState
): RefreshOperationResult {
  return executeRowRefresh(memoryMatrix, refreshState);
}

/**
 * Completes distributed refresh and schedules next refresh.
 */
export function completeDistributedRefresh(
  refreshState: RefreshState,
  currentTick: Tick,
  config: RefreshConfig
): RefreshState {
  return {
    ...refreshState,
    isRefreshing: false,
    refreshPhase: "IDLE",
    nextRefreshTick: currentTick + config.distributedInterval,
    refreshTimer: config.distributedInterval,
  };
}

/**
 * Refresh delay statistics for logging and display.
 * Requirements: 23.1-23.9
 */
export interface RefreshDelayStats {
  /** Delay duration in ticks (Requirements 23.2) */
  delayTicks: number;
  /** Delay as percentage of refresh interval (Requirements 23.3) */
  delayPercentage: number;
  /** Whether delay is negligible (<1%) (Requirements 23.4) */
  isNegligible: boolean;
  /** Whether delay is significant (>10%) (Requirements 23.5) */
  isSignificant: boolean;
  /** Average delay in ticks (Requirements 23.7) */
  averageDelay: number;
  /** Average delay as percentage of interval */
  averageDelayPercentage: number;
}

/**
 * Calculates delay percentage relative to refresh interval.
 * Requirements: 23.3
 *
 * @param delayTicks - Delay duration in ticks
 * @param refreshInterval - Refresh interval in ticks
 * @returns Delay as percentage (0-100)
 */
export function calculateDelayPercentage(delayTicks: number, refreshInterval: number): number {
  if (refreshInterval <= 0) return 0;
  return (delayTicks / refreshInterval) * 100;
}

/**
 * Calculates comprehensive delay statistics.
 * Requirements: 23.3-23.8
 *
 * @param refreshState - Current refresh state
 * @param delayTicks - Current delay in ticks
 * @param refreshInterval - Refresh interval in ticks
 * @returns Delay statistics for logging and display
 */
export function calculateDelayStats(
  refreshState: RefreshState,
  delayTicks: number,
  refreshInterval: number
): RefreshDelayStats {
  const delayPercentage = calculateDelayPercentage(delayTicks, refreshInterval);
  const totalDelays = refreshState.delayedRefreshCount + 1;
  const newTotalDelayTicks = refreshState.totalDelayTicks + delayTicks;
  const averageDelay = newTotalDelayTicks / totalDelays;
  const averageDelayPercentage = calculateDelayPercentage(averageDelay, refreshInterval);

  return {
    delayTicks,
    delayPercentage,
    isNegligible: delayPercentage < 1,
    isSignificant: delayPercentage > 10,
    averageDelay,
    averageDelayPercentage,
  };
}

/**
 * Tracks refresh delay when operation delays refresh.
 * Requirements: 23.1-23.9
 *
 * @param refreshState - Current refresh state
 * @param delayTicks - Delay duration in ticks
 * @returns Updated refresh state with delay tracking
 */
export function trackRefreshDelay(
  refreshState: RefreshState,
  delayTicks: TickDuration
): RefreshState {
  return {
    ...refreshState,
    delayedRefreshCount: refreshState.delayedRefreshCount + 1,
    maxDelayObserved: Math.max(refreshState.maxDelayObserved, delayTicks),
    totalDelayTicks: refreshState.totalDelayTicks + delayTicks,
    lastDelayTicks: delayTicks,
  };
}

/**
 * Logs refresh delay information for educational purposes.
 * Requirements: 23.1-23.5, 23.9
 *
 * @param delayStats - Calculated delay statistics
 * @param tick - Current simulation tick
 */
export function logRefreshDelay(delayStats: RefreshDelayStats, tick: number): void {
  // Requirement 23.1: Log when refresh is delayed
  logger.log(`[Tick ${String(tick)}] Refresh delayed: waiting for operation to complete`);

  // Requirement 23.2: Log delay duration
  logger.log(`[Tick ${String(tick)}] Refresh delay duration: ${String(delayStats.delayTicks)} ticks`);

  // Requirement 23.3-23.5: Log delay percentage with appropriate message
  const percentageStr = delayStats.delayPercentage.toFixed(2);
  if (delayStats.isNegligible) {
    // Requirement 23.4: Negligible delay (<1%)
    logger.log(`[Tick ${String(tick)}] Delay negligible: ${percentageStr}% of interval`);
  } else if (delayStats.isSignificant) {
    // Requirement 23.5: Significant delay (>10%)
    logger.warn(`[Tick ${String(tick)}] Significant delay: ${percentageStr}% of interval`);
  } else {
    // Normal delay (1-10%)
    logger.log(`[Tick ${String(tick)}] Delay acceptable: ${percentageStr}% of interval`);
  }
}

/**
 * Logs refresh statistics summary.
 * Requirements: 23.7-23.8
 *
 * @param refreshState - Current refresh state
 * @param refreshInterval - Refresh interval in ticks
 */
export function logRefreshStatistics(refreshState: RefreshState, refreshInterval: number): void {
  if (refreshState.delayedRefreshCount === 0) {
    logger.log("Refresh statistics: No delays observed");
    return;
  }

  const averageDelay = refreshState.totalDelayTicks / refreshState.delayedRefreshCount;
  const averageDelayPercentage = calculateDelayPercentage(averageDelay, refreshInterval);

  // Requirement 23.7: Average delay
  logger.log(
    `Refresh statistics - Average delay: ${averageDelay.toFixed(1)} ticks (${averageDelayPercentage.toFixed(2)}% of interval)`
  );

  // Requirement 23.8: Max delay observed
  logger.log(`Refresh statistics - Max delay observed: ${String(refreshState.maxDelayObserved)} ticks`);

  // Additional: Total delayed refreshes count
  logger.log(`Refresh statistics - Total delayed refreshes: ${String(refreshState.delayedRefreshCount)}`);
}

// ============================================================================
// 16.1 REFRESH DEADLINE MONITORING (Requirements 24.1-24.5)
// ============================================================================

/**
 * Result of deadline check for refresh operations.
 */
export interface DeadlineCheckResult {
  /** Whether the deadline was missed (current tick > expected refresh tick) */
  deadlineMissed: boolean;
  /** Current simulation tick */
  currentTick: number;
  /** Expected refresh tick (when refresh should have occurred) */
  expectedRefreshTick: number;
  /** Delay in ticks (how late the refresh is) */
  delayTicks: number;
}

/**
 * Checks if refresh deadline has been missed.
 * Requirements: 24.1
 *
 * A deadline is considered missed when the current tick exceeds the
 * scheduled next refresh tick. This indicates the refresh priority
 * system failed to execute refresh on time.
 *
 * @param currentTick - Current simulation tick
 * @param nextRefreshTick - Tick when refresh should have occurred
 * @returns DeadlineCheckResult with deadline status and timing details
 */
export function checkRefreshDeadline(
  currentTick: number,
  nextRefreshTick: number
): DeadlineCheckResult {
  const deadlineMissed = currentTick > nextRefreshTick;
  const delayTicks = deadlineMissed ? currentTick - nextRefreshTick : 0;

  return {
    deadlineMissed,
    currentTick,
    expectedRefreshTick: nextRefreshTick,
    delayTicks,
  };
}

/**
 * Logs critical error when refresh deadline is missed.
 * Requirements: 24.2-24.3
 *
 * This function logs a critical error to the console when the refresh
 * deadline is missed. The error includes the current tick and expected
 * refresh tick for debugging purposes.
 *
 * Note: This error should NEVER occur if the refresh priority system
 * is functioning correctly (Requirement 24.5). If this error appears,
 * it indicates a bug in the refresh scheduling or priority logic.
 *
 * @param result - DeadlineCheckResult from checkRefreshDeadline
 */
export function logDeadlineMissed(result: DeadlineCheckResult): void {
  // Requirement 24.2: Log critical error to console
  // Requirement 24.3: Include current tick and expected refresh tick
  logger.error(
    `CRITICAL: Refresh deadline missed! ` +
    `Current tick: ${String(result.currentTick)}, ` +
    `Expected refresh tick: ${String(result.expectedRefreshTick)}, ` +
    `Delay: ${String(result.delayTicks)} ticks. ` +
    `This indicates a bug in the refresh priority system.`
  );
}

/**
 * Performs deadline check and logs error if deadline is missed.
 * Requirements: 24.1-24.5
 *
 * This function combines deadline checking and logging into a single
 * operation. It should be called when refresh is about to execute.
 *
 * Per Requirement 24.4, the refresh will still execute even if the
 * deadline is missed (data recovery attempt).
 *
 * Per Requirement 24.5, this error should never occur if the system
 * is functioning correctly.
 *
 * @param currentTick - Current simulation tick
 * @param nextRefreshTick - Tick when refresh should have occurred
 * @returns DeadlineCheckResult for further processing if needed
 */
export function monitorRefreshDeadline(
  currentTick: number,
  nextRefreshTick: number
): DeadlineCheckResult {
  const result = checkRefreshDeadline(currentTick, nextRefreshTick);

  if (result.deadlineMissed) {
    logDeadlineMissed(result);
  }

  // Requirement 24.4: Still execute refresh (data recovery attempt)
  // The caller should proceed with refresh execution regardless of result
  return result;
}

// ============================================================================
// MAIN REFRESH PROCESSING FUNCTION
// ============================================================================

/**
 * Gets the refresh interval based on schedule method.
 */
function getRefreshInterval(config: RefreshConfig): number {
  return config.scheduleMethod === "DISTRIBUTED"
    ? config.distributedInterval
    : config.burstPeriod;
}

/**
 * Handles refresh delay tracking and logging when an operation is in progress.
 * Requirements: 23.1-23.9
 *
 * @returns Updated state with delay tracking, or null if no delay
 */
function handleRefreshDelay(
  tick: number,
  refreshState: RefreshState,
  refreshConfig: RefreshConfig,
  newRefreshTimer: TickDuration
): Partial<SimulationState> | null {
  const delayTicks = tick - refreshState.nextRefreshTick;

  if (delayTicks <= 0) {
    return null;
  }

  const refreshInterval = getRefreshInterval(refreshConfig);
  const delayStats = calculateDelayStats(refreshState, delayTicks, refreshInterval);

  // Log the delay (Requirements 23.1-23.5, 23.9)
  logRefreshDelay(delayStats, tick);

  // Track the delay in state
  const updatedRefreshState = trackRefreshDelay(refreshState, unsafeTickDuration(delayTicks));

  return {
    refreshState: { ...updatedRefreshState, refreshTimer: newRefreshTimer },
  };
}

/**
 * Handles the case when refresh is due.
 * Requirements: 23.1-23.9
 */
function handleRefreshDue(
  state: SimulationState,
  newRefreshTimer: TickDuration
): Partial<SimulationState> | null {
  const { tick, refreshState, refreshConfig, fsmState } = state;
  const isOperationInProgress = fsmState !== "IDLE" && fsmState !== "REFRESH";

  if (isOperationInProgress) {
    const delayResult = handleRefreshDelay(tick, refreshState, refreshConfig, newRefreshTimer);
    if (delayResult) {
      return delayResult;
    }
  }

  // No operation in progress or no delay - start refresh
  return startRefresh(state);
}

/**
 * Main function to process refresh logic each tick.
 * Includes delay tracking and logging (Requirements 23.1-23.9).
 */
export function processRefreshTick(
  state: SimulationState
): Partial<SimulationState> | null {
  const { tick, refreshState, timingConfig, pendingRequest } = state;
  const typedTick = unsafeTick(tick);

  const newRefreshTimer = updateRefreshTimer(refreshState, typedTick);
  const { shouldBlock, isRefreshDue } = shouldBlockCPUForRefresh(
    typedTick,
    refreshState,
    pendingRequest,
    timingConfig
  );

  if (refreshState.isRefreshing) {
    return processOngoingRefresh(state);
  }

  if (isRefreshDue) {
    return handleRefreshDue(state, newRefreshTimer);
  }

  if (shouldBlock && pendingRequest) {
    return {
      ...createCPUBlockState(),
      refreshState: { ...refreshState, refreshTimer: newRefreshTimer },
    };
  }

  if (newRefreshTimer !== refreshState.refreshTimer) {
    return { refreshState: { ...refreshState, refreshTimer: newRefreshTimer } };
  }

  return null;
}

/**
 * Starts a new refresh operation based on schedule method and trigger method.
 * Applies the appropriate signaling pattern (CBR, RAS-Only, or Hidden).
 *
 * Requirements: 10.1-10.14, 11.1-11.12, 21.1-21.6, 24.1-24.5
 */
function startRefresh(state: SimulationState): Partial<SimulationState> {
  const { tick, refreshConfig, refreshState, banks, timingConfig } = state;

  // Requirement 24.1-24.5: Monitor refresh deadline before executing
  // This checks if we're executing refresh on time or if deadline was missed
  monitorRefreshDeadline(tick, refreshState.nextRefreshTick);

  // Requirements 21.1-21.2: Check if all banks are idle before refresh
  // If any bank is active, issue PRECHARGE_ALL first
  if (needsPrechargeBeforeRefresh(banks, refreshConfig.scheduleMethod)) {
    const { activeBankIds } = checkAllBanksIdle(banks);
    logger.log(
      `[Tick ${String(tick)}] Refresh requires precharge - active banks: [${activeBankIds.join(", ")}]`
    );

    // Initialize refresh state but set phase to PRECHARGE
    const preRefreshState = refreshConfig.scheduleMethod === "BURST"
      ? initializeBurstRefresh(refreshState)
      : initializeDistributedRefresh(refreshState);

    // Requirements 21.2-21.3: Issue PRECHARGE_ALL and wait for tRP
    return createPrechargeAllState(preRefreshState, timingConfig.tRP, banks);
  }

  // All banks are idle, proceed directly to refresh
  const newRefreshState = refreshConfig.scheduleMethod === "BURST"
    ? initializeBurstRefresh(refreshState)
    : initializeDistributedRefresh(refreshState);

  // Get signaling state based on trigger method
  const signalingState = getSignalingForTriggerMethod(
    refreshConfig.triggerMethod,
    unsafeBankIndex(newRefreshState.currentRefreshBank),
    unsafeRowIndex(newRefreshState.currentRefreshRow),
    true // isStarting
  );

  return buildRefreshStartStateWithSignaling(newRefreshState, refreshConfig.tRFC, signalingState);
}

/**
 * Gets the appropriate signaling state based on trigger method.
 * This determines the control signals and active components for refresh.
 *
 * Requirements: 10.5-10.6, 11.2-11.4, 12.4-12.5
 */
function getSignalingForTriggerMethod(
  triggerMethod: RefreshConfig["triggerMethod"],
  bank: BankIndex,
  row: RowIndex,
  isStarting: boolean
): RefreshSignalingState {
  switch (triggerMethod) {
    case "CBR":
      // CBR: CAS goes LOW first, then RAS (Requirements 11.2)
      return generateCBRSignaling(isStarting ? "CAS_LOW" : "RAS_LOW");

    case "RAS_ONLY":
      // RAS-Only: Controller supplies address, RAS LOW, CAS HIGH (Requirements 10.5-10.6)
      return generateRASOnlySignaling(isStarting ? "ADDRESS_SETUP" : "RAS_LOW", bank, row);

    case "HIDDEN":
      // Hidden: CAS stays LOW (data valid), RAS cycles (Requirements 12.4)
      return generateHiddenRefreshSignaling(isStarting ? "CAS_HOLD" : "RAS_CYCLE", bank, row);
  }
}

/**
 * Builds refresh start state with signaling-specific control signals.
 */
function buildRefreshStartStateWithSignaling(
  refreshState: RefreshState,
  tRFC: number,
  signalingState: RefreshSignalingState
): RefreshStartState {
  return {
    cpuState: "STALLED",
    isRefreshing: true,
    refreshState,
    fsmState: "REFRESH",
    controlSignals: signalingState.controlSignals,
    currentWaitTicks: tRFC,
    activeComponents: signalingState.activeComponents,
  };
}

/**
 * Processes ongoing refresh operation with trigger-method-specific signaling.
 * Handles precharge phase completion before proceeding to refresh.
 *
 * Requirements: 21.3-21.5
 */
function processOngoingRefresh(state: SimulationState): Partial<SimulationState> | null {
  const { refreshState, refreshConfig, currentWaitTicks } = state;

  // Requirements 21.3-21.4: Check if precharge phase is complete
  if (isPrechargeComplete(refreshState, currentWaitTicks)) {
    logger.log(`[Tick ${String(state.tick)}] Precharge complete, proceeding to refresh`);

    // Transition from PRECHARGE to REFRESHING phase
    const refreshingState: RefreshState = {
      ...refreshState,
      refreshPhase: "REFRESHING",
    };

    // Get signaling state based on trigger method
    const signalingState = getSignalingForTriggerMethod(
      refreshConfig.triggerMethod,
      unsafeBankIndex(refreshingState.currentRefreshBank),
      unsafeRowIndex(refreshingState.currentRefreshRow),
      true // starting refresh after precharge
    );

    return buildRefreshStartStateWithSignaling(refreshingState, refreshConfig.tRFC, signalingState);
  }

  // Still waiting for precharge or refresh to complete
  if (currentWaitTicks > 0) {
    return null;
  }

  // Apply trigger-method-specific signaling during refresh execution
  const signalingState = getSignalingForTriggerMethod(
    state.refreshConfig.triggerMethod,
    unsafeBankIndex(state.refreshState.currentRefreshBank),
    unsafeRowIndex(state.refreshState.currentRefreshRow),
    false // not starting, in progress
  );

  const baseResult = state.refreshConfig.scheduleMethod === "BURST"
    ? processBurstRefreshTick(state)
    : processDistributedRefreshTick(state);

  // Merge signaling state with base result
  return {
    ...baseResult,
    controlSignals: signalingState.controlSignals,
    activeComponents: signalingState.activeComponents,
  };
}

/**
 * Processes one tick of burst refresh.
 */
function processBurstRefreshTick(state: SimulationState): Partial<SimulationState> {
  const { tick, refreshConfig, refreshState, memoryMatrix } = state;
  const typedTick = unsafeTick(tick);

  const { memoryMatrix: newMatrix, refreshState: newState, isComplete } =
    processBurstRefreshStep(memoryMatrix, refreshState);

  if (isComplete) {
    const completedState = completeBurstRefresh(newState, typedTick, refreshConfig);
    // Log statistics after burst refresh completes (Requirements 23.7-23.8)
    logRefreshStatistics(completedState, refreshConfig.burstPeriod);
    return buildRefreshCompletionState(newMatrix, completedState);
  }

  return { memoryMatrix: newMatrix, refreshState: newState, currentWaitTicks: refreshConfig.tRFC };
}

/**
 * Processes one tick of distributed refresh.
 */
function processDistributedRefreshTick(state: SimulationState): Partial<SimulationState> {
  const { tick, refreshConfig, refreshState, memoryMatrix } = state;
  const typedTick = unsafeTick(tick);

  const { memoryMatrix: newMatrix, refreshState: newState } =
    processDistributedRefresh(memoryMatrix, refreshState);

  const completedState = completeDistributedRefresh(newState, typedTick, refreshConfig);

  // Log statistics every 64 refreshes (one full cycle) for distributed mode (Requirements 23.7-23.8)
  const isFullCycleComplete = completedState.totalRefreshesCompleted % TOTAL_ROWS === 0;
  if (isFullCycleComplete && completedState.totalRefreshesCompleted > 0) {
    logRefreshStatistics(completedState, refreshConfig.distributedInterval);
  }

  return buildRefreshCompletionState(newMatrix, completedState);
}
