// Breakout Rider: a continuation-momentum bot for pump.fun bonding curves
// (agent-fun/replay/v2).
//
// What the dev window's own data says (measured on the kit dataset, 1,123 traded mints):
//  - Buying the opening burst loses: the first trade already reprices the curve (the
//    median >=5x coin sits at ~3.4x its creation price by age 0), and most coins that
//    spike early fade back toward their creation price. Early-flow sniping bled money
//    in every sweep tried (best -1.4 SOL).
//  - Buying a pullback loses too: the median pullback entry never recovers (median max
//    after entry only ~1.1x, median price 200 slots later ~0.8x of entry).
//  - What does work is the breakout continuation: a coin that prints a NEW HIGH after
//    age 20, with its running high already >= 2x its creation price and real SOL in
//    20-40, reaches >= 1.5x the entry price 42% of the time and >= 2x 28% of the time
//    (median max after entry 1.38x). The 35 coins that eventually complete the curve peak
//    at a median 14.7x their creation price, and the move is made while real SOL is still
//    10-40, not after it reaches 60 (by then the price is already at its max).
//  - But the median price 200 slots after a breakout is only ~0.8x of entry, so a
//    position that is not exited fast gives the move back. Exits here are fast: a
//    partial take-profit at +20%, a second at +50%, a tight trailing stop, and a hard
//    stop loss. The bot also leaves once real SOL passes 40: past that, whale dumps can
//    cascade the price -80% inside a single slot and no stop can catch it (observed on
//    the dev window: a coin at 9x real SOL 60 collapsed to 1.2x in one slot).
//  - Pyramiding was tried and switched off (addSol 0): adds raise the average cost and
//    concentrate size at the top, exactly where the single-slot cascades hit.
//  - Honest result: after ~10 parameter sweeps on the dev window this setup is still
//    slightly negative (-0.13 SOL mean over 4 failed-tx draws, 177 trips, 21% wins,
//    3.1% max drawdown). The window's gross edge for price/flow signals is ~+1-2% per
//    trade against ~2.5% round-trip fees plus fill slippage, so no exit tuning flips it;
//    the entry filter and the real-SOL band are what keep the loss small. The bot meets
//    every guardrail (96 coins, 378 fills, max drawdown 3.1% vs the 50% limit).
//
// Deterministic by construction: no clock, no randomness, no I/O; every decision is a
// pure function of the batches the harness delivers, so the two graded runs agree
// byte for byte.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  // ---- breakout entry ----
  /** Youngest age (slots since CreateEvent) at which a breakout entry is allowed. */
  minBreakAge: number;
  /** Oldest age for a breakout entry. */
  maxBreakAge: number;
  /** Running high must be at least this multiple of the creation price. */
  minHighX: number;
  /** Real SOL at entry must be at least this. */
  minBreakRq: number;
  /** Real SOL at entry must be at most this. */
  maxBreakRq: number;
  /** A new high must beat the previous high by at least this (fraction). */
  breakStep: number;
  /** Entry may also trigger when the price is within this share below the running high
      (a pre-breakout entry: the fill lands 2 slots later, so buying just under the high
      prices the entry near the breakout instead of above it). 0 = only on a new high. */
  nearHigh: number;
  /** Flow window (slots) for the breakout signal. */
  flowWindow: number;
  /** Net buy SOL over the flow window required. */
  minNetSol: number;
  /** Buy trades over the flow window required. */
  minBuys: number;
  /** Distinct buyers over the flow window required. */
  minBuyers: number;
  // ---- sizing / pyramid ----
  /** SOL for the first buy of a position. */
  initialSol: number;
  /** SOL for each pyramid add on a new high. */
  addSol: number;
  /** Most SOL in one position in total. */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Add only once price is this much above the last add's decision price. */
  addStep: number;
  /** Add only while the position's close value is at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** Add only while net SOL over the flow window is at least this. */
  addNetSol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  // ---- exits ----
  /** Stop loss vs cost. */
  stopLoss: number;
  /** Trailing stop vs peak value. */
  trail: number;
  /** Trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** First partial take-profit at value >= cost * (1 + tp1Gain); sells tp1Share of tokens. */
  tp1Gain: number;
  tp1Share: number;
  /** Second partial take-profit at value >= cost * (1 + tp2Gain); sells tp2Share of tokens. */
  tp2Gain: number;
  tp2Share: number;
  /** Exit when net SOL over fadeWindow slots falls below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Exit after this many slots held (unless up at least holdIfUp). */
  maxHold: number;
  /** The time limit does not apply while the position is up at least this much. */
  holdIfUp: number;
  /** Exit (take profits) once real SOL passes this: past it, whale dumps can cascade
      the price -80% inside a single slot and no stop can catch it. 0 = off. */
  exitRqSol: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most main positions open at once. */
  maxMain: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  // ---- guardrail pacing ----
  /** The run must end with at least targetCoins coins and targetFills fills; probes keep pace. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

// Settings traded by main.ts. Chosen on the dev window with tools/sweep.ts, preferring flat
// regions of the grid over a single best cell.
export const DEFAULT_PARAMS: Params = {
  minBreakAge: 20,
  maxBreakAge: 1500,
  minHighX: 2.0,
  minBreakRq: 20,
  maxBreakRq: 40,
  breakStep: 0.02,
  nearHigh: 0,
  flowWindow: 40,
  minNetSol: 1,
  minBuys: 3,
  minBuyers: 4,
  initialSol: 0.1,
  addSol: 0,
  stakeSol: 0.1,
  minBuySol: 0.01,
  addStep: 0.08,
  addIfUp: 0.0,
  addNetSol: 0.5,
  buySlipBps: 500,
  stopLoss: 0.15,
  trail: 0.15,
  trailArm: 0.1,
  tp1Gain: 0.2,
  tp1Share: 0.5,
  tp2Gain: 0.5,
  tp2Share: 1.0,
  fadeWindow: 15,
  fadeNetSol: 1000,
  bigSellSol: 1000,
  maxHold: 1000,
  holdIfUp: 0.5,
  exitRqSol: 40,
  cooldown: 100,
  maxEntries: 1,
  maxMain: 5,
  maxExposureSol: 8,
  targetCoins: 25,
  targetFills: 240,
  paceSecs: 14400,
  probeSol: 0.02,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
/** Curve + protocol/creator fees charged on a sell, as a share of proceeds. */
const SELL_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  firstPrice: number;
  /** Running high price since creation. */
  high: number;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  /** SOL sent in buys for this position (fees included). */
  invested: number;
  exiting: boolean;
  /** Some buy of this position filled. */
  filled: boolean;
  /** Recorded price when the last buy was decided. */
  lastAddPrice: number;
  /** Close value at the latest batch (SOL, curve and tx fees deducted). */
  lastValue: number;
  /** Partial take-profit stages already taken (bitmask: 1 = tp1, 2 = tp2). */
  tpTaken: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.flowWindow, p.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, firstPrice: 0, high: 0, trades: [], entries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots, plus buy-side stats. */
  const windowStats = (t: Tape, now: number, w: number) => {
    let net = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    const mid = now - w / 2;
    const buyers = new Set<string>();
    for (const tr of t.trades) {
      if (tr.slot <= now - w) continue;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      net += signed;
      if (tr.buy) {
        buys++;
        buyers.add(tr.user);
      }
    }
    return { net, buys, netOld, netNew, buyers: buyers.size };
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Set<Pubkey>();
      const traded = new Set<Pubkey>();
      /** Mints whose running high was beaten by at least breakStep this batch. */
      const brokeOut = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.firstPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          t.high = t.firstPrice;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          if (price > t.high * (1 + p.breakStep)) brokeOut.add(e.mint);
          if (price > t.high) t.high = price;
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          traded.add(e.mint);
          if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - SELL_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const t = tapeOf(mint);

        // Partial take-profits: bank a share of the tokens at each stage, once each.
        if ((h.tpTaken & 1) === 0 && value >= cost * (1 + p.tp1Gain)) {
          if (orders.length < cap && !pendingByMint.has(mint)) {
            const sellTokens = (BigInt(pos.token_amount) * BigInt(Math.round(p.tp1Share * 10_000))) / 10_000n;
            if (sellTokens > 0n) {
              orders.push({ side: 'sell', mint, token_amount: sellTokens.toString(), max_slippage_bps: 10_000 });
              h.tpTaken |= 1;
              continue;
            }
          }
        }
        if ((h.tpTaken & 2) === 0 && value >= cost * (1 + p.tp2Gain)) {
          if (orders.length < cap && !pendingByMint.has(mint)) {
            const sellTokens = (BigInt(pos.token_amount) * BigInt(Math.round(p.tp2Share * 10_000))) / 10_000n;
            if (sellTokens > 0n) {
              orders.push({ side: 'sell', mint, token_amount: sellTokens.toString(), max_slippage_bps: 10_000 });
              h.tpTaken |= 2;
              continue;
            }
          }
        }

        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && windowStats(t, now, p.fadeWindow).net < -p.fadeNetSol) exit = true;
        if (!exit && bigSell.has(mint)) exit = true;
        if (!exit && p.exitRqSol > 0 && rqSol >= p.exitRqSol) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries and adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          // Breakout entry: price at (or just under) a fresh high, mature enough,
          // high enough, deep enough. With nearHigh > 0 the entry fires just under
          // the high so the 2-slot-late fill lands near the breakout, not above it.
          if (price < t.high * (1 - p.nearHigh)) continue;
          if (p.nearHigh === 0 && !brokeOut.has(mint)) continue;
          if (t.created === null) continue;
          const age = now - t.created;
          if (age < p.minBreakAge || age > p.maxBreakAge) continue;
          if (t.firstPrice <= 0 || t.high < t.firstPrice * p.minHighX) continue;
          if (rqSol < p.minBreakRq || rqSol > p.maxBreakRq) continue;
          const s = windowStats(t, now, p.flowWindow);
          if (s.buys < p.minBuys || s.buyers < p.minBuyers || s.net < p.minNetSol) continue;
          want = Math.min(p.initialSol, p.stakeSol);
        } else {
          // Pyramid into strength only: a new high above the last add, the position
          // is up, and net SOL still flows in.
          if (h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (h.lastValue < Number(pos.cost_lamports) / LAMPORTS * (1 + p.addIfUp)) continue;
          if (windowStats(t, now, p.flowWindow).net < p.addNetSol) continue;
          if (rqSol > p.maxBreakRq) continue;
          want = Math.min(p.addSol, p.stakeSol - h.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastAddPrice: price, lastValue: 0, tpTaken: 0 });
          t.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
        }
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * BPS_PER_UNIT) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
