/**
 * Dependency-free cache generation counter for `/api/calculator/offers`.
 * Bumped after every tariff sync and whenever promotions are updated.
 */

let calculatorCacheGeneration = 1;
const invalidationListeners = new Set<() => void>();

export function getCalculatorCacheGeneration(): number {
  return calculatorCacheGeneration;
}

export function onCalculatorCacheInvalidated(listener: () => void): () => void {
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

export function invalidateCalculatorOffersCache(): void {
  calculatorCacheGeneration += 1;
  invalidationListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  });
}
