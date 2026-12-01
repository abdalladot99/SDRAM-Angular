import type {
  SimulationState,
  FSMState,
  DecomposedAddress,
  TimingConfig,
  SimulationError,
  WaveformSample,
  RefreshConfig,
  DataBusDirection,
} from "@/src/lib/types";
import { INITIAL_CPU_REGISTERS, validateBurstRead } from "@/src/lib/types";
import { predictRefreshConflict, calculateOperationDuration } from "./refresh-logic";
import { unsafeTick } from "@/src/lib/branded-types";
import { validateRefreshConfig, createInitialRefreshState } from "./refresh-config";
import { INITIAL_HIDDEN_REFRESH } from "./constants";
import { createInitialMemoryMatrix, decomposeAddress } from "./utils";
import { initialState } from "./initial-state";
import type { StateHandlers } from "./state-handlers";
import {
  handleRefreshInStepToNextEvent,
  advanceUntilStateChange,
  dispatchStateHandler,
} from "./helpers";
import { processRefreshTick } from "./refresh-logic";

export interface SimulationActions extends StateHandlers {
  play: () => void;
  pause: () => void;
  step: () => void;
  stepToNextEvent: () => void;
  reset: () => void;
  setSpeed: (speed: number) => void;
  setClockFrequency: (freq: number) => void;
  setFSMState: (state: FSMState) => void;
  transitionFSM: () => void;
  forceState: (state: FSMState) => void;
  initiateRead: (address: DecomposedAddress) => void;
  initiateWrite: (address: DecomposedAddress, data: number) => void;
  cancelOperation: () => void;
  setAddress: (address: DecomposedAddress) => void;
  decomposeAddress: (linearAddress: number) => DecomposedAddress;
  setTimingConfig: (config: Partial<TimingConfig>) => void;
  setBurstLength: (length: number) => void;
  setRefreshInterval: (interval: number) => void;
  advanceTick: () => void;
  addError: (error: Omit<SimulationError, "tick">) => void;
  clearErrors: () => void;
  setActiveComponents: (components: string[]) => void;
  setActiveWires: (wires: string[]) => void;
  advanceLifecycle: () => void;
  readMemory: (bank: number, row: number, col: number) => number;
  writeMemory: (bank: number, row: number, col: number, value: number) => void;
  // Refresh configuration actions (Requirements 3.1-3.3, 3.10-3.13)
  setRefreshConfig: (config: RefreshConfig) => { success: boolean; errors: string[]; warnings: string[] };
  // NEW: Burst read action (Requirements 16.11-16.17)
  initiateBurstRead: (address: DecomposedAddress, length: number) => { success: boolean; error?: string };
  // NEW: Data bus animation actions (Requirements 25.2-25.3, 25.19-25.21)
  startDataBusAnimation: (direction: DataBusDirection, burstTotal: number) => void;
  updateDataBusProgress: (current: number) => void;
  stopDataBusAnimation: () => void;
}

