// Raw player input: tracks which movement keys are currently held. Action
// resolution (what a move/click actually does) lives in systems/player-actions.ts.
import type { Dir, GameState } from '../types/types';
import { clearAttackTarget } from '../state/state';

const keys: Record<string, boolean> = {};
const MOVE_KEYS = [
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'w',
  'a',
  's',
  'd',
  'W',
  'A',
  'S',
  'D',
];

function releaseAllKeys(): void {
  for (const key in keys) keys[key] = false;
}

export function setupPlayerInput(state: GameState): void {
  // a keyup that happens while another window has focus never reaches us
  window.addEventListener('blur', releaseAllKeys);
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement) return; // typing a seed
    // browser shortcut, not movement — macOS also swallows the keyup of any
    // key released while Cmd is down
    if (e.ctrlKey || e.metaKey) {
      releaseAllKeys();
      return;
    }
    if (MOVE_KEYS.includes(e.key)) {
      e.preventDefault();
      state.player.path = [];
      state.player.pendingAction = null;
      clearAttackTarget(state.player);
    }
    keys[e.key.toLowerCase()] = true;
  });
  window.addEventListener('keyup', (e) => {
    keys[e.key.toLowerCase()] = false;
  });
}

export function heldDir(): Dir | null {
  if (keys['arrowup'] || keys['w']) return 'up';
  if (keys['arrowdown'] || keys['s']) return 'down';
  if (keys['arrowleft'] || keys['a']) return 'left';
  if (keys['arrowright'] || keys['d']) return 'right';
  return null;
}
