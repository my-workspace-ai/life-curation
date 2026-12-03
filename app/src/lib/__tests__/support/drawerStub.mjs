// 서랍 테스트용 가짜 알림·저장소·Supabase
/** @type {any} */
export const ctl = { session: { user: { id: 'u' } }, permission: 'granted', rows: [], rpc: {}, calls: [], selects: [], listeners: [], onSchedule: null, stored: null };
/** @type {Map<string, any>} */
export const scheduled = new Map();
/** @type {Map<string, any>} */
export const store = new Map();
/** @type {(event: string, session?: any) => void} */
export const emit = (event, session = null) => {
  ctl.session = session;
  for (const f of ctl.listeners) f(event, session);
};

export const SchedulableTriggerInputTypes = { DATE: 'date' };
export async function cancelScheduledNotificationAsync(id) {
  scheduled.delete(id);
}
export async function scheduleNotificationAsync(n) {
  await null;
  scheduled.set(n.identifier, n);
  ctl.onSchedule?.(n);
}
export const readNotificationPermission = async () => ctl.permission;

export const readStoredSession = async () => ctl.stored;

export const ensureNotificationPermission = async () => (ctl.calls.push('ask'), ctl.permission);
export const authDeps = { getAccessToken: async () => (ctl.session ? 't' : null), refreshAccessToken: async () => null };
export const SUPABASE_URL = 'http://x';
const query = () => {
  const q = { select: (s) => (ctl.selects.push(s), q), eq: () => q, order: () => q, limit: () => q, abortSignal: () => q, in: () => q, then: (f, r) => Promise.resolve(ctl.rows).then((data) => ({ data, error: null })).then(f, r) };
  return q;
};
export const supabase = {
  from: query,
  rpc: async (name, args) => {
    ctl.calls.push(name);
    return ctl.rpc[name] ? ctl.rpc[name](args) : { data: [], error: null };
  },
  auth: { onAuthStateChange: (f) => ctl.listeners.push(f), getSession: async () => ({ data: { session: ctl.session } }) },
};

export default {
  getItem: async (k) => store.get(k) ?? null,
  setItem: async (k, v) => void store.set(k, v),
  removeItem: async (k) => void store.delete(k),
};
