import type { SimulationState, CPURegisters } from "@/src/lib/types";
import {
  transitionToHiddenRefresh,
  transitionToIdle,
  transitionToReadOrWrite,
  transitionToPrecharge,
  transitionToActive,
  processHiddenRefreshCycle,
  completeHiddenRefresh,
  transitionFromPrechargeToActive,
  transitionFromActiveToReadOrWrite,
  processBurstRead,
  processBurstWrite,
  completeRefresh,
  updateMemoryCell,
  readMemoryData,
} from "./helpers";

export interface StateHandlers {
  handleIdleState: (state: SimulationState) => void;
  handlePrechargeState: (state: SimulationState) => void;
  handleActiveState: (state: SimulationState) => void;
  handleReadComplete: (state: SimulationState, data: number) => void;
  handleWriteComplete: (state: SimulationState) => void;
  handleReadState: (state: SimulationState) => void;
  handleWriteState: (state: SimulationState) => void;
  handleHiddenRefreshState: (state: SimulationState) => void;
  handleRefreshState: (state: SimulationState) => void;
  writeMemory: (bank: number, row: number, col: number, value: number) => void;
}

export const createStateHandlers = (
  set: (partial: Partial<SimulationState> | ((state: SimulationState) => Partial<SimulationState>)) => void,
  get: () => SimulationState & StateHandlers
): StateHandlers => ({
  handleIdleState: (state: SimulationState) => {
    const { pendingRequest, banks, timingConfig, isRefreshing } = state;
    if (!pendingRequest || isRefreshing) return;

    const bank = banks[pendingRequest.address.bank];

    if (bank.activeRow === pendingRequest.address.row) {
      transitionToReadOrWrite(set, pendingRequest, timingConfig);
    } else if (bank.activeRow !== null) {
      transitionToPrecharge(set, timingConfig);
    } else {
      transitionToActive(set, timingConfig);
    }
  },

  handlePrechargeState: (state: SimulationState) => {
    if (state.currentWaitTicks > 0) return;
    transitionFromPrechargeToActive(set, state);
  },

  handleActiveState: (state: SimulationState) => {
    if (state.currentWaitTicks > 0 || !state.pendingRequest) return;
    transitionFromActiveToReadOrWrite(set, state);
  },

  handleReadComplete: (state: SimulationState, data: number) => {
    // Check if hidden refresh should occur based on new refresh configuration
    // Hidden refresh is triggered when triggerMethod is HIDDEN and refresh is due
    const shouldRefresh = 
      state.refreshConfig.triggerMethod === "HIDDEN" && 
      state.tick >= state.refreshState.nextRefreshTick;

    // Update CPU register with final read data (Requirements 2.7-2.10, 25.4-25.11)
    // burstCounter indicates which register to update (0-7)
    const registerIndex = state.burstCounter;
    const newCpuRegisters = [...state.cpuRegisters] as CPURegisters;
    
    // Only update if within valid register range (0-7)
    if (registerIndex >= 0 && registerIndex < 8) {
      newCpuRegisters[registerIndex] = data;
    }

    if (shouldRefresh) {
      transitionToHiddenRefresh(set, state, {
        priorReadDataValid: true,
        priorReadData: data,
        currentLifecycleStep: "BUS_DRIVE",
        activeComponents: ["REFRESH_COUNTER", "SENSE_AMPS", "DATA_OUTPUT_REG"],
        activeWires: ["DATA_BUS"],
        dataOutputRegister: data,
        lastReadData: data,
        cpuRegisters: newCpuRegisters,
      });
    } else {
      transitionToIdle(set, {
        currentLifecycleStep: "BUS_DRIVE",
        dataOutputRegister: data,
        lastReadData: data,
        cpuRegisters: newCpuRegisters,
      });
    }
  },

  handleWriteComplete: (state: SimulationState) => {
    // Check if hidden refresh should occur based on new refresh configuration
    // Hidden refresh is triggered when triggerMethod is HIDDEN and refresh is due
    const shouldRefresh = 
      state.refreshConfig.triggerMethod === "HIDDEN" && 
      state.tick >= state.refreshState.nextRefreshTick;

    if (shouldRefresh) {
      transitionToHiddenRefresh(set, state, {
        priorReadDataValid: false,
        priorReadData: null,
        currentLifecycleStep: null,
        activeComponents: ["REFRESH_COUNTER", "SENSE_AMPS", "MEMORY_ARRAY"],
        activeWires: [],
      });
    } else {
      transitionToIdle(set, {
        currentLifecycleStep: null,
      });
    }
  },

  handleReadState: (state: SimulationState) => {
    if (state.currentWaitTicks > 0) return;

    const data = readMemoryData(state);

    if (state.burstCounter < state.burstLength - 1) {
      processBurstRead(set, state, data);
    } else {
      get().handleReadComplete(state, data);
    }
  },

  handleWriteState: (state: SimulationState) => {
    if (state.currentWaitTicks > 0 || !state.pendingRequest) return;

    const bank = state.currentAddress?.bank ?? 0;
    const row = state.currentAddress?.row ?? 0;
    const col = state.columnAddressCounter & 0xF; // Wrap at 16 using bitwise AND
    get().writeMemory(bank, row, col, state.pendingRequest.data ?? 0);

    if (state.burstCounter < state.burstLength - 1) {
      processBurstWrite(set, state);
    } else {
      get().handleWriteComplete(state);
    }
  },

  handleHiddenRefreshState: (state: SimulationState) => {
    if (state.currentWaitTicks > 0) return;

    const { hiddenRefresh, refreshRowCounter, memoryMatrix } = state;

    if (hiddenRefresh.cyclesRemaining > 0) {
      processHiddenRefreshCycle(set, state, hiddenRefresh, refreshRowCounter, memoryMatrix);
    } else {
      completeHiddenRefresh(set, state);
    }
  },

  handleRefreshState: (state: SimulationState) => {
    if (state.currentWaitTicks > 0) return;
    completeRefresh(set, state);
  },

  writeMemory: (bank, row, col, value) => {
    updateMemoryCell(set, bank, row, col, value);
  },
});
