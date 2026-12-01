// SDRAM Simulator Type Definitions

// FSM States
export type FSMState =
  | "IDLE"
  | "PRECHARGE"
  | "ACTIVE"
  | "READ"
  | "WRITE"
  | "BURST_READ"
  | "BURST_WRITE"
  | "REFRESH"
  | "HIDDEN_REFRESH";

// CPU States
export type CPUState = "IDLE" | "BUSY" | "STALLED" | "ERROR";

// Signal Levels
export type SignalLevel = 0 | 1 | "Z"; // 0=Low, 1=High, Z=High-Impedance

// Lifecycle Steps for debugging
export type ReadLifecycleStep =
  | "REQ_GEN"
  | "ADDR_LATCH"
  | "ROW_MUX"
  | "RAS_ASSERT"
  | "CELL_ACCESS"
  | "SENSE_AMP"
  | "COL_LOAD"
  | "CAS_ASSERT"
  | "DATA_LATCH"
  | "BUS_DRIVE";

export type WriteLifecycleStep =
  | "REQ_GEN"
  | "DATA_LATCH"
  | "RAS_ASSERT"
  | "WE_ASSERT"
  | "COL_GATE"
  | "OVERWRITE"
  | "CELL_CHARGE";

// Address decomposition
export interface DecomposedAddress {
  bank: number; // 2 bits (0-3)
  row: number; // 4 bits (0-15)
  column: number; // 4 bits (0-15)
  fullAddress: number; // 16-bit linear address (10 significant bits)
}

// Control Signals
export interface ControlSignals {
  RAS_N: SignalLevel; // Row Address Strobe (active low)
  CAS_N: SignalLevel; // Column Address Strobe (active low)
  WE_N: SignalLevel; // Write Enable (active low)
  CS_N: SignalLevel; // Chip Select (active low)
}

// Timing Configuration (in simulation ticks)
export interface TimingConfig {
  tCK: number; // Clock period (1 tick base)
  tRCD: number; // RAS to CAS Delay
  CL: number; // CAS Latency
  tRP: number; // Row Precharge Time
  tRFC: number; // Refresh Cycle Time
  tWR: number; // Write Recovery Time
}

// Memory Bank State
export interface BankState {
  id: number;
  activeRow: number | null; // Currently open row (null if precharged)
  isActive: boolean;
}

// Memory Cell
export interface MemoryCell {
  bank: number; // 0-3
  row: number; // 0-15
  column: number; // 0-15
  value: number; // 0-255 for 8-bit data
  charged: boolean; // Capacitor state
}

// Cache Line for write-through cache
export interface CacheLine {
  valid: boolean;
  dirty: boolean;
  tag: number;
  data: number[];
}

// Waveform Sample
export interface WaveformSample {
  tick: number;
  CLK: SignalLevel;
  RAS_N: SignalLevel;
  CAS_N: SignalLevel;
  WE_N: SignalLevel;
  CS_N: SignalLevel;
  ADDR: number;
  DATA: number;
  READY: SignalLevel;
  BUSY: SignalLevel;
}

// Operation Request
export interface MemoryRequest {
  type: "READ" | "WRITE";
  address: DecomposedAddress;
  data?: number; // For write operations
  burstLength: number;
}

/**
 * Burst Read Request - for initiating burst read operations.
 * Requirements: 16.11-16.17
 */
export interface BurstReadRequest {
  /** Starting address for burst read */
  address: DecomposedAddress;
  /** Number of consecutive columns to read (1-8, constrained by row boundary) */
  length: number;
}

/**
 * Burst Read Validation Result
 * Requirements: 16.11, 16.14
 */
export interface BurstReadValidation {
  /** Whether the burst read is valid */
  isValid: boolean;
  /** Error message if invalid */
  error?: string;
  /** Calculated max burst length for the given column */
  maxBurstLength: number;
  /** Adjusted burst length (may be reduced to fit row boundary) */
  adjustedLength: number;
}

/**
 * Calculates the maximum burst length based on selected column.
 * Burst reads cannot cross row boundaries.
 * Requirements: 16.2-16.10
 *
 * @param column - Selected column address (0-15)
 * @returns Maximum burst length (0-8)
 */
