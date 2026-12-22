'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from '@/lib/i18n';
import { getTicketTranslations } from '@/lib/i18n/ticket-translations';
import { TurnstileWidget, getLatestTurnstileToken } from '@/components/TurnstileWidget';

export interface TicketModalOptions {
  invoiceId?: string;
  iccid?: string;
  subject?: string;
  category?: string;
  initialEmail?: string;
  initialName?: string;
}

interface TicketModalProps {
  isOpen: boolean;
  onClose: () => void;
  options?: TicketModalOptions;
}

export function TicketModal({ isOpen, onClose, options }: TicketModalProps) {
  const { locale } = useTranslation();
  const t = getTicketTranslations(locale);

  const dialogRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<any>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);

  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [isEmailLocked, setIsEmailLocked] = useState(false);
  const [category, setCategory] = useState('general');
  const [subject, setSubject] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [iccid, setIccid] = useState('');
  const [description, setDescription] = useState('');
  const [attachments, setAttachments] = useState<Array<{ name: string; size: number; type: string; dataUrl: string }>>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdTicket, setCreatedTicket] = useState<{ id: string; ticket_number: string } | null>(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [honeypot, setHoneypot] = useState('');

  // Focus management, focus trap & Esc listener
  useEffect(() => {
    if (!isOpen) return;
    previousActiveElementRef.current = (document.activeElement as HTMLElement) || null;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        if (!dialogRef.current) return;
        const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    const timer = setTimeout(() => {
      if (firstInputRef.current) {
        firstInputRef.current.focus();
      } else if (dialogRef.current) {
        const first = dialogRef.current.querySelector<HTMLElement>('input:not([readonly]), select, textarea, button');
        first?.focus();
      }
    }, 60);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      clearTimeout(timer);
      if (previousActiveElementRef.current) {
        previousActiveElementRef.current.focus();
      }
    };
  }, [isOpen, onClose]);

  // Intelligent pre-filling whenever modal opens
  useEffect(() => {
    if (isOpen) {
      setError(null);
      setCreatedTicket(null);

      // Category & Subject intelligent defaults
      setCategory(options?.category || 'general');
      setSubject(options?.subject || '');

      // Context IDs (Invoice ID & ICCID)
      setInvoiceId(options?.invoiceId || '');
      setIccid(options?.iccid || '');
      setDescription('');
      setAttachments([]);

      // Auto-detect logged in user or fallback to initialEmail
      fetch('/api/auth/me')
        .then((res) => res.json())
        .then((data) => {
          if (data.user?.email) {
            setEmail(data.user.email);
            setIsEmailLocked(true);
            if (data.user.user_metadata?.full_name) {
              setName(data.user.user_metadata.full_name);
            }
          } else {
            setIsEmailLocked(false);
            if (options?.initialEmail) {
              setEmail(options.initialEmail);
            }
          }
        })
        .catch(() => {
          setIsEmailLocked(false);
          if (options?.initialEmail) {
            setEmail(options.initialEmail);
          }
        });
    }
  }, [isOpen, options]);

  if (!isOpen) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const fileList = Array.from(files);
    const newAttachments: Array<{ name: string; size: number; type: string; dataUrl: string }> = [];

    for (const file of fileList) {
      if (file.size > 5 * 1024 * 1024) {
        setError(`Datei "${file.name}" ist zu groß (max. 5 MB).`);
        continue;
      }

      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        newAttachments.push({ name: file.name, size: file.size, type: file.type, dataUrl });
      } catch (err) {
        console.error('File read error:', err);
      }
    }

    setAttachments((prev) => [...prev, ...newAttachments]);
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !email.includes('@')) {
      setError(locale === 'de' ? 'Bitte eine gültige E-Mail-Adresse angeben.' : 'Please enter a valid email address.');
      return;
    }
    if (!subject.trim()) {
      setError(locale === 'de' ? 'Bitte einen Betreff angeben.' : 'Please enter a subject.');
      return;
    }
    if (!description.trim()) {
      setError(locale === 'de' ? 'Bitte beschreibe dein Anliegen.' : 'Please describe your issue.');
      return;
    }

    const effectiveToken = turnstileToken || getLatestTurnstileToken('ticket-turnstile-box');
    const turnstileEnabled = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim());
    if (!isEmailLocked && turnstileEnabled && !effectiveToken) {
      setError(
        locale === 'de'
          ? 'Bitte schließe kurz die Sicherheitsprüfung ab und versuche es erneut.'
          : 'Please complete the security check and try again.'
      );
      return;
    }

    setIsSubmitting(true);

    try {
      const res = await fetch('/api/tickets/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          name: name.trim() || undefined,
          subject: subject.trim(),
          category,
          description: description.trim(),
          invoiceId: invoiceId.trim() || undefined,
          iccid: iccid.trim() || undefined,
          attachments,
          turnstileToken: effectiveToken || undefined,
          website: honeypot || undefined,
        }),
      });

      const data = await res.json();

      if (!res.ok || data.error) {
        setCaptchaResetKey((k) => k + 1);
        throw new Error(data.error || 'Erstellen fehlgeschlagen');
      }

      setCreatedTicket(data.ticket);
    } catch (err: any) {
      setError(err.message || 'Ein Unerwarteter Fehler ist aufgetreten.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm animate-in fade-in duration-200">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ticket-modal-title"
        ref={dialogRef}
        className="relative w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-600 font-bold text-lg" aria-hidden="true">
              🎫
            </span>
            <div>
              <h3 id="ticket-modal-title" className="font-bold text-slate-900 text-lg leading-tight">{t.modalTitle}</h3>
              <p className="text-xs text-slate-500">{t.modalSub}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeBtn}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            ✕
          </button>
        </div>

        {/* Response Time Info Callout */}
        <div className="mt-3 rounded-xl bg-blue-50/80 border border-blue-200/80 p-3 text-xs text-blue-900 flex items-start gap-2 shadow-2xs">
          <span className="text-sm leading-none shrink-0 mt-0.5" aria-hidden="true">⏱️</span>
          <span className="font-medium leading-relaxed">{t.responseTimeNotice}</span>
        </div>

        {/* aria-live status container */}
        <div aria-live="polite" className="sr-only">
          {error && `Fehler: ${error}`}
          {createdTicket && `${t.successTitle} ${t.successBadge} ${createdTicket.ticket_number}`}
        </div>

        {/* Form Body */}
        <div className="overflow-y-auto pt-4 flex-1 pr-1">
          {createdTicket ? (
            <div className="text-center py-8 space-y-4">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-600 text-3xl">
                ✓
              </div>
              <h4 className="text-xl font-bold text-slate-900">{t.successTitle}</h4>
              <p className="text-sm text-slate-600">
                {t.successBadge}{' '}
                <span className="font-bold text-brand-700 bg-brand-50 px-2 py-1 rounded-md font-mono">
                  {createdTicket.ticket_number}
                </span>
              </p>
              <p className="text-xs text-slate-500">{t.successMsg}</p>
              <div className="pt-4 flex flex-col gap-2">
                <a
                  href="/dashboard?tab=tickets"
                  className="min-h-[44px] inline-flex items-center justify-center rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 transition-colors text-center shadow-xs"
                >
                  {t.viewDashboardBtn}
                </a>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[44px] inline-flex items-center justify-center rounded-xl bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200 transition-colors"
                >
                  {t.closeBtn}
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4 text-sm">
              {error && (
                <div id="ticket-modal-error" role="alert" className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs font-medium text-red-700">
                  {error}
                </div>
              )}

              {/* Email & Name */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ticket-modal-email" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.emailLabel}
                  </label>
                  <input
                    id="ticket-modal-email"
                    type="email"
                    required
                    readOnly={isEmailLocked}
                    ref={isEmailLocked ? undefined : firstInputRef}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="deine@email.de"
                    aria-describedby={error ? "ticket-modal-error" : undefined}
                    className={`w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-slate-900 text-sm focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100 ${
                      isEmailLocked ? 'bg-slate-100 cursor-not-allowed text-slate-600 font-medium' : 'bg-white'
                    }`}
                  />
                  {isEmailLocked && (
                    <span className="text-[10px] text-emerald-600 font-medium mt-1 block">✓ Aus deinem Nutzerkonto vorausgefüllt</span>
                  )}
                </div>
                <div>
                  <label htmlFor="ticket-modal-name" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.nameLabel}
                  </label>
                  <input
                    id="ticket-modal-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Max Mustermann"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-slate-900 text-sm focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100"
                  />
                </div>
              </div>

              {/* Category & Subject */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ticket-modal-category" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.categoryLabel}
                  </label>
                  <select
                    id="ticket-modal-category"
                    ref={isEmailLocked ? firstInputRef : undefined}
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-slate-900 text-sm focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100 bg-white"
                  >
                    <option value="general">{t.catGeneral}</option>
                    <option value="activation">{t.catActivation}</option>
                    <option value="payment">{t.catPayment}</option>
                    <option value="esim_issue">{t.catEsimIssue}</option>
                    <option value="refund">{t.catRefund}</option>
                    <option value="other">{t.catOther}</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="ticket-modal-subject" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.subjectLabel}
                  </label>
                  <input
                    id="ticket-modal-subject"
                    type="text"
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="z. B. QR-Code lässt sich nicht scannen"
                    aria-describedby={error ? "ticket-modal-error" : undefined}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-slate-900 text-sm focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100"
                  />
                </div>
              </div>

              {/* Invoice ID & ICCID (Intelligent Context Fields) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ticket-modal-invoice" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.invoiceIdLabel}
                  </label>
                  <input
                    id="ticket-modal-invoice"
                    type="text"
                    value={invoiceId}
                    onChange={(e) => setInvoiceId(e.target.value)}
                    placeholder="INV-..."
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-slate-900 text-sm font-mono focus:border-brand-600 focus:outline-none bg-slate-50/60"
                  />
                </div>
                <div>
                  <label htmlFor="ticket-modal-iccid" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.iccidLabel}
                  </label>
                  <input
                    id="ticket-modal-iccid"
                    type="text"
                    value={iccid}
                    onChange={(e) => setIccid(e.target.value)}
                    placeholder="89853..."
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-slate-900 text-sm font-mono focus:border-brand-600 focus:outline-none bg-slate-50/60"
                  />
                </div>
              </div>

              {/* Description */}
              <div>
                <label htmlFor="ticket-modal-desc" className="block text-xs font-semibold text-slate-700 mb-1">
                  {t.descriptionLabel}
                </label>
                <textarea
                  id="ticket-modal-desc"
                  required
                  rows={4}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Bitte beschreibe dein Anliegen..."
                  aria-describedby={error ? "ticket-modal-error" : undefined}
                  className="w-full rounded-xl border border-slate-300 p-3 text-slate-900 text-sm focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100"
                />
              </div>

              {/* File Upload / Attachments */}
              <div>
                <label htmlFor="ticket-modal-file" className="block text-xs font-semibold text-slate-700 mb-1">
                  {t.attachmentsLabel}
                </label>
                <input
                  id="ticket-modal-file"
                  type="file"
                  multiple
                  accept="image/*,.pdf"
                  onChange={handleFileChange}
                  className="block w-full min-h-[44px] text-xs text-slate-500 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-brand-50 file:text-brand-700 hover:file:bg-brand-100 cursor-pointer"
                />
                {attachments.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {attachments.map((file, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700"
                      >
                        📷 {file.name}
                        <button
                          type="button"
                          onClick={() => removeAttachment(idx)}
                          className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center text-red-500 hover:text-red-700"
                          aria-label={`Anhang ${file.name} entfernen`}
                        >
                          ✕
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                aria-hidden="true"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
                className="hidden"
              />

              {!isEmailLocked && (
                <TurnstileWidget
                  id="ticket-turnstile-box"
                  action="support_ticket"
                  locale={locale}
                  onVerify={(tok) => {
                    setTurnstileToken(tok);
                    if (tok) setError(null);
                  }}
                  resetKey={captchaResetKey}
                  className="flex justify-center"
                />
              )}

              {/* Submit Buttons */}
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[44px] rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-100 transition-colors inline-flex items-center justify-center"
                >
                  {t.cancelBtn}
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="min-h-[44px] rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 transition-colors disabled:opacity-50 inline-flex items-center justify-center gap-2 shadow-xs"
                >
                  {isSubmitting ? t.submitting : t.submitBtn}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
