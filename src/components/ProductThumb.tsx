import type { MouseEvent } from "react";

interface ProductThumbProps {
  src: string | null;
  alt: string;
  sizeClass?: string;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  title?: string;
}

export function ProductThumb({
  src,
  alt,
  sizeClass = "w-12 h-12",
  onClick,
  title,
}: ProductThumbProps) {
  const inner = src ? (
    <img
      src={src}
      alt={alt}
      className={`${sizeClass} rounded-lg object-cover border border-light-outline-variant bg-light-surface-container-low shrink-0 ${
        onClick ? "transition-transform duration-state-change group-hover/thumb:scale-105" : ""
      }`}
    />
  ) : (
    <div
      aria-label={onClick ? undefined : alt}
      className={`${sizeClass} rounded-lg border border-light-outline-variant bg-light-surface-container-low text-light-outline flex items-center justify-center shrink-0`}
    >
      <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
        inventory_2
      </span>
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title}
        aria-label={title ? `${alt} — ${title}` : alt}
        className="group/thumb relative shrink-0 rounded-lg overflow-hidden cursor-pointer focus:outline-none focus:ring-2 focus:ring-light-primary hover:ring-2 hover:ring-light-primary/60 transition-shadow duration-state-change"
      >
        {inner}
      </button>
    );
  }

  return inner;
}
