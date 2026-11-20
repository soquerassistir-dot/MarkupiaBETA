import { createClient } from '@neon/neon-js';

const client = createClient({
  auth: { url: 'https://ep-solitary-silence-b6rps4y5.neonauth.c-2.sa-east-1.aws.neon.tech/neondb/auth' },
  dataApi: { url: 'https://ep-solitary-silence-b6rps4y5.apirest.c-2.sa-east-1.aws.neon.tech/neondb/rest/v1' }
});

const fail = (message, code = 'MARKUPIA_BRIDGE_ERROR') => ({ data: null, error: { message: String(message), code } });
const rpcNames = {
  claim_daily_blox: 'markupia_claim_daily',
  buy_item: 'markupia_buy_item',
  send_friend_request: 'markupia_v2_send_friend_request',
  respond_friend_request: 'markupia_v2_respond_friend_request',
  cancel_friend_request: 'markupia_v2_cancel_friend_request',
  remove_friend: 'markupia_v2_remove_friend'
};
let currentUser = null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function rpc(name, args) {
  if (name === 'markupia_ensure_birthdate') return { data: null, error: null };
  try {
    return await client.rpc(rpcNames[name] || name, args);
  } catch (error) {
    return fail(error?.message ?? error);
  }
}

async function getLegacyUserId() {
  const res = await rpc('markupia_my_legacy_id');
  if (res.error) return null;
  const id = typeof res.data === 'string' ? res.data : res.data?.id ?? res.data?.legacy_id;
  return UUID.test(id ?? '') ? id : null;
}

async function session() {
  try {
    const result = await client.auth.getSession();
    if (result?.error) return { data: { session: null }, error: result.error };
    const raw = result?.data ?? result ?? {};
    const s = raw.session ?? null;
    const neonUser = raw.user ?? s?.user ?? null;
    if (!s || !neonUser?.id) {
      currentUser = null;
      return { data: { session: null }, error: null };
    }
    const legacyId = await getLegacyUserId();
    const metadata = neonUser.user_metadata ?? neonUser.metadata ?? {};
    const user = {
      ...neonUser,
      id: legacyId ?? neonUser.id,
      neon_auth_id: neonUser.id,
      legacy_linked: Boolean(legacyId),
      user_metadata: metadata
    };
    currentUser = user;
    return { data: { session: { ...s, user } }, error: null };
  } catch (error) {
    currentUser = null;
    return { data: { session: null }, error: { message: 'Erro ao recuperar sessao Neon: ' + (error?.message ?? String(error)) } };
  }
}

async function sessionAfterLogin() {
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await session();
    if (result.data?.session?.user) return result;
    if (attempt < 3) await sleep(250 * (attempt + 1));
  }
  return fail('Autenticacao recebida, mas a sessao ainda nao esta disponivel. Atualize a pagina.');
}

// The native Better Auth getSession().session.token is an opaque cookie token.
// Use Neon Auth's JWT plugin; only a signed JWT works with the Data API.
const isJWT = value => typeof value === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
async function getAccessToken() {
  // Prefer the official Neon Auth JWT helper. It is distinct from the
  // Better Auth opaque session token and can be used for Data API RLS.
  if (typeof client.auth.getJWTToken === 'function') {
    try {
      const token = await client.auth.getJWTToken();
      if (isJWT(token)) return token;
    } catch (error) {
      console.warn('[Neon Auth] getJWTToken failed:', error?.message || String(error));
    }
  }
  if (typeof client.auth.token === 'function') {
    try {
      const response = await client.auth.token();
      const token = response?.data?.token ?? response?.token ?? null;
      if (isJWT(token)) return token;
    } catch (error) {
      console.warn('[Neon Auth] token failed:', error?.message || String(error));
    }
  }
  try {
    const response = await client.auth.getSession();
    const raw = response?.data ?? response ?? {};
    const token = raw?.session?.access_token ?? null;
    return isJWT(token) ? token : null;
  } catch (error) {
    console.warn('[Neon Auth] session JWT unavailable:', error?.message || String(error));
    return null;
  }
}

