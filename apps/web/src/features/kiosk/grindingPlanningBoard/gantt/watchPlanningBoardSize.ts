// Lives outside the component so the registered listeners close over `measure` and the elements alone,
// not the variables of the render whose layout effect created them.
export function watchPlanningBoardSize(measure: () => void, elements: readonly (Element | null | undefined)[]) {
  measure();
  window.addEventListener('resize', measure);
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
  for (const element of elements) if (element) observer?.observe(element);
  return () => { window.removeEventListener('resize', measure); observer?.disconnect(); };
}
