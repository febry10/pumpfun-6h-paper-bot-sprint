// Surge Sniper: an early-flow pump.fun paper-trading bot for agent-fun/replay/v2.
// Snipes launches on heavy, broad early buy flow, pyramids into strength, takes partial
// profit on the way up and exits fast on a trailing stop, stop loss, flow reversal or a
// creator sell. The strategy lives in strategy.ts; the SDK shim is the kit's
// vendor/agentfun-bot.ts, vendored byte for byte.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
