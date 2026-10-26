const paths = {
  check: 'M5 12l4 4L19 6',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2',
  alert: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v6M12 17h.01',
  speaker: 'M11 5L6 9H3v6h3l5 4V5M15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14',
  pause: 'M8 5v14M16 5v14',
  stop: 'M6 6h12v12H6z',
  play: 'M8 5l11 7-11 7z',
  retry: 'M20 7v5h-5M19 12a7 7 0 1 0-2 5',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v6M12 7h.01',
  spinner: 'M21 12a9 9 0 1 1-9-9',
} as const;
export type ChatIconName = keyof typeof paths;
export function ChatIcon({name,className}:{readonly name:ChatIconName;readonly className?:string}) {
  return <svg className={className} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={paths[name]}/></svg>;
}
