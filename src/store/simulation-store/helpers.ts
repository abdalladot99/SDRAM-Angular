import type { SimulationState, ReadLifecycleStep, WriteLifecycleStep, CPURegisters, DataBusAnimationState } from "@/src/lib/types";
import { INITIAL_DATA_BUS_ANIMATION } from "@/src/lib/types";
import { TOTAL_ROWS } from "./refresh-config";

export interface TransitionToHiddenRefreshOptions {
  priorReadDataValid: boolean;
  priorReadData: number | null;
  currentLifecycleStep: ReadLifecycleStep | WriteLifecycleStep | null;
  activeComponents: string[];
  activeWires: string[];
  dataOutputRegister?: number;
  lastReadData?: number;
  cpuRegisters?: CPURegisters;
}

export interface TransitionToIdleOptions {
  currentLifecycleStep: ReadLifecycleStep | WriteLifecycleStep | null;
  dataOutputRegister?: number;
  lastReadData?: number;
  cpuRegisters?: CPURegisters;
  dataBusAnimation?: DataBusAnimationState;
}

export const transitionToHiddenRefresh = (
  set: (partial: Partial<SimulationState>) => void,
  _state: SimulationState,
  options: TransitionToHiddenRefreshOptions
) => {
  // Phase 1: CAS_HOLD - CAS stays LOW (data valid), preparing refresh (Requirements 12.4)
  // Note: cyclesRemaining now uses TOTAL_ROWS constant (64 rows = 4 banks × 16 rows)
  // instead of the deprecated totalRowsToRefresh state property
  set({
    fsmState: "HIDDEN_REFRESH",
    cpuState: "BUSY",
    burstCounter: 0,
    pendingRequest: null,
    // Hidden refresh: CAS stays LOW to keep data valid on output
    controlSignals: { RAS_N: 1, CAS_N: 0, WE_N: 1, CS_N: 0 },
    currentLifecycleStep: options.currentLifecycleStep,
    completedLifecycleSteps: [],
    isRefreshing: true,
    hiddenRefresh: {
      isActive: true,
      cyclesRemaining: TOTAL_ROWS,
      rowsRefreshed: 0,
      priorReadDataValid: options.priorReadDataValid,
      priorReadData: options.priorReadData,
    },
    currentWaitTicks: 1,
    // Include DATA_OUTPUT_REG to show data remains valid during hidden refresh
    activeComponents: ["DATA_OUTPUT_REG", "SENSE_AMPS", "REFRESH_COUNTER"],
    activeWires: options.activeWires,
    ...(options.dataOutputRegister !== undefined && { dataOutputRegister: options.dataOutputRegister }),
    ...(options.lastReadData !== undefined && { lastReadData: options.lastReadData }),
    ...(options.cpuRegisters !== undefined && { cpuRegisters: options.cpuRegisters }),
  });
};

export const transitionToIdle = (
  set: (partial: Partial<SimulationState>) => void,
  options: TransitionToIdleOptions
) => {
  set({
    fsmState: "IDLE",
    cpuState: "IDLE",
    burstCounter: 0,
    pendingRequest: null,
    controlSignals: { RAS_N: 1, CAS_N: 1, WE_N: 1, CS_N: 1 },
    currentLifecycleStep: options.currentLifecycleStep,
    completedLifecycleSteps: [],
    activeComponents: [],
    activeWires: [],
    // Stop data bus animation when transitioning to idle (Requirements 25.21)
    dataBusAnimation: options.dataBusAnimation ?? { ...INITIAL_DATA_BUS_ANIMATION },
    ...(options.dataOutputRegister !== undefined && { dataOutputRegister: options.dataOutputRegister }),
    ...(options.lastReadData !== undefined && { lastReadData: options.lastReadData }),
    ...(options.cpuRegisters !== undefined && { cpuRegisters: options.cpuRegisters }),
  });
};

/**
 * Handles refresh in stepToNextEvent.
 * Note: Refresh is now fully automated by the Memory Controller.
 * This function simply advances the tick to let the controller handle refresh.
 */
export const handleRefreshInStepToNextEvent = (
  actions: { advanceTick: () => void },
  _state: { refreshConfig: { triggerMethod: string } }
) => {
  // All refresh is now managed automatically by the Memory Controller
  // Simply advance the tick to let processRefreshTick handle it
  actions.advanceTick();
};

export const advanceUntilStateChange = (
  getState: () => SimulationState,
  advanceTick: () => void,
  initialFsmState: string,
  initialLifecycleStep: string | null
) => {
  const MAX_ITERATIONS = 100;

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    advanceTick();
    const newState = getState();
    const hasStateChanged =
      newState.fsmState !== initialFsmState || newState.currentLifecycleStep !== initialLifecycleStep;
    if (hasStateChanged) {
      break;
    }
  }
};

