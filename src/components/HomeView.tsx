import { useState } from "react";
import { getT } from "../i18n";
import type { DashboardStats, Lang, ProductDto, Role, ViewId } from "../types";
import { ProductThumb } from "./ProductThumb";

interface HomeViewProps {
  stats: DashboardStats;
  lowStockItems: ProductDto[];
  userRole: Role;
  lang: Lang;
  onNavigate: (view: ViewId) => void;
  onRestockItem: (productId: number) => void;
}

export function HomeView({
  stats,
  lowStockItems,
  userRole,
  lang,
  onNavigate,
  onRestockItem,
}: HomeViewProps) {
  const isAdmin = userRole === "admin";
  const t = getT(lang);
  const [backupReminderDismissed, setBackupReminderDismissed] = useState(false);

  const needsBackup = (() => {
    if (!stats.last_backup_at) return true;
    const ms = Date.parse(stats.last_backup_at);
    if (Number.isNaN(ms)) return true;
    return Date.now() - ms > 7 * 24 * 60 * 60 * 1000;
  })();

  const cardConfigs: Array<{
    id: ViewId;
    title: string;
    desc: string;
    icon: string;
    iconBoxClass: string;
    badge: string;
    adminOnly?: boolean;
  }> = [
    {
      id: "items",
      title: t.cards.items.title,
      desc: t.cards.items.desc,
      icon: "category",
      iconBoxClass: "bg-light-surface-variant text-light-primary",
      badge: t.homeUserAdminBadge,
    },
    {
      id: "in",
      title: t.cards.in.title,
      desc: t.cards.in.desc,
      icon: "add_box",
      iconBoxClass: "bg-success-container text-on-success-container",
      badge: t.homeUserAdminBadge,
    },
    {
      id: "out",
      title: t.cards.out.title,
      desc: t.cards.out.desc,
      icon: "indeterminate_check_box",
      iconBoxClass: "bg-warning-container text-on-warning-container",
      badge: t.homeUserAdminBadge,
    },
    {
      id: "stock",
      title: t.cards.stock.title,
      desc: t.cards.stock.desc,
      icon: "shelves",
      iconBoxClass: "bg-light-surface-variant text-light-primary",
      badge: t.homeStockBadge,
    },
    {
      id: "users",
      title: t.cards.users.title,
      desc: t.cards.users.desc,
      icon: "manage_accounts",
      iconBoxClass: "bg-light-surface-variant text-light-primary",
      badge: t.homeAdminOnlyBadge,
      adminOnly: true,
    },
    {
      id: "log",
      title: t.cards.log.title,
      desc: t.cards.log.desc,
      icon: "receipt_long",
      iconBoxClass: "bg-light-surface-variant text-light-primary",
      badge: t.homeAdminOnlyBadge,
      adminOnly: true,
    },
    {
      id: "backup",
      title: t.cards.backup.title,
      desc: t.cards.backup.desc,
      icon: "backup",
      iconBoxClass: "bg-light-surface-variant text-light-primary",
      badge: t.homeAdminOnlyBadge,
      adminOnly: true,
    },
  ];

  return (
    <section className="flex flex-col gap-6">
      {/* Beginner Friendly Guide + Quick Stats */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-light-surface-container-lowest border border-light-outline-variant rounded p-5 flex flex-col justify-between gap-3">
          <div>
            <h2 className="font-headline text-headline-md text-light-on-surface">
              {t.homeGuideTitle}
            </h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-light-outline-variant">
            <div className="flex items-center gap-2 text-body-sm text-light-on-surface">
              <span className="w-6 h-6 rounded bg-light-surface-variant text-light-primary font-mono text-mono-md flex items-center justify-center shrink-0">
                1
              </span>
              <span>{t.step1}</span>
            </div>
            <div className="flex items-center gap-2 text-body-sm text-light-on-surface">
              <span className="w-6 h-6 rounded bg-light-surface-variant text-light-primary font-mono text-mono-md flex items-center justify-center shrink-0">
                2
              </span>
              <span>{t.step2}</span>
            </div>
            <div className="flex items-center gap-2 text-body-sm text-light-on-surface">
              <span className="w-6 h-6 rounded bg-light-surface-variant text-light-primary font-mono text-mono-md flex items-center justify-center shrink-0">
                3
              </span>
              <span>{t.step3}</span>
            </div>
          </div>
        </div>

        <div className="lg:col-span-5 bg-light-surface-container-lowest border border-light-outline-variant rounded p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="font-label text-label-lg text-light-on-surface-variant">
              {t.statusTitle}
            </span>
            <span className="material-symbols-outlined text-light-primary" aria-hidden="true">
              analytics
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
            <div className="sm:col-span-2 p-3 rounded bg-light-surface-container-low border border-light-outline-variant">
              <div className="text-body-sm text-light-on-surface-variant">{t.statItemsLabel}</div>
              <div className="font-mono text-mono-md text-light-primary tabular-nums whitespace-nowrap">
                {stats.active_products.toLocaleString()} / {stats.max_products.toLocaleString()}
              </div>
            </div>
            <div className="sm:col-span-3 p-3 rounded bg-light-surface-container-low border border-light-outline-variant">
              <div className="text-body-sm text-light-on-surface-variant">{t.statLogsLabel}</div>
              <div className="font-mono text-mono-md text-light-on-surface tabular-nums whitespace-nowrap">
                {stats.total_logs.toLocaleString()} / {stats.max_logs.toLocaleString()}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Admin Backup Reminder Banner */}
      {isAdmin && needsBackup && !backupReminderDismissed && (
        <div className="bg-warning-container/60 border border-warning rounded p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="material-symbols-outlined text-headline-md text-warning shrink-0" aria-hidden="true">
              cloud_upload
            </span>
            <div>
              <div className="font-headline text-headline-sm text-on-warning-container">
                {t.backupReminderTitle}
              </div>
              <div className="text-body-sm text-on-warning-container">
                {t.backupReminderDesc}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setBackupReminderDismissed(true)}
              className="px-3 py-2 rounded border border-warning/40 bg-light-surface-container-lowest text-light-on-surface font-label text-label-sm hover:bg-light-surface-container-low"
            >
              {t.remindLater}
            </button>
            <button
              type="button"
              onClick={() => onNavigate("backup")}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container"
            >
              <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                backup
              </span>
              <span>{t.goBackupNow}</span>
            </button>
          </div>
        </div>
      )}

      {/* Low Stock Items Alert Window */}
      <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded p-5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-3">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-headline-md text-warning" aria-hidden="true">
              warning
            </span>
            <h2 className="font-headline text-headline-sm text-light-on-surface">
              {t.lowStockTitle}
            </h2>
          </div>
          <span
            className={`font-label text-label-sm px-2.5 py-0.5 rounded tabular-nums ${
              lowStockItems.length === 0
                ? "bg-success-container text-on-success-container"
                : "bg-warning-container text-on-warning-container"
            }`}
          >
            {lowStockItems.length} {t.dynItemCount}
          </span>
        </div>

        {lowStockItems.length === 0 ? (
          <div className="text-body-sm text-light-on-surface-variant">{t.allStockGood}</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {lowStockItems.map((item) => (
              <div
                key={item.id}
                className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <ProductThumb src={item.image_data_url} alt={item.name} sizeClass="w-12 h-12" />
                  <div className="min-w-0">
                    <div className="font-medium text-body-md text-light-on-surface truncate">
                      {item.name}
                    </div>
                    <div className="font-mono text-mono-sm text-warning tabular-nums">
                      {t.dynLeft} {item.quantity} {item.unit} (&lt; {item.min_qty})
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onRestockItem(item.id)}
                  className="shrink-0 px-2.5 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container transition-colors duration-state-change"
                >
                  {t.dynRestock}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 7-Button Visual Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 items-stretch">
        {cardConfigs.map((card) => {
          const locked = Boolean(card.adminOnly && !isAdmin);
          return (
            <button
              key={card.id}
              type="button"
              disabled={locked}
              onClick={() => !locked && onNavigate(card.id)}
              className={`text-left bg-light-surface-container-lowest border border-light-outline-variant rounded p-5 flex flex-col justify-between gap-4 transition-colors duration-state-change h-full ${
                locked
                  ? "opacity-60 cursor-not-allowed"
                  : "hover:border-light-primary hover:bg-light-surface-container-low cursor-pointer"
              }`}
            >
              <div className="flex items-start justify-between gap-3 w-full">
                <div
                  className={`w-11 h-11 rounded flex items-center justify-center shrink-0 ${card.iconBoxClass}`}
                >
                  <span className="material-symbols-outlined text-headline-lg" aria-hidden="true">
                    {card.icon}
                  </span>
                </div>
                <span
                  className={`font-label text-label-sm px-2 py-0.5 rounded inline-flex items-center gap-1 ${
                    card.adminOnly
                      ? "bg-warning-container text-on-warning-container"
                      : "bg-light-surface-container text-light-on-surface-variant"
                  }`}
                >
                  {locked && (
                    <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                      lock
                    </span>
                  )}
                  {card.badge}
                </span>
              </div>
              <div>
                <h3 className="font-headline text-headline-md text-light-on-surface mb-1">
                  {card.title}
                </h3>
                <p className="text-body-md text-light-on-surface-variant">{card.desc}</p>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
