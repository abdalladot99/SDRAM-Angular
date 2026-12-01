import type { SimulationState } from "@/src/lib/types";
import { DEFAULT_REFRESH_CONFIG, INITIAL_REFRESH_STATE, INITIAL_CPU_REGISTERS, INITIAL_DATA_BUS_ANIMATION } from "@/src/lib/types";
import { DEFAULT_TIMING, INITIAL_HIDDEN_REFRESH } from "./constants";
import { createInitialMemoryMatrix } from "./utils";

export const initialState: SimulationState = {
  tick: 0,
  clockFrequency: 100,
  speed: 1,
  isRunning: false,
  isPaused: true,
  fsmState: "IDLE",
  previousFsmState: "IDLE",
  cpuState: "IDLE",
  // CPU Registers (R0-R7) for burst read operations (Requirements: 25.1, 25.15, 25.16)
  cpuRegisters: [...INITIAL_CPU_REGISTERS] as typeof INITIAL_CPU_REGISTERS,
  controlSignals: {
    RAS_N: 1,
    CAS_N: 1,
    WE_N: 1,
    CS_N: 1,
  },
  currentAddress: null,
  addressRegister: 0,
  rowAddressLatch: 0,
  columnAddressCounter: 0,
  dataInputRegister: 0,
  dataOutputRegister: 0,
  lastReadData: null,
  banks: [
    { id: 0, activeRow: null, isActive: false },
    { id: 1, activeRow: null, isActive: false },
    { id: 2, activeRow: null, isActive: false },
    { id: 3, activeRow: null, isActive: false },
  ],
  memoryMatrix: createInitialMemoryMatrix(),
  refreshCounter: 0,
  refreshInterval: 156,
  isRefreshing: false,
  nextRefreshTick: 156,
  hiddenRefresh: INITIAL_HIDDEN_REFRESH,
  refreshRowCounter: 0,
  // Automated Refresh Configuration (Memory Controller managed)
  refreshConfig: { ...DEFAULT_REFRESH_CONFIG },
  refreshState: { ...INITIAL_REFRESH_STATE },
  timingConfig: DEFAULT_TIMING,
  currentWaitTicks: 0,
  burstLength: 4,
  burstCounter: 0,
  pendingRequest: null,
  currentLifecycleStep: null,
  completedLifecycleSteps: [],
  waveformHistory: [],
  errors: [],
  activeComponents: [],
  activeWires: [],
  // Data Bus Animation State (Requirements: 25.2-25.3, 25.19-25.21)
  dataBusAnimation: { ...INITIAL_DATA_BUS_ANIMATION },
};
