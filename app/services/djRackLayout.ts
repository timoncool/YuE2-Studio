/** Fit the entire desktop DJ surface without cropping or scrolling it. */
export function fitDjRack(availableWidth: number, availableHeight: number, naturalHeight: number) {
  const width = Math.max(1560, availableWidth);
  const height = Math.max(1, naturalHeight);
  const widthScale = Math.max(0, Math.min(1, availableWidth / width));
  return {
    width,
    height: Math.ceil(height * widthScale),
    scale: Math.max(0, Math.min(widthScale, availableHeight / height)),
  };
}
