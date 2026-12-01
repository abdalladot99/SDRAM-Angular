/**
 * Refresh Configuration Module
 *
 * Handles validation and management of refresh configuration.
 * Configuration can only be changed when tick === 0 (simulation not started).
 *
 */

import type { RefreshConfig, RefreshState } from "@/src/lib/types";
import { DEFAULT_REFRESH_CONFIG, INITIAL_REFRESH_STATE } from "@/src/lib/types";

/**
 * Memory architecture constants
 * 4 banks × 16 rows × 16 columns = 1,024 cells (1 KB)
 */
export const MEMORY_BANKS = 4;
export const ROWS_PER_BANK = 16;
export const TOTAL_ROWS = MEMORY_BANKS * ROWS_PER_BANK; // 64 rows total

/**
 * Validation result for refresh configuration
 */
export interface RefreshConfigValidation {
  isValid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Validates basic timing parameters (tRFC and retention time).
 */
function validateBasicTimingParams(config: RefreshConfig, errors: string[]): void {
  if (config.tRFC <= 0) {
    errors.push("tRFC must be greater than 0");
  }
  if (config.retentionTime <= 0) {
    errors.push("Retention time must be greater than 0");
  }
}

/**
 * Validates burst schedule configuration (Requirements 6.2-6.7).
 */
function validateBurstSchedule(config: RefreshConfig, errors: string[]): void {
  if (config.scheduleMethod !== "BURST") return;

  const minBurstPeriod = TOTAL_ROWS * config.tRFC;
  if (config.burstPeriod < minBurstPeriod) {
    errors.push(
      `Burst period too short (min: ${String(minBurstPeriod)} ticks for ${String(TOTAL_ROWS)} rows × ${String(config.tRFC)} tRFC)`
    );
  }
  if (config.burstPeriod > config.retentionTime) {
    errors.push("Burst period exceeds retention time - data may be lost");
  }
}

/**
 * Validates distributed schedule configuration (Requirements 7.3, 7.11).
 */
function validateDistributedSchedule(config: RefreshConfig, errors: string[], warnings: string[]): void {
  if (config.scheduleMethod !== "DISTRIBUTED") return;

  const maxInterval = Math.floor(config.retentionTime / TOTAL_ROWS);
  if (config.distributedInterval > maxInterval) {
    errors.push(`Interval too long - rows may lose data (max: ${String(maxInterval)} ticks)`);
  }
  if (config.distributedInterval < config.tRFC) {
    errors.push(`Interval shorter than refresh cycle time (tRFC: ${String(config.tRFC)} ticks)`);
  }

  const slackTime = config.distributedInterval - config.tRFC;
  if (slackTime < 10) {
    warnings.push(`Very low safety margin (${String(slackTime)} ticks) - operations may be frequently blocked`);
  } else if (slackTime < 50) {
    warnings.push(`Low safety margin (${String(slackTime)} ticks) - some operations may be blocked`);
  }
}

/**
 * Validates hidden refresh trigger method.
 */
function validateHiddenRefresh(config: RefreshConfig, warnings: string[]): void {
  if (config.triggerMethod === "HIDDEN") {
    warnings.push("Hidden refresh requires READ operations to occur - refresh debt may accumulate if no reads happen");
  }
}

/**
 * Validates refresh configuration parameters.
 *
 * @param config - The refresh configuration to validate
 * @returns Validation result with errors and warnings
 */
export function validateRefreshConfig(config: RefreshConfig): RefreshConfigValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  validateBasicTimingParams(config, errors);
  validateBurstSchedule(config, errors);
  validateDistributedSchedule(config, errors, warnings);
  validateHiddenRefresh(config, warnings);

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * Creates initial refresh state based on configuration.
 *
 * @param config - The refresh configuration
 * @returns Initial refresh state with proper timing values
 */
export function createInitialRefreshState(config: RefreshConfig): RefreshState {
  const nextRefreshTick =
    config.scheduleMethod === "DISTRIBUTED" ? config.distributedInterval : config.burstPeriod;

  return {
    ...INITIAL_REFRESH_STATE,
    nextRefreshTick,
    refreshTimer: nextRefreshTick,
    burstTotalRows: TOTAL_ROWS,
  };
}

/**
 * Merges partial configuration with defaults.
 *
 * @param partial - Partial configuration to merge
 * @returns Complete configuration with defaults for missing values
 */
export function mergeWithDefaults(partial: Partial<RefreshConfig>): RefreshConfig {
  return {
    ...DEFAULT_REFRESH_CONFIG,
    ...partial,
  };
}


// ============================================================================
// TIMING CALCULATIONS (Requirements 19.5-19.10)
// ============================================================================

/**
 * Timing calculation results for refresh configuration.
 * Used to display calculated values in the configuration dialog.
 */
export interface RefreshTimingCalculations {
  /** Available time for operations between refreshes (interval - tRFC) */
  slackTime: number;

