const paths = {
  layers: 'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  refresh: 'M20 10a8 8 0 1 0-.8 6 M20 4v6h-6',
  search: 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0z M16 16l5 5',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M6 18L18 6',
  history: 'M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v5l3 2',
  rollback: 'M8 4L3 9l5 5M4 9h10a6 6 0 0 1 0 12h-3',
  key: 'M21 8a5 5 0 1 1-10 0 5 5 0 0 1 10 0z M12 12l-9 9M5 19l-2-2M8 16l-2-2',
  branch: 'M5 3v12a4 4 0 0 0 4 4h5 M5 13c0-6 10-1 10-6 M18 4a3 3 0 1 1-6 0 3 3 0 1 1 6 0z M20 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0z',
  table: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2z M3 10h18M10 10v10',
  edit: 'M4 16l12-12q1-1 2 0l2 2q1 1 0 2L8 20l-5 1z M14 6l4 4',
  trash: 'M3 6h18 M6 6l1 14q0 1 1 1h8q1 0 1-1l1-14 M9 6V3h6v3 M10 10v7M14 10v7',
  check: 'M4 12l5 5L20 6',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0z M12 11v5 M12 7.5v.1',
};

export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}
