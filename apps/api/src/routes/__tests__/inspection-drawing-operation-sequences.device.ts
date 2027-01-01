/** 検査図面の操作の組み合わせ試験の、端末側の部品(保存先の idb、回線の状態、通信)。 */
import type { FastifyInstance } from 'fastify';

type Store = { keyPath?: string; rows: Map<string, unknown> };
const databases = new Map<string, Map<string, Store>>();
let page = 0; // 開き直しの後は、古いページの idb への書き込みを捨てる
export const nextPage = () => { page++; };

/** 端末の送信待ちと控えが使う idb の分だけの偽物。データベース名ごとに残り、開き直しでも消えない。 */
export const openDB = async (name: string, _version: number, options?: { upgrade?: (...args: any[]) => void }) => {
  let stores = databases.get(name);
  const upgrading = !stores;
  if (!stores) databases.set(name, stores = new Map());
  const owner = stores, mine = page;
  const store = (storeName: string) => {
    const found = owner.get(storeName);
    if (!found) throw new Error(`idb の偽物に ${storeName} が無い`);
    return found;
  };
  const keyOf = (target: Store, value: any, key?: string) => key ?? String(value[target.keyPath!]);
  const read = async (storeName: string, key: string) => structuredClone(store(storeName).rows.get(key));
  const write = async (storeName: string, value: unknown, key?: string) => {
    const target = store(storeName);
    if (mine === page) target.rows.set(keyOf(target, value, key), structuredClone(value));
  };
  const remove = async (storeName: string, key: string) => { if (mine === page) store(storeName).rows.delete(key); };
  const database = {
    close() {},
    createObjectStore(storeName: string, config?: { keyPath?: string }) {
      owner.set(storeName, { keyPath: config?.keyPath, rows: new Map() });
      return { createIndex() {} };
    },
    get: read,
    getAll: async (storeName: string) => [...store(storeName).rows.values()].map(value => structuredClone(value)),
    put: write,
    delete: remove,
    transaction: (storeName: string) => {
      const scoped = {
        get: (key: string) => read(storeName, key),
        put: (value: unknown, key?: string) => write(storeName, value, key),
        delete: (key: string) => remove(storeName, key)
      };
      return { store: scoped, objectStore: () => scoped, done: Promise.resolve(), abort() {} };
    }
  };
  if (upgrading) {
    const ignored = { createIndex() {}, clear: async () => {}, delete: async () => {} };
    options?.upgrade?.(database, 0, 1, { objectStore: () => ignored });
  }
  return database;
};

/** 端末の登録キー。通りごとに替える。 */
export const identity = { clientKey: '' };
export const net = {
  offline: false,
  /** 次の保存で応答を失う。届かない(drop-request)か、届いて返事だけ消える(drop-reply)か。 */
  fault: null as null | 'drop-request' | 'drop-reply'
};

export function resetDevice(clientKey: string) {
  databases.clear();
  identity.clientKey = clientKey;
  Object.assign(net, { offline: false, fault: null });
}

const networkError = (config: unknown) => Object.assign(new Error('Network Error'), { config, isAxiosError: true, code: 'ERR_NETWORK' });

/** 端末の axios の送り先を app.inject にする。保存(saveId を持つ要求)は observe を通して流す。 */
export function createAdapter(app: FastifyInstance, api: () => { getUri: (config: any) => string },
  observe: <T extends { statusCode: number }>(saveId: string, send: () => Promise<T>) => Promise<T>) {
  return async (config: any) => {
    if (net.offline) throw networkError(config);
    const url = new URL(api().getUri(config), 'http://x');
    const headers = config.headers.toJSON() as Record<string, string>;
    const method = config.method.toUpperCase() as 'GET' | 'POST';
    const body = typeof config.data === 'string' ? JSON.parse(config.data) : undefined;
    const saveId: string | undefined = method === 'POST' ? body?.saveId : undefined;
    const fault = saveId ? net.fault : null;
    if (fault) net.fault = null;
    if (fault === 'drop-request') throw networkError(config);
    const send = () => app.inject({ method, url: url.pathname + url.search, headers, payload: config.data });
    const res = saveId ? await observe(saveId, send) : await send();
    if (res.statusCode >= 500) console.log('5xx', method, url.pathname, res.body.slice(0, 500));
    if (fault === 'drop-reply') throw networkError(config);
    const response = { data: res.body, status: res.statusCode, statusText: '', headers: res.headers, config, request: {} };
    if (res.statusCode >= 200 && res.statusCode < 300) return response;
    throw Object.assign(new Error('HTTP ' + res.statusCode + ' ' + res.body.slice(0, 300)), {
      response: { ...response, data: JSON.parse(res.body) }, config, isAxiosError: true
    });
  };
}
