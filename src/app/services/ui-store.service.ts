import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import type { UIState } from '@/src/lib/types';

const initialState: UIState = {
  theme: 'dark',
  viewMode: 'standard',
  showBottomPanel: true,
  bottomPanelHeight: 210,
  leftPanelCollapsed: false,
  leftPanelWidth: 285,
  zoomLevel: 100,
  panOffset: { x: 0, y: 0 },
  selectedComponent: null,
  highlightedSignal: null,
  transitionMode: 'auto',
  bottomPanelTab: 'waveform',
  isCtrlPressed: false,
};

@Injectable({ providedIn: 'root' })
export class UiStoreService {
  private readonly subject = new BehaviorSubject<UIState>(initialState);
  readonly state$ = this.subject.asObservable();

  get snapshot(): UIState { return this.subject.value; }

  private patch(value: Partial<UIState>): void {
    this.subject.next({ ...this.snapshot, ...value });
  }

  setTheme(theme: UIState['theme']): void { this.patch({ theme }); }
  toggleTheme(): void { this.patch({ theme: this.snapshot.theme === 'dark' ? 'light' : 'dark' }); }
  setViewMode(viewMode: UIState['viewMode']): void { this.patch({ viewMode }); }
  toggleBottomPanel(): void { this.patch({ showBottomPanel: !this.snapshot.showBottomPanel }); }
  setBottomPanelHeight(height: number): void { this.patch({ bottomPanelHeight: Math.max(110, Math.min(430, height)) }); }
  toggleLeftPanel(): void { this.patch({ leftPanelCollapsed: !this.snapshot.leftPanelCollapsed }); }
  setLeftPanelWidth(width: number): void { this.patch({ leftPanelWidth: Math.max(220, Math.min(460, width)) }); }
  setZoomLevel(level: number): void { this.patch({ zoomLevel: Math.max(25, Math.min(400, level)) }); }
  zoomIn(): void { this.setZoomLevel(this.snapshot.zoomLevel + 25); }
  zoomOut(): void { this.setZoomLevel(this.snapshot.zoomLevel - 25); }
  resetZoom(): void { this.patch({ zoomLevel: 100, panOffset: { x: 0, y: 0 } }); }
  setPanOffset(panOffset: { x: number; y: number }): void { this.patch({ panOffset }); }
  setSelectedComponent(selectedComponent: string | null): void { this.patch({ selectedComponent }); }
  setHighlightedSignal(highlightedSignal: string | null): void { this.patch({ highlightedSignal }); }
  setBottomPanelTab(bottomPanelTab: UIState['bottomPanelTab']): void { this.patch({ bottomPanelTab }); }
  setIsCtrlPressed(isCtrlPressed: boolean): void { this.patch({ isCtrlPressed }); }
}
