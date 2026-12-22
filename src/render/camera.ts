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
import { snap } from './pixel-art';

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
  // drawn in screen pixels, so that things can move by less than an art pixel
  const res = Math.max(1, scale);
  if (canvas.width !== size * res) canvas.width = canvas.height = size * res;
  ctx.setTransform(res, 0, 0, res, 0, 0); // everything draws in art pixels
  ctx.imageSmoothingEnabled = false; // resizing resets it
  state.VP_W = state.VP_H = size / TILE;
  canvas.style.imageRendering = scale < 1 ? 'auto' : '';
  canvas.style.width = canvas.style.height =
    (size * scale) / devicePixelRatio + 'px';
}

// whole screen pixels, so sprites and the ground move in step. The player is
// snapped first, or they'd jitter against the view that follows them.
function clampedCam(state: GameState, at: number, view: number, map: number) {
  const { ctx } = state.refs;
  const cam = snap(ctx, snap(ctx, at) + (TILE - view * TILE) / 2);
  return Math.max(0, Math.min(snap(ctx, (map - view) * TILE), cam));
}
export const getClampedCamX = (state: GameState) =>
  clampedCam(state, state.player.px, state.VP_W, MAP_W);
export const getClampedCamY = (state: GameState) =>
  clampedCam(state, state.player.py, state.VP_H, MAP_H);

export function screenToTile(
  state: GameState,
  clientX: number,
  clientY: number,
): Point {
  const { canvas } = state.refs;
  const rect = canvas.getBoundingClientRect();
  const scaleX = (state.VP_W * TILE) / rect.width,
    scaleY = (state.VP_H * TILE) / rect.height;
  const canvasX = (clientX - rect.left) * scaleX,
    canvasY = (clientY - rect.top) * scaleY;
  const camX = getClampedCamX(state),
    camY = getClampedCamY(state);
  return {
    x: Math.floor((canvasX + camX) / TILE),
    y: Math.floor((canvasY + camY) / TILE),
  };
}
