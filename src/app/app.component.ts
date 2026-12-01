import { CommonModule } from '@angular/common';
import { Component, HostListener, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import type {
  DecomposedAddress,
  FSMState,
  MemoryCell,
  RefreshConfig,
  SignalLevel,
  UIState,
  WaveformSample,
} from '@/src/lib/types';
import {
  calculateMaxBurstLength,
  DEFAULT_REFRESH_CONFIG,
} from '@/src/lib/types';
import { calculateRefreshTimings, validateRefreshConfig } from '@/src/store/simulation-store/refresh-config';
import { SimulationStoreService } from './services/simulation-store.service';
import { UiStoreService } from './services/ui-store.service';

interface MemoryCellView {
  row: number;
  column: number;
  value: number;
  charged: boolean;
}

interface SignalDefinition {
  key: keyof WaveformSample;
  label: string;
  color: string;
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent implements OnInit, OnDestroy {
  readonly state$ = this.simulation.state$;
  readonly ui$ = this.uiStore.state$;
  current = this.simulation.snapshot;
  ui = this.uiStore.snapshot;

  selectedBank = 0;
  selectedRow = 0;
  selectedColumn = 0;
  selectedData = 0x55;
  selectedBurstLength = 4;
  clockSelection = '100';
  speedSelection = '1';
  burstSelection = '4';
  casSelection = '2';

  isRefreshDialogOpen = false;
  draftRefreshConfig: RefreshConfig = { ...DEFAULT_REFRESH_CONFIG };
  refreshErrors: string[] = [];
  refreshWarnings: string[] = [];
  refreshSaveMessage = '';
  tooltipText = '';
  private subscriptions = new Subscription();
  private loopId: number | null = null;
  private loopKey = '';
  private resizeMode: 'left' | 'bottom' | null = null;
  private resizeStart = { x: 0, y: 0, leftWidth: 0, bottomHeight: 0 };
  canvasDragging = false;
  private dragStart = { x: 0, y: 0 };

  readonly clockOptions = [100, 133, 166];
  readonly speedOptions = [0.5, 1, 2, 5, 10];
  readonly burstOptions = [1, 2, 4, 8];
  readonly casOptions = [2, 3, 4];
  readonly banks = [0, 1, 2, 3];
  readonly quickAddresses = [0x000, 0x010, 0x020, 0x040, 0x080, 0x100, 0x155, 0x3ff];
  readonly dataPatterns = [
    { label: '00', value: 0x00 },
    { label: 'FF', value: 0xff },
    { label: 'AA', value: 0xaa },
    { label: '55', value: 0x55 },
  ];
  readonly readSteps = [
    { key: 'REQ_GEN', label: 'Request', code: 'REQ' },
    { key: 'ADDR_LATCH', label: 'Address Latch', code: 'LAT' },
    { key: 'ROW_MUX', label: 'Row Mux', code: 'MUX' },
    { key: 'RAS_ASSERT', label: 'RAS Assert', code: 'RAS' },
    { key: 'CELL_ACCESS', label: 'Cell Access', code: 'CEL' },
    { key: 'SENSE_AMP', label: 'Sense Amplifier', code: 'AMP' },
    { key: 'COL_LOAD', label: 'Column Load', code: 'COL' },
    { key: 'CAS_ASSERT', label: 'CAS Assert', code: 'CAS' },
    { key: 'DATA_LATCH', label: 'Data Latch', code: 'DAT' },
    { key: 'BUS_DRIVE', label: 'Bus Drive', code: 'BUS' },
  ];
  readonly writeSteps = [
    { key: 'REQ_GEN', label: 'Request', code: 'REQ' },
    { key: 'DATA_LATCH', label: 'Data Latch', code: 'LAT' },
    { key: 'RAS_ASSERT', label: 'RAS Assert', code: 'RAS' },
    { key: 'WE_ASSERT', label: 'Write Enable', code: 'WE' },
    { key: 'COL_GATE', label: 'Column Gate', code: 'COL' },
    { key: 'OVERWRITE', label: 'Overwrite', code: 'OVR' },
    { key: 'CELL_CHARGE', label: 'Cell Charge', code: 'CHG' },
  ];
  readonly waveformSignals: SignalDefinition[] = [
    { key: 'CLK', label: 'CLK', color: '#22c55e' },
    { key: 'RAS_N', label: 'RAS_N', color: '#f87171' },
    { key: 'CAS_N', label: 'CAS_N', color: '#fb923c' },
    { key: 'WE_N', label: 'WE_N', color: '#facc15' },
    { key: 'CS_N', label: 'CS_N', color: '#a78bfa' },
    { key: 'READY', label: 'READY', color: '#34d399' },
    { key: 'BUSY', label: 'BUSY', color: '#f472b6' },
  ];

  constructor(
    readonly simulation: SimulationStoreService,
    readonly uiStore: UiStoreService,
  ) {}

  ngOnInit(): void {
    this.subscriptions.add(this.simulation.state$.subscribe(state => {
      this.current = state;
      this.syncSimulationLoop();
    }));
    this.subscriptions.add(this.uiStore.state$.subscribe(state => {
      this.ui = state;
      document.documentElement.dataset['theme'] = state.theme;
    }));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.stopSimulationLoop();
  }

  private syncSimulationLoop(): void {
    const nextKey = `${this.current.isRunning}:${this.current.speed}`;
    if (nextKey === this.loopKey) return;
    this.loopKey = nextKey;
    this.stopSimulationLoop();
    if (this.current.isRunning) {
      const delay = Math.max(8, 100 / Math.max(0.25, this.current.speed));
      this.loopId = window.setInterval(() => this.simulation.snapshot.advanceTick(), delay);
    }
  }

  private stopSimulationLoop(): void {
    if (this.loopId !== null) {
      window.clearInterval(this.loopId);
      this.loopId = null;
    }
  }

  @HostListener('window:keydown', ['$event'])
  onGlobalKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Control') this.uiStore.setIsCtrlPressed(true);
    if (event.code === 'Space' && !(event.target instanceof HTMLInputElement)) {
      event.preventDefault();
      this.current.isRunning ? this.simulation.snapshot.pause() : this.simulation.snapshot.play();
    }
    if (event.key === 'ArrowRight' && !(event.target instanceof HTMLInputElement)) {
      if (!this.current.isRunning) this.simulation.snapshot.step();
    }
  }

  @HostListener('window:keyup', ['$event'])
  onGlobalKeyUp(event: KeyboardEvent): void {
    if (event.key === 'Control') this.uiStore.setIsCtrlPressed(false);
  }

  @HostListener('window:mouseup')
  onGlobalMouseUp(): void {
    this.resizeMode = null;
    this.canvasDragging = false;
  }

  onPlayPause(): void {
    this.current.isRunning ? this.simulation.snapshot.pause() : this.simulation.snapshot.play();
  }

  setClock(value: string): void {
    this.clockSelection = value;
    this.simulation.snapshot.setClockFrequency(Number(value));
  }

  setSpeed(value: string): void {
    this.speedSelection = value;
    this.simulation.snapshot.setSpeed(Number(value));
  }

  setBurst(value: string): void {
    this.burstSelection = value;
    this.selectedBurstLength = Number(value);
    this.simulation.snapshot.setBurstLength(Number(value));
  }

  setCas(value: string): void {
    this.casSelection = value;
    this.simulation.snapshot.setTimingConfig({ CL: Number(value) });
  }

  setBank(bank: number): void { this.selectedBank = bank; }
  setRow(value: number | string): void { this.selectedRow = this.clamp(Number(value), 0, 15); }
  setColumn(value: number | string): void {
    this.selectedColumn = this.clamp(Number(value), 0, 15);
    const max = calculateMaxBurstLength(this.selectedColumn);
    this.selectedBurstLength = Math.min(this.selectedBurstLength, Math.max(1, max));
  }
  setData(value: number | string): void { this.selectedData = this.clamp(Number(value), 0, 255); }
  setBurstLength(value: number | string): void {
    const max = this.maxBurstLength;
    this.selectedBurstLength = this.clamp(Number(value), 1, Math.max(1, max));
  }

  get maxBurstLength(): number { return calculateMaxBurstLength(this.selectedColumn); }
  get burstDisabled(): boolean { return this.maxBurstLength === 0; }

  read(): void { this.simulation.snapshot.initiateRead(this.selectedAddress()); }
  write(): void { this.simulation.snapshot.initiateWrite(this.selectedAddress(), this.selectedData); }
  burstRead(): void {
    const result = this.simulation.snapshot.initiateBurstRead(this.selectedAddress(), this.selectedBurstLength);
    if (!result.success && result.error) this.tooltipText = result.error;
  }

  randomAccess(): void {
    const address = window.crypto.getRandomValues(new Uint16Array(1))[0] & 0x3ff;
    const decoded = this.simulation.snapshot.decomposeAddress(address);
    this.applyAddress(decoded);
    const random = window.crypto.getRandomValues(new Uint8Array(1))[0];
    if (random > 127) this.simulation.snapshot.initiateRead(decoded);
    else this.simulation.snapshot.initiateWrite(decoded, window.crypto.getRandomValues(new Uint8Array(1))[0]);
  }

  selectQuickAddress(address: number): void {
    this.applyAddress(this.simulation.snapshot.decomposeAddress(address));
  }

  selectMemoryCell(row: number, column: number): void {
    this.selectedRow = row;
    this.selectedColumn = column;
  }

  private applyAddress(address: DecomposedAddress): void {
    this.selectedBank = address.bank;
    this.selectedRow = address.row;
    this.selectedColumn = address.column;
  }

  linearAddress(): number { return (this.selectedBank << 8) | (this.selectedRow << 4) | this.selectedColumn; }

  private selectedAddress(): DecomposedAddress {
    return {
      bank: this.selectedBank,
      row: this.selectedRow,
      column: this.selectedColumn,
      fullAddress: (this.selectedBank << 8) | (this.selectedRow << 4) | this.selectedColumn,
    };
  }

  get selectedBankCells(): MemoryCellView[] {
    const bank: MemoryCell[][] | undefined = this.current.memoryMatrix[this.selectedBank];
    if (!bank) return [];
    return bank.flatMap((row, rowIndex) => row.map((cell, columnIndex) => ({
      row: rowIndex,
      column: columnIndex,
      value: cell.value,
      charged: cell.charged,
    })));
  }

  get refreshInterval(): number {
    return this.current.refreshConfig.scheduleMethod === 'DISTRIBUTED'
      ? this.current.refreshConfig.distributedInterval
      : this.current.refreshConfig.burstPeriod;
  }

  get lifecycleSteps(): readonly { key: string; label: string; code: string }[] {
    return this.current.pendingRequest?.type === 'WRITE' || this.current.fsmState === 'WRITE'
      ? this.writeSteps
      : this.readSteps;
  }

  get currentStepIndex(): number {
    return this.lifecycleSteps.findIndex(step => step.key === this.current.currentLifecycleStep);
  }

  get visibleWaveform(): WaveformSample[] { return this.current.waveformHistory.slice(-90); }

  get waveWidth(): number { return Math.max(720, this.visibleWaveform.length * 12); }

  getSignalPath(key: keyof WaveformSample): string {
    const samples = this.visibleWaveform;
    if (!samples.length) return '';
    const yFor = (value: SignalLevel): number => value === 1 ? 5 : value === 0 ? 19 : 12;
    let path = `M 0 ${yFor(samples[0][key] as SignalLevel)}`;
    samples.forEach((sample, index) => {
      const x = index * 12;
      const nextY = yFor(sample[key] as SignalLevel);
      path += ` H ${x + 6} V ${nextY} H ${x + 12}`;
    });
    return path;
  }

  getSignalLevel(key: 'RAS_N' | 'CAS_N' | 'WE_N' | 'CS_N'): string {
    const value = this.current.controlSignals[key];
    return value === 'Z' ? 'Z' : value === 1 ? 'HIGH' : 'LOW';
  }

  getSignalClass(key: 'RAS_N' | 'CAS_N' | 'WE_N' | 'CS_N'): string {
    const value = this.current.controlSignals[key];
    return value === 0 ? 'signal-low' : value === 'Z' ? 'signal-z' : 'signal-high';
  }

  openComponent(id: string): void {
    this.uiStore.setSelectedComponent(id);
  }

  componentDescription(id: string): string {
    const descriptions: Record<string, string> = {
      CPU: 'Generates memory read and write requests, places addresses and write data on the buses, and receives returned data.',
      CONTROLLER: 'Coordinates SDRAM operations through the finite-state machine, timing parameters, and control signals.',
      MEMORY: 'A 4-bank SDRAM array containing 16 rows and 16 columns in each bank (1,024 bytes total).',
      ADDRESS_REG: 'Captures the incoming address and separates it into bank, row, and column fields.',
      FSM: 'Controls the IDLE, PRECHARGE, ACTIVE, READ, WRITE, and REFRESH transitions.',
      REFRESH_COUNTER: 'Schedules row refreshes so that DRAM capacitor charge is maintained.',
      SENSE_AMPS: 'Amplifies small bit-line voltage differences and temporarily holds an activated row.',
      ROW_DECODER: 'Selects the requested row inside the chosen memory bank.',
      COLUMN_DECODER: 'Selects the requested column from the activated row buffer.',
      DATA_INPUT_REG: 'Holds write data stable while the controller performs the write sequence.',
      DATA_OUTPUT_REG: 'Latches memory data before it is driven back to the CPU.',
    };
    return descriptions[id] ?? 'Interactive SDRAM simulator component. Hold Ctrl and select a block to inspect it.';
  }

  activeComponent(id: string): boolean { return this.current.activeComponents.includes(id); }
  activeWire(id: string): boolean { return this.current.activeWires.includes(id); }

  startLeftResize(event: MouseEvent): void {
    event.preventDefault();
    this.resizeMode = 'left';
    this.resizeStart = { x: event.clientX, y: event.clientY, leftWidth: this.ui.leftPanelWidth, bottomHeight: this.ui.bottomPanelHeight };
  }

  startBottomResize(event: MouseEvent): void {
    event.preventDefault();
    this.resizeMode = 'bottom';
    this.resizeStart = { x: event.clientX, y: event.clientY, leftWidth: this.ui.leftPanelWidth, bottomHeight: this.ui.bottomPanelHeight };
  }

  @HostListener('window:mousemove', ['$event'])
  onWindowMouseMove(event: MouseEvent): void {
    if (this.resizeMode === 'left') {
      this.uiStore.setLeftPanelWidth(this.resizeStart.leftWidth + event.clientX - this.resizeStart.x);
    } else if (this.resizeMode === 'bottom') {
      this.uiStore.setBottomPanelHeight(this.resizeStart.bottomHeight + this.resizeStart.y - event.clientY);
    }
    if (this.canvasDragging) {
      this.uiStore.setPanOffset({
        x: event.clientX - this.dragStart.x,
        y: event.clientY - this.dragStart.y,
      });
    }
  }

  startCanvasDrag(event: MouseEvent): void {
    if (event.button !== 0 || this.ui.isCtrlPressed) return;
    this.canvasDragging = true;
    this.dragStart = {
      x: event.clientX - this.ui.panOffset.x,
      y: event.clientY - this.ui.panOffset.y,
    };
  }

  onCanvasWheel(event: WheelEvent): void {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      event.deltaY < 0 ? this.uiStore.zoomIn() : this.uiStore.zoomOut();
    }
  }

  openRefreshDialog(): void {
    this.draftRefreshConfig = { ...this.current.refreshConfig };
    this.refreshErrors = [];
    this.refreshWarnings = [];
    this.refreshSaveMessage = '';
    this.isRefreshDialogOpen = true;
  }

  updateRefreshConfig<K extends keyof RefreshConfig>(key: K, value: RefreshConfig[K]): void {
    this.draftRefreshConfig = { ...this.draftRefreshConfig, [key]: value };
    const validation = validateRefreshConfig(this.draftRefreshConfig);
    this.refreshErrors = validation.errors;
    this.refreshWarnings = validation.warnings;
  }

  saveRefreshConfig(): void {
    const result = this.simulation.snapshot.setRefreshConfig({ ...this.draftRefreshConfig });
    this.refreshErrors = result.errors;
    this.refreshWarnings = result.warnings;
    if (result.success) {
      this.refreshSaveMessage = 'Refresh configuration saved.';
      this.isRefreshDialogOpen = false;
    }
  }

  get refreshTimings() { return calculateRefreshTimings(this.draftRefreshConfig); }

  trackCell(_index: number, cell: MemoryCellView): string { return `${cell.row}-${cell.column}`; }
  trackSignal(_index: number, signal: SignalDefinition): string { return signal.label; }
  trackStep(_index: number, step: { key: string }): string { return step.key; }
  toHex(value: number, digits = 2): string { return value.toString(16).toUpperCase().padStart(digits, '0'); }
  randomByte(): number { return window.crypto.getRandomValues(new Uint8Array(1))[0]; }
  registerRowOffset(index: number): number { return index < 4 ? 0 : 43; }
  signalRowOffset(index: number): number { return index < 2 ? 0 : 42; }
  clamp(value: number, min: number, max: number): number { return Math.max(min, Math.min(max, value)); }
  get fsmStates(): FSMState[] { return ['IDLE', 'PRECHARGE', 'ACTIVE', 'READ', 'WRITE', 'BURST_READ', 'BURST_WRITE', 'REFRESH', 'HIDDEN_REFRESH']; }
  get selectedMemoryValue(): number { return this.current.memoryMatrix[this.selectedBank]?.[this.selectedRow]?.[this.selectedColumn]?.value ?? 0; }
  get refreshProgress(): number {
    const total = Math.max(1, this.current.refreshState.burstTotalRows);
    return Math.min(100, (this.current.refreshState.burstRowsCompleted / total) * 100);
  }
  get isWriteOperation(): boolean { return this.current.pendingRequest?.type === 'WRITE' || this.current.fsmState === 'WRITE'; }
  get showMainCircuit(): boolean { return this.ui.viewMode === 'standard' || this.ui.viewMode === 'circuit'; }
  get isMemoryActive(): boolean { return this.activeComponent('MEMORY') || this.current.refreshState.isRefreshing; }
}
