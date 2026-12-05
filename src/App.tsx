import { useCallback, useEffect, useState } from "react";
import { api, extractErrorMessage } from "./api";
import { AuthScreen } from "./components/AuthScreen";
import { BackupView } from "./components/BackupView";
import { HomeView } from "./components/HomeView";
import { ItemsView } from "./components/ItemsView";
import { formatLocalDisplayNow, LiveClock } from "./components/LiveClock";
import { LogsView } from "./components/LogsView";
import { ProductDetailModal } from "./components/ProductDetailModal";
import { Sidebar } from "./components/Sidebar";
import { AppBootSkeleton } from "./components/Skeletons";
import { StockListView } from "./components/StockListView";
import { StockMoveView } from "./components/StockMoveView";
import { UsersView } from "./components/UsersView";
import { getT, loadPrefs, savePrefs } from "./i18n";
import type {
  AppPrefs,
  AuthStatus,
  DashboardStats,
  FontScale,
  Lang,
  ProductDto,
  ProductsResponse,
  TimeResult,
  UserPublic,
  ViewId,
} from "./types";

export function App() {
  const [prefs, setPrefs] = useState<AppPrefs>(() => loadPrefs());
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [bootErrorKey, setBootErrorKey] = useState<"NO_TAURI" | string | null>(null);
  const [currentView, setCurrentView] = useState<ViewId>("home");
  const [preselectedInItemId, setPreselectedInItemId] = useState<number | null>(null);
  const [preselectedOutItemId, setPreselectedOutItemId] = useState<number | null>(null);
  const [inspectingProduct, setInspectingProduct] = useState<ProductDto | null>(null);
  const [productsData, setProductsData] = useState<ProductsResponse>({
    items: [],
    active_count: 0,
    max_limit: 1000,
    next_item_code: "ITM-001",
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

  // Sync theme, font-scale, language, and document.title
  useEffect(() => {
    document.documentElement.classList.toggle("dark", prefs.theme === "dark");
    document.documentElement.setAttribute("data-font-scale", prefs.fontScale);
    document.documentElement.lang = prefs.lang;
    document.title =
      prefs.lang === "en"
        ? "StockFlow — Supply Stock Manager"
        : "StockFlow — โปรแกรมจัดการสต็อกของใช้";
    savePrefs(prefs);
  }, [prefs]);

  const showToast = useCallback((msg: string, type: "success" | "error" = "success") => {
    setToast({ msg, type });
  }, []);

  const navigateTo = useCallback((view: ViewId) => {
    if (view !== "in") setPreselectedInItemId(null);
    if (view !== "out") setPreselectedOutItemId(null);
    setCurrentView(view);
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      window.scrollTo(0, 0);
    }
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
      showToast(extractErrorMessage(err, prefs.lang), "error");
    }
  }, [prefs.lang, showToast]);

  const syncNtpClock = useCallback(async () => {
    try {
      const res = await api.getNtpTimeStatus();
      setTimeStatus(res);
    } catch {
      // Fallback handled in backend; ignore transient clock poll errors
    }
  }, []);

  const loadAuthStatus = useCallback(() => {
    setBootErrorKey(null);
    const isTauriEnv =
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
    if (!isTauriEnv && import.meta.env.MODE !== "test") {
      setBootErrorKey("NO_TAURI");
      return;
    }
    api
      .getAuthStatus()
      .then(setAuthStatus)
      .catch((err) => {
        const msg = extractErrorMessage(err);
        setBootErrorKey(msg);
        showToast(msg, "error");
      });
  }, [showToast]);

  useEffect(() => {
    loadAuthStatus();
  }, [loadAuthStatus]);

  useEffect(() => {
    syncNtpClock();
    const ntpPoll = setInterval(syncNtpClock, 60_000);
    return () => clearInterval(ntpPoll);
  }, [syncNtpClock]);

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
      setAuthNotice(null);
      navigateTo("home");
      setToast(null);
    } catch (err) {
      showToast(extractErrorMessage(err, prefs.lang), "error");
    }
  }

  function handleAuthSuccess(user: UserPublic, isInitialSetup: boolean) {
    setAuthStatus({ needs_setup: false, current_user: user });
    setAuthNotice(null);
    navigateTo("home");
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
    const next: Lang = prefs.lang === "th" ? "en" : "th";
    setPrefs((prev) => ({ ...prev, lang: next }));
    showToast(
      next === "en" ? "Switched language to English (EN)" : "เปลี่ยนภาษาเป็นภาษาไทย (TH) แล้ว"
    );
  }

  function handleRestockFromHome(productId: number) {
    setPreselectedInItemId(productId);
    navigateTo("in");
  }

  function handleStockOutFromHome(productId: number) {
    setPreselectedOutItemId(productId);
    navigateTo("out");
  }

  if (!authStatus) {
    if (!bootErrorKey) {
      return <AppBootSkeleton />;
    }
    const resolvedBootError =
      bootErrorKey === "NO_TAURI"
        ? prefs.lang === "en"
          ? "Tauri desktop runtime not detected (you may have opened the browser preview via `npm run dev:web`). Please run with `npm run dev` or open `stockflow-th.exe` directly."
          : "ไม่พบระบบ Tauri Desktop (คุณอาจเปิดผ่านเว็บเบราว์เซอร์ด้วย `npm run dev:web`)\nกรุณารันด้วยคำสั่ง `npm run dev` หรือดับเบิลคลิกไฟล์ `stockflow-th.exe` โดยตรง"
        : bootErrorKey;

    return (
      <div className="min-h-screen bg-light-surface flex items-center justify-center p-4">
        <div className="w-full max-w-lg bg-light-surface-container-lowest border border-light-error rounded-2xl shadow-mac-sheet p-6 flex flex-col gap-4">
          <div className="flex items-start gap-3">
            <span className="material-symbols-outlined text-headline-lg text-light-error shrink-0" aria-hidden="true">
              error
            </span>
            <div className="min-w-0">
              <h1 className="font-headline text-headline-md text-light-on-surface">
                {prefs.lang === "en" ? "Unable to start StockFlow" : "ไม่สามารถเริ่มต้นโปรแกรม StockFlow ได้"}
              </h1>
              <p className="text-body-md text-light-on-surface-variant mt-1 whitespace-pre-line">
                {resolvedBootError}
              </p>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={loadAuthStatus}
              className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container transition-colors duration-state-change active:scale-[0.98]"
            >
              {prefs.lang === "en" ? "Retry" : "ลองใหม่อีกครั้ง"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (authStatus.needs_setup || !authStatus.current_user) {
    return (
      <AuthScreen
        mode={authStatus.needs_setup ? "setup" : "login"}
        lang={prefs.lang}
        theme={prefs.theme}
        notice={authNotice}
        onToggleLang={handleToggleLang}
        onToggleTheme={handleToggleTheme}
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
        onNavigate={navigateTo}
        onSetFontScale={handleSetFontScale}
        onToggleTheme={handleToggleTheme}
        onToggleLang={handleToggleLang}
      />

      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Status Header */}
        <header className="sticky top-0 z-20 bg-light-surface-container-lowest/85 backdrop-blur-md border-b border-light-outline-variant px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {currentView !== "home" && (
              <button
                type="button"
                onClick={() => navigateTo("home")}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm whitespace-nowrap transition-colors duration-state-change"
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

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {/* Isolated Live Clock Indicator */}
            <LiveClock
              offsetMs={timeStatus.offset_ms}
              timeSource={timeStatus.time_source}
              lang={prefs.lang}
            />

            <span className="hidden sm:block h-5 w-px bg-light-outline-variant" aria-hidden="true" />

            {/* Current User & Logout */}
            <div className="flex items-center gap-2 whitespace-nowrap">
              {user.avatar_data_url ? (
                <img
                  src={user.avatar_data_url}
                  alt={user.username}
                  className="w-8 h-8 rounded-full object-cover border border-light-outline-variant shrink-0"
                />
              ) : (
                <span
                  className="material-symbols-outlined text-headline-md text-light-primary"
                  aria-hidden="true"
                >
                  account_circle
                </span>
              )}
              <span className="font-label text-label-lg text-light-on-surface">
                {user.username}
              </span>
              <span
                className={`font-label text-label-sm px-2 py-0.5 rounded-md ${
                  user.role === "admin"
                    ? "bg-light-surface-variant text-light-primary"
                    : "bg-light-surface-container text-light-on-surface-variant"
                }`}
              >
                {user.role}
              </span>
              <button
                type="button"
                onClick={handleLogout}
                className="ml-1 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-error-container text-light-on-surface hover:text-light-on-error-container font-label text-label-sm transition-colors duration-state-change whitespace-nowrap"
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
            className={`mx-6 mt-4 px-4 py-3 rounded-xl mac-card border flex items-center justify-between gap-3 ${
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
        <main
          className={
            currentView === "items"
              ? "flex-1 p-6 w-full"
              : "flex-1 p-6 max-w-6xl w-full mx-auto"
          }
        >
          {currentView === "home" && (
            <HomeView
              stats={stats}
              allItems={productsData.items}
              lowStockItems={lowStockItems}
              timeOffsetMs={timeStatus.offset_ms}
              userRole={user.role}
              lang={prefs.lang}
              onNavigate={navigateTo}
              onRestockItem={handleRestockFromHome}
              onStockOutItem={handleStockOutFromHome}
            />
          )}
          {currentView === "items" && (
            <ItemsView
              items={productsData.items}
              activeCount={productsData.active_count}
              maxLimit={productsData.max_limit}
              lang={prefs.lang}
              onInspectProduct={setInspectingProduct}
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
              onInspectProduct={setInspectingProduct}
              onRefresh={refreshData}
              onToast={showToast}
            />
          )}
          {currentView === "out" && (
            <StockMoveView
              mode="out"
              items={productsData.items}
              preselectedProductId={preselectedOutItemId}
              timeStatus={timeStatus}
              lang={prefs.lang}
              onInspectProduct={setInspectingProduct}
              onRefresh={refreshData}
              onToast={showToast}
            />
          )}
          {currentView === "stock" && (
            <StockListView
              allItems={productsData.items}
              actorUsername={user.username}
              timeOffsetMs={timeStatus.offset_ms}
              refreshTrigger={refreshTick}
              lang={prefs.lang}
              onInspectProduct={setInspectingProduct}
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
              timeOffsetMs={timeStatus.offset_ms}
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
                setAuthStatus({ needs_setup: false, current_user: null });
                setToast(null);
                setPreselectedInItemId(null);
                setPreselectedOutItemId(null);
                setInspectingProduct(null);
                setCurrentView("home");
                setAuthNotice(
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

      <ProductDetailModal
        product={inspectingProduct}
        timeOffsetMs={timeStatus.offset_ms}
        lang={prefs.lang}
        onClose={() => setInspectingProduct(null)}
        onStockIn={handleRestockFromHome}
        onStockOut={handleStockOutFromHome}
      />
    </div>
  );
}

export default App;
