import { createHash } from 'node:crypto';
import { NapCatError } from '@rf/common';

export interface LoginStatus {
  isLogin: boolean;
  isOffline: boolean;
  phase: string;
  qrcodeUrl: string;
  loginError: string;
}

type FetchFn = typeof fetch;

const TIMEOUT_MS = 8000;

/** Thin typed client for the NapCat WebUI HTTP API (the same one its own web page uses). */
export class NapCatAdmin {
  private credential: string | undefined;

  constructor(
    private readonly baseUrl: string,
    private readonly webuiToken: string,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  async status(): Promise<LoginStatus> {
    const d = await this.call('QQLogin/CheckLoginStatus');
    return {
      isLogin: d.isLogin === true,
      isOffline: d.isOffline === true,
      phase: typeof d.loginPhase === 'string' ? d.loginPhase : '',
      qrcodeUrl: typeof d.qrcodeurl === 'string' ? d.qrcodeurl : '',
      loginError: typeof d.loginError === 'string' ? d.loginError : '',
    };
  }

  async refreshQr(): Promise<string> {
    const d = await this.call('QQLogin/RefreshQRcode');
    return typeof d.qrcodeurl === 'string' ? d.qrcodeurl : '';
  }

  /** Only available after QQ is logged in. */
  async getOneBotConfig(): Promise<Record<string, unknown>> {
    return this.call('OB11Config/GetConfig');
  }

  async setOneBotConfig(config: Record<string, unknown>): Promise<void> {
    await this.call('OB11Config/SetConfig', { config: JSON.stringify(config) });
  }

  private async login(): Promise<string> {
    const hash = createHash('sha256').update(`${this.webuiToken}.napcat`).digest('hex');
    const data = await this.post('auth/login', { hash }, undefined);
    const cred = data.Credential;
    if (typeof cred !== 'string' || cred.length === 0) throw new NapCatError('WebUI login returned no credential', {}, 'NAPCAT_API');
    this.credential = cred;
    return cred;
  }

  private async call(path: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const cred = this.credential ?? (await this.login());
    try {
      return await this.post(path, body, cred);
    } catch (e) {
      // Credential may have expired or NapCat restarted: log in once more, then give up.
      if (e instanceof NapCatError && e.context.unauthorized === true) return this.post(path, body, await this.login());
      throw e;
    }
  }

  private async post(path: string, body: Record<string, unknown>, cred: string | undefined): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl.replace(/\/+$/, '')}/api/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(cred ? { Authorization: `Bearer ${cred}` } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (cause) {
      throw new NapCatError('NapCat WebUI unreachable', { cause, context: { path } });
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch (cause) {
      throw new NapCatError('NapCat WebUI returned non-JSON', { cause, context: { path, status: res.status } }, 'NAPCAT_API');
    }
    const o = json as { code?: unknown; message?: unknown; data?: unknown } | null;
    if (res.status === 401 || (o && o.code === -1 && /unauthor|credential|token/i.test(String(o.message ?? '')))) {
      throw new NapCatError('NapCat WebUI rejected credentials', { context: { path, unauthorized: true } }, 'NAPCAT_API');
    }
    if (!o || o.code !== 0) {
      throw new NapCatError(`NapCat WebUI error: ${String(o?.message ?? res.status)}`, { context: { path } }, 'NAPCAT_API');
    }
    return o.data !== null && typeof o.data === 'object' ? (o.data as Record<string, unknown>) : {};
  }
}
