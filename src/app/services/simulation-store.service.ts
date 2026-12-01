import { Injectable } from '@angular/core';
import { BehaviorSubject, type Observable } from 'rxjs';
import type { SimulationState } from '@/src/lib/types';
import { initialState } from '@/src/store/simulation-store/initial-state';
import { createActions, type SimulationActions } from '@/src/store/simulation-store/actions';
import { createStateHandlers } from '@/src/store/simulation-store/state-handlers';

type SimulationStore = SimulationState & SimulationActions;

/**
 * Angular adapter around the original SDRAM simulation engine.
 * The FSM, timing, bank, burst and refresh algorithms are kept in the
 * source engine and published to Angular through a BehaviorSubject.
 */
@Injectable({ providedIn: 'root' })
export class SimulationStoreService {
  private readonly subject: BehaviorSubject<SimulationStore>;
  readonly state$: Observable<SimulationStore>;

  constructor() {
    let storeSubject: BehaviorSubject<SimulationStore>;

    const get = (): SimulationStore => storeSubject.value;
    const set = (
      partial: Partial<SimulationState> | ((state: SimulationState) => Partial<SimulationState>),
    ): void => {
      const current = storeSubject.value;
      const patch = typeof partial === 'function' ? partial(current) : partial;
      storeSubject.next({ ...current, ...patch });
    };

    const handlers = createStateHandlers(set, get);
    const actions = createActions(set, get);
    storeSubject = new BehaviorSubject<SimulationStore>({
      ...initialState,
      ...handlers,
      ...actions,
    });

    this.subject = storeSubject;
    this.state$ = this.subject.asObservable();
  }

  get snapshot(): SimulationStore {
    return this.subject.value;
  }
}
