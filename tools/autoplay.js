// `npm run sim [seed]` — let the bot play a whole game and print a yearly ledger.
import { newGame } from '../src/game.js';
import { playGame } from './bot.js';
import { money, dateStr, bytes, pct } from '../src/util.js';

const seed = Number(process.argv[2] ?? 1984);
const s = newGame(seed);
const res = playGame(s, {
  onMonth(st) {
    const L = st.last;
    if (L && L.month % 12 === 11) {
      console.log(
        dateStr(L.month).padEnd(9),
        'cash', money(st.cash).padStart(8),
        'debt', money(st.loans.reduce((t, l) => t + l.principal, 0)).padStart(8),
        'units', String(L.units).padStart(6),
        'lines', String(Math.round(L.lines)).padStart(6),
        'bb', String(Math.round(L.bb)).padStart(6),
        'held', String(Math.round(L.held)).padStart(5),
        'avail', pct(L.avail, 3).padStart(8),
        'rev', money(L.revenue).padStart(7),
        'net', money(L.net).padStart(7),
        'cmp', L.complaints.toFixed(0).padStart(4),
        'COs', st.nodes.filter((n) => n.type === 'co').length,
        'cabs', st.nodes.filter((n) => n.type === 'cab').length,
        st.mode === 'bondholder' ? 'BOND' : '',
        'strikes', st.reg.strikes,
      );
    }
  },
});
console.log('\nResult:', res.why, 'grade', res.grade, 'availability', pct(res.avail, 4), 'data', bytes(res.bits / 8), 'cash', money(res.cash));
const news = s.news.filter((n) => n.k === 'bad' || n.k === 'warn').slice(-12);
for (const n of news) console.log(' ', dateStr(n.m), n.t);
