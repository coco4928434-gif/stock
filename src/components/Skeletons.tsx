export function AppBootSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading StockFlow"
      className="min-h-screen flex flex-col lg:flex-row bg-light-surface text-light-on-surface animate-pulse"
    >
      {/* Sidebar skeleton */}
      <aside className="w-full lg:w-[264px] shrink-0 bg-light-surface-container-low/95 border-b lg:border-b-0 lg:border-r border-light-outline-variant p-5 flex flex-col gap-5">
        <div className="flex items-center gap-3 pb-4 border-b border-light-outline-variant">
          <div className="w-10 h-10 rounded-xl bg-light-surface-container shrink-0" />
          <div className="flex-1 flex flex-col gap-2">
            <div className="h-4 w-28 rounded-md bg-light-surface-container" />
            <div className="h-3 w-36 rounded-md bg-light-surface-container-low" />
          </div>
        </div>
        <div className="flex flex-col gap-2">
          {Array.from({ length: 7 }).map((_, i) => (
            <div
              key={i}
              className="h-10 w-full rounded-lg bg-light-surface-container"
            />
          ))}
        </div>
      </aside>

      {/* Main content skeleton */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="bg-light-surface-container-lowest border-b border-light-outline-variant px-6 py-4 flex items-center justify-between gap-4">
          <div className="h-6 w-40 rounded bg-light-surface-container" />
          <div className="flex items-center gap-3">
            <div className="h-9 w-40 rounded bg-light-surface-container-low" />
            <div className="h-9 w-44 rounded bg-light-surface-container-low" />
          </div>
        </header>

        <main className="flex-1 p-6 max-w-6xl w-full mx-auto flex flex-col gap-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 h-32 rounded-xl mac-card border border-light-outline-variant bg-light-surface-container-lowest p-5 flex flex-col justify-between">
              <div className="h-5 w-52 rounded-md bg-light-surface-container" />
              <div className="grid grid-cols-3 gap-3">
                <div className="h-8 rounded-lg bg-light-surface-container-low" />
                <div className="h-8 rounded-lg bg-light-surface-container-low" />
                <div className="h-8 rounded-lg bg-light-surface-container-low" />
              </div>
            </div>
            <div className="lg:col-span-5 h-32 rounded-xl mac-card border border-light-outline-variant bg-light-surface-container-lowest p-5 flex flex-col justify-between">
              <div className="h-4 w-32 rounded-md bg-light-surface-container" />
              <div className="h-12 rounded-lg bg-light-surface-container-low" />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="h-40 rounded-xl mac-card border border-light-outline-variant bg-light-surface-container-lowest p-5 flex flex-col justify-between"
              >
                <div className="flex items-start justify-between">
                  <div className="w-10 h-10 rounded-lg bg-light-surface-container" />
                  <div className="h-5 w-20 rounded-md bg-light-surface-container-low" />
                </div>
                <div className="flex flex-col gap-2">
                  <div className="h-5 w-32 rounded-md bg-light-surface-container" />
                  <div className="h-4 w-full rounded-md bg-light-surface-container-low" />
                </div>
              </div>
            ))}
          </div>
        </main>
      </div>
    </div>
  );
}

export function StockListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-busy="true" className="flex flex-col gap-3 animate-pulse">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-4 flex items-center justify-between gap-4"
        >
          <div className="flex items-center gap-4 min-w-0 flex-1">
            <div className="w-6 h-5 rounded-md bg-light-surface-container-low shrink-0" />
            <div className="w-16 h-16 rounded-lg bg-light-surface-container shrink-0" />
            <div className="flex-1 flex flex-col gap-2 min-w-0">
              <div className="h-5 w-48 max-w-full rounded bg-light-surface-container" />
              <div className="h-4 w-64 max-w-full rounded bg-light-surface-container-low" />
            </div>
          </div>
          <div className="flex flex-col items-end gap-1.5 shrink-0">
            <div className="h-3.5 w-16 rounded bg-light-surface-container-low" />
            <div className="h-6 w-20 rounded bg-light-surface-container" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function TableRowsSkeleton({
  rows = 5,
  cols = 5,
}: {
  rows?: number;
  cols?: number;
}) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr key={r} className="animate-pulse">
          {Array.from({ length: cols }).map((__, c) => (
            <td key={c} className="px-4 py-3.5">
              <div
                className={`h-4 rounded bg-light-surface-container ${
                  c === 0 ? "w-20" : c === cols - 1 ? "w-16 ml-auto" : "w-32"
                }`}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}
