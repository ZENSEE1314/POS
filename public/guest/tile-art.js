// Big filled pictograms for the INS.LIVE-style home buttons: one image per button
// (beer mugs for order, mic for songs, money bag for top-up, bottle for take-wine…),
// drawn in solid black on the gold tile like the reference. Admins can replace any
// of them with their own uploaded image (Admin > App design > Button images).
import { raw } from './core.js';

const CUT = '#d9b878'; // gold showing through the black pictogram's details
const ART = {
  // two beer mugs clinking
  order: `<circle cx="20" cy="14" r="6"/><circle cx="29" cy="11" r="6"/><path d="M13 18h19l-2.2 30a4 4 0 0 1-4 3.6h-6.6a4 4 0 0 1-4-3.6Z"/><path d="M32 24h4.5a6 6 0 0 1 0 12H31l.6-5h4a1.6 1.6 0 0 0 0-3.2h-4Z"/>
    <circle cx="42" cy="14" r="6"/><circle cx="51" cy="11" r="6"/><path d="M35 18h19l-2.2 30a4 4 0 0 1-4 3.6h-6.6a4 4 0 0 1-4-3.6Z" transform="translate(-3 2)"/>
    <path d="M20 26v18M26 26v18" stroke="${CUT}" stroke-width="3" stroke-linecap="round"/>`,
  // microphone
  songs: `<g transform="rotate(24 32 26)"><rect x="23" y="4" width="18" height="30" rx="9"/><path d="M23 14h18M23 21h18M23 28h18" stroke="${CUT}" stroke-width="2.6"/></g>
    <path d="M14 30a19 19 0 0 0 34 6" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/>
    <path d="M40 44c6 5 2 12-6 13" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/>`,
  // money bag with ¥
  topup: `<path d="M25 6h14l-3 7c9 4 14 12 14 21a18 16 0 0 1-36 0c0-9 5-17 14-21Z"/>
    <text x="32" y="46" text-anchor="middle" font-size="24" font-weight="900" fill="${CUT}">¥</text>`,
  // wine bottle
  bottles: `<path d="M28 4h8v14c0 3 6 6 6 13v24a5 5 0 0 1-5 5H27a5 5 0 0 1-5-5V31c0-7 6-10 6-13Z"/>
    <rect x="27" y="2" width="10" height="5" rx="1.5"/><circle cx="32" cy="43" r="7" fill="${CUT}"/><circle cx="32" cy="43" r="3.4"/>`,
  // receipt / order list
  orders: `<path d="M16 4h32v54l-5.3-4-5.4 4-5.3-4-5.3 4-5.4-4-5.3 4Z"/>
    <path d="M23 16h18M23 25h18M23 34h12" stroke="${CUT}" stroke-width="4" stroke-linecap="round"/>`,
  // coupon ticket with %
  coupons: `<path d="M6 18h52v10a7 7 0 0 0 0 14v10H6V42a7 7 0 0 0 0-14Z"/>
    <text x="32" y="47" text-anchor="middle" font-size="30" font-weight="900" fill="${CUT}">%</text>`,
  // VIP member
  member: `<circle cx="27" cy="20" r="11"/><path d="M6 58c2-13 10-20 21-20s19 7 21 20Z"/>
    <circle cx="47" cy="42" r="12" fill="${CUT}"/><text x="47" y="49" text-anchor="middle" font-size="16" font-weight="900">V</text>`,
  book: `<rect x="8" y="12" width="48" height="44" rx="6"/><path d="M8 26h48" stroke="${CUT}" stroke-width="4"/>
    <rect x="17" y="4" width="6" height="14" rx="3"/><rect x="41" y="4" width="6" height="14" rx="3"/>
    <circle cx="21" cy="38" r="3.4" fill="${CUT}"/><circle cx="32" cy="38" r="3.4" fill="${CUT}"/><circle cx="43" cy="38" r="3.4" fill="${CUT}"/>`,
  // serving cloche
  menu: `<path d="M8 44a24 24 0 0 1 48 0Z"/><circle cx="32" cy="15" r="4.5"/><rect x="4" y="48" width="56" height="6" rx="3"/>`,
  queue: `<circle cx="22" cy="20" r="10"/><path d="M4 56c1.6-11 8.6-17 18-17s16.4 6 18 17Z"/>
    <circle cx="45" cy="22" r="8"/><path d="M40 40c9-1 17 5 18.6 16H44Z"/>`,
  buddy: `<circle cx="20" cy="18" r="9"/><path d="M3 56c1.4-10.6 8-16.6 17-16.6S35.6 45.4 37 56Z"/>
    <circle cx="44" cy="18" r="9"/><path d="M27 56c1.4-10.6 8-16.6 17-16.6S59.6 45.4 61 56Z"/>`,
  games: `<rect x="8" y="8" width="48" height="48" rx="11"/>
    <circle cx="21" cy="21" r="5" fill="${CUT}"/><circle cx="43" cy="21" r="5" fill="${CUT}"/><circle cx="32" cy="32" r="5" fill="${CUT}"/>
    <circle cx="21" cy="43" r="5" fill="${CUT}"/><circle cx="43" cy="43" r="5" fill="${CUT}"/>`,
  spin: `<circle cx="32" cy="34" r="24"/><path d="M32 10v48M8 34h48M15 17l34 34M49 17 15 51" stroke="${CUT}" stroke-width="4"/>
    <circle cx="32" cy="34" r="6" fill="${CUT}"/><path d="M32 2l6 9H26Z"/>`,
  rewards: `<rect x="8" y="24" width="48" height="12" rx="2"/><path d="M12 36h40v22H12Z"/>
    <path d="M29 24v34h6V24Z" fill="${CUT}"/><path d="M32 24c-8 0-14-3.4-14-9 0-4.4 3.6-7 7.4-6C30 10.2 32 17 32 24Zm0 0c8 0 14-3.4 14-9 0-4.4-3.6-7-7.4-6C34 10.2 32 17 32 24Z"/>`,
  invite: `<rect x="5" y="14" width="54" height="38" rx="6"/><path d="M7 18l25 18 25-18" fill="none" stroke="${CUT}" stroke-width="5" stroke-linejoin="round"/>`,
  // disco ball
  events: `<circle cx="32" cy="36" r="24"/><path d="M8 36h48M13 22h38M13 50h38M32 12v48M19 15c6 14 6 28 0 42M45 15c-6 14-6 28 0 42" fill="none" stroke="${CUT}" stroke-width="3"/>
    <rect x="29" y="2" width="6" height="10" rx="2"/>`,
  earn: `<rect x="6" y="16" width="52" height="36" rx="8"/><path d="M6 28h52" stroke="${CUT}" stroke-width="4"/><circle cx="47" cy="41" r="4" fill="${CUT}"/>`,
  history: `<circle cx="32" cy="32" r="26"/><path d="M32 18v15l11 7" fill="none" stroke="${CUT}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`,
  pets: `<circle cx="14" cy="24" r="7"/><circle cx="26" cy="13" r="7"/><circle cx="40" cy="13" r="7"/><circle cx="51" cy="24" r="7"/>
    <path d="M32 30c10 0 19 8.6 19 17.4 0 6.4-5.4 10-11.6 8.6-4.8-1-9.9-1-14.8 0C18.4 57.4 13 53.8 13 47.4 13 38.6 22 30 32 30Z"/>`,
  support: `<path d="M10 6h44a6 6 0 0 1 6 6v28a6 6 0 0 1-6 6H26L10 60V12a6 6 0 0 1 6-6Z" transform="translate(-4 0)"/>
    <circle cx="20" cy="26" r="4" fill="${CUT}"/><circle cx="32" cy="26" r="4" fill="${CUT}"/><circle cx="44" cy="26" r="4" fill="${CUT}"/>`,
  more: `<circle cx="16" cy="16" r="7"/><circle cx="32" cy="16" r="7"/><circle cx="48" cy="16" r="7"/>
    <circle cx="16" cy="32" r="7"/><circle cx="32" cy="32" r="7"/><circle cx="48" cy="32" r="7"/>
    <circle cx="16" cy="48" r="7"/><circle cx="32" cy="48" r="7"/><circle cx="48" cy="48" r="7"/>`,
};

/** `tileArt('songs')` -> the button's big filled pictogram (INS.LIVE style). */
export const tileArt = (id, cls = 'g-tileart') =>
  raw(`<svg class="${cls}" viewBox="0 0 64 64" fill="currentColor" aria-hidden="true" focusable="false">${ART[id] ?? ART.more}</svg>`);