const auth = {
  getSession: session,
  getAccessToken,
  async getUser() {
    const s = await session();
    return { data: { user: s.data?.session?.user ?? null }, error: s.error };
  },
  onAuthStateChange() {
    return { data: { subscription: { unsubscribe() {} } } };
  },
  async signInWithPassword({ email, password }) {
    try {
      const r = await client.auth.signIn.email({ email, password });
      if (r?.error) return { data: { user: null, session: null }, error: r.error };
      const s = await sessionAfterLogin();
      if (s.error) return { data: { user: null, session: null }, error: s.error };
      return { data: { user: s.data.session.user, session: s.data.session }, error: null };
    } catch (e) { return fail(e?.message ?? e); }
  },
  async signUp({ email, password, options }) {
    try {
      const r = await client.auth.signUp.email({ email, password, name: options?.data?.username ?? '' });
      if (r?.error) return { data: null, error: r.error };
      const s = await sessionAfterLogin();
      if (s.error || !s.data?.session?.user) return { data: null, error: s.error ?? { message: 'Account created, but the session is not ready yet. Please sign in again.' } };
      const username = options?.data?.username;
      const birthdate = options?.data?.birthdate || null;
      const completed = await rpc('markupia_complete_signup', { p_username: username, p_birthdate: birthdate });
      if (completed.error) return { data: null, error: { message: 'Conta Neon criada, mas nao foi possivel concluir o perfil: ' + completed.error.message } };
      const linkedSession = await session();
      if (linkedSession.error || !linkedSession.data?.session?.user?.legacy_linked) {
        return { data: null, error: { message: 'Perfil criado, mas o vinculo nao ficou disponivel. Entre novamente.' } };
      }
      return { data: { user: linkedSession.data.session.user, session: linkedSession.data.session }, error: null };
    } catch (e) { return fail(e?.message ?? e); }
  },
  async signOut() {
    try { const res = await client.auth.signOut(); currentUser = null; return { error: res?.error ?? null }; }
    catch (e) { return fail(e?.message ?? e); }
  }
};

class Query {
  constructor(table) {
    this.table = table;
    this.filters = [];
    this.action = 'select';
    this.payload = null;
    this.isSingle = false;
    this.allowEmpty = true;
    this.limitNum = null;
    this.orderBy = null;
    this.columns = '*';
    this.returnRows = false;
  }
  select(columns = '*') { this.columns = columns; this.returnRows = true; return this; }
  eq(key, value) { this.filters.push([key, 'eq', value]); return this; }
  ilike(key, value) { this.filters.push([key, 'ilike', value]); return this; }
  in(key, value) { this.filters.push([key, 'in', value]); return this; }
  contains(key, value) { this.filters.push([key, 'contains', value]); return this; }
  or(value) { this.filters.push(['or', 'raw', value]); return this; }
  is(key, value) { this.filters.push([key, 'is', value]); return this; }
  gte(key, value) { this.filters.push([key, 'gte', value]); return this; }
  lte(key, value) { this.filters.push([key, 'lte', value]); return this; }
  gt(key, value) { this.filters.push([key, 'gt', value]); return this; }
  lt(key, value) { this.filters.push([key, 'lt', value]); return this; }
  neq(key, value) { this.filters.push([key, 'neq', value]); return this; }
  order(key, options = {}) { this.orderBy = [key, options]; return this; }
  limit(value) { this.limitNum = value; return this; }
  maybeSingle() { this.isSingle = true; this.allowEmpty = true; return this; }
  single() { this.isSingle = true; this.allowEmpty = false; return this; }
  update(value) { this.action = 'update'; this.payload = value; return this; }
  insert(value) { this.action = 'insert'; this.payload = value; return this; }
  upsert(value) { this.action = 'upsert'; this.payload = value; return this; }
  delete() { this.action = 'delete'; return this; }
  then(resolve, reject) { return this.run().then(resolve, reject); }

