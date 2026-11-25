import type { ReactElement } from 'react';

export type IconName =
  | 'add'
  | 'play'
  | 'pause'
  | 'remove'
  | 'trash'
  | 'settings'
  | 'folder'
  | 'open'
  | 'download'
  | 'video'
  | 'music'
  | 'documents'
  | 'programs'
  | 'compressed'
  | 'general'
  | 'check'
  | 'alert'
  | 'clock'
  | 'all'
  | 'unfinished'
  | 'finished'
  | 'search';

const paths: Record<IconName, ReactElement> = {
  add: (
    <>
      <path d="M12 5v14M5 12h14" />
    </>
  ),
  play: <path d="M7 4.5l12 7.5-12 7.5z" />,
  pause: (
    <>
      <path d="M8 5v14M16 5v14" />
    </>
  ),
  remove: (
    <>
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
      <path d="M3 3l18 18" opacity=".55" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.7 1.7 0 00.3 1.9l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.9-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.9.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.9 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.9l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.9.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.9-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.9V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" />
    </>
  ),
  folder: <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />,
  open: (
    <>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M19 13v6a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1h6" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M7.5 11.5L12 16l4.5-4.5" />
      <path d="M5 19h14" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="5" width="13" height="14" rx="2" />
      <path d="M16 10l5-3v10l-5-3" />
    </>
  ),
  music: (
    <>
      <path d="M9 17V6l10-2v11" />
      <circle cx="6.5" cy="17.5" r="2.5" />
      <circle cx="16.5" cy="15.5" r="2.5" />
    </>
  ),
  documents: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 12h6M9 16h6" />
    </>
  ),
  programs: (
    <>
      <rect x="3" y="4" width="18" height="14" rx="2" />
      <path d="M3 9h18M8 21h8" />
    </>
  ),
  compressed: (
    <>
      <path d="M6 3h12v18H6z" />
      <path d="M12 3v4M12 9v3M12 14v3" />
    </>
  ),
  general: (
    <>
      <path d="M4 6h16v12H4z" />
      <path d="M4 10h16" />
    </>
  ),
  check: <path d="M4 12.5l5 5L20 6" />,
  alert: (
    <>
      <path d="M12 4l9 16H3z" />
      <path d="M12 10v4M12 17.2v.2" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  all: (
    <>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </>
  ),
  unfinished: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7v5l4 2" />
    </>
  ),
  finished: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8 12.5l2.5 2.5L16 9.5" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4 4" />
    </>
  ),
};

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name]}
    </svg>
  );
}

export function BrandMark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="opendl-mark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#18b47e" />
          <stop offset="100%" stopColor="#0a6b48" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="8" fill="url(#opendl-mark)" />
      <path d="M16 6.5v11" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M11 13.5l5 5 5-5" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M9 24h14" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" opacity=".85" />
    </svg>
  );
}
