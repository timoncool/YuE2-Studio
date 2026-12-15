/** Fit the entire desktop DJ surface without cropping or scrolling it. */
export function fitDjRack(availableWidth: number, availableHeight: number, naturalHeight: number) {
  const width = Math.max(1560, availableWidth);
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
export function measureDjRack(width: number, allocatedHeight: number, naturalHeight: number) {
  if (width <= 0 || naturalHeight <= 0) return null;
  const preferred = fitDjRack(width, Infinity, naturalHeight);
  return {
    width: preferred.width,
    preferredHeight: preferred.height,
    // The first measurement can precede flex layout. Don't flash a scale of
    // zero while waiting for the host's preferred height to take effect.
    scale: allocatedHeight > 0 ? fitDjRack(width, allocatedHeight, naturalHeight).scale : null,
  };
}