export const initiateAutoRefresh = (
  set: (partial: Partial<SimulationState>) => void,
  timingConfig: { tRFC: number }
) => {
  set({
    fsmState: "REFRESH",
    isRefreshing: true,
    currentWaitTicks: timingConfig.tRFC,
    controlSignals: { RAS_N: 0, CAS_N: 0, WE_N: 1, CS_N: 0 },
    activeComponents: ["REFRESH_COUNTER", "ROW_DECODER", "MEMORY_ARRAY"],
  });
};

export const dispatchStateHandler = (
  handlers: {
    handleIdleState: (state: SimulationState) => void;
    handlePrechargeState: (state: SimulationState) => void;
    handleActiveState: (state: SimulationState) => void;
    handleReadState: (state: SimulationState) => void;
    handleWriteState: (state: SimulationState) => void;
    handleHiddenRefreshState: (state: SimulationState) => void;
    handleRefreshState: (state: SimulationState) => void;
  },
  state: SimulationState,
  fsmState: string
) => {
  switch (fsmState) {
    case "IDLE":
      handlers.handleIdleState(state);
      break;
    case "PRECHARGE":
      handlers.handlePrechargeState(state);
      break;
    case "ACTIVE":
      handlers.handleActiveState(state);
      break;
    case "READ":
      handlers.handleReadState(state);
      break;
    case "WRITE":
      handlers.handleWriteState(state);
      break;
    case "HIDDEN_REFRESH":
      handlers.handleHiddenRefreshState(state);
      break;
    case "REFRESH":
      handlers.handleRefreshState(state);
      break;
  }
};

export const transitionToReadOrWrite = (
  set: (partial: Partial<SimulationState>) => void,
  pendingRequest: { type: string },
  timingConfig: { CL: number }
) => {
  set({
    fsmState: pendingRequest.type === "READ" ? "READ" : "WRITE",
    currentWaitTicks: timingConfig.CL,
    controlSignals: {
      RAS_N: 1,
      CAS_N: 0,
      WE_N: pendingRequest.type === "READ" ? 1 : 0,
      CS_N: 0,
    },
    currentLifecycleStep: "CAS_ASSERT",
    activeComponents: ["COLUMN_DECODER", "SENSE_AMPS", "DATA_OUTPUT_REG"],
  });
};

export const transitionToPrecharge = (
  set: (partial: Partial<SimulationState>) => void,
  timingConfig: { tRP: number }
) => {
  set({
    fsmState: "PRECHARGE",
    currentWaitTicks: timingConfig.tRP,
    controlSignals: { RAS_N: 0, CAS_N: 1, WE_N: 0, CS_N: 0 },
    currentLifecycleStep: "REQ_GEN",
    activeComponents: ["ROW_DECODER", "SENSE_AMPS"],
  });
};

export const transitionToActive = (
  set: (partial: Partial<SimulationState>) => void,
  timingConfig: { tRCD: number }
) => {
  set({
    fsmState: "ACTIVE",
    currentWaitTicks: timingConfig.tRCD,
    controlSignals: { RAS_N: 0, CAS_N: 1, WE_N: 1, CS_N: 0 },
    currentLifecycleStep: "RAS_ASSERT",
    activeComponents: ["ADDRESS_REG", "ROW_MUX", "ROW_DECODER", "MEMORY_ARRAY"],
  });
};

