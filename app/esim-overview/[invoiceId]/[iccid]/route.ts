import { GET as handleLegacySetupRedirect } from '@/app/[invoiceId]/[iccid]/route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handleLegacySetupRedirect;
