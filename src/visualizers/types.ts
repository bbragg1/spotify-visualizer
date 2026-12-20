import type { Color, Object3D } from 'three';
import type { AudioFrame } from '../audio/bands';

/**
 * A visualization mode. Add new ones by implementing this and registering
 * them in main.ts.
 */
export interface Visualizer {
  readonly name: string;
  /** Root object; the spin controller rotates it. */
  readonly object: Object3D;
  update(frame: AudioFrame, dt: number, time: number): void;
  /** Album palette: up to N colors with weights (how much of the sphere each covers). */
  setColors(colors: readonly Color[], weights: ArrayLike<number>): void;
  /** Return true if the key was handled. */
  onKey?(key: string): boolean;
  /** Short status for the UI, e.g. the current line style. */
  describe?(): string;
  dispose(): void;
}
