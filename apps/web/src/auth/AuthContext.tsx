import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ApiError,
  authControllerLogin,
  authControllerLogout,
  authControllerRegister,
  isConnectionError,
  meControllerMe,
  meControllerSwitchTenant,
  onSessionChange,
  setAccessToken,
  setBranchId,
  setCompanyId,
  type MeResponseDto,
  type RegisterDto,
} from '@erp/api-client';
import type { Permission, TenantModule } from './permissions';

/** GET /me response (the generated type; the API is the source of truth). */
type MeData = MeResponseDto;

interface AuthState {
  /**
   * `unreachable`: the session could not be checked because the server did not
   * answer (WEB-04). The session may well be valid, so this is not `guest`.
   */
  status: 'loading' | 'authed' | 'guest' | 'unreachable';
  me: MeData | null;
  login: (email: string, password: string) => Promise<void>;
  register: (dto: RegisterDto) => Promise<void>;
  logout: () => Promise<void>;
  switchTenant: (tenantId: string) => Promise<void>;
  /** Branch of every request (X-Branch-Id), chosen in the top bar — ADR-003. */
  branchId: string | null;
  setBranch: (branchId: string) => void;
  /** ADR-040: the company of every request (X-Company-Id). */
  companyId: string | null;
  setCompany: (companyId: string) => void;
  refreshMe: () => Promise<void>;
  /**
   * True when the user's role has `permission` in the current tenant. The web
   * hides what this is false for; the API still enforces every permission.
   */
  can: (permission: Permission) => boolean;
  hasModule: (module: TenantModule) => boolean;
  /**
   * True when the member has every branch (no branch assigned, ADR-003 §13).
   * The company-wide reports (trial balance, account statement, income
   * statement, balance sheet) are hidden from others; the API refuses them.
   */
  allBranches: boolean;
}

const AuthContext = createContext<AuthState | null>(null);

/** Least time between two /me reloads triggered by a 403 or by the tab coming back into view. */
export const ME_RELOAD_MIN_MS = 5_000;

/** A 403 for a missing permission or branch scope (not read-only mode or another refusal with its own code). */
function isPermissionRefusal(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    (error.code === 'FORBIDDEN' || error.code === 'ALL_BRANCHES_REQUIRED' || error.code === 'COMPANY_NOT_ALLOWED')
  );
}

const branchStorageKey = (tenantId: string) => `erp.branch.${tenantId}`;
// One key for the browser: the tenant is unknown before /me answers (ADR-040).
const COMPANY_STORAGE_KEY = 'erp.company';

function readStoredCompany(): { tenantId: string; companyId: string } | null {
  try {
    const [tenantId, companyId] = (window.localStorage.getItem(COMPANY_STORAGE_KEY) ?? '').split(':');
    return tenantId && companyId ? { tenantId, companyId } : null;
  } catch {
    return null;
  }
}

function storeCompany(tenantId: string, companyId: string | null): void {
  try {
    if (companyId) window.localStorage.setItem(COMPANY_STORAGE_KEY, `${tenantId}:${companyId}`);
    else window.localStorage.removeItem(COMPANY_STORAGE_KEY);
  } catch {
    // Not critical: the first company is used next time.
  }
}

function readStoredBranch(tenantId: string): string | null {
  try {
    return window.localStorage.getItem(branchStorageKey(tenantId));
  } catch {
    return null;
  }
}

function storeBranch(tenantId: string, branchId: string): void {
  try {
    window.localStorage.setItem(branchStorageKey(tenantId), branchId);
  } catch {
    // Not critical: the default branch is used next time.
  }
}

