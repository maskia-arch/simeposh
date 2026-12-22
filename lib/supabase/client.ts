/**
 * Mock browser-side client.
 * Routes database queries and authentication requests to local Next.js API endpoints.
 */
import { TableName, Row } from './postgresClient';

class BrowserQueryBuilder<T extends TableName = any, R = Row<T>, Single extends boolean = false> {
  private table: string;
  private selectFields: string = '*';
  private whereFilters: Array<{ col: string; op: string; val: any }> = [];
  private orFilters: string[] = [];
  private limitVal: number | null = null;
  private offsetVal: number | null = null;
  private isSingle: boolean = false;
  private isMaybeSingle: boolean = false;

  constructor(table: string) {
    this.table = table;
  }

  select(fields = '*', options?: { count?: 'exact' | 'planned' | 'estimated'; head?: boolean }): BrowserQueryBuilder<T, R, Single> {
    this.selectFields = fields;
    return this;
  }

  insert(data: any): BrowserQueryBuilder<T, R, Single> {
    return this;
  }

  update(data: any): BrowserQueryBuilder<T, R, Single> {
    return this;
  }

  upsert(data: any, options?: { onConflict?: string; ignoreDuplicates?: boolean }): BrowserQueryBuilder<T, R, Single> {
    return this;
  }

  delete(): BrowserQueryBuilder<T, R, Single> {
    return this;
  }

  eq(col: string, val: any): BrowserQueryBuilder<T, R, Single> {
    this.whereFilters.push({ col, op: '=', val });
    return this;
  }

  neq(col: string, val: any): BrowserQueryBuilder<T, R, Single> {
    this.whereFilters.push({ col, op: '!=', val });
    return this;
  }

  gt(col: string, val: any): BrowserQueryBuilder<T, R, Single> {
    this.whereFilters.push({ col, op: '>', val });
    return this;
  }

  gte(col: string, val: any): BrowserQueryBuilder<T, R, Single> {
    this.whereFilters.push({ col, op: '>=', val });
    return this;
  }

  lt(col: string, val: any): BrowserQueryBuilder<T, R, Single> {
    this.whereFilters.push({ col, op: '<', val });
    return this;
  }

  lte(col: string, val: any): BrowserQueryBuilder<T, R, Single> {
    this.whereFilters.push({ col, op: '<=', val });
    return this;
  }

  in(col: string, arr: any[]): BrowserQueryBuilder<T, R, Single> {
    this.whereFilters.push({ col, op: 'IN', val: arr });
    return this;
  }

  is(col: string, val: any): BrowserQueryBuilder<T, R, Single> {
    if (val === null) {
      this.whereFilters.push({ col, op: 'IS NULL', val: null });
    } else if (val === true) {
      this.whereFilters.push({ col, op: 'IS TRUE', val: null });
    } else if (val === false) {
      this.whereFilters.push({ col, op: 'IS FALSE', val: null });
    }
    return this;
  }

  or(filterStr: string): BrowserQueryBuilder<T, R, Single> {
    this.orFilters.push(filterStr);
    return this;
  }

  range(from: number, to: number): BrowserQueryBuilder<T, R, Single> {
    this.limitVal = to - from + 1;
    this.offsetVal = from;
    return this;
  }

  order(col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }): BrowserQueryBuilder<T, R, Single> {
    return this;
  }

  limit(val: number): BrowserQueryBuilder<T, R, Single> {
    this.limitVal = val;
    return this;
  }

  single(): BrowserQueryBuilder<T, R, true> {
    this.isSingle = true;
    return this as any;
  }

  maybeSingle(): BrowserQueryBuilder<T, R, true> {
    this.isMaybeSingle = true;
    return this as any;
  }

  async then<TResult1 = { data: Single extends true ? R | null : R[] | null; error: any; count?: number }, TResult2 = never>(
    onfulfilled?: ((value: { data: Single extends true ? R | null : R[] | null; error: any; count?: number }) => TResult1 | PromiseLike<TResult1>) | undefined | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | undefined | null
  ): Promise<TResult1 | TResult2> {
    try {
      const res = await this.execute();
      const val = {
        data: (this.isSingle || this.isMaybeSingle ? res.data : res.data) as any,
        error: res.error,
        count: res.count
      };
      if (onfulfilled) {
        return onfulfilled(val);
      }
      return val as any;
    } catch (err) {
      if (onrejected) {
        return onrejected(err);
      }
      throw err;
    }
  }

  private async execute(): Promise<{ data: any; error: any; count?: number }> {
    try {
      // Map known tables to whitelisted named queries; NEVER send table, selectFields, or filters over the wire!
      let queryName: string | null = null;
      if (this.table === 'esim_cash_accounts') queryName = 'userCashAccount';
      else if (this.table === 'orders') queryName = 'userOrders';
      else if (this.table === 'support_tickets') queryName = 'userTickets';
      else if (this.table === 'users') queryName = 'userProfile';
      else if (this.table === 'user_sessions') queryName = 'userSessions';

      if (!queryName) {
        return { data: null, error: { message: `Query on table "${this.table}" is not allowed from browser clients.` }, count: 0 };
      }

      const res = await fetch('/api/db-query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: queryName }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        return { data: null, error: { message: body.error || 'Query failed' }, count: 0 };
      }

      const payload = await res.json();
      if (payload && typeof payload === 'object' && !Array.isArray(payload) && ('data' in payload || 'error' in payload)) {
        return { data: payload.data ?? null, error: payload.error ?? null };
      }
      return { data: payload, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message }, count: 0 };
    }
  }
}

