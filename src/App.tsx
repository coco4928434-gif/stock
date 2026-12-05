import { useCallback, useEffect, useState } from "react";
import { api, extractErrorMessage } from "./api";
import { AuthScreen } from "./components/AuthScreen";
import { BackupView } from "./components/BackupView";
import { HomeView } from "./components/HomeView";
import { ItemsView } from "./components/ItemsView";
import { LogsView } from "./components/LogsView";
import { Sidebar } from "./components/Sidebar";
import { StockListView } from "./components/StockListView";
import { StockMoveView } from "./components/StockMoveView";
import { UsersView } from "./components/UsersView";
import { getT, loadPrefs, savePrefs } from "./i18n";
import type {
  AppPrefs,
  AuthStatus,
  DashboardStats,
  FontScale,
  ProductDto,
  ProductsResponse,
  TimeResult,
  UserPublic,
  ViewId,
} from "./types";

function formatLocalDisplayNow(offsetMs: number): string {
  const d = new Date(Date.now() + offsetMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function App() {
  const [prefs, setPrefs] = useState<AppPrefs>(() => loadPrefs());
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [currentView, setCurrentView] = useState<ViewId>("home");
  const [preselectedInItemId, setPreselectedInItemId] = useState<number | null>(null);
  const [productsData, setProductsData] = useState<ProductsResponse>({
    items: [],
    active_count: 0,
    max_limit: 1000,
  });
  const [lowStockItems, setLowStockItems] = useState<ProductDto[]>([]);
  const [stats, setStats] = useState<DashboardStats>({
    active_products: 0,
    max_products: 1000,
    total_logs: 0,
    max_logs: 9999999,
    near_log_limit: false,
    total_stock_units: 0,
    low_stock_count: 0,
    last_backup_at: null,
  });
  const [timeStatus, setTimeStatus] = useState<TimeResult>({
    timestamp: new Date().toISOString(),
    display_timestamp: formatLocalDisplayNow(0),
    time_source: "LOCAL",
    offset_ms: 0,
  });
  const [toast, setToast] = useState<{ msg: string; type: "success" | "error" } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const t = getT(prefs.lang);

  // Sync theme, font-scale, and language to <html>
  useEffect(() => {
    document.documentElement.classList.toggle("dark", prefs.theme === "dark");
    document.documentElement.setAttribute("data-font-scale", prefs.fontScale);
    document.documentElement.lang = prefs.lang;
    savePrefs(prefs);
  }, [prefs]);

  const showToast = useCallback((msg: string, type: "success" | "error" = "success") => {
    setToast({ msg, type });
  }, []);

  const refreshData = useCallback(async () => {
    try {
      const [prods, dash, low] = await Promise.all([
        api.listProducts(),
        api.getDashboardStats(),
        api.listLowStockProducts(),
      ]);
      setProductsData(prods);
      setStats(dash);
      setLowStockItems(low);
      setRefreshTick((n) => n + 1);
    } catch (err) {
      showToast(extractErrorMessage(err), "error");
    }
  }, [showToast]);

  const syncNtpClock = useCallback(async () => {
    try {
      const res = await api.getNtpTimeStatus();
      setTimeStatus(res);
    } catch {
      // Fallback handled in backend; ignore transient clock poll errors
    }
  }, []);

  const loadAuthStatus = useCallback(() => {
    setBootError(null);
    const isTauriEnv =
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
    if (!isTauriEnv && import.meta.env.MODE !== "test") {
      setBootError(
        prefs.lang === "en"
          ? "Tauri desktop runtime not detected. Please run with `npm.cmd run tauri dev` or open `stockflow-th.exe` instead of a web browser."
          : "ไม่พบระบบ Tauri Desktop (คุณอาจเปิดผ่านเว็บเบราว์เซอร์ด้วย npm run dev)\nกรุณารันด้วยคำสั่ง `npm.cmd run tauri dev` หรือดับเบิลคลิกไฟล์ `stockflow-th.exe` โดยตรง"
      );
      return;
    }
    api
      .getAuthStatus()
      .then(setAuthStatus)
      .catch((err) => {
        const msg = extractErrorMessage(err);
        setBootError(msg);
        showToast(msg, "error");
      });
  }, [prefs.lang, showToast]);

  useEffect(() => {
    loadAuthStatus();
  }, [loadAuthStatus]);

  useEffect(() => {
    syncNtpClock();
    const ntpPoll = setInterval(syncNtpClock, 60_000);
    return () => clearInterval(ntpPoll);
  }, [syncNtpClock]);

  useEffect(() => {
    const tick = setInterval(() => {
      setTimeStatus((prev) => ({
        ...prev,
        display_timestamp: formatLocalDisplayNow(prev.offset_ms),
      }));
    }, 1000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    if (authStatus?.current_user) {
      refreshData();
    }
  }, [authStatus?.current_user, refreshData]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  async function handleLogout() {
    try {
      await api.logout();
      setAuthStatus({ needs_setup: false, current_user: null });
      setCurrentView("home");
      setToast(null);
    } catch (err) {
      showToast(extractErrorMessage(err), "error");
    }
  }

  function handleAuthSuccess(user: UserPublic, isInitialSetup: boolean) {
    setAuthStatus({ needs_setup: false, current_user: user });
    setCurrentView("home");
    showToast(
      isInitialSetup
        ? prefs.lang === "en"
          ? `Administrator "${user.username}" initialized!`
          : `ตั้งค่าผู้ดูแลระบบ "${user.username}" สำเร็จ พร้อมใช้งานแล้ว`
        : prefs.lang === "en"
          ? `Signed in: ${user.username} (${user.role})`
          : `เข้าสู่ระบบสำเร็จ: ${user.username} (${user.role})`
    );
  }

  function handleSetFontScale(fontScale: FontScale) {
    setPrefs((prev) => ({ ...prev, fontScale }));
  }

  function handleToggleTheme() {
    setPrefs((prev) => ({ ...prev, theme: prev.theme === "dark" ? "light" : "dark" }));
  }

  function handleToggleLang() {
    setPrefs((prev) => {
      const next = prev.lang === "th" ? "en" : "th";
      showToast(
        next === "en" ? "Switched language to English (EN)" : "เปลี่ยนภาษาเป็นภาษาไทย (TH) แล้ว"
      );
      return { ...prev, lang: next };
    });
  }

  function handleRestockFromHome(productId: number) {
    setPreselectedInItemId(productId);
    setCurrentView("in");
  }

  if (!authStatus) {
    return (
      <div className="min-h-screen bg-light-surface flex items-center justify-center p-4">
        {bootError ? (
          <div className="w-full max-w-lg bg-light-surface-container-lowest border border-light-error rounded p-6 flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <span className="material-symbols-outlined text-headline-lg text-light-error shrink-0" aria-hidden="true">
                error
              </span>
              <div className="min-w-0">
                <h1 className="font-headline text-headline-md text-light-on-surface">
                  {prefs.lang === "en" ? "Unable to start StockFlow TH" : "ไม่สามารถเริ่มต้นโปรแกรม StockFlow TH ได้"}
                </h1>
                <p className="text-body-md text-light-on-surface-variant mt-1 whitespace-pre-line">
                  {bootError}
                </p>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={loadAuthStatus}
                className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container"
              >
                {prefs.lang === "en" ? "Retry" : "ลองใหม่อีกครั้ง"}
              </button>
            </div>
          </div>
        ) : (
          <div className="text-body-md text-light-on-surface-variant">
            {prefs.lang === "en" ? "Starting StockFlow TH..." : "กำลังเริ่มต้นโปรแกรม StockFlow TH..."}
          </div>
        )}
      </div>
    );
  }

  if (authStatus.needs_setup || !authStatus.current_user) {
    return (
      <AuthScreen
        mode={authStatus.needs_setup ? "setup" : "login"}
        lang={prefs.lang}
        onSuccess={handleAuthSuccess}
      />
    );
  }

  const user = authStatus.current_user;

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-light-surface text-light-on-surface">
      <Sidebar
        currentView={currentView}
        userRole={user.role}
        activeProductCount={productsData.active_count}
        theme={prefs.theme}
        lang={prefs.lang}
        fontScale={prefs.fontScale}
        onNavigate={(view) => {
          if (view !== "in") setPreselectedInItemId(null);
          setCurrentView(view);
        }}
        onSetFontScale={handleSetFontScale}
        onToggleTheme={handleToggleTheme}
        onToggleLang={handleToggleLang}
      />

      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Status Header */}
        <header className="bg-light-surface-container-lowest border-b border-light-outline-variant px-5 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {currentView !== "home" && (
              <button
                type="button"
                onClick={() => setCurrentView("home")}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                  arrow_back
                </span>
                <span>{t.backHome}</span>
              </button>
            )}
            <h1 className="font-headline text-headline-md text-light-on-surface truncate">
              {t.titles[currentView]}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {/* NTP / Local Clock Indicator */}
            <div
              title={timeStatus.time_source === "NTP" ? t.ntpLabel : t.localTimeLabel}
              className="flex items-center gap-2 px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface-container-low whitespace-nowrap"
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  timeStatus.time_source === "NTP" ? "bg-success" : "bg-warning"
                }`}
                aria-hidden="true"
              />
              <span className="font-mono text-mono-md text-light-on-surface tabular-nums">
                {timeStatus.display_timestamp}
              </span>
            </div>

            {/* Current User Pill & Logout */}
            <div className="flex items-center gap-2 pl-2 pr-1.5 py-1 rounded border border-light-outline-variant bg-light-surface-container-lowest whitespace-nowrap">
              {user.avatar_data_url ? (
                <img
                  src={user.avatar_data_url}
                  alt={user.username}
                  className="w-8 h-8 rounded-full object-cover border border-light-outline-variant shrink-0"
                />
              ) : (
                <span
                  className="material-symbols-outlined text-headline-sm text-light-primary"
                  aria-hidden="true"
                >
                  account_circle
                </span>
              )}
              <span className="font-label text-label-lg text-light-on-surface">
                {user.username}
              </span>
              <span
                className={`font-label text-label-sm px-2 py-0.5 rounded ${
                  user.role === "admin"
                    ? "bg-success-container text-on-success-container"
                    : "bg-light-surface-container text-light-on-surface-variant"
                }`}
              >
                {user.role}
              </span>
              <button
                type="button"
                onClick={handleLogout}
                className="ml-1 inline-flex items-center gap-1 px-2.5 py-1 rounded bg-light-surface-container-low hover:bg-light-error-container text-light-on-surface hover:text-light-on-error-container font-label text-label-sm transition-colors duration-state-change whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                  logout
                </span>
                <span>{t.logout}</span>
              </button>
            </div>
          </div>
        </header>

        {/* Toast Feedback Banner */}
        {toast && (
          <div
            role="status"
            className={`mx-6 mt-4 px-4 py-3 rounded border flex items-center justify-between gap-3 ${
              toast.type === "error"
                ? "bg-light-error-container border-light-error text-light-on-error-container"
                : "bg-success-container border-success text-on-success-container"
            }`}
          >
            <div className="flex items-center gap-2.5">
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                {toast.type === "error" ? "error" : "check_circle"}
              </span>
              <span className="text-body-md">{toast.msg}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="opacity-75 hover:opacity-100"
              aria-label="Close notification"
            >
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                close
              </span>
            </button>
          </div>
        )}

        {/* Active View */}
        <main className="flex-1 p-6 max-w-6xl w-full mx-auto">
          {currentView === "home" && (
            <HomeView
              stats={stats}
              lowStockItems={lowStockItems}
              userRole={user.role}
              lang={prefs.lang}
              onNavigate={setCurrentView}
              onRestockItem={handleRestockFromHome}
            />
          )}
          {currentView === "items" && (
            <ItemsView
              items={productsData.items}
              activeCount={productsData.active_count}
              maxLimit={productsData.max_limit}
              lang={prefs.lang}
              onRefresh={refreshData}
              onToast={showToast}
            />
          )}
          {currentView === "in" && (
            <StockMoveView
              mode="in"
              items={productsData.items}
              preselectedProductId={preselectedInItemId}
              timeStatus={timeStatus}
              lang={prefs.lang}
              onRefresh={refreshData}
              onToast={showToast}
            />
          )}
          {currentView === "out" && (
            <StockMoveView
              mode="out"
              items={productsData.items}
              preselectedProductId={null}
              timeStatus={timeStatus}
              lang={prefs.lang}
              onRefresh={refreshData}
              onToast={showToast}
            />
          )}
          {currentView === "stock" && (
            <StockListView
              allItems={productsData.items}
              actorUsername={user.username}
              currentTimestamp={timeStatus.display_timestamp}
              refreshTrigger={refreshTick}
              lang={prefs.lang}
              onToast={showToast}
            />
          )}
          {currentView === "users" && (
            <UsersView
              currentUser={user}
              lang={prefs.lang}
              onRefreshStats={refreshData}
              onAvatarUpdated={(url) =>
                setAuthStatus((prev) =>
                  prev && prev.current_user
                    ? { ...prev, current_user: { ...prev.current_user, avatar_data_url: url } }
                    : prev
                )
              }
              onToast={showToast}
            />
          )}
          {currentView === "log" && (
            <LogsView
              userRole={user.role}
              actorUsername={user.username}
              currentTimestamp={timeStatus.display_timestamp}
              refreshTrigger={refreshTick}
              lang={prefs.lang}
              onToast={showToast}
            />
          )}
          {currentView === "backup" && (
            <BackupView
              userRole={user.role}
              lang={prefs.lang}
              onRefresh={refreshData}
              onRestored={async () => {
                await handleLogout();
                showToast(
                  prefs.lang === "en"
                    ? "Data restored! Please sign in again with an account from the restored database."
                    : "กู้คืนข้อมูลสำเร็จ กรุณาเข้าสู่ระบบใหม่อีกครั้งด้วยบัญชีจากฐานข้อมูลที่กู้คืน"
                );
              }}
              onToast={showToast}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default App;
