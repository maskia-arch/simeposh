/**
 * Shop-owner acceptance test CLI for Update 2 (Abnahme #18).
 * Sends a single test SMS ONLY to an explicitly specified esimTranNo.
 *
 * Usage:
 *   Dry-run (default, NO SMS sent):
 *     npx tsx scripts/send-test-usage-sms.mjs --esim-tran-no=<TRAN_NO> --lang=de --template=A
 *   Live send (ONLY for shop owner on their own activated eSIM with smsStatus 1 or 2):
 *     npx tsx scripts/send-test-usage-sms.mjs --esim-tran-no=<TRAN_NO> --lang=de --template=A --send
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

const envText = fs.existsSync('.env.local') ? fs.readFileSync('.env.local', 'utf8') : '';
for (const line of envText.split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) {
    process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}

const args = process.argv.slice(2);
const getArg = (prefix) => {
  const found = args.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : '';
};

const esimTranNo = getArg('--esim-tran-no=');
const lang = (getArg('--lang=') || 'de').toLowerCase();
const template = (getArg('--template=') || 'A').toUpperCase();
const token = getArg('--token=') || 'TestToken1234567';
const doSend = args.includes('--send');

if (!esimTranNo) {
  console.error('ERROR: --esim-tran-no=<ESIM_TRAN_NO> is required.');
  process.exit(1);
}
if (!['de', 'en'].includes(lang)) {
  console.error('ERROR: --lang must be "de" or "en".');
  process.exit(1);
}
if (!['A', 'B', 'C', 'D', 'E'].includes(template)) {
  console.error('ERROR: --template must be A, B, C, D, or E.');
  process.exit(1);
}

const { queryEsimProfiles, sendEsimSms, maskTail } = await import('../lib/esimaccess/client.ts');
const { buildSmsMessage } = await import('../lib/sms-alerts.ts');

const qRes = await queryEsimProfiles({ esimTranNo });
if (!qRes.success || qRes.profiles.length === 0) {
  console.error(`ERROR: esimTranNo ${maskTail(esimTranNo)} not found via esim/query.`);
  process.exit(1);
}

const profile = qRes.profiles[0];
console.log(
  `Profile ${maskTail(esimTranNo)}: status=${profile.esimStatus}, smdp=${profile.smdpStatus}, smsStatus=${profile.smsStatus}, expires=${profile.expiredTime}`
);

if (profile.smsStatus !== 1 && profile.smsStatus !== 2) {
  console.error(`ABORT: smsStatus=${profile.smsStatus} (must be 1 or 2).`);
  process.exit(1);
}

const remainingBytes =
  profile.totalVolume !== null && profile.orderUsage !== null
    ? Math.max(0, profile.totalVolume - profile.orderUsage)
    : 2_469_606_195; // ~2.3 GB fallback for preview

const built = buildSmsMessage({
  template,
  lang,
  remainingBytes,
  remainingDays: 2,
  expiresAt: profile.expiredTime || new Date(Date.now() + 2 * 86400_000),
  token,
  isUnlimited: profile.dataType !== null && profile.dataType >= 2 && profile.dataType <= 4,
  renewable: profile.supportTopUpType === 2 || profile.supportTopUpType === 3,
});

console.log(`Rendered (${lang.toUpperCase()} / ${template}, ${built.septets} GSM-7 septets, valid=${built.valid}):`);
console.log(`  ${built.text}`);

if (!built.valid) {
  console.error(`ABORT: GSM-7/length check failed: ${built.reason}`);
  process.exit(1);
}

if (!doSend) {
  console.log('\n[DRY-RUN] No SMS was sent. Pass --send to actually dispatch to this explicit esimTranNo.');
  process.exit(0);
}

const res = await sendEsimSms({ esimTranNo, message: built.text });
console.log(`sendSms result for ${maskTail(esimTranNo)}:`, { success: res.success, errorCode: res.errorCode });
process.exit(res.success ? 0 : 1);