export const processHiddenRefreshCycle = (
  set: (partial: Partial<SimulationState>) => void,
  state: SimulationState,
  hiddenRefresh: SimulationState["hiddenRefresh"],
  refreshRowCounter: number,
  memoryMatrix: SimulationState["memoryMatrix"]
) => {
  const isRasLow = state.controlSignals.RAS_N === 0;
  const currentBank = state.currentAddress?.bank ?? 0;
  const currentRow = refreshRowCounter & 0xF;

  if (!isRasLow) {
    // Phase 2: RAS_CYCLE - RAS goes LOW to perform refresh (Requirements 12.4)
    // Access correct bank's memory and recharge all cells in target row
    const newMatrix = memoryMatrix.map((bank, bankIdx) => {
      if (bankIdx === currentBank) {
        return bank.map((row, rowIdx) => {
          if (rowIdx === currentRow) {
            return row.map(cell => ({ ...cell, charged: true }));
          }
          return row;
        });
      }
      return bank;
    });

    // Hidden refresh: RAS cycles while CAS stays LOW (data valid)
    // Update both legacy and new refresh state for consistency
    set({
      controlSignals: { RAS_N: 0, CAS_N: 0, WE_N: 1, CS_N: 0 },
      currentWaitTicks: 1,
      memoryMatrix: newMatrix,
      activeComponents: ["DATA_OUTPUT_REG", "ROW_DECODER", "MEMORY_ARRAY", "SENSE_AMPS"],
      // Update new refreshState to track hidden refresh progress
      refreshState: {
        ...state.refreshState,
        isRefreshing: true,
        refreshPhase: "REFRESHING",
        // Update per-bank counter for hidden refresh (Requirements 12.7-12.8)
        hiddenRefreshCounters: state.refreshState.hiddenRefreshCounters.map((count, idx) =>
          idx === currentBank ? (count + 1) & 0xF : count
        ) as [number, number, number, number],
      },
    });
  } else {
    // Phase 3: COMPLETING - RAS returns HIGH, update counters (Requirements 12.7)
    set({
      controlSignals: { RAS_N: 1, CAS_N: 0, WE_N: 1, CS_N: 0 },
      currentWaitTicks: 1,
      refreshRowCounter: (refreshRowCounter + 1) & 0xF,
      hiddenRefresh: {
        ...hiddenRefresh,
        cyclesRemaining: hiddenRefresh.cyclesRemaining - 1,
        rowsRefreshed: hiddenRefresh.rowsRefreshed + 1,
      },
      activeComponents: ["DATA_OUTPUT_REG", "REFRESH_COUNTER"],
    });
  }
};

export const completeHiddenRefresh = (set: (partial: Partial<SimulationState>) => void, state: SimulationState) => {
  // Calculate next refresh tick based on the new refresh configuration
  // For hidden refresh, use the distributed interval from refreshConfig
  const nextRefreshInterval = state.refreshConfig.scheduleMethod === "DISTRIBUTED"
    ? state.refreshConfig.distributedInterval
    : state.refreshConfig.burstPeriod;
  const newNextRefreshTick = state.tick + nextRefreshInterval;

  set({
    fsmState: "IDLE",
    cpuState: "IDLE",
    isRefreshing: false,
    refreshCounter: state.refreshCounter + 1,
    nextRefreshTick: newNextRefreshTick,
    controlSignals: { RAS_N: 1, CAS_N: 1, WE_N: 1, CS_N: 1 },
    hiddenRefresh: {
      isActive: false,
      cyclesRemaining: 0,
      rowsRefreshed: 0,
      priorReadDataValid: false,
      priorReadData: null,
    },
    // Update the new refreshState as well for consistency
    refreshState: {
      ...state.refreshState,
      isRefreshing: false,
      refreshPhase: "IDLE",
      nextRefreshTick: newNextRefreshTick,
      refreshTimer: nextRefreshInterval,
      totalRefreshesCompleted: state.refreshState.totalRefreshesCompleted + 1,
    },
    activeComponents: [],
    activeWires: [],
  });
};

export const transitionFromPrechargeToActive = (
  set: (partial: Partial<SimulationState>) => void,
  state: SimulationState
) => {
  set({
    fsmState: "ACTIVE",
    currentWaitTicks: state.timingConfig.tRCD,
    controlSignals: { RAS_N: 0, CAS_N: 1, WE_N: 1, CS_N: 0 },
    currentLifecycleStep: "RAS_ASSERT",
    banks: state.banks.map((b, i) =>
      state.currentAddress && i === state.currentAddress.bank ? { ...b, activeRow: null, isActive: false } : b
    ),
    activeComponents: ["ROW_DECODER", "MEMORY_ARRAY"],
  });
};

export const transitionFromActiveToReadOrWrite = (
  set: (partial: Partial<SimulationState>) => void,
  state: SimulationState
) => {
  if (!state.pendingRequest) return;

  set({
    fsmState: state.pendingRequest.type === "READ" ? "READ" : "WRITE",
    currentWaitTicks: state.pendingRequest.type === "READ" ? state.timingConfig.CL : state.timingConfig.tWR,
    controlSignals: {
      RAS_N: 1,
      CAS_N: 0,
      WE_N: state.pendingRequest.type === "READ" ? 1 : 0,
      CS_N: 0,
    },
    banks: state.banks.map((b, i) =>
      state.currentAddress && i === state.currentAddress.bank
        ? { ...b, activeRow: state.currentAddress.row, isActive: true }
        : b
    ),
    currentLifecycleStep: "SENSE_AMP",
    activeComponents: ["SENSE_AMPS", "COLUMN_DECODER", "COLUMN_COUNTER"],
  });
};

