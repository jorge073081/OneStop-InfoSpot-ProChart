const COINBASE_V3 = "https://api.coinbase.com/api/v3/brokerage/market";
const COINBASE_EX = "https://api.exchange.coinbase.com";
const BINANCE_US = "https://api.binance.us/api/v3/klines";

const CB_V3_GRANULARITY = {
  "1m": { name: "ONE_MINUTE", sec: 60 },
  "5m": { name: "FIVE_MINUTE", sec: 300 },
  "15m": { name: "FIFTEEN_MINUTE", sec: 900 },
  "1h": { name: "ONE_HOUR", sec: 3600 },
  "1d": { name: "ONE_DAY", sec: 86400 },
};

const CB_GRANULARITY = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 21600,
  "1d": 86400,
};

export function toCoinbaseProduct(symbol) {
  const s = String(symbol || "BTCUSDT").toUpperCase().trim();
  if (s.includes("-")) return s;
  if (s.endsWith("USDT")) return s.slice(0, -4) + "-USD";
  if (s.endsWith("USD")) return s.slice(0, -3) + "-USD";
  return s + "-USD";
}

function toBinanceSymbol(symbol) {
  let s = String(symbol || "BTCUSDT").toUpperCase().replace(/\s+/g, "");
  if (s.endsWith("-USD")) s = s.replace("-USD", "USDT");
  if (s.endsWith("-USDT")) s = s.replace("-USDT", "USDT");
  if (!s.endsWith("USDT") && !s.endsWith("USD")) s = s + "USDT";
  return s.replace("USDUSDT", "USDT");
}

async function fetchCoinbaseOHLCV(symbol, interval, limit = 300) {
  const product = toCoinbaseProduct(symbol);
  const g3 = CB_V3_GRANULARITY[interval];
  if (g3) {
    try {
      const end = Math.floor(Date.now() / 1000);
      const start = end - g3.sec * Math.min(300, limit || 300);
      const url3 =
        COINBASE_V3 +
        "/products/" +
        encodeURIComponent(product) +
        "/candles?start=" +
        start +
        "&end=" +
        end +
        "&granularity=" +
        g3.name;
      const res3 = await fetch(url3);
      if (res3.ok) {
        const data3 = await res3.json();
        const raw3 = data3 && data3.candles;
        if (Array.isArray(raw3) && raw3.length) {
          return raw3
            .slice(0, limit)
            .reverse()
            .map(function (k) {
              return {
                time: Number(k.start),
                low: parseFloat(k.low),
                high: parseFloat(k.high),
                open: parseFloat(k.open),
                close: parseFloat(k.close),
                volume: parseFloat(k.volume),
              };
            });
        }
      }
    } catch (_) {}
  }

  if (interval === "4h" || interval === "1w") {
    throw new Error("Use Binance.US for 4h/1w");
  }
  const granularity = CB_GRANULARITY[interval];
  if (!granularity) throw new Error("Unsupported interval");
  const url =
    COINBASE_EX +
    "/products/" +
    encodeURIComponent(product) +
    "/candles?granularity=" +
    granularity;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Coinbase " + res.status);
  const raw = await res.json();
  if (!Array.isArray(raw) || !raw.length) throw new Error("Empty Coinbase response");
  return raw
    .slice(0, limit)
    .reverse()
    .map(function (k) {
      return {
        time: Number(k[0]),
        low: parseFloat(k[1]),
        high: parseFloat(k[2]),
        open: parseFloat(k[3]),
        close: parseFloat(k[4]),
        volume: parseFloat(k[5]),
      };
    });
}

async function fetchBinanceOHLCV(symbol, interval, limit) {
  const url = new URL(BINANCE_US);
  url.searchParams.set("symbol", toBinanceSymbol(symbol));
  url.searchParams.set("interval", interval);
  url.searchParams.set("limit", String(Math.min(1000, Math.max(50, limit || 500))));
  const res = await fetch(url.toString());
  if (!res.ok) throw new Error("Binance.US " + res.status);
  const raw = await res.json();
  return raw.map(function (k) {
    return {
      time: Math.floor(k[0] / 1000),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
    };
  });
}


