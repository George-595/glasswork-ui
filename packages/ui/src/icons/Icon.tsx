/* Icon — inline SVG icons, replacing lucide-react (no runtime dependency).
   Path data follows Lucide (https://lucide.dev, ISC licence — see
   THIRD_PARTY_NOTICES.md): 24x24 grid, 2px round strokes, currentColor.

   Decorative by default (aria-hidden). Pass `label` when the icon is the only
   content that names something; it then renders as role="img". */
import type { ReactElement, SVGProps } from 'react';

const ICONS = {
  check: [<path key="a" d="M20 6 9 17l-5-5" />],
  x: [<path key="a" d="M18 6 6 18" />, <path key="b" d="m6 6 12 12" />],
  'chevron-down': [<path key="a" d="m6 9 6 6 6-6" />],
  'chevron-up': [<path key="a" d="m18 15-6-6-6 6" />],
  'chevron-left': [<path key="a" d="m15 18-6-6 6-6" />],
  'chevron-right': [<path key="a" d="m9 18 6-6-6-6" />],
  'arrow-left': [<path key="a" d="m12 19-7-7 7-7" />, <path key="b" d="M19 12H5" />],
  'arrow-right': [<path key="a" d="M5 12h14" />, <path key="b" d="m12 5 7 7-7 7" />],
  'arrow-up': [<path key="a" d="m5 12 7-7 7 7" />, <path key="b" d="M12 19V5" />],
  'arrow-down': [<path key="a" d="M12 5v14" />, <path key="b" d="m19 12-7 7-7-7" />],
  sun: [
    <circle key="a" cx="12" cy="12" r="4" />,
    <path
      key="b"
      d="M12 2v2M12 20v2m-7.07-17.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"
    />,
  ],
  moon: [<path key="a" d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />],
  home: [
    <path key="a" d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />,
    <path
      key="b"
      d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
    />,
  ],
  table: [
    <rect key="a" x="3" y="3" width="18" height="18" rx="2" />,
    <path key="b" d="M3 9h18M3 15h18M12 3v18" />,
  ],
  chart: [<path key="a" d="M3 3v16a2 2 0 0 0 2 2h16" />, <path key="b" d="m19 9-5 5-4-4-3 3" />],
  wrench: [
    <path
      key="a"
      d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"
    />,
  ],
  shield: [
    <path
      key="a"
      d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
    />,
  ],
  user: [
    <path key="a" d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />,
    <circle key="b" cx="12" cy="7" r="4" />,
  ],
  menu: [<path key="a" d="M4 6h16M4 12h16M4 18h16" />],
  search: [<circle key="a" cx="11" cy="11" r="8" />, <path key="b" d="m21 21-4.3-4.3" />],
  database: [
    <ellipse key="a" cx="12" cy="5" rx="9" ry="3" />,
    <path key="b" d="M3 5v14a9 3 0 0 0 18 0V5" />,
    <path key="c" d="M3 12a9 3 0 0 0 18 0" />,
  ],
  alert: [
    <path key="a" d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />,
    <path key="b" d="M12 9v4M12 17h.01" />,
  ],
  pin: [
    <path key="a" d="M12 17v5" />,
    <path
      key="b"
      d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"
    />,
  ],
  message: [<path key="a" d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />],
  plus: [<path key="a" d="M5 12h14M12 5v14" />],
  'arrow-up-down': [
    <path key="a" d="m21 16-4 4-4-4" />,
    <path key="b" d="M17 20V4" />,
    <path key="c" d="m3 8 4-4 4 4" />,
    <path key="d" d="M7 4v16" />,
  ],
  'panel-left': [
    <rect key="a" x="3" y="3" width="18" height="18" rx="2" />,
    <path key="b" d="M9 3v18" />,
  ],
  settings: [
    <path
      key="a"
      d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
    />,
    <circle key="b" cx="12" cy="12" r="3" />,
  ],
  'log-out': [
    <path key="a" d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />,
    <path key="b" d="m16 17 5-5-5-5" />,
    <path key="c" d="M21 12H9" />,
  ],
  users: [
    <path key="a" d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />,
    <circle key="b" cx="9" cy="7" r="4" />,
    <path key="c" d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />,
  ],
  'file-text': [
    <path key="a" d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />,
    <path key="b" d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8" />,
  ],
  folder: [
    <path
      key="a"
      d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
    />,
  ],
  bookmark: [<path key="a" d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />],
  'book-open': [
    <path key="a" d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />,
    <path key="b" d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />,
  ],
  more: [
    <circle key="a" cx="12" cy="12" r="1" />,
    <circle key="b" cx="19" cy="12" r="1" />,
    <circle key="c" cx="5" cy="12" r="1" />,
  ],
  sparkles: [
    <path key="a" d="M11 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />,
    <path key="b" d="M19 3v4M17 5h4" />,
  ],
  mail: [
    <rect key="a" x="2" y="4" width="20" height="16" rx="2" />,
    <path key="b" d="m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7" />,
  ],
  clock: [<circle key="a" cx="12" cy="12" r="10" />, <path key="b" d="M12 6v6l4 2" />],
  bell: [
    <path key="a" d="M10.268 21a2 2 0 0 0 3.464 0" />,
    <path
      key="b"
      d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"
    />,
  ],
  monitor: [
    <rect key="a" x="2" y="3" width="20" height="14" rx="2" />,
    <path key="b" d="M8 21h8M12 17v4" />,
  ],
  info: [<circle key="a" cx="12" cy="12" r="10" />, <path key="b" d="M12 16v-4M12 8h.01" />],
  minus: [<path key="a" d="M5 12h14" />],
  /* The tab bar, capture flows and inventory actions. */
  camera: [
    <path
      key="a"
      d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"
    />,
    <circle key="b" cx="12" cy="13" r="3" />,
  ],
  image: [
    <rect key="a" x="3" y="3" width="18" height="18" rx="2" />,
    <circle key="b" cx="9" cy="9" r="2" />,
    <path key="c" d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />,
  ],
  package: [
    <path
      key="a"
      d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"
    />,
    <path key="b" d="M12 22V12" />,
    <path key="c" d="m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7" />,
    <path key="d" d="m7.5 4.27 9 5.15" />,
  ],
  bed: [
    <path key="a" d="M2 4v16" />,
    <path key="b" d="M2 8h18a2 2 0 0 1 2 2v10" />,
    <path key="c" d="M2 17h20" />,
    <path key="d" d="M6 8v9" />,
  ],
  gift: [
    <rect key="a" x="3" y="8" width="18" height="4" rx="1" />,
    <path key="b" d="M12 8v13" />,
    <path key="c" d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />,
    <path
      key="d"
      d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"
    />,
  ],
  truck: [
    <path key="a" d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" />,
    <path key="b" d="M15 18H9" />,
    <path
      key="c"
      d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"
    />,
    <circle key="d" cx="17" cy="18" r="2" />,
    <circle key="e" cx="7" cy="18" r="2" />,
  ],
  trash: [
    <path key="a" d="M3 6h18" />,
    <path key="b" d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />,
    <path key="c" d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />,
    <path key="d" d="M10 11v6M14 11v6" />,
  ],
  'map-pin': [
    <path
      key="a"
      d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"
    />,
    <circle key="b" cx="12" cy="10" r="3" />,
  ],
  share: [
    <circle key="a" cx="18" cy="5" r="3" />,
    <circle key="b" cx="6" cy="12" r="3" />,
    <circle key="c" cx="18" cy="19" r="3" />,
    <path key="d" d="m8.59 13.51 6.83 3.98M15.41 6.51l-6.82 3.98" />,
  ],
  undo: [
    <path key="a" d="M9 14 4 9l5-5" />,
    <path key="b" d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />,
  ],
  'rotate-ccw': [
    <path key="a" d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />,
    <path key="b" d="M3 3v5h5" />,
  ],
  scan: [
    <path key="a" d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2" />,
    <path key="b" d="M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />,
  ],
  tag: [
    <path
      key="a"
      d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"
    />,
    <circle key="b" cx="7.5" cy="7.5" r=".5" fill="currentColor" />,
  ],
  printer: [
    <path key="a" d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />,
    <path key="b" d="M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6" />,
    <rect key="c" x="6" y="14" width="12" height="8" rx="1" />,
  ],
  download: [
    <path key="a" d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />,
    <path key="b" d="m7 10 5 5 5-5M12 15V3" />,
  ],
  filter: [<path key="a" d="M22 3H2l8 9.46V19l4 2v-8.54z" />],
  copy: [
    <rect key="a" x="8" y="8" width="14" height="14" rx="2" />,
    <path key="b" d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />,
  ],
  'external-link': [
    <path key="a" d="M15 3h6v6M10 14 21 3" />,
    <path key="b" d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />,
  ],
  'wifi-off': [
    <path key="a" d="M12 20h.01M8.5 16.429a5 5 0 0 1 7 0M5 12.859a10 10 0 0 1 5.17-2.69" />,
    <path key="b" d="M19 12.859a10 10 0 0 0-2.007-1.523M2 8.82a15 15 0 0 1 4.177-2.643" />,
    <path key="c" d="M22 8.82a15 15 0 0 0-11.288-3.764M2 2l20 20" />,
  ],
  eye: [
    <path
      key="a"
      d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"
    />,
    <circle key="b" cx="12" cy="12" r="3" />,
  ],
  'eye-off': [
    <path
      key="a"
      d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"
    />,
    <path key="b" d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />,
    <path
      key="c"
      d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"
    />,
    <path key="d" d="m2 2 20 20" />,
  ],
  'folder-open': [
    <path
      key="a"
      d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
    />,
  ],
  file: [
    <path key="a" d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />,
    <path key="b" d="M14 2v4a2 2 0 0 0 2 2h4" />,
  ],
  calendar: [
    <rect key="a" x="3" y="4" width="18" height="18" rx="2" />,
    <path key="b" d="M16 2v4M8 2v4M3 10h18" />,
  ],
  grip: [
    <circle key="a" cx="9" cy="5" r="1" />,
    <circle key="b" cx="9" cy="12" r="1" />,
    <circle key="c" cx="9" cy="19" r="1" />,
    <circle key="d" cx="15" cy="5" r="1" />,
    <circle key="e" cx="15" cy="12" r="1" />,
    <circle key="f" cx="15" cy="19" r="1" />,
  ],
  bold: [
    <path key="a" d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8" />,
  ],
  italic: [<path key="a" d="M19 4h-9M14 20H5M15 4 9 20" />],
  underline: [<path key="a" d="M6 4v6a6 6 0 0 0 12 0V4M4 20h16" />],
  link: [
    <path key="a" d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />,
    <path key="b" d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />,
  ],
  list: [<path key="a" d="M3 6h.01M3 12h.01M3 18h.01M8 6h13M8 12h13M8 18h13" />],
  code: [<path key="a" d="m16 18 6-6-6-6M8 6l-6 6 6 6" />],
  play: [
    <path
      key="a"
      d="M6 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L7.5 3.64A1 1 0 0 0 6 4.5Z"
    />,
  ],
  pause: [
    <rect key="a" x="6" y="4" width="4" height="16" rx="1" />,
    <rect key="b" x="14" y="4" width="4" height="16" rx="1" />,
  ],
  'zoom-in': [
    <circle key="a" cx="11" cy="11" r="8" />,
    <path key="b" d="m21 21-4.3-4.3M11 8v6M8 11h6" />,
  ],
  'zoom-out': [
    <circle key="a" cx="11" cy="11" r="8" />,
    <path key="b" d="m21 21-4.3-4.3M8 11h6" />,
  ],
  maximize: [
    <path
      key="a"
      d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"
    />,
  ],
  crop: [<path key="a" d="M6 2v14a2 2 0 0 0 2 2h14M18 22V8a2 2 0 0 0-2-2H2" />],
  pipette: [
    <path key="a" d="m2 22 1-1h3l9-9M3 21v-3l9-9" />,
    <path
      key="b"
      d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"
    />,
  ],
  flip: [
    <path
      key="a"
      d="M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3M12 2v2M12 8v2M12 14v2M12 20v2"
    />,
  ],
  'rotate-cw': [<path key="a" d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5" />],
  bot: [
    <path key="a" d="M12 8V4H8M2 14h2M20 14h2M15 13v2M9 13v2" />,
    <rect key="b" x="4" y="8" width="16" height="12" rx="2" />,
  ],
  zap: [
    <path
      key="a"
      d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"
    />,
  ],
  branch: [
    <circle key="a" cx="18" cy="6" r="3" />,
    <circle key="b" cx="6" cy="18" r="3" />,
    <path key="c" d="M6 3v12M18 9a9 9 0 0 1-9 9" />,
  ],
  music: [
    <path key="a" d="M9 18V5l12-2v13" />,
    <circle key="b" cx="6" cy="18" r="3" />,
    <circle key="c" cx="18" cy="16" r="3" />,
  ],
  layers: [
    <path key="a" d="m12 2 10 5-10 5L2 7Z" />,
    <path key="b" d="m2 17 10 5 10-5M2 12l10 5 10-5" />,
  ],
  /* Controls: lights, locks, climate, media, power, status (Lucide, ISC). */
  lightbulb: [
    <path
      key="a"
      d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"
    />,
    <path key="b" d="M9 18h6M10 22h4" />,
  ],
  lock: [
    <rect key="a" x="3" y="11" width="18" height="11" rx="2" ry="2" />,
    <path key="b" d="M7 11V7a5 5 0 0 1 10 0v4" />,
  ],
  'lock-open': [
    <rect key="a" x="3" y="11" width="18" height="11" rx="2" ry="2" />,
    <path key="b" d="M7 11V7a5 5 0 0 1 9.9-1" />,
  ],
  'door-open': [
    <path key="a" d="M13 4h3a2 2 0 0 1 2 2v14M2 20h3M13 20h9M10 12v.01" />,
    <path
      key="b"
      d="M13 4.562v16.157a1 1 0 0 1-1.242.97L5 20V5.562a2 2 0 0 1 1.515-1.94l4-1A2 2 0 0 1 13 4.561Z"
    />,
  ],
  'door-closed': [<path key="a" d="M18 20V6a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v14M2 20h20M14 12v.01" />],
  window: [
    <rect key="a" x="3" y="3" width="18" height="18" rx="2" />,
    <path key="b" d="M12 3v18M3 12h18" />,
  ],
  blinds: [
    <path key="a" d="M3 3h18M20 7H8M20 11H8M10 19h10M8 15h12M4 3v14" />,
    <circle key="b" cx="4" cy="19" r="2" />,
  ],
  thermometer: [<path key="a" d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" />],
  droplet: [
    <path
      key="a"
      d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"
    />,
  ],
  droplets: [
    <path
      key="a"
      d="M7 16.3c2.2 0 4-1.83 4-4.05 0-1.16-.57-2.26-1.71-3.19S7.29 6.75 7 5.3c-.29 1.45-1.14 2.84-2.29 3.76S3 11.1 3 12.25c0 2.22 1.8 4.05 4 4.05z"
    />,
    <path
      key="b"
      d="M12.56 6.6A10.97 10.97 0 0 0 14 3.02c.5 2.5 2 4.9 4 6.5s3 3.5 3 5.5a6.98 6.98 0 0 1-11.91 4.97"
    />,
  ],
  flame: [
    <path
      key="a"
      d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"
    />,
  ],
  wind: [
    <path
      key="a"
      d="M12.8 19.6A2 2 0 1 0 14 16H2M17.5 8a2.5 2.5 0 1 1 2 4H2M9.8 4.4A2 2 0 1 1 11 8H2"
    />,
  ],
  plug: [
    <path key="a" d="M12 22v-5M9 8V2M15 8V2" />,
    <path key="b" d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />,
  ],
  tv: [
    <rect key="a" x="2" y="7" width="20" height="15" rx="2" ry="2" />,
    <path key="b" d="m17 2-5 5-5-5" />,
  ],
  speaker: [
    <rect key="a" x="4" y="2" width="16" height="20" rx="2" />,
    <circle key="b" cx="12" cy="14" r="4" />,
    <path key="c" d="M12 6h.01" />,
  ],
  volume: [
    <path
      key="a"
      d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"
    />,
    <path key="b" d="M16 9a5 5 0 0 1 0 6M19.364 18.364a9 9 0 0 0 0-12.728" />,
  ],
  'volume-off': [
    <path key="a" d="M11 5 6 9H2v6h4l5 4z" />,
    <path key="b" d="m22 9-6 6M16 9l6 6" />,
  ],
  'skip-forward': [
    <path key="a" d="M21 4v16" />,
    <path
      key="b"
      d="M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1.715l9.997-5.998a2 2 0 0 0 .003-3.432z"
    />,
  ],
  'skip-back': [
    <path
      key="a"
      d="M17.971 4.285A2 2 0 0 1 21 6v12a2 2 0 0 1-3.029 1.715l-9.997-5.998a2 2 0 0 1-.003-3.432z"
    />,
    <path key="b" d="M3 20V4" />,
  ],
  power: [<path key="a" d="M12 2v10M18.4 6.6a9 9 0 1 1-12.77.04" />],
  battery: [
    <rect key="a" x="2" y="7" width="16" height="10" rx="2" ry="2" />,
    <path key="b" d="M22 11v2" />,
  ],
  'battery-low': [
    <rect key="a" x="2" y="7" width="16" height="10" rx="2" ry="2" />,
    <path key="b" d="M22 11v2M6 11v2" />,
  ],
  activity: [
    <path
      key="a"
      d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"
    />,
  ],
  siren: [
    <path key="a" d="M7 18v-6a5 5 0 1 1 10 0v6" />,
    <path key="b" d="M5 21a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2z" />,
    <path key="c" d="M21 12h1M18.5 4.5 18 5M2 12h1M12 2v1m-7.071 1.929.707.707M12 12v6" />,
  ],
  'shield-check': [
    <path
      key="a"
      d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
    />,
    <path key="b" d="m9 12 2 2 4-4" />,
  ],
  'shield-alert': [
    <path
      key="a"
      d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
    />,
    <path key="b" d="M12 8v4M12 16h.01" />,
  ],
  key: [
    <path key="a" d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4" />,
    <path key="b" d="m21 2-9.6 9.6" />,
    <circle key="c" cx="7.5" cy="15.5" r="5.5" />,
  ],
  cpu: [
    <rect key="a" x="4" y="4" width="16" height="16" rx="2" />,
    <rect key="b" x="9" y="9" width="6" height="6" rx="1" />,
    <path key="c" d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2" />,
  ],
  router: [
    <rect key="a" x="2" y="14" width="20" height="8" rx="2" />,
    <path
      key="b"
      d="M6.01 18H6M10.01 18H10M15 10v4M17.84 7.17a4 4 0 0 0-5.66 0M20.66 4.34a8 8 0 0 0-11.31 0"
    />,
  ],
  plane: [
    <path
      key="a"
      d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"
    />,
  ],
  cloud: [<path key="a" d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />],
  video: [
    <path key="a" d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" />,
    <rect key="b" x="2" y="6" width="14" height="12" rx="2" />,
  ],
  history: [
    <path key="a" d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />,
    <path key="b" d="M3 3v5h5M12 7v5l4 2" />,
  ],
  sliders: [
    <path key="a" d="M10 5H3M12 19H3M14 3v4M16 17v4M21 12h-9M21 19h-5M21 5h-7M8 10v4M8 12H3" />,
  ],
  refresh: [
    <path key="a" d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />,
    <path key="b" d="M21 3v5h-5" />,
    <path key="c" d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />,
    <path key="d" d="M8 16H3v5" />,
  ],
  fan: [
    <path
      key="a"
      d="M10.827 16.379a6.082 6.082 0 0 1-8.618-7.002l5.412 1.45a6.082 6.082 0 0 1 7.002-8.618l-1.45 5.412a6.082 6.082 0 0 1 8.618 7.002l-5.412-1.45a6.082 6.082 0 0 1-7.002 8.618l1.45-5.412Z"
    />,
    <path key="b" d="M12 12v.01" />,
  ],
  'washing-machine': [
    <path key="a" d="M3 6h3M17 6h.01" />,
    <rect key="b" x="3" y="2" width="18" height="20" rx="2" />,
    <circle key="c" cx="12" cy="13" r="5" />,
    <path key="d" d="M12 18a2.5 2.5 0 0 0 0-5 2.5 2.5 0 0 1 0-5" />,
  ],
  smartphone: [
    <rect key="a" x="5" y="2" width="14" height="20" rx="2" ry="2" />,
    <path key="b" d="M12 18h.01" />,
  ],
  'layout-grid': [
    <rect key="a" x="3" y="3" width="7" height="7" rx="1" />,
    <rect key="b" x="14" y="3" width="7" height="7" rx="1" />,
    <rect key="c" x="14" y="14" width="7" height="7" rx="1" />,
    <rect key="d" x="3" y="14" width="7" height="7" rx="1" />,
  ],
  'circle-dot': [
    <circle key="a" cx="12" cy="12" r="10" />,
    <circle key="b" cx="12" cy="12" r="1" />,
  ],
  /* Drawn for the kit (draw-icons skill, 1 Dec 2026), not taken from Lucide: same 24 grid,
     2px round strokes and live area as the rest. Rules in ICONS.md. */
  globe: [
    <circle key="a" cx="12" cy="12" r="9.5" />,
    <ellipse key="b" cx="12" cy="12" rx="4" ry="9.5" />,
    <path key="c" d="M2.5 12h19" />,
  ],
  receipt: [
    <path
      key="a"
      d="M5 3.5a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1V21l-2.33-1.5L14.33 21 12 19.5 9.67 21l-2.34-1.5L5 21Z"
    />,
    <path key="b" d="M9 7.5h6M9 11.5h6M9 15.5h3" />,
  ],
  briefcase: [
    <rect key="a" x="2.5" y="7" width="19" height="13.5" rx="2" />,
    <path key="b" d="M8.5 7V5a1.5 1.5 0 0 1 1.5-1.5h4A1.5 1.5 0 0 1 15.5 5v2" />,
    <path key="c" d="M2.5 13h19" />,
  ],
  shapes: [
    <path
      key="a"
      d="M11.13 3.5a1 1 0 0 1 1.74 0l3.6 6.25a1 1 0 0 1-.87 1.5H8.4a1 1 0 0 1-.87-1.5Z"
    />,
    <rect key="b" x="3" y="14" width="7" height="7" rx="1.5" />,
    <circle key="c" cx="17.5" cy="17.5" r="3.5" />,
  ],
  frontier: [
    <path key="a" d="M3 3v16a2 2 0 0 0 2 2h16" />,
    <path key="b" d="M7 16C8 9.5 12.5 6 20 5" />,
    <circle key="c" cx="11" cy="8.9" r="1" fill="currentColor" />,
    <circle key="d" cx="16.5" cy="14.5" r="1" fill="currentColor" />,
  ],
  candlestick: [
    <path key="a" d="M8 3v3M8 14v4M16 7v3M16 17v4" />,
    <rect key="b" x="5.5" y="6" width="5" height="8" rx="1" />,
    <rect key="c" x="13.5" y="10" width="5" height="7" rx="1" />,
  ],
  trade: [<path key="a" d="M4 8h15M16 5l3 3-3 3M20 16H5M8 13l-3 3 3 3" />],
  'box-in': [
    <rect key="a" x="3" y="12" width="18" height="9" rx="2" />,
    <path key="b" d="M10 16h4M12 2.5V9M9 6l3 3 3-3" />,
  ],
  'box-out': [
    <rect key="a" x="3" y="12" width="18" height="9" rx="2" />,
    <path key="b" d="M10 16h4M12 9V2.5M9 5.5l3-3 3 3" />,
  ],
  tablet: [
    <rect key="a" x="2" y="4.5" width="20" height="15" rx="2" />,
    <path key="b" d="M18.5 12h.01" />,
  ],
} satisfies Record<string, ReactElement[]>;

export type IconName = keyof typeof ICONS;
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  /** Pixel size of the square icon. */
  size?: number;
  /** Accessible name. Omit for decorative icons next to visible text. */
  label?: string;
}

export function Icon({ name, size = 16, label, className, ...props }: IconProps) {
  const a11y = label
    ? { role: 'img' as const, 'aria-label': label }
    : { 'aria-hidden': true as const, focusable: 'false' as const };
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: named by aria-label (role="img") when labelled, else aria-hidden
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ? `ui-icon ${className}` : 'ui-icon'}
      {...a11y}
      {...props}
    >
      {ICONS[name]}
    </svg>
  );
}