export function calculateMaxBurstLength(column: number): number {
  const remainingColumns = 16 - column;
  if (remainingColumns <= 1) return 0; // Column 15: N/A (disabled)
  if (remainingColumns === 2) return 2; // Column 14: max 2
  if (remainingColumns === 3) return 3; // Column 13: max 3
  if (remainingColumns === 4) return 4; // Column 12: max 4
  return 8; // Columns 0-11: max 8
}

/**
 * Validates a burst read request.
 * Requirements: 16.11, 16.14
 *
 * @param address - Starting address
 * @param length - Requested burst length
 * @returns Validation result with adjusted length if needed
 */
export function validateBurstRead(
  address: DecomposedAddress,
  length: number
): BurstReadValidation {
  const maxBurstLength = calculateMaxBurstLength(address.column);

  // Column 15: burst disabled
  if (maxBurstLength === 0) {
    return {
      isValid: false,
      error: "Burst read disabled at column 15 (row boundary)",
      maxBurstLength: 0,
      adjustedLength: 0,
    };
  }

  // Invalid length
  if (length < 1 || length > 8) {
    return {
      isValid: false,
      error: `Invalid burst length: ${String(length)}. Must be 1-8.`,
      maxBurstLength,
      adjustedLength: Math.min(Math.max(1, length), maxBurstLength),
    };
  }

  // Adjust length if it exceeds max for this column
  const adjustedLength = Math.min(length, maxBurstLength);

  return {
    isValid: true,
    maxBurstLength,
    adjustedLength,
  };
}

// Note: Legacy RefreshMode type has been removed.
// Refresh is now managed by RefreshConfig.triggerMethod (RAS_ONLY | CBR | HIDDEN)
// and RefreshConfig.scheduleMethod (BURST | DISTRIBUTED)

// ============================================================================
// NEW REFRESH AUTOMATION TYPES
// ============================================================================

/**
 * Refresh Trigger Method - determines the SIGNALING PATTERN used for refresh.
 * ALL methods are managed automatically by the Memory Controller.
 * The CPU NEVER participates in refresh decisions regardless of trigger method.
 *
 * - RAS_ONLY: Controller supplies row address on address bus, RAS goes LOW
 * - CBR: Controller sends CAS-before-RAS sequence, chip uses internal counter
 * - HIDDEN: Controller extends READ cycle to perform refresh
 */
export type RefreshTriggerMethod = "RAS_ONLY" | "CBR" | "HIDDEN";

/**
 * Refresh Schedule Method - determines WHEN refreshes occur.
 *
 * - BURST: All rows refreshed consecutively in one long pause (64 operations for 4 banks × 16 rows)
 * - DISTRIBUTED: Individual rows refreshed at evenly-spaced intervals (one row per interval)
 */
export type RefreshScheduleMethod = "BURST" | "DISTRIBUTED";

/**
 * Refresh Configuration - all timing values in virtual clock ticks.
 * Configuration can only be changed when tick === 0 (simulation not started).
 */
export interface RefreshConfig {
  /** How refresh is signaled (RAS-Only, CAS-before-RAS, or Hidden) */
  triggerMethod: RefreshTriggerMethod;

  /** When refreshes occur (Burst or Distributed/Interleaved) */
  scheduleMethod: RefreshScheduleMethod;

  /** Ticks before burst refresh occurs (for BURST schedule) */
  burstPeriod: number;

  /** Ticks between individual row refreshes (for DISTRIBUTED schedule) */
  distributedInterval: number;

  /** Maximum ticks before memory cells lose data */
  retentionTime: number;

  /** Refresh cycle time - ticks required to complete one refresh operation */
  tRFC: number;
}

/**
 * Refresh State - runtime state managed by the Memory Controller.
 * The CPU has zero visibility into this state.
 */
export interface RefreshState {
  /** Whether a refresh operation is currently in progress */
  isRefreshing: boolean;

  /** Current phase of refresh operation */
  refreshPhase: "IDLE" | "PRECHARGE" | "REFRESHING" | "COMPLETING";

  /** Current bank being refreshed (0-3) - for RAS-Only and CBR */
  currentRefreshBank: number;

  /** Current row being refreshed (0-15) - for RAS-Only and CBR */
  currentRefreshRow: number;

