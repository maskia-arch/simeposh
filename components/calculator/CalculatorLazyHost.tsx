'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';

const CalculatorIsland = dynamic(() => import('./CalculatorIsland'), {
  ssr: false,
  loading: () => null,
});

export interface CalculatorLazyHostProps {
  teaser: React.ReactNode;
  initialDest?: string | null;
  isStandalonePage?: boolean;
}

/**
 * Ultra-lightweight lazy host for `<CalculatorIsland />`.
 *
 * - Keeps the pure Server-rendered `<CalculatorTeaser />` visible until the
 *   interactive island has downloaded and mounted, guaranteeing 0 CLS.
 * - Loads `<CalculatorIsland />` ONLY when:
 *   1. Entering IntersectionObserver range (`rootMargin: '200px'`), OR
 *   2. Clicking the Hero link (`puresim:load-calculator` event) or hash `#data-calculator`, OR
 *   3. Clicking/focusing any teaser control (replaying the action once mounted), OR
 *   4. On the standalone `/data-calculator` page (immediately above the fold).
 */
export function CalculatorLazyHost({
  teaser,
  initialDest = null,
  isStandalonePage = false,
}: CalculatorLazyHostProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [shouldLoad, setShouldLoad] = useState<boolean>(false);
  const [islandReady, setIslandReady] = useState<boolean>(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);

  const handleReady = useCallback(() => {
    setIslandReady(true);
  }, []);

  useEffect(() => {
    if (shouldLoad) return;

    if (isStandalonePage) {
      setShouldLoad(true);
      return;
    }

    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      if (
        window.location.hash === '#data-calculator' ||
        sp.has('land') ||
        sp.has('tage') ||
        sp.has('typ') ||
        sp.has('extra')
      ) {
        setShouldLoad(true);
        return;
      }
    }

    const onExternalTrigger = () => {
      setShouldLoad(true);
    };
    window.addEventListener('puresim:load-calculator', onExternalTrigger);

    const el = containerRef.current;
    let observer: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            setShouldLoad(true);
            observer?.disconnect();
          }
        },
        { rootMargin: '200px' }
      );
      observer.observe(el);
    }

    return () => {
      window.removeEventListener('puresim:load-calculator', onExternalTrigger);
      observer?.disconnect();
    };
  }, [shouldLoad, isStandalonePage]);

  const handleEarlyInteraction = (e: React.MouseEvent | React.FocusEvent) => {
    if (shouldLoad) return;
    const target = e.target as HTMLElement | null;
    const actionEl = target?.closest?.('[data-calc-action]') as HTMLElement | null;
    const action = actionEl?.getAttribute('data-calc-action') || null;
    if (action) {
      setPendingAction(action);
    }
    setShouldLoad(true);
  };

  return (
    <div
      ref={containerRef}
      onClick={handleEarlyInteraction}
      onFocus={handleEarlyInteraction}
    >
      {!islandReady && teaser}
      {shouldLoad && (
        <div className={islandReady ? undefined : 'hidden'}>
          <CalculatorIsland
            initialDest={initialDest}
            isStandalonePage={isStandalonePage}
            pendingAction={pendingAction}
            onReady={handleReady}
          />
        </div>
      )}
    </div>
  );
}
