'use client';

import { useEffect, useRef, useState, useCallback } from 'react';

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, options: Record<string, unknown>) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId: string) => void;
      getResponse?: (widgetId?: string) => string | undefined;
    };
  }
}

export type TurnstileStatus = 'loading' | 'ready' | 'verified' | 'expired' | 'error';

interface TurnstileWidgetProps {
  onVerify: (token: string) => void;
  onExpire?: () => void;
  onStatusChange?: (status: TurnstileStatus) => void;
  action?: string;
  theme?: 'light' | 'dark' | 'auto';
  className?: string;
  resetKey?: number;
  locale?: string;
  id?: string;
}

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || '';

let scriptLoadPromise: Promise<void> | null = null;

function loadTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.turnstile) return Promise.resolve();

  if (scriptLoadPromise) return scriptLoadPromise;

  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const checkReady = () => {
      if (window.turnstile) {
        resolve();
        return true;
      }
      return false;
    };

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src*="challenges.cloudflare.com/turnstile"]'
    );

    if (existing) {
      if (checkReady()) return;
      const onLoad = () => {
        if (!checkReady()) {
          // Wait briefly for global initialization
          const t0 = Date.now();
          const iv = window.setInterval(() => {
            if (checkReady()) {
              window.clearInterval(iv);
            } else if (Date.now() - t0 > 5000) {
              window.clearInterval(iv);
              scriptLoadPromise = null;
              reject(new Error('TURNSTILE_INIT_TIMEOUT'));
            }
          }, 100);
        }
      };
      const onError = () => {
        scriptLoadPromise = null;
        reject(new Error('TURNSTILE_SCRIPT_ERROR'));
      };
      existing.addEventListener('load', onLoad, { once: true });
      existing.addEventListener('error', onError, { once: true });

      // Fallback polling in case load event already fired before listener attached
      const tStart = Date.now();
      const poll = window.setInterval(() => {
        if (checkReady()) {
          window.clearInterval(poll);
        } else if (Date.now() - tStart > 8000) {
          window.clearInterval(poll);
        }
      }, 150);
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (!checkReady()) {
        const t0 = Date.now();
        const iv = window.setInterval(() => {
          if (checkReady()) {
            window.clearInterval(iv);
          } else if (Date.now() - t0 > 5000) {
            window.clearInterval(iv);
            scriptLoadPromise = null;
            reject(new Error('TURNSTILE_INIT_TIMEOUT'));
          }
        }, 100);
      }
    };
    script.onerror = () => {
      scriptLoadPromise = null;
      reject(new Error('TURNSTILE_SCRIPT_ERROR'));
    };
    document.head.appendChild(script);
  });

  return scriptLoadPromise;
}

/**
 * Helper to read the live Turnstile token directly from DOM/window if React state
 * lagged behind a fast click.
 */
export function getLatestTurnstileToken(containerId?: string): string {
  if (typeof window === 'undefined') return '';
  try {
    const scope = containerId ? document.getElementById(containerId) : document;
    const input = scope?.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]');
    if (input?.value) return input.value.trim();
  } catch {}
  try {
    const val = window.turnstile?.getResponse?.();
    if (val) return val.trim();
  } catch {}
  return '';
}

/**
 * Reusable Cloudflare Turnstile widget.
 * Always rendered visibly (appearance: 'always') with robust script loading,
 * status feedback, error recovery, and retry button so real customers never
 * hit a silent CAPTCHA_REQUIRED error.
 */
