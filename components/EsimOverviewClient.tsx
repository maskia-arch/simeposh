'use client';

import Image from 'next/image';
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useTranslation } from '@/lib/i18n';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { CountryFlag } from '@/components/CountryFlag';
import { formatGb } from '@/lib/utils';
import { formatDaysWithUnit } from '@/lib/i18n/plural';
import { getEsimQuickInstallLink } from '@/lib/esim-install';
import { CheckoutFeedbackWidget } from '@/components/CheckoutFeedbackWidget';
import { UsageSmsToggle } from '@/components/UsageSmsToggle';
import { EsimUsageCard, type PublicUsageData } from '@/components/EsimUsageCard';
import { isoName } from '@/lib/tariff-display';

export interface SiblingEsim {
  orderId?: string;
  setupToken?: string;
  iccid?: string;
  countryName: string;
  flag: string | null;
  usageSmsEnabled?: boolean;
  isExpired?: boolean;
}

interface ClientPageProps {
  orderId?: string;
  orderStatus?: string;
  maskedIccid?: string;
  hasIccid?: boolean;
  setupToken?: string;
  checkoutRef?: string | null;
  iccid?: string;
  smdpAddress: string;
  activationCode: string;
  apn: string;
  qrCodeDataUrl: string;
  countryName: string;
  countryCode?: string | null;
  planName?: string;
  flag: string | null;
  dataGb: number | null;
  validityDays: number;
  token?: string;
  siblingEsims?: SiblingEsim[];
  usageSmsEnabled?: boolean;
  usageCheckUrl?: string | null;
  isExpired?: boolean;
}

