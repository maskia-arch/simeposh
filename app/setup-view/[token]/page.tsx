import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { loadSetupViewData } from '@/lib/setup-view';
import { getEsimOverviewUrl } from '@/lib/url';
import { ClientPage } from '@/components/EsimOverviewClient';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { absolute: 'Deine eSIM einrichten | PureSim' },
  robots: { index: false, follow: false },
};

interface PageProps {
  params: Promise<{ token: string }> | { token: string };
}

export default async function SetupViewPage({ params }: PageProps) {
  const resolvedParams = await Promise.resolve(params);
  const token = resolvedParams?.token?.trim();
  const data = await loadSetupViewData(token);

  if (!data) {
    notFound();
  }

  // Canonicalize legacy /setup-view/[token] URLs to https://esim.puresim.net/s/[token] in production
  const hdrs = await headers();
  const host = (hdrs.get('x-forwarded-host') || hdrs.get('host') || '').toLowerCase();
  const isLocal = host.includes('localhost') || host.includes('127.0.0.1');
  if (!isLocal) {
    redirect(getEsimOverviewUrl(data.setupToken));
  }

  return (
    <ClientPage
      orderId={data.orderId}
      orderStatus={data.orderStatus}
      maskedIccid={data.maskedIccid}
      hasIccid={data.hasIccid}
      setupToken={data.setupToken}
      checkoutRef={data.checkoutRef}
      smdpAddress={data.smdpAddress}
      activationCode={data.activationCode}
      apn={data.apn}
      qrCodeDataUrl={data.qrCodeDataUrl}
      countryName={data.countryName}
      countryCode={data.countryCode}
      planName={data.planName}
      flag={data.flag}
      dataGb={data.dataGb}
      validityDays={data.validityDays}
      token={data.setupToken}
      siblingEsims={data.siblingEsims}
      usageSmsEnabled={data.usageSmsEnabled}
      usageCheckUrl={data.usageCheckUrl}
      isExpired={data.isExpired}
    />
  );
}
