const paths = {
  scale: 'M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4z M7 8a7 7 0 0 1 10 0l-2 4H9z M12 12l1-3',
  check: 'M5 12l4 4L19 6',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2',
  alert: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v6M12 17h.01',
  pause: 'M8 5v14M16 5v14',
  stop: 'M6 6h12v12H6z',
  play: 'M8 5l11 7-11 7z',
  retry: 'M20 7v5h-5M19 12a7 7 0 1 0-2 5',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v6M12 7h.01',
  spinner: 'M21 12a9 9 0 1 1-9-9',
  add: 'M12 3v18M3 12h18',
  camera: 'M5 5.5h2l1.8-3h6.4l1.8 3h2.5A3 3 0 0 1 22.5 8.5v10a3 3 0 0 1-3 3h-15a3 3 0 0 1-3-3v-10a3 3 0 0 1 3-3z M16.5 13a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0 M5 9h.1',
  mic: 'M8 6a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0z M4 12a8 8 0 0 0 16 0 M12 20v3 M9 23h6',
  send: 'M12 21V3 M4.5 10.5 12 3l7.5 7.5',
  speaker: 'M11 4 5.5 8.5h-3v7h3L11 20z M15 8a5.6 5.6 0 0 1 0 8 M18.5 4.5a10.5 10.5 0 0 1 0 15',
} as const;

export type ChatIconName = keyof typeof paths;
export function ChatIcon({ name, className }: { readonly name: ChatIconName; readonly className?: string }) {
  return <svg className={className} focusable="false" aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none"
    stroke="currentColor" strokeWidth={name === 'send' ? 2.5 : 1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}