  /** Per-bank row counters for Hidden refresh [B0, B1, B2, B3] */
  hiddenRefreshCounters: [number, number, number, number];

  /** Refresh debt per bank - rows behind schedule (for Hidden refresh) */
  refreshDebtPerBank: [number, number, number, number];

  /** Tick when next refresh should occur */
  nextRefreshTick: number;

  /** Countdown timer to next refresh */
  refreshTimer: number;

  /** Total refresh operations completed (for statistics) */
  totalRefreshesCompleted: number;

  /** Count of refreshes that were delayed by operations (Requirements 23.6) */
  delayedRefreshCount: number;

  /** Maximum delay observed in ticks (Requirements 23.8) */
  maxDelayObserved: number;

  /** Total delay accumulated in ticks for average calculation (Requirements 23.7) */
  totalDelayTicks: number;

  /** Last delay observed in ticks for logging (Requirements 23.2) */
  lastDelayTicks: number;

  /** Rows completed in current burst (for BURST schedule) */
  burstRowsCompleted: number;

  /** Total rows to refresh in burst: 64 (4 banks × 16 rows) */
  burstTotalRows: number;
}

/**
 * Default refresh configuration with tick-based defaults.
 * Memory Architecture: 4 banks × 16 rows × 16 columns = 1,024 cells (1 KB)
 */
export const DEFAULT_REFRESH_CONFIG: RefreshConfig = {
  triggerMethod: "CBR",
  scheduleMethod: "DISTRIBUTED",
  burstPeriod: 6400, // Ticks before burst refresh
  distributedInterval: 100, // Ticks between row refreshes (retentionTime / 64)
  retentionTime: 6400, // Max ticks before data loss
  tRFC: 6, // Refresh cycle time in ticks
};

/**
 * Initial refresh state - all counters at zero, not refreshing.
 */
export const INITIAL_REFRESH_STATE: RefreshState = {
  isRefreshing: false,
  refreshPhase: "IDLE",
  currentRefreshBank: 0,
  currentRefreshRow: 0,
  hiddenRefreshCounters: [0, 0, 0, 0],
  refreshDebtPerBank: [0, 0, 0, 0],
  nextRefreshTick: 100, // First refresh at distributedInterval
  refreshTimer: 100,
  totalRefreshesCompleted: 0,
  delayedRefreshCount: 0,
  maxDelayObserved: 0,
  totalDelayTicks: 0, // Requirements 23.7
  lastDelayTicks: 0, // Requirements 23.2
  burstRowsCompleted: 0,
  burstTotalRows: 64, // 4 banks × 16 rows
};

// Hidden Refresh State
export interface HiddenRefreshState {
  isActive: boolean;
  cyclesRemaining: number;
  rowsRefreshed: number;
  priorReadDataValid: boolean;
  priorReadData: number | null;
}

/**
 * CPU Registers tuple type for burst read operations.
 * 8 registers (R0-R7) for storing burst read data.
 * Requirements: 25.1, 25.15, 25.16
 */
export type CPURegisters = [number, number, number, number, number, number, number, number];

/**
 * Initial CPU registers - all set to 0.
 * Requirements: 25.16
 */
export const INITIAL_CPU_REGISTERS: CPURegisters = [0, 0, 0, 0, 0, 0, 0, 0];

// Simulation State
export interface SimulationState {
  // Time
  tick: number;
  clockFrequency: number; // MHz
  speed: number; // Multiplier (1x, 2x, 5x, 10x)

  // Playback
  isRunning: boolean;
  isPaused: boolean;

  // FSM
  fsmState: FSMState;
  previousFsmState: FSMState;

  // CPU
  cpuState: CPUState;

  /**
   * CPU Registers (R0-R7) for burst read operations.
   * Requirements: 25.1, 25.15, 25.16
   */
  cpuRegisters: CPURegisters;

  // Control Signals
  controlSignals: ControlSignals;

  // Address
  currentAddress: DecomposedAddress | null;
  addressRegister: number;
  rowAddressLatch: number;
  columnAddressCounter: number;

  // Data
  dataInputRegister: number;
  dataOutputRegister: number;
  lastReadData: number | null;

  // Memory Banks
  banks: BankState[];

  // Memory Matrix (4 banks × 16 rows × 16 columns)
  memoryMatrix: MemoryCell[][][];

