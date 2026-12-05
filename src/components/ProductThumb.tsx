interface ProductThumbProps {
  src: string | null;
  alt: string;
  sizeClass?: string;
}

export function ProductThumb({ src, alt, sizeClass = "w-12 h-12" }: ProductThumbProps) {
  if (src) {
    return (
      <img
        src={src}
        alt={alt}
        className={`${sizeClass} rounded-lg object-cover border border-light-outline-variant bg-light-surface-container-low shrink-0`}
      />
    );
  }
  return (
    <div
      aria-label={alt}
      className={`${sizeClass} rounded-lg border border-light-outline-variant bg-light-surface-container-low text-light-outline flex items-center justify-center shrink-0`}
    >
      <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
        inventory_2
      </span>
    </div>
  );
}
