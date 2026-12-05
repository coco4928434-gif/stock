import { useState } from "react";
import { getT } from "../i18n";
import type { FontScale, Lang, Role, ThemeMode, ViewId } from "../types";

interface SidebarProps {
  currentView: ViewId;
  userRole: Role;
  activeProductCount: number;
  theme: ThemeMode;
  lang: Lang;
  fontScale: FontScale;
  onNavigate: (view: ViewId) => void;
  onSetFontScale: (scale: FontScale) => void;
  onToggleTheme: () => void;
  onToggleLang: () => void;
}

interface TooltipState {
  title: string;
  desc: string;
  top: number;
  left: number;
}

export function Sidebar({
  currentView,
  userRole,
  activeProductCount,
  theme,
  lang,
  fontScale,
  onNavigate,
  onSetFontScale,
  onToggleTheme,
  onToggleLang,
}: SidebarProps) {
  const isAdmin = userRole === "admin";
  const t = getT(lang);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const navItems: Array<{
    id: ViewId;
    label: string;
    icon: string;
    desc: string;
    adminOnly?: boolean;
  }> = [
    { id: "items", label: t.navItems, icon: "category", desc: t.cards.items.desc },
    { id: "in", label: t.navIn, icon: "add_box", desc: t.cards.in.desc },
    { id: "out", label: t.navOut, icon: "indeterminate_check_box", desc: t.cards.out.desc },
    { id: "stock", label: t.navStock, icon: "shelves", desc: t.cards.stock.desc },
    {
      id: "users",
      label: t.navUsers,
      icon: "manage_accounts",
      desc: t.cards.users.desc,
      adminOnly: true,
    },
    {
      id: "log",
      label: t.navLog,
      icon: "receipt_long",
      desc: t.cards.log.desc,
      adminOnly: true,
    },
    {
      id: "backup",
      label: t.navBackup,
      icon: "backup",
      desc: t.cards.backup.desc,
      adminOnly: true,
    },
  ];

  function showTip(el: HTMLElement, title: string, desc: string) {
    const rect = el.getBoundingClientRect();
    setTooltip({
      title,
      desc,
      left: rect.right + 10,
      top: Math.max(12, Math.min(rect.top, window.innerHeight - 90)),
    });
  }

  const fontButtons: Array<{ scale: FontScale; text: string; tipTitle: string; tipDesc: string }> =
    lang === "en"
      ? [
          { scale: "normal", text: "A", tipTitle: "Small Text (13px)", tipDesc: "Compact text size" },
          { scale: "large", text: "A+", tipTitle: "Medium Text (15px)", tipDesc: "Comfortable text size" },
          { scale: "xlarge", text: "A++", tipTitle: "Large Text (17px)", tipDesc: "Extra-clear text size" },
        ]
      : [
          { scale: "normal", text: "ก", tipTitle: "ขนาดอักษรเล็ก (13px)", tipDesc: "ปรับตัวอักษรเป็นขนาดกะทัดรัด" },
          { scale: "large", text: "ก+", tipTitle: "ขนาดอักษรกลาง (15px)", tipDesc: "ปรับตัวอักษรขนาดกลาง อ่านสบายตา" },
          { scale: "xlarge", text: "ก++", tipTitle: "ขนาดอักษรใหญ่ (17px)", tipDesc: "ปรับตัวอักษรขนาดใหญ่ชัดเจน" },
        ];

  return (
    <aside className="w-full lg:w-[264px] shrink-0 bg-light-surface-container-low/95 border-b lg:border-b-0 lg:border-r border-light-outline-variant flex flex-col justify-between">
      <div>
        {/* Brand Header */}
        <div className="px-4 py-4 border-b border-light-outline-variant flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onNavigate("home")}
            className="flex items-center gap-3 text-left group"
          >
            <div className="w-10 h-10 rounded-xl bg-light-primary text-light-on-primary shadow-sm flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
                inventory_2
              </span>
            </div>
            <div>
              <div className="font-headline text-headline-sm text-light-on-surface group-hover:text-light-primary transition-colors duration-state-change">
                StockFlow
              </div>
              <div className="text-body-sm text-light-on-surface-variant">
                {t.brandSubtitle}
              </div>
            </div>
          </button>
        </div>

        {/* 7 Main Buttons */}
        <nav aria-label={t.navHeader} className="p-3 flex flex-col gap-1">
          <div className="px-2.5 py-1.5 text-label-sm font-label text-light-on-surface-variant">
            {t.navHeader}
          </div>

          {navItems.map((item) => {
            const locked = Boolean(item.adminOnly && !isAdmin);
            const active = currentView === item.id;

            if (locked) {
              return (
                <div
                  key={item.id}
                  onMouseEnter={(e) => showTip(e.currentTarget, item.label, item.desc)}
                  onMouseLeave={() => setTooltip(null)}
                  className="nav-btn w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-left text-light-outline opacity-65 cursor-not-allowed select-none"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span className="material-symbols-outlined text-headline-sm shrink-0" aria-hidden="true">
                      {item.icon}
                    </span>
                    <span className="font-label text-label-lg truncate">{item.label}</span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-label-sm font-label px-1.5 py-0.5 rounded-md bg-light-surface-container text-light-on-surface-variant shrink-0">
                    <span className="material-symbols-outlined text-[13px]" aria-hidden="true">
                      lock
                    </span>
                    {t.navAdminBadge}
                  </span>
                </div>
              );
            }

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTooltip(null);
                  onNavigate(item.id);
                }}
                onMouseEnter={(e) => showTip(e.currentTarget, item.label, item.desc)}
                onMouseLeave={() => setTooltip(null)}
                className={`nav-btn w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-left transition-colors duration-state-change ${
                  active
                    ? "bg-light-surface-variant text-light-primary font-medium"
                    : "text-light-on-surface hover:bg-light-surface-container"
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`material-symbols-outlined text-headline-sm shrink-0 ${
                      active ? "text-light-primary" : "text-light-on-surface-variant"
                    }`}
                    aria-hidden="true"
                  >
                    {item.icon}
                  </span>
                  <span className="font-label text-label-lg truncate">{item.label}</span>
                </span>
                {item.id === "items" && (
                  <span
                    className={`font-mono text-mono-sm px-1.5 py-0.5 rounded-md tabular-nums shrink-0 ${
                      active
                        ? "bg-light-primary text-light-on-primary"
                        : "bg-light-surface-container text-light-on-surface-variant"
                    }`}
                  >
                    {activeProductCount}
                  </span>
                )}
                {item.adminOnly && (
                  <span className="text-label-sm font-label px-1.5 py-0.5 rounded-md bg-light-surface-container text-light-on-surface-variant whitespace-nowrap shrink-0">
                    {t.navAdminBadge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Preferences: Text Size, Theme, Language */}
      <div className="p-3 border-t border-light-outline-variant flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border border-light-outline-variant bg-light-surface-container-lowest">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            {t.fontSizeLabel}
          </span>
          <div
            className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-light-surface-container"
            role="group"
            aria-label={t.fontSizeLabel}
          >
            {fontButtons.map((fb) => {
              const active = fontScale === fb.scale;
              return (
                <button
                  key={fb.scale}
                  type="button"
                  onClick={() => onSetFontScale(fb.scale)}
                  onMouseEnter={(e) => showTip(e.currentTarget, fb.tipTitle, fb.tipDesc)}
                  onMouseLeave={() => setTooltip(null)}
                  className={`px-2 py-1 rounded-md font-label transition-colors duration-state-change ${
                    fb.scale === "normal"
                      ? "text-label-sm"
                      : fb.scale === "large"
                        ? "text-body-md font-semibold"
                        : "text-headline-sm font-semibold"
                  } ${
                    active
                      ? "bg-light-primary text-light-on-primary shadow-sm"
                      : "text-light-on-surface-variant hover:text-light-on-surface"
                  }`}
                >
                  {fb.text}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onToggleTheme}
            onMouseEnter={(e) =>
              showTip(
                e.currentTarget,
                lang === "en" ? "Theme Mode" : "สลับธีมสี",
                lang === "en" ? "Switch Light / Dark mode" : "สลับหน้าจอโหมดสว่าง / โหมดมืด"
              )
            }
            onMouseLeave={() => setTooltip(null)}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container text-light-on-surface transition-colors duration-state-change"
          >
            <span className="material-symbols-outlined text-headline-sm text-light-primary" aria-hidden="true">
              {theme === "dark" ? "dark_mode" : "light_mode"}
            </span>
            <span className="font-label text-label-sm">
              {theme === "dark" ? t.themeDark : t.themeLight}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleLang}
            onMouseEnter={(e) =>
              showTip(
                e.currentTarget,
                lang === "en" ? "Language (TH / EN)" : "เปลี่ยนภาษา (TH / EN)",
                lang === "en" ? "Switch Thai / English interface" : "สลับภาษาทั้งโปรแกรมระหว่างไทยและอังกฤษ"
              )
            }
            onMouseLeave={() => setTooltip(null)}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container text-light-on-surface transition-colors duration-state-change"
          >
            <span className="material-symbols-outlined text-headline-sm text-light-primary" aria-hidden="true">
              translate
            </span>
            <span className="font-label text-label-sm">{t.langLabel}</span>
          </button>
        </div>
      </div>

      {/* Floating Tooltip */}
      {tooltip && (
        <div
          role="tooltip"
          style={{ left: `${tooltip.left}px`, top: `${tooltip.top}px` }}
          className="hidden lg:block fixed z-50 max-w-xs pointer-events-none rounded-xl border border-light-outline-variant bg-light-inverse-surface text-light-inverse-on-surface px-3.5 py-2.5 shadow-mac-sheet"
        >
          <div className="font-label text-label-sm font-semibold">{tooltip.title}</div>
          <div className="text-body-sm opacity-90 mt-0.5 leading-snug">{tooltip.desc}</div>
        </div>
      )}
    </aside>
  );
}