  // Legacy Refresh (kept for backward compatibility with hidden refresh state handler)
  refreshCounter: number;
  refreshInterval: number; // In ticks
  isRefreshing: boolean;
  nextRefreshTick: number;
  hiddenRefresh: HiddenRefreshState;
  refreshRowCounter: number; // Current row being refreshed

  // Automated Refresh Configuration (Memory Controller managed)
  // All refresh is now managed by the Memory Controller using these configurations
  refreshConfig: RefreshConfig;
  refreshState: RefreshState;

  // Timing
  timingConfig: TimingConfig;
  currentWaitTicks: number;

  // Burst
  burstLength: number;
  burstCounter: number;

  // Request Queue
  pendingRequest: MemoryRequest | null;

  // Lifecycle Debugging
  currentLifecycleStep: ReadLifecycleStep | WriteLifecycleStep | null;
  completedLifecycleSteps: (ReadLifecycleStep | WriteLifecycleStep)[];

  // Waveform History
  waveformHistory: WaveformSample[];

  // Errors
  errors: SimulationError[];

  // Active Components (for highlighting)
  activeComponents: string[];
  activeWires: string[];

  // Data Bus Animation State (Requirements: 25.2-25.3, 25.19-25.21)
  dataBusAnimation: DataBusAnimationState;
}

// Error Types
export interface SimulationError {
  type: "ROW_VIOLATION" | "REFRESH_COLLISION" | "TIMING_VIOLATION" | "INVALID_STATE";
  message: string;
  tick: number;
  component?: string;
}

// UI State
export interface UIState {
  theme: "light" | "dark";
  viewMode: "standard" | "circuit" | "waveform" | "debugger";
  showBottomPanel: boolean;
  bottomPanelHeight: number;
  leftPanelCollapsed: boolean;
  leftPanelWidth: number; // Added for resizable left panel
  zoomLevel: number;
  panOffset: { x: number; y: number };
  selectedComponent: string | null;
  highlightedSignal: string | null;
  transitionMode: "auto" | "manual" | "step-by-step";
  bottomPanelTab: "waveform" | "debug"; // Added bottom panel tabs
  isCtrlPressed: boolean; // Track Ctrl key state
}

export interface ComponentInfo {
  id: string;
  name: string;
  functionality: string;
  state: string;
}

// Component Props Types
export interface CircuitComponentProps {
  id: string;
  x: number;
  y: number;
  isActive: boolean;
  value?: number | string;
  onClick?: () => void;
  onHover?: () => void;
}

// Wire Animation
export interface WireAnimation {
  id: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  active: boolean;
  dataValue?: number;
  signalType: "address" | "control" | "data" | "clock";
}

// ============================================================================
// DATA BUS ANIMATION TYPES
// Requirements: 25.2-25.3, 25.19-25.21
// ============================================================================

/**
 * Data bus flow direction for animation.
 * Requirements: 25.3
 */
export type DataBusDirection = "MEMORY_TO_CPU" | "CPU_TO_MEMORY" | "IDLE";

/**
 * Data packet state for burst read animation.
 * Requirements: 25.19-25.21
 */
export interface DataPacket {
  /** Unique identifier for the packet */
  id: number;
  /** Data value being transferred */
  value: number;
  /** Progress along the bus (0-1) */
  progress: number;
  /** Target register index (R0-R7) */
  targetRegister: number;
}

/**
 * Data bus animation state.
 * Requirements: 25.2-25.3, 25.13, 25.19-25.21
 */
export interface DataBusAnimationState {
  /** Whether data bus animation is active */
  isActive: boolean;
  /** Direction of data flow */
  direction: DataBusDirection;
  /** Current data packets in transit (for burst reads) */
  packets: DataPacket[];
  /** Current burst progress (X of Y) */
  burstProgress: {
    current: number;
    total: number;
  };
  /** Whether the bus is pulsing/flowing */
  isPulsing: boolean;
}

/**
 * Initial data bus animation state - inactive.
 * Requirements: 25.21
 */
export const INITIAL_DATA_BUS_ANIMATION: DataBusAnimationState = {
  isActive: false,
  direction: "IDLE",
  packets: [],
  burstProgress: { current: 0, total: 0 },
  isPulsing: false,
};