// —— Traffic hardening: shared cache + in-flight dedupe (per browser tab) ——
const OHLCV_TTL_MS = 20 * 1000;
const ohlcvCache = new Map(); // key -> { at, value }
const ohlcvInflight = new Map(); // key -> Promise

function ohlcvKey(symbol, interval, limit) {
  return String(symbol || "").toUpperCase() + "|" + String(interval || "") + "|" + String(limit || 500);
}

async function fetchViaProxy(symbol, interval, limit) {
  const q = new URLSearchParams({
    symbol: String(symbol || "BTCUSDT"),
    interval: String(interval || "1d"),
    limit: String(limit || 500),
  });
  const res = await fetch("/api/ohlcv?" + q.toString());
  if (!res.ok) throw new Error("proxy " + res.status);
  const data = await res.json();
  if (!data || !Array.isArray(data.bars) || !data.bars.length) {
    throw new Error("proxy empty");
  }
  return {
    bars: data.bars,
    source: (data.source || "proxy") + "+edge",
  };
}

async function fetchOHLCVUncached(symbol, interval, limit) {
  // 1. Try direct Coinbase from browser first (avoids cloud IP blocks & supports v3 listings like ONDO)
  try {
    const bars = await fetchCoinbaseOHLCV(symbol, interval || "1d", 300);
    return { bars: bars, source: "coinbase" };
  } catch (_) {}

  // 2. Try shared Vercel edge cache
  try {
    return await fetchViaProxy(symbol, interval, limit);
  } catch (_) {
    // 3. Final fallback to direct Binance.US
    const bars = await fetchBinanceOHLCV(
      symbol,
      interval || "1d",
      limit || 500
    );
    return { bars: bars, source: "binance" };
  }
}

export async function fetchOHLCV(symbol, interval, limit) {
  const key = ohlcvKey(symbol, interval, limit);
  const now = Date.now();
  const hit = ohlcvCache.get(key);
  if (hit && now - hit.at < OHLCV_TTL_MS) {
    return hit.value;
  }
  if (ohlcvInflight.has(key)) {
    return ohlcvInflight.get(key);
  }
  const p = fetchOHLCVUncached(symbol, interval, limit)
    .then(function (value) {
      ohlcvCache.set(key, { at: Date.now(), value: value });
      // bound cache size
      if (ohlcvCache.size > 80) {
        const first = ohlcvCache.keys().next().value;
        ohlcvCache.delete(first);
      }
      return value;
    })
    .finally(function () {
      ohlcvInflight.delete(key);
    });
  ohlcvInflight.set(key, p);
  return p;
}

export function sma(bars, period) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= period) sum -= bars[i - period].close;
    if (i >= period - 1) out.push({ time: bars[i].time, value: sum / period });
  }
  return out;
}

export function ema(bars, period) {
  const out = [];
  if (!bars.length) return out;
  const k = 2 / (period + 1);
  let prev = bars[0].close;
  for (let i = 0; i < bars.length; i++) {
    const v = i === 0 ? bars[0].close : bars[i].close * k + prev * (1 - k);
    prev = v;
    if (i >= period - 1) out.push({ time: bars[i].time, value: v });
  }
  return out;
}

export function rsi(bars, period) {
  const out = [];
  if (bars.length < period + 1) return out;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = bars[i].close - bars[i - 1].close;
    if (d >= 0) gains += d;
    else losses -= d;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  out.push({
    time: bars[period].time,
    value: avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss),
  });
  for (let i = period + 1; i < bars.length; i++) {
    const d = bars[i].close - bars[i - 1].close;
    const gain = d > 0 ? d : 0;
    const loss = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out.push({
      time: bars[i].time,
      value: avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss),
    });
  }
  return out;
}

export function bollinger(bars, period, mult) {
  period = period || 20;
  mult = mult || 2;
  const mid = [];
  const upper = [];
  const lower = [];
  for (let i = 0; i < bars.length; i++) {
    if (i < period - 1) continue;
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += bars[j].close;
    const mean = sum / period;
    let varSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = bars[j].close - mean;
      varSum += d * d;
    }
    const std = Math.sqrt(varSum / period);
    mid.push({ time: bars[i].time, value: mean });
    upper.push({ time: bars[i].time, value: mean + mult * std });
    lower.push({ time: bars[i].time, value: mean - mult * std });
  }
  return { mid: mid, upper: upper, lower: lower };
}