  applyFilters(q) {
    for (const [key, op, value] of this.filters) {
      if (op === 'raw') q = q.or(value);
      else if (op === 'in') q = q.in(key, value);
      else if (op === 'contains') q = q.contains(key, value);
      else if (op === 'is') q = q.is(key, value);
      else q = q[op](key, value);
    }
    if (this.orderBy) q = q.order(this.orderBy[0], this.orderBy[1]);
    if (this.limitNum !== null) q = q.limit(this.limitNum);
    if (this.isSingle) q = this.allowEmpty ? q.maybeSingle() : q.single();
    return q;
  }
  filterLocal(rows) {
    for (const [key, op, value] of this.filters) {
      if (op === 'eq') rows = rows.filter(row => String(row[key]) === String(value));
      else if (op === 'in') rows = rows.filter(row => value.map(String).includes(String(row[key])));
      else if (op === 'contains') rows = rows.filter(row => {
        const current = row[key];
        if (Array.isArray(current) && Array.isArray(value)) return value.every(item => current.some(v => String(v) === String(item)));
        if (current && typeof current === 'object' && value && typeof value === 'object' && !Array.isArray(value)) return Object.entries(value).every(([k, v]) => current[k] === v);
        return false;
      });
      else if (op === 'ilike') {
        const re = new RegExp('^' + String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', 'i');
        rows = rows.filter(row => re.test(String(row[key] ?? '')));
      } else if (op === 'is') rows = rows.filter(row => row[key] === value);
      else if (op === 'gte') rows = rows.filter(row => row[key] >= value);
      else if (op === 'lte') rows = rows.filter(row => row[key] <= value);
      else if (op === 'lt') rows = rows.filter(row => row[key] < value);
      else if (op === 'gt') rows = rows.filter(row => row[key] > value);
      else if (op === 'neq') rows = rows.filter(row => row[key] !== value);
      else if (op === 'raw') {
        const conditions = String(value).split(',').map(x => x.match(/^([a-zA-Z_]\w*)\.eq\.(.*)$/)).filter(Boolean);
        if (conditions.length) rows = rows.filter(row => conditions.some(match => String(row[match[1]]) === match[2]));
      }
    }
    if (this.orderBy) {
      const [col, opts] = this.orderBy;
      rows.sort((a,b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (opts.ascending ? 1 : -1));
    }
    if (this.limitNum !== null) rows = rows.slice(0, this.limitNum);
    return rows;
  }
  formatLocal(rows) {
    if (this.columns !== '*') {
      const names = this.columns.split(',').map(x => x.trim());
      rows = rows.map(row => Object.fromEntries(names.map(name => [name, row[name]])));
    }
    if (this.isSingle) {
      if (!rows.length && !this.allowEmpty) return fail('Nenhum registro encontrado', 'PGRST116');
      return { data: rows[0] ?? null, error: null };
    }
    return { data: rows, error: null };
  }
  async run() {
    try {
      if (this.table === 'profiles' && this.action === 'select') {
        // Never derive ownership statistics from the public profile feed: it intentionally
        // omits owned_items. A dedicated aggregate RPC is needed for a real sales count.
        if (this.filters.some(([key, op]) => key === 'owned_items' && op === 'contains')) {
          return fail('Contagem de proprietarios indisponivel sem RPC agregada segura.', 'MARKUPIA_AGGREGATE_REQUIRED');
        }
        const [me, everybody, publicAvatarData] = await Promise.all([
          rpc('markupia_my_profile'),
          rpc('markupia_public_profiles'),
          rpc('markupia_v3_public_profile_display')
        ]);
        if (me.error) return me;
        if (everybody.error) return everybody;
        let rows = Array.isArray(everybody.data) ? everybody.data.slice() : [];
        if (!publicAvatarData.error && Array.isArray(publicAvatarData.data)) {
          const publicEquipment = new Map(publicAvatarData.data.map(item => [item.id, item]));
          rows = rows.map(row => {
            const extra = publicEquipment.get(row.id);
            if (!extra) return row;
            return { ...row,
              equipped_items: extra.equipped_items ?? row.equipped_items ?? {},
              is_adm: extra.is_adm ?? row.is_adm ?? false,
              is_official: extra.is_official ?? row.is_official ?? false,
              blox: extra.blox ?? row.blox ?? null
            };
          });
        } else if (publicAvatarData.error) {
          console.warn('[Markupia] Dados visuais publicos indisponiveis:',
            publicAvatarData.error.message || publicAvatarData.error);
        }
        if (me.data) {
          const idx = rows.findIndex(row => row.id === me.data.id);
          if (idx >= 0) rows[idx] = me.data;
          else rows.push(me.data);
        }
        return this.formatLocal(this.filterLocal(rows));
      }
      if (this.table === 'profiles' && this.action === 'update') {
        if (!this.filters.some(([key, op, value]) => key === 'id' && op === 'eq' && value === currentUser?.id)) {
          return fail('Atualizacao deve filtrar o usuario autenticado.');
        }
        const keys = Object.keys(this.payload ?? {});
        if (keys.length === 1 && keys[0] === 'avatar_colors') {
          const r = await rpc('markupia_update_my_avatar', { p_colors: this.payload.avatar_colors });
          return { data: this.returnRows ? r.data : null, error: r.error };
        }
        if (keys.length === 1 && keys[0] === 'equipped_items') {
          const r = await rpc('markupia_v2_update_equipped', { p_equipped_items: this.payload.equipped_items });
          return { data: this.returnRows ? r.data : null, error: r.error };
        }
        return fail('Campos de perfil nao permitidos: ' + keys.join(', '));
      }
      if (this.table === 'profiles') return fail('Perfil exige autenticacao e RPC autorizada.');
      if (this.table === 'profile_private' && this.action !== 'select') return fail('Alteracao de dado privado nao permitida.');
      if (!client.from) return fail('Incompatible Neon SDK: client.from is unavailable.');
      let q = client.from(this.table);
      if (this.action === 'select') q = q.select(this.columns);
      else if (this.action === 'insert') q = q.insert(this.payload);
      else if (this.action === 'update') q = q.update(this.payload);
      else if (this.action === 'upsert') q = q.upsert(this.payload);
      else if (this.action === 'delete') q = q.delete();
      if (this.action !== 'select' && this.returnRows) q = q.select(this.columns);
      const result = await this.applyFilters(q);
      if (result?.error) {
        console.warn('[Markupia/Neon]', this.table, this.action, result.error.code ?? '', result.error.message);
      }
      return result;
    } catch (e) { return fail(e?.message ?? e); }
  }
}

// Realtime: the Data API does not provide the Supabase Realtime protocol.
// This layer preserves the channel interface and queries only data visible through RLS.
class PollingChannel {
  constructor(name, options = {}) {
    this.name = name;
    this.options = options;
    this.listeners = [];
    this.timer = null;
    this.closed = false;
    this.busy = false;
    this.seen = null;
    this.presence = {};
    this.meta = null;
  }
  on(type, filter, callback) {
    if (typeof filter === 'function') { callback = filter; filter = {}; }
    this.listeners.push({ type, filter: filter ?? {}, callback });
    return this;
  }
  presenceState() { return this.presence; }
  async track(meta) {
    this.meta = { ...meta };
    return this.ping();
  }
  async ping() {
    if (!this.meta || this.closed) return;
    const res = await rpc('markupia_v2_presence_ping', {
      p_game: this.meta.game ?? null,
      p_room: this.meta.room ?? null
    });
    if (res.error) console.warn('[Markupia] Presence ping:', res.error.message);
  }
  async poll() {
    if (this.busy || this.closed) return;
    this.busy = true;
    try {
      if (this.listeners.some(x => x.type === 'presence')) {
        await this.ping();
        const res = await rpc('markupia_v2_presence_list');
        if (!res.error && Array.isArray(res.data)) {
          const next = {};
          for (const p of res.data) {
            if (!p.user_id) continue;
            next[p.user_id] = [{ username: p.username, game: p.game, room: p.room, online_at: p.online_at }];
          }
          this.presence = next;
          for (const l of this.listeners.filter(x => x.type === 'presence')) {
            if (l.filter?.event === 'sync') l.callback?.();
          }
        }
      }
      for (const l of this.listeners.filter(x => x.type === 'postgres_changes')) {
        const table = l.filter?.table;
        if (!['direct_messages', 'friend_requests', 'custom_accessories'].includes(table)) continue;
        const res = await client.from(table).select('*').order('created_at', { ascending: false }).limit(300);
        if (res.error || !Array.isArray(res.data)) continue;
        const previous = l.previous;
        const now = new Map(res.data.map(row => [String(row.id), JSON.stringify(row)]));
        if (previous) {
          for (const row of res.data) {
            const old = previous.get(String(row.id));
            const type = !old ? 'INSERT' : old === JSON.stringify(row) ? null : 'UPDATE';
            if (type && (l.filter.event === '*' || l.filter.event === type)) l.callback?.({ eventType: type, new: row, old: old ? JSON.parse(old) : {} });
          }
          for (const [id, raw] of previous) {
            if (!now.has(id) && (l.filter.event === '*' || l.filter.event === 'DELETE')) l.callback?.({ eventType: 'DELETE', old: JSON.parse(raw), new: null });
          }
        }
        l.previous = now;
      }
    } catch (error) { console.warn('[Markupia] Polling:', error?.message ?? error); }
    finally { this.busy = false; }
  }
  subscribe(cb) {
    queueMicrotask(() => { if (!this.closed) { cb?.('SUBSCRIBED'); this.poll(); } });
    this.timer = setInterval(() => this.poll(), 12000);
    return this;
  }
  async unsubscribe() { this.closed = true; if (this.timer) clearInterval(this.timer); return 'ok'; }
}

const channels = new Set();
const bridge = {
  auth,
  rpc,
  from: table => new Query(table),
  channel(name, options) { const c = new PollingChannel(name, options); channels.add(c); return c; },
  async removeChannel(channel) { channels.delete(channel); return channel?.unsubscribe(); },
  storage: {
    from() {
      return {
        async upload() { return fail('File uploads require configured object storage; Neon PostgreSQL does not store GLB/PNG files.'); },
        getPublicUrl() { return { data: { publicUrl: '' } }; }
      };
    }
  }
};

window.markupiaNeonClient = client;
window.markupiaNeonBridge = bridge;
window.createSupabaseClient = () => bridge; // Compatibility with legacy code without initializing Supabase.
export { client, bridge, rpc };