const authListeners = new Set<(event: string, session: any) => void>();
let broadcastChannel: BroadcastChannel | null = null;
if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
  try {
    broadcastChannel = new BroadcastChannel('puresim_auth_channel');
    broadcastChannel.onmessage = (msg) => {
      if (msg.data?.type === 'AUTH_STATE_CHANGE') {
        notifyAuthListeners(msg.data.event, msg.data.session);
      }
    };
  } catch {}
}

let lastKnownUserId: string | null = null;

function notifyAuthListeners(event: string, session: any) {
  authListeners.forEach((cb) => {
    try {
      cb(event, session);
    } catch (e) {
      console.error('[AuthClient] listener callback error:', e);
    }
  });
}

class BrowserAuthClient {
  async getUser() {
    try {
      const res = await fetch('/api/auth/me');
      if (!res.ok) {
        return { data: { user: null }, error: null };
      }
      const body = await res.json();
      return { data: { user: body.user }, error: null };
    } catch {
      return { data: { user: null }, error: null };
    }
  }

  onAuthStateChange(callback: (event: string, session: any) => void) {
    authListeners.add(callback);

    this.getUser().then(({ data }) => {
      const user = data?.user;
      lastKnownUserId = user?.id || null;
      const session = user ? { user, access_token: 'dummy' } : null;
      callback(user ? 'SIGNED_IN' : 'SIGNED_OUT', session);
    });

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        this.getUser().then(({ data }) => {
          const user = data?.user;
          const currentId = user?.id || null;
          if (currentId !== lastKnownUserId) {
            lastKnownUserId = currentId;
            const session = user ? { user, access_token: 'dummy' } : null;
            notifyAuthListeners(user ? 'SIGNED_IN' : 'SIGNED_OUT', session);
          }
        });
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'puresim_auth_event' || e.key === 'esim_checkout_email') {
        this.getUser().then(({ data }) => {
          const user = data?.user;
          const currentId = user?.id || null;
          lastKnownUserId = currentId;
          const session = user ? { user, access_token: 'dummy' } : null;
          notifyAuthListeners(user ? 'SIGNED_IN' : 'SIGNED_OUT', session);
        });
      }
    };

    if (typeof window !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
      window.addEventListener('storage', handleStorage);
    }

    return {
      data: {
        subscription: {
          unsubscribe() {
            authListeners.delete(callback);
            if (typeof window !== 'undefined') {
              document.removeEventListener('visibilitychange', handleVisibility);
              window.removeEventListener('storage', handleStorage);
            }
          }
        }
      }
    };
  }

  async signInWithPassword({ email, password }: any) {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const contentType = res.headers.get('content-type') || '';
      const retryAfterHeader = res.headers.get('retry-after');

      if (res.status === 429) {
        let retrySeconds = retryAfterHeader ? parseInt(retryAfterHeader, 10) : 30;
        if (isNaN(retrySeconds) || retrySeconds <= 0) retrySeconds = 30;
        if (contentType.includes('application/json')) {
          const body = await res.json().catch(() => ({}));
          if (body.retryAfter) retrySeconds = body.retryAfter;
        }
        return {
          data: null,
          error: {
            message: 'rate_limited',
            status: 429,
            retryAfter: retrySeconds,
          },
        };
      }

      if (!res.ok) {
        let errorMsg = 'Ungültige Anmeldedaten.';
        if (contentType.includes('application/json')) {
          const body = await res.json().catch(() => ({}));
          errorMsg = body.error || errorMsg;
        }
        return { data: null, error: { message: errorMsg, status: res.status } };
      }

      const body = await res.json();
      const user = body.user;
      lastKnownUserId = user?.id || null;
      const session = user ? { user, access_token: 'dummy' } : null;
      notifyAuthListeners('SIGNED_IN', session);
      if (broadcastChannel) {
        broadcastChannel.postMessage({ type: 'AUTH_STATE_CHANGE', event: 'SIGNED_IN', session });
      }
      try {
        localStorage.setItem('puresim_auth_event', String(Date.now()));
      } catch {}
      return { data: body, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message } };
    }
  }

  async signUp({ email, password, options }: any) {
    try {
      const fullName = options?.data?.full_name || '';
      const turnstileToken = options?.data?.turnstileToken || undefined;
      const website = options?.data?.website || undefined;
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, fullName, turnstileToken, website }),
      });
      const body = await res.json();
      if (!res.ok) {
        return { data: null, error: { message: body.error || 'Registration failed' } };
      }
      return { data: body, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message } };
    }
  }

  async signOut() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
      lastKnownUserId = null;
      notifyAuthListeners('SIGNED_OUT', null);
      if (broadcastChannel) {
        broadcastChannel.postMessage({ type: 'AUTH_STATE_CHANGE', event: 'SIGNED_OUT', session: null });
      }
      try {
        localStorage.setItem('puresim_auth_event', String(Date.now()));
      } catch {}
      return { error: null };
    } catch (err: any) {
      return { error: { message: err.message } };
    }
  }
}

export async function fetchNamedQuery(queryName: string, params?: Record<string, any>) {
  try {
    const res = await fetch('/api/db-query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: queryName, params }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { data: null, error: { message: body.error || 'Query failed' } };
    }
    const payload = await res.json();
    if (payload && typeof payload === 'object' && !Array.isArray(payload) && ('data' in payload || 'error' in payload)) {
      return { data: payload.data ?? null, error: payload.error ?? null };
    }
    return { data: payload, error: null };
  } catch (err: any) {
    return { data: null, error: { message: err.message } };
  }
}

export function createClient() {
  return {
    from: <T extends TableName = any>(table: T) => new BrowserQueryBuilder<T>(table),
    auth: new BrowserAuthClient(),
    namedQuery: (queryName: string, params?: Record<string, any>) => fetchNamedQuery(queryName, params),
  };
}
