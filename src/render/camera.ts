// Viewport/zoom/camera math: how many tiles are visible, how the canvas is
// sized on screen, and converting between screen pixels and world tiles.
import type { GameState, Point } from '../types/types';
import {
  DEFAULT_ZOOM_INDEX,
  MAP_H,
  MAP_W,
  TILE,
  ZOOM_LEVELS,
} from '../constants';

export function applyZoom(state: GameState, index: number): void {
  state.zoomIndex = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, index));
  fitCanvasDisplaySize(state);
}

// screen pixels per art pixel. Whole numbers keep the art sharp, so a zoom
// level shows about as many tiles as ZOOM_LEVELS asks for, and each level gets
// its own number. Below 1 there is no sharp option: then it's the exact size.
function pixelScale(zoomIndex: number, side: number): number {
  const exact = (index: number) => side / (ZOOM_LEVELS[index].vpw * TILE);
  let scale = Math.max(1, Math.round(exact(DEFAULT_ZOOM_INDEX)));
  for (let i = DEFAULT_ZOOM_INDEX - 1; i >= zoomIndex; i--)
    scale = Math.max(scale + 1, Math.round(exact(i)));
  for (let i = DEFAULT_ZOOM_INDEX + 1; i <= zoomIndex; i++)
    scale = Math.min(scale - 1, Math.round(exact(i)));
  return scale >= 1 ? scale : exact(zoomIndex);
}

// the canvas is always square, so the on-screen size is just the largest
// square that fits inside .canvas-stage — that box is what flexbox leaves
// over after the statusbar/legend/hint, so this keeps the whole canvas on
// screen at any window size
export function fitCanvasDisplaySize(state: GameState): void {
  const { canvas, ctx } = state.refs;
  const stage = canvas.parentElement?.parentElement;
  if (!stage) return;
  const side = Math.floor(
    Math.min(stage.clientWidth, stage.clientHeight) * devicePixelRatio,
  );
  if (side <= 0) return;
  const scale = pixelScale(state.zoomIndex, side);
  const size = Math.floor(side / scale);
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = canvas.height = size;
    ctx.imageSmoothingEnabled = false; // resizing resets it
  }
  state.VP_W = state.VP_H = size / TILE;
  canvas.style.imageRendering = scale < 1 ? 'auto' : '';
  canvas.style.width = canvas.style.height =
    (size * scale) / devicePixelRatio + 'px';
}

// whole pixels, so sprites and the ground move in step
export function getClampedCamX(state: GameState): number {
  const camX = state.player.px + TILE / 2 - (state.VP_W * TILE) / 2;
  return Math.round(
    Math.max(0, Math.min(MAP_W * TILE - state.VP_W * TILE, camX)),
  );
}

export function getClampedCamY(state: GameState): number {
  const camY = state.player.py + TILE / 2 - (state.VP_H * TILE) / 2;
  return Math.round(
    Math.max(0, Math.min(MAP_H * TILE - state.VP_H * TILE, camY)),
  );
}

export function screenToTile(
  state: GameState,
  clientX: number,
  clientY: number,
): Point {
  const { canvas } = state.refs;
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width,
    scaleY = canvas.height / rect.height;
  const canvasX = (clientX - rect.left) * scaleX,
    canvasY = (clientY - rect.top) * scaleY;
  const camX = getClampedCamX(state),
    camY = getClampedCamY(state);
  return {
    x: Math.floor((canvasX + camX) / TILE),
    y: Math.floor((canvasY + camY) / TILE),
  };
}