  /** Percentage of time spent refreshing: (tRFC / interval) * 100 */
  refreshOverhead: number;

  /** Maximum number of burst reads that fit in slack time */
  maxBurstReadsInSlack: number;

  /** Safety margin in ticks after accounting for max burst read */
  safetyMargin: number;
}

/** Estimated duration of a single read operation in ticks */
const SINGLE_READ_DURATION = 8;

/** Maximum burst read length (8 columns) */
const MAX_BURST_LENGTH = 8;

/**
 * Calculates slack time - available time for operations between refreshes.
 *
 * Slack time = interval - tRFC
 *
 * @param config - The refresh configuration
 * @returns Slack time in ticks
 */
export function calculateSlackTime(config: RefreshConfig): number {
  const interval =
    config.scheduleMethod === "DISTRIBUTED" ? config.distributedInterval : config.burstPeriod;

  return Math.max(0, interval - config.tRFC);
}

/**
 * Calculates refresh overhead percentage.
 *
 * Overhead = (tRFC / interval) * 100
 *
 * @param config - The refresh configuration
 * @returns Refresh overhead as a percentage (0-100)
 */
export function calculateRefreshOverhead(config: RefreshConfig): number {
  const interval =
    config.scheduleMethod === "DISTRIBUTED" ? config.distributedInterval : config.burstPeriod;

  if (interval <= 0) {
    return 100; // Invalid interval, 100% overhead
  }

  return (config.tRFC / interval) * 100;
}

/**
 * Calculates maximum number of burst reads that fit in slack time.
 *
 * Max burst reads = floor(slackTime / burstReadDuration)
 *
 * @param config - The refresh configuration
 * @returns Maximum number of burst reads that fit in slack time
 */
export function calculateMaxBurstReadsInSlack(config: RefreshConfig): number {
  const slackTime = calculateSlackTime(config);

  return Math.floor(slackTime / MAX_BURST_LENGTH);
}

/**
 * Calculates safety margin - remaining time after accounting for max burst read.
 *
 * Safety margin = slackTime - maxBurstDuration
 *
 * @param config - The refresh configuration
 * @returns Safety margin in ticks
 */
export function calculateSafetyMargin(config: RefreshConfig): number {
  const slackTime = calculateSlackTime(config);
  const maxBurstDuration = SINGLE_READ_DURATION; // ~8 ticks for max burst read

  return Math.max(0, slackTime - maxBurstDuration);
}

/**
 * Calculates all timing values for a refresh configuration.
 *
 * @param config - The refresh configuration
 * @returns All calculated timing values
 */
export function calculateRefreshTimings(config: RefreshConfig): RefreshTimingCalculations {
  return {
    slackTime: calculateSlackTime(config),
    refreshOverhead: calculateRefreshOverhead(config),
    maxBurstReadsInSlack: calculateMaxBurstReadsInSlack(config),
    safetyMargin: calculateSafetyMargin(config),
  };
}
