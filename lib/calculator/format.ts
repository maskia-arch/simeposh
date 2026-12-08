/**
 * Locale-aware number, data-volume, percentage, and price formatting for the Data Calculator.
 * Strictly uses `Intl.NumberFormat` and preserves standard technical units (`GB`, `MB`, `kbps`).
 */

const INTL_LOCALE_MAP: Record<string, string> = {
  de: 'de-DE',
  en: 'en-US',
  fr: 'fr-FR',
  es: 'es-ES',
  it: 'it-IT',
  nl: 'nl-NL',
  pl: 'pl-PL',
  pt: 'pt-PT',
  tr: 'tr-TR',
  sv: 'sv-SE',
  da: 'da-DK',
  fi: 'fi-FI',
  cs: 'cs-CZ',
  ro: 'ro-RO',
  hu: 'hu-HU',
};

export function toIntlLocale(locale: string): string {
  const short = (locale || 'de').toLowerCase().slice(0, 2);
  return INTL_LOCALE_MAP[short] || 'de-DE';
}

export function formatCalcNumber(
  value: number,
  locale: string,
  maxFractionDigits = 1
): string {
  return new Intl.NumberFormat(toIntlLocale(locale), {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFractionDigits,
  }).format(value);
}

export function formatCalcPercent(percentValue: number, locale: string): string {
  return new Intl.NumberFormat(toIntlLocale(locale), {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(percentValue / 100);
}

export function formatPriceCentsEur(cents: number, locale: string): string {
  return new Intl.NumberFormat(toIntlLocale(locale), {
    style: 'currency',
    currency: 'EUR',
    currencyDisplay: 'narrowSymbol',
  }).format(cents / 100);
}

export function formatDataMbAsDisplay(mb: number, locale: string): string {
  if (mb < 1024) {
    return `${formatCalcNumber(Math.round(mb), locale, 0)} MB`;
  }
  const gb = Math.round((mb / 1024) * 10) / 10;
  return `${formatCalcNumber(gb, locale, 1)} GB`;
}