export function TurnstileWidget({
  onVerify,
  onExpire,
  onStatusChange,
  action,
  theme = 'light',
  className = '',
  resetKey = 0,
  locale = 'de',
  id,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onVerifyRef = useRef(onVerify);
  const onExpireRef = useRef(onExpire);
  const onStatusRef = useRef(onStatusChange);

  const [status, setStatus] = useState<TurnstileStatus>('loading');
  const [internalRetry, setInternalRetry] = useState(0);

  const isDe = !locale || locale.startsWith('de');

  const updateStatus = useCallback((next: TurnstileStatus) => {
    setStatus(next);
    onStatusRef.current?.(next);
  }, []);

  useEffect(() => {
    onVerifyRef.current = onVerify;
    onExpireRef.current = onExpire;
    onStatusRef.current = onStatusChange;
  }, [onVerify, onExpire, onStatusChange]);

  useEffect(() => {
    if (!SITE_KEY || typeof window === 'undefined' || !containerRef.current) return;

    let cancelled = false;
    updateStatus('loading');

    const cleanupWidget = () => {
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {}
        widgetIdRef.current = null;
      }
      if (containerRef.current) {
        containerRef.current.innerHTML = '';
      }
    };

    loadTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        cleanupWidget();

        try {
          widgetIdRef.current = window.turnstile.render(containerRef.current, {
            sitekey: SITE_KEY,
            theme,
            action,
            size: 'normal',
            appearance: 'always',
            retry: 'auto',
            'retry-interval': 3000,
            callback: (token: string) => {
              if (cancelled) return;
              onVerifyRef.current(token);
              updateStatus('verified');
            },
            'expired-callback': () => {
              if (cancelled) return;
              onVerifyRef.current('');
              updateStatus('expired');
              onExpireRef.current?.();
            },
            'timeout-callback': () => {
              if (cancelled) return;
              onVerifyRef.current('');
              updateStatus('expired');
              onExpireRef.current?.();
            },
            'error-callback': (code?: string) => {
              if (cancelled) return;
              console.warn('[TurnstileWidget] error-callback:', code);
              onVerifyRef.current('');
              updateStatus('error');
              onExpireRef.current?.();
            },
          });
          if (!cancelled) updateStatus('ready');
        } catch (err) {
          console.error('[TurnstileWidget] render error:', err);
          if (!cancelled) updateStatus('error');
        }
      })
      .catch((err) => {
        console.warn('[TurnstileWidget] script load failed:', err?.message || err);
        if (!cancelled) updateStatus('error');
      });

    return () => {
      cancelled = true;
      cleanupWidget();
    };
  }, [action, theme, internalRetry, updateStatus]);

  // Reset single-use token whenever parent increments resetKey
  useEffect(() => {
    if (resetKey > 0 && widgetIdRef.current && window.turnstile) {
      onVerifyRef.current('');
      updateStatus('ready');
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        setInternalRetry((r) => r + 1);
      }
    }
  }, [resetKey, updateStatus]);

  if (!SITE_KEY) return null;

  return (
    <div id={id} className={`w-full flex flex-col items-center gap-1.5 ${className}`}>
      <div
        ref={containerRef}
        className="min-h-[65px] w-full flex items-center justify-center overflow-x-auto"
      />
      {status === 'loading' && (
        <p className="text-[11px] text-slate-500 text-center">
          {isDe ? 'Sicherheitsprüfung wird geladen…' : 'Loading security check…'}
        </p>
      )}
      {status === 'expired' && (
        <div className="flex items-center gap-2 text-[11px] text-amber-700">
          <span>{isDe ? 'Sicherheitsprüfung abgelaufen.' : 'Security check expired.'}</span>
          <button
            type="button"
            onClick={() => {
              onVerifyRef.current('');
              setInternalRetry((r) => r + 1);
            }}
            className="font-bold underline hover:text-amber-900 cursor-pointer"
          >
            {isDe ? 'Erneut laden' : 'Reload'}
          </button>
        </div>
      )}
      {status === 'error' && (
        <div className="w-full rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-900 text-center space-y-1">
          <p>
            {isDe
              ? 'Die Sicherheitsprüfung konnte nicht geladen werden (z. B. durch Adblocker oder Browser-Einstellungen).'
              : 'The security check could not load (e.g. due to an ad blocker or browser settings).'}
          </p>
          <button
            type="button"
            onClick={() => {
              onVerifyRef.current('');
              setInternalRetry((r) => r + 1);
            }}
            className="font-bold text-brand-700 underline hover:text-brand-900 cursor-pointer"
          >
            {isDe ? 'Erneut versuchen' : 'Try again'}
          </button>
        </div>
      )}
    </div>
  );
}