/** Last branch picked on this browser if still allowed, else the default, else the first allowed. */
function pickBranch(me: MeData): string | null {
  const m = me.currentMembership;
  const tenantId = me.currentTenant?.tenantId;
  if (!m || !tenantId) return null;
  const allowed = new Set(m.branches.map((b) => b.id));
  const stored = readStoredBranch(tenantId);
  if (stored && allowed.has(stored)) return stored;
  if (m.defaultBranchId && allowed.has(m.defaultBranchId)) return m.defaultBranchId;
  return m.branches[0]?.id ?? null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthState['status']>('loading');
  const [me, setMe] = useState<MeData | null>(null);
  const [branchId, setBranchState] = useState<string | null>(null);
  const [companyId, setCompanyState] = useState<string | null>(null);
  const companyRef = useRef<string | null>(null);
  // For the /me reloads below: when /me last loaded, a reload waiting for its turn, and the current status.
  const lastMeReload = useRef(0);
  const pendingMeReload = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statusRef = useRef(status);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const refreshMe = useCallback(async () => {
    lastMeReload.current = Date.now();
    try {
      if (companyRef.current === null) {
        companyRef.current = readStoredCompany()?.companyId ?? null;
        setCompanyId(companyRef.current);
      }
      const res = await meControllerMe();
      const data = res.data;
      // /me resolves the company (an unknown or forbidden one falls back to the first allowed).
      const company = data.currentMembership?.companyId ?? null;
      companyRef.current = company;
      setCompanyId(company);
      setCompanyState(company);
      if (data.currentTenant) storeCompany(data.currentTenant.tenantId, company);
      const branch = pickBranch(data);
      setBranchId(branch);
      setBranchState(branch);
      setMe(data);
      setStatus('authed');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAccessToken(null);
        setMe(null);
        setStatus('guest');
      } else if (isConnectionError(err)) {
        // The API could not be reached, so nothing is known about the session.
        // A signed-in user stays signed in (the lists show their own errors);
        // otherwise say the server is unreachable. Any answer the server did
        // give (its own 5xx included) falls through to the sign-in screen.
        setStatus((s) => (s === 'authed' ? s : 'unreachable'));
      } else {
        setStatus('guest');
      }
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  // Roles change while people work: an admin downgrades someone (their menus
  // now answer 403) or upgrades them (they still see "no access"). Reload /me
  // when the API refuses a permission and when the tab comes back into view,
  // at most once per ME_RELOAD_MIN_MS; a call inside that window runs once at
  // its end. A failed reload keeps the session as it is, except on 401.
  const reloadMe = useCallback(async () => {
    try {
      const res = await meControllerMe();
      // Access to the current company was revoked: follow /me's fallback, with its branches and data.
      const company = res.data.currentMembership?.companyId ?? null;
      if (company !== companyRef.current) {
        companyRef.current = company;
        setCompanyId(company);
        setCompanyState(company);
        if (res.data.currentTenant) storeCompany(res.data.currentTenant.tenantId, company);
        const branch = pickBranch(res.data);
        setBranchId(branch);
        setBranchState(branch);
        queryClient.clear();
      }
      setMe(res.data);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAccessToken(null);
        setMe(null);
        setStatus('guest');
      }
    }
  }, [queryClient]);

  const reloadMeSoon = useCallback(() => {
    if (statusRef.current !== 'authed' || pendingMeReload.current) return;
    const wait = lastMeReload.current + ME_RELOAD_MIN_MS - Date.now();
    const run = () => {
      pendingMeReload.current = null;
      if (statusRef.current !== 'authed') return;
      lastMeReload.current = Date.now();
      void reloadMe();
    };
    if (wait <= 0) run();
    else pendingMeReload.current = setTimeout(run, wait);
  }, [reloadMe]);

  useEffect(() => {
    const onError = (error: unknown) => {
      if (isPermissionRefusal(error)) reloadMeSoon();
    };
    const offQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error') onError(event.action.error);
    });
    const offMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error') onError(event.action.error);
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible') reloadMeSoon();
    };
    window.addEventListener('focus', reloadMeSoon);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      offQueries();
      offMutations();
      window.removeEventListener('focus', reloadMeSoon);
      document.removeEventListener('visibilitychange', onVisible);
      if (pendingMeReload.current) clearTimeout(pendingMeReload.current);
      pendingMeReload.current = null;
    };
  }, [queryClient, reloadMeSoon]);

  // Another tab switched tenant or signed in as someone else, and this tab's
  // token refresh followed the shared cookie into that session: drop this
  // tab's cache (reference data stays fresh for 5 minutes) and reload /me,
  // as a switch in this tab does (WEB-01, WEB-13).
  useEffect(
    () =>
      onSessionChange(() => {
        setBranchId(null);
      companyRef.current = null;
      setCompanyId(null);
        setBranchState(null);
        setStatus('loading');
        queryClient.clear();
        void refreshMe();
      }),
    [queryClient, refreshMe],
  );

  const login = useCallback(async (email: string, password: string) => {
    const res = await authControllerLogin({ email, password });
    // Drop every cached query of the previous user/tenant before the new token is used (WEB-01).
    queryClient.clear();
    setAccessToken(res.data.accessToken);
    await refreshMe();
  }, [refreshMe, queryClient]);

  const register = useCallback(async (dto: RegisterDto) => {
    const res = await authControllerRegister(dto);
    // Drop every cached query of the previous user/tenant before the new token is used (WEB-01).
    queryClient.clear();
    setAccessToken(res.data.accessToken);
    await refreshMe();
  }, [refreshMe, queryClient]);

  const logout = useCallback(async () => {
    try {
      await authControllerLogout();
    } finally {
      setAccessToken(null);
      setBranchId(null);
      companyRef.current = null;
      setCompanyId(null);
      setBranchState(null);
      setMe(null);
      setStatus('guest');
      // The next user on this device must not see this tenant's cached data (WEB-01).
      queryClient.clear();
    }
  }, [queryClient]);

  const setCompany = useCallback(
    (id: string) => {
      const tenantId = me?.currentTenant?.tenantId;
      if (!tenantId || !me?.currentMembership?.companies.some((c) => c.id === id)) return;
      storeCompany(tenantId, id);
      companyRef.current = id;
      setCompanyId(id);
      setCompanyState(id);
      // The old branch belongs to the other company: until /me answers, send none and the server
      // uses the new company's default, so the label and every header always agree.
      setBranchId(null);
      setBranchState(null);
      // Another company's data: drop every cached list, then reload /me for its branches.
      queryClient.clear();
      void refreshMe();
    },
    [me, queryClient, refreshMe],
  );

  const setBranch = useCallback(
    (id: string) => {
      const tenantId = me?.currentTenant?.tenantId;
      if (!tenantId || !me?.currentMembership?.branches.some((b) => b.id === id)) return;
      storeBranch(tenantId, id);
      setBranchId(id);
      setBranchState(id);
      // Every list and lookup is branch-scoped from now on: refetch them.
      void queryClient.invalidateQueries();
    },
    [me, queryClient],
  );

  const switchTenant = useCallback(async (tenantId: string) => {
    const res = await meControllerSwitchTenant({ tenantId });
    // Unmount the tenant-A pages first (App shows a spinner while loading), so none of
    // them refetches with the new token and the old branch before /me answers.
    setBranchId(null);
      companyRef.current = null;
      setCompanyId(null);
    setBranchState(null);
    setStatus('loading');
    // Drop every cached query of the previous user/tenant before the new token is used (WEB-01).
    queryClient.clear();
    setAccessToken(res.data.accessToken);
    await refreshMe();
  }, [refreshMe, queryClient]);

  const permissions = useMemo(() => new Set(me?.currentMembership?.permissions ?? []), [me]);
  const can = useCallback((permission: Permission) => permissions.has(permission), [permissions]);
  const hasModule = useCallback(
    (module: TenantModule) => me?.currentTenant?.modules.includes(module) === true,
    [me],
  );
  // Fails closed: until /me has loaded, and for an API that does not send the
  // flag, the member is treated as branch-scoped. Company-wide reports (trial
  // balance, statements, income statement, balance sheet) are shown only when
  // /me says so; the API refuses them to a branch-scoped member anyway.
  const allBranches = me?.currentMembership?.allBranches === true;

  // A new object only when something in it changes, so useAuth() consumers do
  // not re-render on every provider render (WEB-18).
  const value = useMemo<AuthState>(
    () => ({ status, me, login, register, logout, switchTenant, refreshMe, branchId, setBranch, companyId, setCompany, can, hasModule, allBranches }),
    [status, me, login, register, logout, switchTenant, refreshMe, branchId, setBranch, companyId, setCompany, can, hasModule, allBranches],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/**
 * Remounts everything below it when the signed-in user or tenant changes, so
 * no component keeps local state (filters, open drawers, selected rows) from
 * the previous session (WEB-01). The query cache itself is cleared by AuthProvider.
 */
export function SessionBoundary({ children }: { children: ReactNode }) {
  const { me, companyId } = useAuth();
  // A company switch remounts the pages too: forms must not keep the other company's values.
  const key = `${me?.user.id ?? 'guest'}:${me?.currentTenant?.tenantId ?? 'none'}:${companyId ?? 'none'}`;
  return <Fragment key={key}>{children}</Fragment>;
}
