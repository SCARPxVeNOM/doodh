// Sathi negotiates in the Doodh Bazaar: when one shop says "10 litre extra hai" and another nearby needs
// milk, their agents work out a deal, and both owners say "haan" before it is a deal.
//
// Agents talk, rules decide. The prices and litres are worked out here, by plain arithmetic, inside the
// limits each owner set by voice ("kam se kam 55 tak", "zyada se zyada 62"). The negotiator agent only
// says it in words for each owner. Nothing moves until both say "haan": then the numbers are shared and
// they meet, pay and deliver themselves. The app never buys, sells or holds money.
//
// Each side opts in on its own post. A shop that did not is never bargained for: it can still be called.

const half = (p) => Math.round(p / 50) * 50; // ₹0.50 steps
export const MAX_DEALS_PER_POST = 3;

/**
 * The negotiation between a selling post and a buying post, or null when there is no deal:
 * { pricePaise, ml, rounds: [{ by: 'seller'|'buyer', paise }] }.
 * Each side starts at its own rate and gives a third of what is left to its limit each round (at least
 * ₹0.50), never past the limit. When the offers meet, the price is halfway between them.
 */
export function negotiate(sell, buy) {
  const ml = Math.min(sell.leftMl, buy.leftMl);
  if (!(ml > 0)) return null;
  const ask = sell.pricePaise ?? null;
  const bid = buy.pricePaise ?? null;
  if (ask == null && bid == null) return null; // nobody said a rate: they talk on the phone
  if (ask == null || bid == null) {
    // One rate only: offered as it is, and the other owner decides.
    const by = ask == null ? 'buyer' : 'seller';
    return { pricePaise: ask ?? bid, ml, rounds: [{ by, paise: ask ?? bid }] };
  }
  const floor = Math.min(sell.limitPaise ?? ask, ask);
  const ceiling = Math.max(buy.limitPaise ?? bid, bid);
  if (floor > ceiling) return null; // their limits never meet
  let s = ask;
  let b = bid;
  const rounds = [{ by: 'seller', paise: s }, { by: 'buyer', paise: b }];
  const give = (from, limit) => Math.max(50, half(Math.abs(from - limit) / 3));
  for (let i = 0; i < 6 && s > b; i++) {
    if (s > floor) { s = Math.max(floor, s - give(s, floor)); rounds.push({ by: 'seller', paise: s }); }
    if (s <= b) break;
    if (b < ceiling) { b = Math.min(ceiling, b + give(b, ceiling)); rounds.push({ by: 'buyer', paise: b }); }
    if (s === floor && b === ceiling) break;
  }
  if (s > b) return null;
  const pricePaise = Math.min(Math.max(half((s + b) / 2), floor), ceiling);
  return { pricePaise, ml, rounds };
}

const rs = (paise) => `₹${(paise / 100).toLocaleString('en-IN', paise % 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : {})}`;
const L = (ml) => `${Math.round(ml / 100) / 10} litre`;

/** The facts an owner hears about one deal: also all the negotiator agent may use. */
export function dealFacts(deal, side, { other, km, meet }) {
  const mine = side === 'seller' ? 'sell' : 'buy';
  return {
    side: mine, other, litres: L(deal.ml), price: `${rs(deal.pricePaise)} litre`, total: rs(Math.round(deal.ml / 1000 * deal.pricePaise)),
    distance: km == null ? null : `${Math.max(1, Math.round(km))} km`, meet: meet || null,
    rounds: deal.rounds.map((r) => `${r.by === 'seller' ? (mine === 'sell' ? 'aap' : other) : (mine === 'buy' ? 'aap' : other)}: ${rs(r.paise)}`),
  };
}

/** The words when no agent is there to say it: the same facts, plainly. */
export function dealWords(f) {
  const talk = f.rounds.length > 1 ? ` Sathi ki baat-cheet: ${f.rounds.join(', ')}.` : '';
  return `${f.other} ke saath ${f.litres} ${f.side === 'sell' ? 'bechne' : 'kharidne'} ki baat bani: ${f.price}, kul ${f.total}${f.distance ? `, ${f.distance} door` : ''}.${talk} Aapki haan chahiye.`;
}