export function macd(bars, fast, slow, signal) {
  fast = fast || 12;
  slow = slow || 26;
  signal = signal || 9;
  const ef = ema(bars, fast);
  const es = ema(bars, slow);
  const byTime = {};
  for (let i = 0; i < ef.length; i++) byTime[ef[i].time] = { f: ef[i].value };
  for (let i = 0; i < es.length; i++) {
    if (byTime[es[i].time]) byTime[es[i].time].s = es[i].value;
  }
  const macdLine = [];
  const times = Object.keys(byTime)
    .map(Number)
    .sort(function (a, b) {
      return a - b;
    });
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    if (byTime[t].f != null && byTime[t].s != null) {
      macdLine.push({ time: t, value: byTime[t].f - byTime[t].s });
    }
  }
  const sig = ema(
    macdLine.map(function (p) {
      return { time: p.time, close: p.value };
    }),
    signal
  );
  const hist = [];
  const sigMap = {};
  for (let i = 0; i < sig.length; i++) sigMap[sig[i].time] = sig[i].value;
  for (let i = 0; i < macdLine.length; i++) {
    const t = macdLine[i].time;
    if (sigMap[t] != null) {
      hist.push({
        time: t,
        value: macdLine[i].value - sigMap[t],
        color: macdLine[i].value - sigMap[t] >= 0 ? "#26a69a" : "#ef5350",
      });
    }
  }
  return { macdLine: macdLine, signal: sig, hist: hist };
}


export function stoch(bars, kPeriod, dPeriod) {
  kPeriod = kPeriod || 14;
  dPeriod = dPeriod || 3;
  const kLine = [];
  for (let i = 0; i < bars.length; i++) {
    if (i < kPeriod - 1) continue;
    let hi = bars[i - kPeriod + 1].high;
    let lo = bars[i - kPeriod + 1].low;
    for (let j = i - kPeriod + 2; j <= i; j++) {
      if (bars[j].high > hi) hi = bars[j].high;
      if (bars[j].low < lo) lo = bars[j].low;
    }
    const range = hi - lo;
    const k = range === 0 ? 50 : ((bars[i].close - lo) / range) * 100;
    kLine.push({ time: bars[i].time, value: k });
  }
  const dLine = [];
  for (let i = 0; i < kLine.length; i++) {
    if (i < dPeriod - 1) continue;
    let s = 0;
    for (let j = i - dPeriod + 1; j <= i; j++) s += kLine[j].value;
    dLine.push({ time: kLine[i].time, value: s / dPeriod });
  }
  return { k: kLine, d: dLine };
}

export function atr(bars, period) {
  period = period || 14;
  const out = [];
  if (!bars || bars.length < 2) return out;
  const trs = [];
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) {
      trs.push(bars[i].high - bars[i].low);
      continue;
    }
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - bars[i - 1].close),
      Math.abs(bars[i].low - bars[i - 1].close)
    );
    trs.push(tr);
  }
  let sum = 0;
  for (let i = 0; i < trs.length; i++) {
    sum += trs[i];
    if (i >= period) sum -= trs[i - period];
    if (i >= period - 1) {
      out.push({ time: bars[i].time, value: sum / period });
    }
  }
  return out;
}

export function vwap(bars) {
  const out = [];
  if (!bars || !bars.length) return out;
  let cumPV = 0;
  let cumV = 0;
  let dayKey = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const key = new Date(b.time * 1000).toISOString().slice(0, 10);
    if (key !== dayKey) {
      dayKey = key;
      cumPV = 0;
      cumV = 0;
    }
    const typical = (b.high + b.low + b.close) / 3;
    const vol = b.volume || 0;
    cumPV += typical * vol;
    cumV += vol;
    const val = cumV > 0 ? cumPV / cumV : typical;
    out.push({ time: b.time, value: val });
  }
  return out;
}