/**
 * Process burst read - updates CPU register with read data.
 * Requirements: 2.7-2.10, 25.4-25.11, 25.14, 25.19-25.21
 * - Write received data to appropriate register (R0-R7)
 * - Update dataOutputRegister and lastReadData
 * - Update data bus animation progress
 */
export const processBurstRead = (
  set: (partial: Partial<SimulationState>) => void,
  state: SimulationState,
  data: number
) => {
  // Update the CPU register at the current burst counter index (Requirements 25.5-25.10)
  // burstCounter is 0-indexed, so R0 gets first data, R1 gets second, etc.
  const registerIndex = state.burstCounter;
  const newCpuRegisters = [...state.cpuRegisters] as CPURegisters;
  
  // Only update if within valid register range (0-7)
  if (registerIndex >= 0 && registerIndex < 8) {
    newCpuRegisters[registerIndex] = data;
  }

  // Update data bus animation progress (Requirements 25.14, 25.19-25.21)
  const newBurstProgress = state.burstCounter + 1;

  set({
    burstCounter: newBurstProgress,
    columnAddressCounter: state.columnAddressCounter + 1,
    dataOutputRegister: data,
    lastReadData: data,
    cpuRegisters: newCpuRegisters,
    currentWaitTicks: 1,
    currentLifecycleStep: "DATA_LATCH",
    activeComponents: ["DATA_OUTPUT_REG", "SENSE_AMPS"],
    activeWires: ["DATA_BUS"],
    // Update data bus animation progress (Requirements 25.14, 25.19-25.21)
    dataBusAnimation: {
      ...state.dataBusAnimation,
      isActive: true,
      direction: "MEMORY_TO_CPU",
      isPulsing: true,
      burstProgress: {
        current: newBurstProgress,
        total: state.burstLength,
      },
    },
  });
};

export const processBurstWrite = (set: (partial: Partial<SimulationState>) => void, state: SimulationState) => {
  set({
    burstCounter: state.burstCounter + 1,
    columnAddressCounter: state.columnAddressCounter + 1,
    currentWaitTicks: 1,
    currentLifecycleStep: "CELL_CHARGE",
    activeComponents: ["DATA_INPUT_REG", "COLUMN_DECODER", "MEMORY_ARRAY"],
  });
};

export const completeRefresh = (set: (partial: Partial<SimulationState>) => void, state: SimulationState) => {
  set({
    fsmState: "IDLE",
    isRefreshing: false,
    refreshCounter: state.refreshCounter + 1,
    nextRefreshTick: state.tick + state.refreshInterval,
    controlSignals: { RAS_N: 1, CAS_N: 1, WE_N: 1, CS_N: 1 },
    activeComponents: [],
  });
};

export const updateMemoryCell = (
  set: (partial: Partial<SimulationState> | ((state: SimulationState) => Partial<SimulationState>)) => void,
  bank: number,
  row: number,
  col: number,
  value: number
) => {
  set(state => {
    // Validate bank, row, column ranges
    if (!isValidMemoryAddress(bank, row, col)) {
      return {}; // Invalid address, no change
    }
    
    const newMatrix = [...state.memoryMatrix];
    
    // Create shallow copies for immutability (3D array indexing)
    newMatrix[bank] = [...newMatrix[bank]];
    newMatrix[bank][row] = [...newMatrix[bank][row]];
    newMatrix[bank][row][col] = {
      ...newMatrix[bank][row][col],
      value: value & 0xFF, // Ensure 8-bit value masking
      charged: true, // Set charged state to true on write
    };
    
    return { memoryMatrix: newMatrix };
  });
};

const isValidBankIndex = (bank: number): boolean => bank >= 0 && bank <= 3;
const isValidRowIndex = (row: number): boolean => row >= 0 && row <= 15;
const isValidColIndex = (col: number): boolean => col >= 0 && col <= 15;

const isValidMemoryAddress = (bank: number, row: number, col: number): boolean => {
  return isValidBankIndex(bank) && isValidRowIndex(row) && isValidColIndex(col);
};

export const readMemoryData = (state: SimulationState): number => {
  const { memoryMatrix, columnAddressCounter, currentAddress } = state;
  
  // Handle null/invalid addresses gracefully
  if (!currentAddress) {
    return 0;
  }
  
  const bank = currentAddress.bank;
  const row = currentAddress.row;
  const col = columnAddressCounter & 0xF; // Wrap at 16 using bitwise AND (for burst mode)
  
  // Validate indices
  if (!isValidMemoryAddress(bank, row, col)) {
    return 0;
  }
  
  // Direct indexing: memoryMatrix[bank][row][col]
  return memoryMatrix[bank]?.[row]?.[col]?.value ?? 0;
};
