/**
 * A trackpad pinch arrives as Ctrl+wheel. Let the camera and the document's
 * HUD-to-canvas forwarding handle it before cancelling any leftover page zoom.
 * If the page stalls, Gecko can zoom before preventDefault runs (bug 1866028).
 * Fit the whole simulator, including fixed controls, to that visual viewport.
 */
export function guardSimulatorZoom(view: Window): () => void {
  if (!view.matchMedia?.("(pointer: fine)").matches) return () => {};

  const { visualViewport: viewport, document: { body } } = view;
  const preventPageZoom = (event: WheelEvent): void => {
    if (event.ctrlKey && event.cancelable && !event.defaultPrevented) event.preventDefault();
  };
  const reset = (): void => {
    if (!body.classList.contains("sim-pinch-zoomed")) return;
    body.classList.remove("sim-pinch-zoomed");
    body.style.removeProperty("--sim-pinch-x");
    body.style.removeProperty("--sim-pinch-y");
    body.style.removeProperty("--sim-pinch-scale");
  };
  const refresh = (): void => {
    if (!viewport || viewport.scale <= 1) return reset();
    const { offsetLeft, offsetTop, scale } = viewport;
    body.style.setProperty("--sim-pinch-x", `${offsetLeft}px`);
    body.style.setProperty("--sim-pinch-y", `${offsetTop}px`);
    body.style.setProperty("--sim-pinch-scale", String(scale));
    body.classList.toggle("sim-pinch-zoomed", true);
  };

  view.addEventListener("wheel", preventPageZoom, { passive: false });
  viewport?.addEventListener("resize", refresh);
  viewport?.addEventListener("scroll", refresh);
  refresh();
  return () => {
    view.removeEventListener("wheel", preventPageZoom);
    viewport?.removeEventListener("resize", refresh);
    viewport?.removeEventListener("scroll", refresh);
    reset();
  };
}
