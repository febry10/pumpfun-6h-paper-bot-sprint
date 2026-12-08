// Breakout Rider: a breakout-continuation pump.fun paper-trading bot for
// pumpfun-replay/v2. Buys only confirmed breakouts — a new high after age 20 slots with
// the running high already at least 2x the creation price, real SOL in the 20-40 band
// and live net buy flow — one 0.1 SOL entry per coin, then exits fast: partial
// take-profit at +20% and +50%, a 15% trailing stop, a 15% hard stop loss, a
// 1,000-slot max hold and an exit once real SOL passes 40. The strategy lives in
// strategy.ts; the SDK shim is the kit's vendor/agentfun-bot.ts, vendored byte for byte.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
