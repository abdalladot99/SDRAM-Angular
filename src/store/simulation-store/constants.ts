import type { TimingConfig, HiddenRefreshState } from "@/src/lib/types";

export const DEFAULT_TIMING: TimingConfig = {
  tCK: 1,
  tRCD: 2,
  CL: 2,
  tRP: 2,
  tRFC: 5,
  tWR: 2,
};

export const INITIAL_HIDDEN_REFRESH: HiddenRefreshState = {
  isActive: false,
  cyclesRemaining: 0,
  rowsRefreshed: 0,
  priorReadDataValid: false,
  priorReadData: null,
};
