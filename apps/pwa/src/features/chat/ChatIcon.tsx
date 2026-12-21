const paths = {
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  star: 'M12 2.5 15 8.6 21.8 9.6 16.9 14.4 18.1 21.2 12 18 5.9 21.2 7.1 14.4 2.2 9.6 9 8.6Z',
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
  album: 'M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z M3 17l5-5 4 4 4-6 5 6 M11 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  file: 'M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z M13 2v6h6 M8 12h7 M8 16h5',
  audio: 'M3 10v4 M7.5 6v12 M12 3v18 M16.5 8v8 M21 10v4',
  history: 'M3 11a9 9 0 1 1 2 7 M3 5v6h5 M12 7v5l3 2',
  back: 'M15 5l-7 7 7 7',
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
