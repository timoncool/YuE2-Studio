/** Use the viewport, not the flex allocation: the latter depends on the rack itself. */
export function djRackGeometry(viewportHeight: number, libraryOpen: boolean) {
  const headroom = Math.max(0, viewportHeight - (libraryOpen ? 720 : 560));
  return {
    minWidth: 1320,
    transportHeight: 34,
    stemPanelMaxHeight: 112 + Math.floor(headroom * 0.8),
    wheelWidth: Math.min(360, 196 + headroom),
    railHeight: Math.min(184, 124 + Math.floor(headroom / 2)),
  };
}

/** Fit the entire desktop DJ surface without cropping or scrolling it. */
export function fitDjRack(availableWidth: number, availableHeight: number, naturalHeight: number, minWidth = 1560) {
  const width = Math.max(minWidth, availableWidth);
  const height = Math.max(1, naturalHeight);
  const widthScale = Math.max(0, Math.min(1, availableWidth / width));
  const fittedHeight = Math.max(0, Math.min(height * widthScale, availableHeight));
  return {
    width,
    height: Math.ceil(fittedHeight),
    scale: fittedHeight / height,
  };
}

/** Ask flex for the width-fitted height, then scale to what flex actually allocated. */
export function measureDjRack(width: number, allocatedHeight: number, naturalHeight: number, minWidth = 1560) {
  if (width <= 0 || naturalHeight <= 0) return null;
  const preferred = fitDjRack(width, Infinity, naturalHeight, minWidth);
  return {
    width: preferred.width,
    preferredHeight: preferred.height,
    // The first measurement can precede flex layout. Don't flash a scale of
    // zero while waiting for the host's preferred height to take effect.
    scale: allocatedHeight > 0 ? fitDjRack(width, allocatedHeight, naturalHeight, minWidth).scale : null,
  };
}
