import { useState, type ReactNode } from 'react';

/**
 * Step screenshot that may be missing: passed cloud runs keep no step screenshots, and an uploaded local run
 * may have been sent without them (ADR-056). A file that fails to load shows a short note, not a broken image.
 */
export function ShotImg({ src, alt, fallback = '스크린샷 없음' }: { src: string; alt: string; fallback?: ReactNode }) {
  const [missing, setMissing] = useState(false);
  if (missing) {
    return (
      <span className="muted small" data-testid="shot-missing">
        {fallback}
      </span>
    );
  }
  return <img src={src} alt={alt} loading="lazy" onError={() => setMissing(true)} />;
}
