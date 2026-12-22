import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { createServiceClient } from '@/lib/supabase/server';
import { fulfillOrders } from '@/lib/fulfillment';
import { isUuid } from '@/lib/utils';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const signatureHeader = request.headers.get('x-pure-wallet-signature') || '';

    const secret = process.env.SHOP_WEBHOOK_SECRET;
    if (!secret) {
      console.error('[pure-wallet Webhook] SHOP_WEBHOOK_SECRET is not configured');
      return NextResponse.json({ error: 'Webhook secret not configured' }, { status: 500 });
    }

    // Compute and verify HMAC-SHA256 signature
    const computedSignature = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');

    const sigBuffer = Buffer.from(signatureHeader);
    const compBuffer = Buffer.from(computedSignature);

    if (sigBuffer.length !== compBuffer.length || !crypto.timingSafeEqual(sigBuffer, compBuffer)) {
      console.warn('[pure-wallet Webhook] Invalid signature received');
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
    }

    const payload = JSON.parse(rawBody) as {
      order_id: string;
      status: 'pending' | 'paid' | 'partially_paid' | 'expired' | 'detected' | 'cancelled';
      amount_ltc: number;
      received_amount: number;
      tx_hash: string | null;
      confirmations?: number;
      paid_at: string | null;
      address?: string | null;
    };

    const { order_id, status, paid_at, confirmations } = payload;
    const received_amount = Number(payload.received_amount || 0);
    const tx_hash = typeof payload.tx_hash === 'string' && payload.tx_hash.trim().length > 0
      ? payload.tx_hash.trim()
      : null;

    if (!Number.isFinite(received_amount) || received_amount < 0) {
      console.warn(`[pure-wallet Webhook] Invalid received_amount for order ${order_id}: ${payload.received_amount}`);
      return NextResponse.json({ error: 'Invalid received_amount' }, { status: 400 });
    }

    console.log(`[pure-wallet Webhook] Received status update for order ${order_id}: ${status} (received: ${received_amount}, confirmations: ${confirmations ?? 0}, tx: ${tx_hash ?? 'none'})`);

    if (!isUuid(order_id)) {
      console.error(`[pure-wallet Webhook] Invalid UUID format for order_id: ${order_id}`);
      return NextResponse.json({ error: 'Invalid order_id format' }, { status: 400 });
    }

    const db = createServiceClient();

    // 1. Fetch current session status
    const { data: session, error: fetchErr } = await db
      .from('crypto_sessions')
      .select('*')
      .eq('id', order_id)
      .maybeSingle();

    if (fetchErr || !session) {
      console.error(`[pure-wallet Webhook] Session ${order_id} not found in DB`);
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    // Optional wallet address integrity verification if provided by gateway
    if (payload.address && session.wallet_address && session.wallet_address !== 'TBD') {
      if (payload.address.trim().toLowerCase() !== String(session.wallet_address).trim().toLowerCase()) {
        console.error(`[CRITICAL SECURITY ALERT] Webhook address mismatch for session ${order_id}: got ${payload.address}, expected ${session.wallet_address}`);
        return NextResponse.json({ error: 'Wallet address mismatch' }, { status: 409 });
      }
    }

    // ── GLOBAL TX_HASH COLLISION & RE-USE GUARD (applies to ALL statuses incl. expired/review!) ──
    const isRealTxHash = Boolean(tx_hash && !tx_hash.endsWith('_check'));
    if (isRealTxHash && tx_hash) {
      const { data: duplicateClaims } = await db
        .from('crypto_sessions')
        .select('id, status, customer_email, wallet_address')
        .eq('tx_hash', tx_hash)
        .in('status', ['paid', 'detected', 'review'])
        .neq('id', order_id);

      const claimedByPaid = (duplicateClaims || []).filter((d: any) => d.status === 'paid');
      if (claimedByPaid.length > 0) {
        console.error(
          `[CRITICAL SECURITY ALERT] Webhook blocked: tx_hash ${tx_hash} is ALREADY claimed by paid session(s) ${claimedByPaid.map((d: any) => d.id).join(', ')}! Rejecting update for session ${order_id} (status=${session.status}).`
        );
        return NextResponse.json(
          { success: false, error: 'TX_HASH_ALREADY_CLAIMED', status: session.status },
          { status: 409 }
        );
      }

      // Even if only claimed by another active 'detected'/'review' session, block duplicate assignment
      // on already-closed sessions so one on-chain tx cannot pollute multiple expired/fake orders.
      const isClosedForDup = session.status === 'cancelled' || session.status === 'expired';
      if (isClosedForDup && duplicateClaims && duplicateClaims.length > 0) {
        console.warn(
          `[pure-wallet Webhook] Blocked duplicate tx_hash ${tx_hash} on closed session ${order_id}; already associated with ${duplicateClaims.map((d: any) => `${d.id}(${d.status})`).join(', ')}`
        );
        return NextResponse.json({ success: true, status: session.status, ignored: 'duplicate_tx_hash' });
      }
    }

    const isAlreadyClosed = session.status === 'cancelled' || session.status === 'expired' || session.status === 'review';

    if (isAlreadyClosed) {
      // Only treat genuine active-payment webhook statuses with a verified unclaimed tx_hash as late payments.
      // Never revive an expired session because an 'expired'/'cancelled' event carried a stale received_amount!
      const isLatePaymentSignal =
        (status === 'paid' || status === 'detected' || status === 'partially_paid') &&
        received_amount > 0 &&
        Boolean(tx_hash);

      if (isLatePaymentSignal) {
        // Check that this session isn't already stamped with a different valid state
        if (session.status === 'review' && session.tx_hash === tx_hash) {
          return NextResponse.json({ success: true, status: 'review' });
        }

        // Check expected timestamp window: reject ancient/replayed tx payloads long after grace period
        const expMs = session.expires_at ? new Date(session.expires_at).getTime() : 0;
        if (expMs > 0 && Date.now() > expMs + 6 * 60 * 60 * 1000 && session.status !== 'review') {
          console.warn(`[pure-wallet Webhook] Ignored very stale late-payment signal on ${session.status} session ${order_id} (expired at ${session.expires_at}).`);
          return NextResponse.json({ success: true, status: session.status, ignored: 'past_late_window' });
        }

        // Late payment on cancelled/expired session -> Mark as review, DO NOT FULFILL!
        await db
          .from('crypto_sessions')
          .update({
            status: 'review',
            received_amount,
            tx_hash,
            confirmations: confirmations ?? session.confirmations ?? 0,
            paid_at: paid_at || new Date().toISOString(),
          } as any)
          .eq('id', order_id)
          .neq('status', 'paid');

        const validOrderIds = (session.order_ids || []).filter(isUuid);
        if (validOrderIds.length > 0) {
          await db
            .from('orders')
            .update({
              status: 'review',
              payment_confirmed_at: paid_at || new Date().toISOString(),
            })
            .in('id', validOrderIds)
            .in('status', ['pending', 'expired', 'cancelled']);
        }

        console.log(`[pure-wallet Webhook] Late payment on ${session.status} session ${order_id}: marked as 'review' for manual verification. Automatic fulfillment skipped.`);
        return NextResponse.json({ success: true, status: 'review' });
      } else {
        return NextResponse.json({ success: true, status: session.status });
      }
    }

    let effectiveStatus: 'pending' | 'paid' | 'partially_paid' | 'expired' | 'detected' | 'cancelled' | 'review' = status;

    let minPaymentPct = 98;
    try {
      const { data: coinRow } = await db
        .from('crypto_coins')
        .select('min_payment_pct')
        .eq('code', session.coin.toUpperCase())
        .maybeSingle();
      if (coinRow && typeof coinRow.min_payment_pct === 'number' && coinRow.min_payment_pct > 0 && coinRow.min_payment_pct <= 100) {
        minPaymentPct = coinRow.min_payment_pct;
      }
    } catch {}

    const expectedAmount = Number(session.crypto_amount || 0);
    const requiredThreshold = expectedAmount * (minPaymentPct / 100);

    if (status === 'partially_paid' && expectedAmount > 0) {
      const reqConfs = Number(session.confirmations_required || 1);
      const curConfs = confirmations ?? session.confirmations ?? 0;

      if (received_amount >= requiredThreshold) {
        effectiveStatus = curConfs >= reqConfs ? 'paid' : 'detected';
        console.log(`[pure-wallet Webhook] Overriding webhook partially_paid to ${effectiveStatus} via min_payment_pct (${minPaymentPct}%) tolerance`);
      }
    }

    // Late payment check against session.expires_at
    const isLate = session.expires_at && new Date() > new Date(session.expires_at);
    if (isLate && (effectiveStatus === 'paid' || status === 'paid')) {
      effectiveStatus = 'review';
      console.log(`[pure-wallet Webhook] Payment arrived after session.expires_at (${session.expires_at}). Marked as review for manual handling.`);
    }

    // Hard gate: never transition to 'paid' without verified funds and a tx_hash
    if (effectiveStatus === 'paid' && (received_amount <= 0 || !tx_hash || (expectedAmount > 0 && received_amount < requiredThreshold))) {
      console.error(`[CRITICAL SECURITY GATE] Blocked webhook transition to 'paid' for session ${order_id}: received_amount=${received_amount}, threshold=${requiredThreshold}, tx_hash=${tx_hash}`);
      return NextResponse.json({ error: 'Cannot mark session paid without verified received funds and tx_hash' }, { status: 400 });
    }

    // 2. Update session status (if DB UNIQUE partial index fires 23505 on tx_hash, abort safely!)
    const updatePayload: Record<string, unknown> = {
      status: effectiveStatus,
      received_amount,
      tx_hash,
      paid_at: paid_at || (effectiveStatus === 'paid' ? new Date().toISOString() : null),
    };
    if (confirmations !== undefined) {
      updatePayload.confirmations = confirmations;
    }

    const { error: updateErr } = await db
      .from('crypto_sessions')
      .update(updatePayload as any)
      .eq('id', order_id)
      .not('status', 'in', ['cancelled', 'expired', 'review'] as any);

    if (updateErr) {
      const errMsg = updateErr.message || '';
      if ((updateErr as any).code === '23505' || errMsg.includes('uniq_crypto_sessions_paid_tx_hash')) {
        console.error(`[CRITICAL SECURITY ALERT] Unique index blocked duplicate tx_hash ${tx_hash} on session ${order_id}!`);
        return NextResponse.json({ error: 'TX_HASH_ALREADY_CLAIMED' }, { status: 409 });
      }
      console.error(`[pure-wallet Webhook] Failed to update session ${order_id} in DB:`, errMsg);
      return NextResponse.json({ error: 'Database update failed' }, { status: 500 });
    }

    // 3. Fulfill orders if payment is confirmed as paid
    const validOrderIds = (session.order_ids || []).filter(isUuid);

    if (effectiveStatus === 'paid' && validOrderIds.length > 0) {
      // ── HARD SECURITY GATE: NEVER FULFILL WITHOUT VERIFIED ON-CHAIN FUNDS ──
      if (received_amount <= 0 || (expectedAmount > 0 && received_amount < requiredThreshold)) {
        console.error(`[CRITICAL SECURITY GATE] Blocked webhook fulfillment for session ${order_id}: received_amount (${received_amount}) is <= 0 or below required threshold (${requiredThreshold})`);
        return NextResponse.json({ error: 'Cannot fulfill order without verified received funds' }, { status: 400 });
      }

      // Check if any orders for this session have not yet reached completed status
      const { data: currentOrders } = await db
        .from('orders')
        .select('id, status')
        .in('id', validOrderIds);

      const uncompletedOrders = (currentOrders || []).filter((o: any) => o.status !== 'completed');
      const uncompletedIds = uncompletedOrders.map((o: any) => o.id);

      if (session.status !== 'paid' || uncompletedIds.length > 0) {
        console.log(`[pure-wallet Webhook] Confirming payment & fulfilling orders: ${validOrderIds.join(', ')} (uncompleted: ${uncompletedIds.length})`);

        if (uncompletedIds.length > 0) {
          const { error: ordersErr } = await db
            .from('orders')
            .update({
              status: 'paid',
              payment_confirmed_at: new Date().toISOString(),
            })
            .in('id', uncompletedIds);

          if (ordersErr) {
            console.error(`[pure-wallet Webhook] Failed to update orders to paid status:`, ordersErr.message);
          } else {
            // Trigger background provisioning & emails
            fulfillOrders(db, uncompletedIds).then((results) => {
              console.log(`[pure-wallet Webhook] Fulfillment completed:`, JSON.stringify(results));
            }).catch((err) => {
              console.error(`[pure-wallet Webhook] Fulfillment error:`, err);
            });
          }
        }
      }
    } else if (effectiveStatus === 'review') {
      if (validOrderIds.length > 0) {
        await db
          .from('orders')
          .update({
            status: 'review',
            payment_confirmed_at: paid_at || new Date().toISOString(),
          })
          .in('id', validOrderIds)
          .in('status', ['pending']);
      }
    } else if (status === 'expired' || status === 'cancelled') {
      if (validOrderIds.length > 0) {
        await db
          .from('orders')
          .update({ status: 'expired' })
          .in('id', validOrderIds)
          .in('status', ['pending']);
      }
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[pure-wallet Webhook Error]', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
