// Legend swatches under the game: the blocky style keeps the colors set in
// index.html, the pixel art style shows the sprites themselves.
import type { DisplaySettings } from '../types/types';
import { spriteCanvas } from './pixel-art';
import type { SpriteName } from './sprites';

export function updateLegend(display: DisplaySettings): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-sprite]')) {
    const sprite = el.dataset.sprite as SpriteName;
    el.classList.toggle('sprite', display.pixelArt);
    el.style.backgroundImage = display.pixelArt
      ? `url(${spriteCanvas(display, sprite).toDataURL()})`
      : '';
  }
}