export const createActions = (
  set: (partial: Partial<SimulationState> | ((state: SimulationState) => Partial<SimulationState>)) => void,
  get: () => SimulationState & SimulationActions
): Omit<SimulationActions, keyof StateHandlers> => ({
  play: () => {
    set({ isRunning: true, isPaused: false });
  },

  pause: () => {
    set({ isRunning: false, isPaused: true });
  },

  step: () => {
    get().advanceTick();
  },

  stepToNextEvent: () => {
    const state = get();
    const initialFsmState = state.fsmState;
    const initialLifecycleStep = state.currentLifecycleStep;

    // Check if refresh is due using the new automated refresh state
    const shouldHandleRefresh =
      state.fsmState === "IDLE" && 
      !state.pendingRequest && 
      state.tick >= state.refreshState.nextRefreshTick;

    if (shouldHandleRefresh) {
      // Refresh is now fully automated by the Memory Controller
      // Simply advance the tick to let processRefreshTick handle it
      handleRefreshInStepToNextEvent(get(), state);
      return;
    }

    advanceUntilStateChange(get, get().advanceTick, initialFsmState, initialLifecycleStep);
  },

  reset: () => {
    const currentState = get();
    // Preserve refresh configuration across reset (per Requirements 3.12-3.13)
    const preservedRefreshConfig = currentState.refreshConfig;
    
    set({
      ...initialState,
      memoryMatrix: createInitialMemoryMatrix(),
      hiddenRefresh: INITIAL_HIDDEN_REFRESH,
      // Reset CPU registers to initial state (Requirements: 25.16)
      cpuRegisters: [...INITIAL_CPU_REGISTERS] as typeof INITIAL_CPU_REGISTERS,
      // Preserve refresh configuration
      refreshConfig: preservedRefreshConfig,
      // Reset refresh state with nextRefreshTick based on config
      refreshState: {
        ...initialState.refreshState,
        nextRefreshTick: preservedRefreshConfig.distributedInterval,
        refreshTimer: preservedRefreshConfig.distributedInterval,
      },
      // Reset data bus animation state (Requirements: 25.21)
      dataBusAnimation: {
        isActive: false,
        direction: "IDLE",
        packets: [],
        burstProgress: { current: 0, total: 0 },
        isPulsing: false,
      },
    });
  },

  setSpeed: speed => {
    set({ speed });
  },

  setClockFrequency: clockFrequency => {
    set({ clockFrequency });
  },

  setFSMState: fsmState => {
    set(state => ({
      previousFsmState: state.fsmState,
      fsmState,
    }));
  },

  transitionFSM: () => {
    const state = get();
    const { fsmState } = state;

    // Note: Auto-refresh is now handled by processRefreshTick in advanceTick
    // The Memory Controller manages all refresh operations automatically
    dispatchStateHandler(get(), state, fsmState);
  },

  forceState: fsmState => {
    set(state => ({
      previousFsmState: state.fsmState,
      fsmState,
      currentWaitTicks: 0,
    }));
  },

  initiateRead: address => {
    const state = get();
    if (state.isRefreshing) {
      get().addError({ type: "REFRESH_COLLISION", message: "Blocked by Refresh", component: "CPU" });
      set({ cpuState: "STALLED" });
      return;
    }

    // Clear registers on read start (Requirements 2.1-2.6)
    // - Clear dataOutputRegister to 0 (Req 2.1)
    // - Clear lastReadData to null (Req 2.2)
    // - Clear burst read buffers / CPU registers (Req 2.3)
    set({
      pendingRequest: { type: "READ", address, burstLength: state.burstLength },
      currentAddress: address,
      addressRegister: address.fullAddress,
      columnAddressCounter: address.column,
      cpuState: "BUSY",
      currentLifecycleStep: "REQ_GEN",
      completedLifecycleSteps: [],
      activeComponents: ["CPU", "ADDRESS_REG"],
      activeWires: ["ADDRESS_BUS"],
      // Clear registers on read start (Requirements 2.1-2.3)
      dataOutputRegister: 0,
      lastReadData: null,
      cpuRegisters: [...INITIAL_CPU_REGISTERS] as typeof INITIAL_CPU_REGISTERS,
      // Start data bus animation for single read (Requirements 25.2, 25.19)
      dataBusAnimation: {
        isActive: true,
        direction: "MEMORY_TO_CPU",
        packets: [],
        burstProgress: { current: 0, total: 1 },
        isPulsing: true,
      },
    });
  },

  initiateWrite: (address, data) => {
    const state = get();
    if (state.isRefreshing) {
      get().addError({ type: "REFRESH_COLLISION", message: "Blocked by Refresh", component: "CPU" });
      set({ cpuState: "STALLED" });
      return;
    }

    set({
      pendingRequest: { type: "WRITE", address, data, burstLength: state.burstLength },
      currentAddress: address,
      addressRegister: address.fullAddress,
      columnAddressCounter: address.column,
      dataInputRegister: data,
      cpuState: "BUSY",
      currentLifecycleStep: "REQ_GEN",
      completedLifecycleSteps: [],
      activeComponents: ["CPU", "ADDRESS_REG", "DATA_INPUT_REG"],
      activeWires: ["ADDRESS_BUS", "DATA_BUS"],
    });
  },

  cancelOperation: () => {
    set({
      pendingRequest: null,
      cpuState: "IDLE",
      fsmState: "IDLE",
      currentLifecycleStep: null,
      completedLifecycleSteps: [],
      activeComponents: [],
      activeWires: [],
      isRefreshing: false,
      hiddenRefresh: INITIAL_HIDDEN_REFRESH,
      // Stop data bus animation on cancel (Requirements 25.21)
      dataBusAnimation: {
        isActive: false,
        direction: "IDLE",
        packets: [],
        burstProgress: { current: 0, total: 0 },
        isPulsing: false,
      },
    });
  },

  setAddress: address => {
    set({
      currentAddress: address,
      addressRegister: address.fullAddress,
    });
  },

  decomposeAddress,

  setTimingConfig: config => {
    set(state => ({
      timingConfig: { ...state.timingConfig, ...config },
    }));
  },

  setBurstLength: burstLength => {
    set({ burstLength });
  },

  setRefreshInterval: refreshInterval => {
    set(state => ({
      refreshInterval,
      nextRefreshTick: state.tick + refreshInterval,
    }));
  },

  advanceTick: () => {
    const state = get();
    const newTick = state.tick + 1;

    const sample: WaveformSample = {
      tick: newTick,
      CLK: (newTick % 2) as 0 | 1,
      RAS_N: state.controlSignals.RAS_N,
      CAS_N: state.controlSignals.CAS_N,
      WE_N: state.controlSignals.WE_N,
      CS_N: state.controlSignals.CS_N,
      ADDR: state.addressRegister,
      DATA: state.dataOutputRegister,
      READY: state.cpuState === "IDLE" ? 1 : 0,
      BUSY: state.cpuState === "BUSY" ? 1 : 0,
    };

    const waveformHistory = [...state.waveformHistory.slice(-500), sample];
    const currentWaitTicks = Math.max(0, state.currentWaitTicks - 1);

    // Update tick first
    set({
      tick: newTick,
      waveformHistory,
      currentWaitTicks,
    });

    // Process automated refresh logic (Memory Controller managed)
    // This handles refresh timer, scheduling, and execution
    const updatedState = get();
    const refreshUpdate = processRefreshTick(updatedState);
    if (refreshUpdate) {
      set(refreshUpdate);
    }

    // Only transition FSM if not in refresh-controlled state
    const currentState = get();
    if (!currentState.refreshState.isRefreshing) {
      get().transitionFSM();
    }
  },

  addError: error => {
    set(state => ({
      errors: [...state.errors, { ...error, tick: state.tick }],
      cpuState: "ERROR",
    }));
  },

  clearErrors: () => {
    set({ errors: [] });
  },

  setActiveComponents: activeComponents => {
    set({ activeComponents });
  },

  setActiveWires: activeWires => {
    set({ activeWires });
  },

  advanceLifecycle: () => {
    const state = get();
    if (state.currentLifecycleStep) {
      set({
        completedLifecycleSteps: [...state.completedLifecycleSteps, state.currentLifecycleStep],
      });
    }
  },

  readMemory: (bank, row, col) => {
    const state = get();
    return state.memoryMatrix[bank]?.[row]?.[col]?.value ?? 0;
  },

  /**
   * Sets refresh configuration (only when tick === 0).
   *
   * Requirements: 3.1-3.3, 3.10-3.13
   * - Configuration can only be changed when simulation is not running (tick === 0)
   * - Validates configuration before applying
   * - Returns validation result with errors and warnings
   */
  setRefreshConfig: (config: RefreshConfig) => {
    const state = get();

    // Only allow configuration changes when tick === 0 (Requirements 3.1-3.3)
    if (state.tick !== 0) {
      return {
        success: false,
        errors: ["Configuration can only be changed when simulation is reset (tick = 0)"],
        warnings: [],
      };
    }

    // Validate configuration (Requirements 3.9, 19.1-19.14)
    const validation = validateRefreshConfig(config);

    if (!validation.isValid) {
      return {
        success: false,
        errors: validation.errors,
        warnings: validation.warnings,
      };
    }

    // Apply valid configuration and create initial refresh state
    const newRefreshState = createInitialRefreshState(config);

    set({
      refreshConfig: config,
      refreshState: newRefreshState,
    });

    return {
      success: true,
      errors: [],
      warnings: validation.warnings,
    };
  },

  /**
   * Initiates a burst read operation.
   *
   * Requirements: 16.11-16.17
   * - Validates burst fits within row boundary
   * - Calculates total duration for refresh conflict prediction
   * - Blocks entire burst if refresh conflict detected
   * - Clears CPU registers before read (Requirements 2.1-2.6)
   * - Updates CPU registers sequentially (R0-R7) during burst (Requirements 25.5-25.11)
   */
  initiateBurstRead: (address: DecomposedAddress, length: number) => {
    const state = get();

    // Check if already in an operation
    if (state.fsmState !== "IDLE") {
      return {
        success: false,
        error: "Cannot initiate burst read: operation in progress",
      };
    }

    // Check if blocked by refresh (Requirements 8.1-8.6)
    if (state.isRefreshing) {
      get().addError({ type: "REFRESH_COLLISION", message: "BURST BLOCKED: REFRESH PRIORITY", component: "CPU" });
      set({ cpuState: "STALLED" });
      return {
        success: false,
        error: "BURST BLOCKED: REFRESH PRIORITY",
      };
    }

    // Validate burst read request (Requirements 16.11, 16.2-16.10)
    const validation = validateBurstRead(address, length);

    if (!validation.isValid) {
      return {
        success: false,
        error: validation.error,
      };
    }

    // Use adjusted length (may be reduced to fit row boundary)
    const adjustedLength = validation.adjustedLength;

    // Calculate total duration for refresh conflict prediction (Requirements 16.13-16.14)
    const operationDuration = calculateOperationDuration(
      "BURST_READ",
      adjustedLength,
      state.timingConfig
    );

    // Check for refresh conflict - block entire burst if conflict detected (Requirements 16.14-16.15)
    const wouldConflict = predictRefreshConflict(
      unsafeTick(state.tick),
      operationDuration,
      unsafeTick(state.refreshState.nextRefreshTick)
    );

    if (wouldConflict) {
      get().addError({ type: "REFRESH_COLLISION", message: "BURST BLOCKED: REFRESH PRIORITY", component: "CPU" });
      set({ cpuState: "STALLED" });
      return {
        success: false,
        error: "BURST BLOCKED: REFRESH PRIORITY",
      };
    }

    // Clear registers on burst read start (Requirements 2.1-2.6)
    // - Clear dataOutputRegister to 0 (Req 2.1)
    // - Clear lastReadData to null (Req 2.2)
    // - Clear burst read buffers / CPU registers (Req 2.3)
    set({
      pendingRequest: { type: "READ", address, burstLength: adjustedLength },
      currentAddress: address,
      addressRegister: address.fullAddress,
      columnAddressCounter: address.column,
      burstLength: adjustedLength,
      burstCounter: 0,
      cpuState: "BUSY",
      currentLifecycleStep: "REQ_GEN",
      completedLifecycleSteps: [],
      activeComponents: ["CPU", "ADDRESS_REG"],
      activeWires: ["ADDRESS_BUS"],
      // Clear registers on burst read start (Requirements 2.1-2.3)
      dataOutputRegister: 0,
      lastReadData: null,
      cpuRegisters: [...INITIAL_CPU_REGISTERS] as typeof INITIAL_CPU_REGISTERS,
      // Start data bus animation for burst read (Requirements 25.2-25.3, 25.19-25.21)
      dataBusAnimation: {
        isActive: true,
        direction: "MEMORY_TO_CPU",
        packets: [],
        burstProgress: { current: 0, total: adjustedLength },
        isPulsing: true,
      },
    });

    return {
      success: true,
    };
  },

  /**
   * Starts data bus animation with specified direction and burst total.
   * Requirements: 25.2-25.3, 25.19-25.21
   */
  startDataBusAnimation: (direction: DataBusDirection, burstTotal: number) => {
    set({
      dataBusAnimation: {
        isActive: true,
        direction,
        packets: [],
        burstProgress: { current: 0, total: burstTotal },
        isPulsing: true,
      },
    });
  },

  /**
   * Updates data bus animation progress during burst operations.
   * Requirements: 25.14, 25.19-25.21
   */
  updateDataBusProgress: (current: number) => {
    set(state => ({
      dataBusAnimation: {
        ...state.dataBusAnimation,
        burstProgress: {
          ...state.dataBusAnimation.burstProgress,
          current,
        },
      },
    }));
  },

  /**
   * Stops data bus animation and resets to idle state.
   * Requirements: 25.21
   */
  stopDataBusAnimation: () => {
    set({
      dataBusAnimation: {
        isActive: false,
        direction: "IDLE",
        packets: [],
        burstProgress: { current: 0, total: 0 },
        isPulsing: false,
      },
    });
  },
});