export function ClientPage({
  orderId,
  orderStatus = 'completed',
  maskedIccid = '',
  hasIccid = true,
  setupToken,
  checkoutRef = null,
  smdpAddress,
  activationCode,
  apn,
  qrCodeDataUrl,
  countryName,
  countryCode = null,
  planName = '',
  flag,
  dataGb,
  validityDays,
  token,
  siblingEsims: initialSiblings,
  usageSmsEnabled: initialUsageSmsEnabled = true,
  usageCheckUrl: initialUsageCheckUrl = null,
  isExpired: initialIsExpired = false,
}: ClientPageProps) {
  const { t, locale } = useTranslation();
  const prefix = locale === 'de' ? '' : `/${locale}`;
  const effectiveSetupToken = setupToken || token || '';

  const [smsEnabled, setSmsEnabled] = useState<boolean>(initialUsageSmsEnabled);
  const [usageCheckUrl, setUsageCheckUrl] = useState<string | null>(initialUsageCheckUrl);
  const [siblings, setSiblings] = useState<SiblingEsim[]>(initialSiblings ?? []);
  const [deviceOs, setDeviceOs] = useState<'ios' | 'android' | 'desktop'>('desktop');
  const [revealedIccid, setRevealedIccid] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState<'ios' | 'android' | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [liveUsage, setLiveUsage] = useState<PublicUsageData | null>(null);

  const tr = (key: string, defaultText: string, vars?: Record<string, string | number>) => {
    const val = t(key as any, vars);
    if (!val || val === key) {
      if (vars) {
        let str = defaultText;
        Object.entries(vars).forEach(([k, v]) => {
          str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
        });
        return str;
      }
      return defaultText;
    }
    return val;
  };

  useEffect(() => {
    const ua = navigator.userAgent.toLowerCase();
    if (/iphone|ipad|ipod/.test(ua)) {
      setDeviceOs('ios');
      setGuideOpen('ios');
    } else if (/android/.test(ua)) {
      setDeviceOs('android');
      setGuideOpen('android');
    } else {
      setDeviceOs('desktop');
      setGuideOpen('ios');
    }
  }, []);

  const handleUsageLoaded = useCallback((d: PublicUsageData) => {
    setLiveUsage(d);
  }, []);

  const lpaLink =
    smdpAddress && activationCode
      ? getEsimQuickInstallLink(smdpAddress, activationCode, deviceOs)
      : '';

  const fetchFullIccid = async (): Promise<string | null> => {
    if (revealedIccid) return revealedIccid;
    if (!effectiveSetupToken && !orderId) return null;
    setRevealing(true);
    try {
      const res = await fetch('/api/esim/reveal-iccid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          effectiveSetupToken ? { setupToken: effectiveSetupToken } : { orderId }
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.iccid) {
        setRevealedIccid(data.iccid);
        return data.iccid;
      }
      return null;
    } catch {
      return null;
    } finally {
      setRevealing(false);
    }
  };

  const handleRevealClick = async () => {
    if (revealedIccid) {
      setRevealedIccid(null);
      setLiveAnnouncement(locale === 'de' ? 'ICCID maskiert' : 'ICCID hidden');
    } else {
      const full = await fetchFullIccid();
      if (full) {
        setLiveAnnouncement(locale === 'de' ? 'ICCID aufgedeckt' : 'ICCID revealed');
      }
    }
  };

  const handleCopyIccid = async () => {
    let textToCopy = revealedIccid;
    if (!textToCopy) {
      textToCopy = await fetchFullIccid();
    }
    if (textToCopy) {
      try {
        await navigator.clipboard.writeText(textToCopy);
        setCopiedField('iccid');
        setLiveAnnouncement(
          locale === 'de' ? 'ICCID in die Zwischenablage kopiert' : 'ICCID copied to clipboard'
        );
        setTimeout(() => setCopiedField(null), 2000);
      } catch (err) {
        console.error('Failed to copy', err);
      }
    }
  };

  const copyToClipboard = async (text: string, fieldName: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(fieldName);
      setTimeout(() => setCopiedField(null), 2000);
    } catch (err) {
      console.error('Failed to copy', err);
    }
  };

  const localizedCountry = countryCode ? isoName(countryCode, locale) : countryName;
  const isProvisioning = orderStatus !== 'completed' && !qrCodeDataUrl && !activationCode;
  const effectiveStatus = liveUsage && !liveUsage.apiError ? liveUsage.status : null;
  const isExpired =
    initialIsExpired ||
    effectiveStatus === 'expired' ||
    Boolean(liveUsage?.expiresAt && new Date(liveUsage.expiresAt).getTime() <= Date.now());
  const isInUse = effectiveStatus === 'active';
  const isDepleted = effectiveStatus === 'depleted';

  const statusBadge = isProvisioning
    ? {
        cls: 'bg-amber-500/10 border border-amber-500/30 text-amber-300',
        dot: 'bg-amber-400 animate-pulse',
        label: tr('status_provisioning', 'Wird bereitgestellt'),
      }
    : isExpired
      ? {
          cls: 'bg-slate-800 border border-slate-700 text-slate-300',
          dot: 'bg-slate-400',
          label: tr('usage_status_expired', 'Abgelaufen'),
        }
      : isDepleted
        ? {
            cls: 'bg-red-500/15 border border-red-500/30 text-red-300',
            dot: 'bg-red-400',
            label: tr('usage_status_depleted', 'Aufgebraucht'),
          }
        : isInUse
          ? {
              cls: 'bg-emerald-500/10 border border-emerald-500/25 text-emerald-400',
              dot: 'bg-emerald-400 animate-ping',
              label: tr('usage_status_active', 'Aktiv'),
            }
          : {
              cls: 'bg-sky-500/10 border border-sky-500/20 text-sky-400',
              dot: 'bg-sky-400 animate-pulse',
              label: tr('life_new', 'Bereit zur Installation'),
            };

  const shopHomeHref = `https://puresim.net${prefix || '/'}`;
  const topUpTargetHref =
    smsEnabled && usageCheckUrl ? usageCheckUrl : `https://puresim.net${prefix}/topup`;

  return (
    <main className="min-h-screen bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-900 via-slate-950 to-black text-slate-100 font-sans px-4 py-8 md:py-14 antialiased">
      {/* Top Navigation Bar with Official Shop Logo & Language Switcher */}
      <div className="max-w-xl mx-auto flex items-center justify-between mb-10 pb-4 border-b border-slate-800/80 relative z-50">
        <Link href={shopHomeHref} className="flex items-center gap-2.5 font-bold text-lg shrink-0 group">
          <Image
            src="/logo.webp"
            alt="PureSim Logo"
            width={40}
            height={40}
            className="h-10 w-10 object-contain transition-transform group-hover:scale-105"
          />
          <span className="text-2xl font-bold tracking-tight text-[#2563eb]">
            PureSim
          </span>
        </Link>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl px-1.5 py-0.5 shadow-lg backdrop-blur-md">
          <LanguageSwitcher variant="dark" />
        </div>
      </div>

      {/* PureSim Header Title */}
      <div className="max-w-xl mx-auto text-center mb-8">
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-500/10 border border-brand-500/20 text-[11px] uppercase font-extrabold tracking-wider text-brand-400">
          <span className="h-1.5 w-1.5 rounded-full bg-brand-400 animate-ping" />
          {tr('esim_install_center', 'eSIM Einrichtungszentrum')}
        </span>
        <h1 className="text-2xl md:text-3xl font-black text-white tracking-tight mt-3">
          {tr('esim_ready_title', 'Deine PureSim eSIM')}
        </h1>

        {/* Masked ICCID Bar with Reveal & Copy Buttons */}
        {hasIccid && maskedIccid && (
          <div className="mt-3 inline-flex flex-wrap items-center justify-center gap-2 bg-slate-900/80 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-slate-300 font-mono shadow-sm">
            <span className="text-slate-400 font-semibold select-none">ICCID:</span>
            <span className="select-all font-bold tracking-wider text-slate-200">
              {revealedIccid || maskedIccid}
            </span>
            <div className="flex items-center gap-1.5 ml-1">
              <button
                type="button"
                onClick={handleRevealClick}
                disabled={revealing}
                aria-label={
                  revealedIccid
                    ? tr('iccid_hide', 'ICCID ausblenden')
                    : tr('iccid_reveal', 'ICCID anzeigen')
                }
                className="min-h-[44px] min-w-[44px] px-2.5 py-1 text-xs font-semibold rounded-lg bg-slate-800 text-slate-200 hover:text-white hover:bg-slate-700 transition-colors cursor-pointer inline-flex items-center justify-center"
              >
                {revealing
                  ? '...'
                  : revealedIccid
                    ? tr('iccid_hide', 'Ausblenden')
                    : tr('iccid_reveal', 'Anzeigen')}
              </button>
              <button
                type="button"
                onClick={handleCopyIccid}
                aria-label={tr('esim_copy', 'ICCID kopieren')}
                className="min-h-[44px] min-w-[44px] px-2.5 py-1 text-xs font-semibold rounded-lg bg-brand-600/30 text-brand-200 hover:text-white hover:bg-brand-600 transition-colors cursor-pointer inline-flex items-center justify-center"
              >
                {copiedField === 'iccid'
                  ? '✓ ' + tr('cash_copied', 'Kopiert!')
                  : tr('esim_copy', 'Kopieren')}
              </button>
            </div>
          </div>
        )}

        <div role="status" aria-live="polite" className="sr-only">
          {liveAnnouncement}
        </div>
      </div>

      <div className="max-w-xl mx-auto space-y-6">
        {/* Sibling eSIM Switcher & Bulk SMS Toggle for Multi-eSIM Orders */}
        {siblings.length > 1 && (
          <div className="bg-slate-900/80 border border-brand-500/30 rounded-2xl p-4 shadow-xl backdrop-blur-md space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                <span aria-hidden="true">📦</span>
                <span>
                  {tr(
                    'esim_other_esims',
                    `Weitere eSIMs aus dieser Bestellung (${siblings.length})`,
                    { count: siblings.length }
                  )}
                </span>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {siblings.map((s, idx) => {
                const isCurrent = s.setupToken === effectiveSetupToken;
                return (
                  <Link
                    key={s.setupToken}
                    href={`${prefix}/s/${s.setupToken}`}
                    className={`min-h-[44px] px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border ${
                      isCurrent
                        ? 'bg-brand-600 border-brand-500 text-white shadow-md'
                        : 'bg-slate-950/80 border-slate-800 text-slate-300 hover:border-slate-700 hover:bg-slate-900'
                    }`}
                  >
                    <CountryFlag
                      countryCode={s.flag || s.countryName}
                      countryName={s.countryName}
                      size={20}
                      className="shrink-0"
                    />
                    <span>
                      eSIM #{idx + 1}: {s.countryName}
                    </span>
                  </Link>
                );
              })}
            </div>
            {orderId && (
              <div className="rounded-xl bg-white p-3 border border-[#e2e8f0] text-left">
                <UsageSmsToggle
                  targetId={orderId}
                  mode="bulk"
                  enabled={siblings.some((s) => s.usageSmsEnabled !== false)}
                  disabled={siblings.every((s) => s.isExpired)}
                  setupToken={effectiveSetupToken}
                  onChanged={(next, resData) => {
                    setSmsEnabled(next);
                    const urlMap = (resData?.usageCheckUrls ?? {}) as Record<string, string | null>;
                    setUsageCheckUrl(next ? (urlMap[orderId] ?? usageCheckUrl) : null);
                    setSiblings((prev) => prev.map((s) => ({ ...s, usageSmsEnabled: next })));
                  }}
                />
              </div>
            )}
          </div>
        )}

        {/* eSIM Plan Summary Card */}
        <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-5 shadow-2xl backdrop-blur-md relative overflow-hidden">
          <div className="flex flex-wrap items-center gap-4">
            <div className="h-14 w-14 rounded-2xl bg-slate-800/80 border border-slate-700/80 flex items-center justify-center shadow-inner shrink-0 overflow-hidden">
              <CountryFlag
                countryCode={flag || localizedCountry}
                countryName={localizedCountry}
                size={48}
                className="rounded-xl shadow-md"
              />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xl font-extrabold text-white break-words">{localizedCountry}</p>
              <p className="text-xs text-slate-300 font-medium mt-0.5">
                {formatGb(dataGb, tr('card_unlimited', 'Unbegrenzt'))} ·{' '}
                {formatDaysWithUnit(validityDays, locale)}
              </p>
            </div>
            <div
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold shrink-0 ${statusBadge.cls}`}
            >
              <span className={`h-2 w-2 rounded-full ${statusBadge.dot}`} />
              <span>{statusBadge.label}</span>
            </div>
          </div>
        </div>

        {/* 1. Quick Direct Install (Mobile only, when activation data exists) */}
        {lpaLink && !isExpired && (
          <div className="bg-gradient-to-r from-brand-600 to-blue-600 rounded-2xl p-5 shadow-2xl text-center space-y-3">
            <p className="text-white font-black text-sm">
              {tr('esim_direct_btn_title', 'Direkt auf diesem Smartphone aktivieren')}
            </p>
            <p className="text-xs text-blue-100 max-w-sm mx-auto leading-relaxed">
              {deviceOs === 'ios'
                ? tr(
                    'esim_ios_hint',
                    'Tippe auf den Button, um die eSIM direkt in den Mobilfunk-Einstellungen deines iPhones hinzuzufügen.'
                  )
                : tr(
                    'esim_android_hint',
                    'Tippe auf den Button, um den eSIM-Installationsassistenten deines Android-Geräts zu starten.'
                  )}
            </p>
            <a
              href={lpaLink}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-white px-6 py-3 text-sm font-bold text-slate-900 shadow-md hover:bg-slate-100 active:scale-95 transition-all w-full sm:w-auto cursor-pointer"
            >
              <span aria-hidden="true">⚡</span> {tr('esim_install_now', 'eSIM jetzt aktivieren')}
            </a>
          </div>
        )}

        {/* 2. QR Code display & download + SMS Reminder Toggle */}
        <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-6 shadow-2xl backdrop-blur-md flex flex-col items-center text-center space-y-4">
          {isProvisioning ? (
            <div className="py-6 space-y-3">
              <div className="mx-auto h-10 w-10 rounded-full border-2 border-brand-400 border-t-transparent animate-spin" />
              <h2 className="text-base font-bold text-white">
                {tr('op_provisioning_title', 'Deine eSIM wird gerade bereitgestellt…')}
              </h2>
              <p className="text-xs text-slate-300 max-w-sm mx-auto leading-relaxed">
                {tr(
                  'op_provisioning_sub',
                  'Dies dauert in der Regel nur wenige Sekunden. Lade diese Seite gleich neu.'
                )}
              </p>
            </div>
          ) : (
            <>
              <div>
                <h2 className="text-base font-bold text-white">
                  {tr('esim_qr_title', 'Installation per QR-Code')}
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed mt-1">
                  {tr(
                    'esim_qr_sub',
                    'Scanne diesen QR-Code mit der Kamera des Smartphones, auf dem du die eSIM installieren möchtest.'
                  )}
                </p>
              </div>

              {qrCodeDataUrl && (
                <>
                  <div className="bg-white p-4 rounded-2xl shadow-2xl inline-block border-2 border-slate-200">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={qrCodeDataUrl}
                      alt="eSIM Installation QR Code"
                      width={200}
                      height={200}
                      className="rounded-lg"
                    />
                  </div>

                  <a
                    href={qrCodeDataUrl}
                    download={`puresim-esim-${orderId ? orderId.slice(-6) : 'qr'}.png`}
                    className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-900 border border-slate-700 px-5 py-2.5 text-xs font-bold text-slate-200 transition-all cursor-pointer shadow-md"
                  >
                    <svg
                      className="h-4 w-4"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2.2}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                      />
                    </svg>
                    {tr('esim_download_qr', 'QR-Code herunterladen')}
                  </a>
                </>
              )}
            </>
          )}

          {/* Per-eSIM SMS Alert Toggle directly below QR code */}
          {orderId && (
            <div className="w-full rounded-xl bg-white p-3.5 text-left border border-[#e2e8f0] space-y-2">
              <UsageSmsToggle
                targetId={orderId}
                mode="single"
                enabled={smsEnabled}
                disabled={isExpired}
                setupToken={effectiveSetupToken}
                onChanged={(next, resData) => {
                  setSmsEnabled(next);
                  setUsageCheckUrl(next ? (resData?.usageCheckUrl ?? usageCheckUrl) : null);
                  setSiblings((prev) =>
                    prev.map((s) =>
                      s.setupToken === effectiveSetupToken ? { ...s, usageSmsEnabled: next } : s
                    )
                  );
                }}
              />
              {smsEnabled && usageCheckUrl && (
                <div
                  data-usage-check-link="true"
                  className="border-t border-[#e2e8f0] pt-2 text-xs text-[#334155]"
                >
                  <p className="font-semibold text-[#0f172a]">{t('usage_check_anytime' as any)}</p>
                  <a
                    href={usageCheckUrl}
                    className="inline-flex min-h-[44px] items-center font-mono text-xs font-semibold text-[#2563eb] underline break-all"
                  >
                    {usageCheckUrl}
                  </a>
                </div>
              )}
            </div>
          )}

          {/* Collapsible Localized Step-by-Step Guide (iOS & Android) */}
          <div className="w-full text-left pt-3 border-t border-slate-800/80 space-y-2">
            <button
              type="button"
              onClick={() => setGuideOpen(guideOpen === 'ios' ? null : 'ios')}
              aria-expanded={guideOpen === 'ios'}
              className="w-full min-h-[44px] flex items-center justify-between p-3 rounded-xl bg-slate-900/60 hover:bg-slate-800 border border-slate-800 text-xs font-bold text-slate-200 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <span aria-hidden="true">🍏</span> Apple iOS (iPhone / iPad)
              </span>
              <span aria-hidden="true">{guideOpen === 'ios' ? '▲' : '▼'}</span>
            </button>
            {guideOpen === 'ios' && (
              <ol className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 text-xs text-slate-300 space-y-1.5 leading-relaxed list-decimal list-inside">
                <li>{t('order_ios_step1' as any)}</li>
                <li>{t('order_ios_step2' as any)}</li>
                <li>{t('order_ios_step3' as any)}</li>
                <li>{t('order_roaming_apn_line' as any)}</li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setGuideOpen(guideOpen === 'android' ? null : 'android')}
              aria-expanded={guideOpen === 'android'}
              className="w-full min-h-[44px] flex items-center justify-between p-3 rounded-xl bg-slate-900/60 hover:bg-slate-800 border border-slate-800 text-xs font-bold text-slate-200 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <span aria-hidden="true">🤖</span> Google Android (Samsung / Pixel)
              </span>
              <span aria-hidden="true">{guideOpen === 'android' ? '▲' : '▼'}</span>
            </button>
            {guideOpen === 'android' && (
              <ol className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 text-xs text-slate-300 space-y-1.5 leading-relaxed list-decimal list-inside">
                <li>{t('order_android_step1' as any)}</li>
                <li>{t('order_android_step2' as any)}</li>
                <li>{t('order_android_step3' as any)}</li>
                <li>{t('order_roaming_apn_line' as any)}</li>
              </ol>
            )}
          </div>
        </div>

        {/* 3. Real-time (Cached) Remaining Data, Validity & Top-Up Card */}
        {orderId && effectiveSetupToken && hasIccid && (
          <div className="text-left">
            <EsimUsageCard
              orderId={orderId}
              usageUrl={`/api/esim/usage?setupToken=${encodeURIComponent(effectiveSetupToken)}`}
              fallbackPlan={planName || localizedCountry}
              fallbackCountry={localizedCountry}
              fallbackIccidMasked={maskedIccid}
              showSmsControls={false}
              shopBaseUrl="https://puresim.net"
              topUpHref={topUpTargetHref}
              onDataLoaded={handleUsageLoaded}
            />
          </div>
        )}

        {/* 4. Manual Activation Codes Accordion */}
        {(smdpAddress || activationCode) && (
          <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-5 shadow-2xl backdrop-blur-md">
            <button
              type="button"
              onClick={() => setManualOpen(!manualOpen)}
              aria-expanded={manualOpen}
              className="w-full min-h-[44px] flex items-center justify-between text-left cursor-pointer"
            >
              <div>
                <p className="text-sm font-bold text-white">
                  {tr('esim_manual_title', 'Manuelle Aktivierungsdaten')}
                </p>
                <p className="text-xs text-slate-400 mt-0.5">
                  {tr('esim_manual_sub', 'Falls du den QR-Code nicht scannen kannst')}
                </p>
              </div>
              <span className="text-slate-400 text-sm font-bold" aria-hidden="true">
                {manualOpen ? '▲' : '▼'}
              </span>
            </button>

            {manualOpen && (
              <div className="mt-4 pt-4 border-t border-slate-800 space-y-3 animate-fadeIn text-xs">
                {smdpAddress && (
                  <div>
                    <label className="text-slate-300 block mb-1 font-semibold">
                      {tr('esim_smdp', 'SM-DP+ Adresse')}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        readOnly
                        value={smdpAddress}
                        className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 font-mono select-all text-xs min-w-0"
                      />
                      <button
                        type="button"
                        onClick={() => copyToClipboard(smdpAddress, 'smdp')}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold transition-colors cursor-pointer shrink-0"
                      >
                        {copiedField === 'smdp' ? '✓' : tr('esim_copy', 'Kopieren')}
                      </button>
                    </div>
                  </div>
                )}

                {activationCode && (
                  <div>
                    <label className="text-slate-300 block mb-1 font-semibold">
                      {tr('esim_act_code', 'Aktivierungscode')}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        readOnly
                        value={activationCode}
                        className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 font-mono select-all text-xs min-w-0"
                      />
                      <button
                        type="button"
                        onClick={() => copyToClipboard(activationCode, 'act')}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold transition-colors cursor-pointer shrink-0"
                      >
                        {copiedField === 'act' ? '✓' : tr('esim_copy', 'Kopieren')}
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <label className="text-slate-300 block mb-1 font-semibold">APN</label>
                  <div className="flex items-center gap-2">
                    <input
                      readOnly
                      value={apn}
                      className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 font-mono select-all text-xs min-w-0"
                    />
                    <button
                      type="button"
                      onClick={() => copyToClipboard(apn, 'apn')}
                      className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold transition-colors cursor-pointer shrink-0"
                    >
                      {copiedField === 'apn' ? '✓' : tr('esim_copy', 'Kopieren')}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Support Ticket Section */}
      <div className="rounded-2xl border border-brand-500/30 bg-gradient-to-r from-brand-950/40 via-indigo-950/40 to-slate-900 p-5 text-center mt-8 max-w-xl mx-auto">
        <p className="font-semibold text-slate-200 text-sm">
          {tr('esim_support_title', 'Brauchst du Hilfe bei der Aktivierung dieser eSIM?')}
        </p>
        <p className="text-xs text-slate-300 mt-1 mb-3">
          {tr(
            'esim_support_sub',
            'Unser Support-Team hilft dir persönlich bei allen Fragen zur Installation weiter.'
          )}
        </p>
        <button
          type="button"
          onClick={() => {
            try {
              window.dispatchEvent(
                new CustomEvent('open-ticket-modal', {
                  detail: {
                    invoiceId: effectiveSetupToken || orderId || '',
                    subject: `Hilfe bei eSIM Aktivierung (${localizedCountry}${maskedIccid ? ` / eSIM: ${maskedIccid}` : ''})`,
                    category: 'activation',
                  },
                })
              );
            } catch (err) {
              console.error('Open ticket error:', err);
            }
          }}
          className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-brand-600 px-5 py-2.5 text-xs font-bold text-white shadow-lg hover:bg-brand-500 transition-all cursor-pointer"
        >
          <span aria-hidden="true">🎫</span>{' '}
          {tr('esim_open_ticket_btn', 'Support-Ticket zu dieser eSIM öffnen')}
        </button>
      </div>

      {/* Verified Feedback Review Widget */}
      <CheckoutFeedbackWidget
        orderId={orderId}
        orderRef={effectiveSetupToken}
        dark
        className="mt-8 max-w-xl mx-auto"
      />

      {/* Footer Branding */}
      <div className="max-w-xl mx-auto text-center mt-12 pt-6 border-t border-slate-900 text-xs text-slate-400">
        <Link
          href={shopHomeHref}
          className="inline-flex items-center gap-2 font-bold justify-center mb-2 group"
        >
          <Image src="/logo.webp" alt="PureSim Logo" width={24} height={24} className="h-6 w-6 object-contain" />
          <span className="text-lg font-bold tracking-tight text-[#2563eb]">PureSim</span>
        </Link>
        <p>
          &copy; {new Date().getFullYear()} PureSim.{' '}
          {tr('footer_copy', 'Alle Rechte vorbehalten.').replace('© {year} PureSim. ', '')}
        </p>
        <p className="mt-1 text-[11px] text-slate-400">
          {tr('esim_secure_notice', 'Verschlüsselte & sichere eSIM-Bereitstellung')}
        </p>
      </div>
    </main>
  );
}
