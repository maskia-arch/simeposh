'use client';

import React, { useState } from 'react';
import { useTranslation } from '@/lib/i18n';

export interface UsageSmsToggleProps {
  /** Single eSIM orderId OR checkoutRef/orderId when mode="bulk". */
  targetId: string;
  mode?: 'single' | 'bulk';
  enabled: boolean;
  disabled?: boolean;
  setupToken?: string;
  orderRef?: string;
  onChanged?: (nextEnabled: boolean, responseData?: any) => void;
  className?: string;
}

/**
 * Neutral per-eSIM or per-order bulk switch for SMS usage/expiry alerts (Teil B).
 * - role="switch" with aria-checked
 * - >= 44x44px hit target, Tab/Space/Enter keyboard accessible, visible focus ring
 * - Immediate save without modal; announces "Gespeichert" via aria-live="polite"
 * - Reverts and shows inline error if save fails
 * - Strictly neutral label only (no help text, no explanation, no sharing/resell copy)
 */
export function UsageSmsToggle({
  targetId,
  mode = 'single',
  enabled,
  disabled = false,
  setupToken,
  orderRef,
  onChanged,
  className = '',
}: UsageSmsToggleProps) {
  const { t } = useTranslation();
  const [checked, setChecked] = useState<boolean>(enabled);
  const [saving, setSaving] = useState<boolean>(false);
  const [liveStatus, setLiveStatus] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Keep synced when parent updates (e.g. bulk toggle updates individual cards)
  React.useEffect(() => {
    setChecked(enabled);
  }, [enabled]);

  const label =
    mode === 'bulk'
      ? checked
        ? t('sms_alert_bulk_off' as any)
        : t('sms_alert_bulk_on' as any)
      : t('sms_alert_toggle_label' as any);

  const handleToggle = async () => {
    if (disabled || saving) return;
    const prev = checked;
    const next = !prev;
    setChecked(next);
    setSaving(true);
    setErrorMsg(null);
    setLiveStatus('');

    const endpoint =
      mode === 'bulk'
        ? `/api/orders/${encodeURIComponent(targetId)}/sms-alerts-bulk`
        : `/api/esims/${encodeURIComponent(targetId)}/sms-alerts`;

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: next,
          ...(setupToken ? { setupToken } : {}),
          ...(orderRef ? { orderRef } : {}),
        }),
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await res.json();
      setLiveStatus(t('sms_alert_saved' as any));
      onChanged?.(next, data);
      setTimeout(() => setLiveStatus(''), 3000);
    } catch {
      // Revert switch on failure & announce error
      setChecked(prev);
      const errText = t('sms_alert_save_error' as any);
      setErrorMsg(errText);
      setLiveStatus(errText);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <div className="flex items-center justify-between gap-3">
        <span
          id={`sms-toggle-label-${mode}-${targetId}`}
          className={`text-sm font-medium leading-snug ${disabled ? 'text-[#475569]' : 'text-[#0f172a]'}`}
        >
          {label}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-labelledby={`sms-toggle-label-${mode}-${targetId}`}
          aria-disabled={disabled || saving}
          disabled={disabled || saving}
          onClick={handleToggle}
          data-sms-toggle={mode}
          data-sms-target={targetId}
          className={`relative inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] focus-visible:ring-offset-2 ${
            disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
          }`}
        >
          <span
            aria-hidden="true"
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors motion-reduce:transition-none ${
              checked ? 'bg-[#2563eb]' : 'bg-[#cbd5e1]'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform motion-reduce:transition-none ${
                checked ? 'translate-x-5' : 'translate-x-0.5'
              }`}
            />
          </span>
        </button>
      </div>

      {errorMsg && (
        <p role="alert" className="text-xs font-medium text-[#991b1b]">
          {errorMsg}
        </p>
      )}

      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {liveStatus}
      </span>
      {liveStatus && !errorMsg && (
        <span aria-hidden="true" className="text-xs font-medium text-[#15803d]">
          {liveStatus}
        </span>
      )}
    </div>
  );
}
