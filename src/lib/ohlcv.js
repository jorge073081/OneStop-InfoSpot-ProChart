
const KEYS_STORAGE = "chart_desk_user_api_keys_v1";
const PUBLIC_MODE_KEY = "chart_desk_public_mode_v1";

/** Parse slot text: accepts plain key OR: Name_api_key "VALUE" / Name=VALUE */
export function parseKeyInput(raw) {
  let s = String(raw || "").trim();
  if (!s) return { label: "", value: "" };
  // NAME "VALUE" or NAME_api_key "VALUE"
  let m = s.match(/^([A-Za-z0-9_\-]+)\s*[=:]\s*["']?([^"']+)["']?\s*$/);
  if (m) return { label: m[1], value: m[2].trim() };
  m = s.match(/^([A-Za-z0-9_\-]+)\s+["']([^"']+)["']\s*$/);
  if (m) return { label: m[1], value: m[2].trim() };
  // strip surrounding quotes
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1).trim();
  }
  return { label: "", value: s };
}

export function getStoredApiKeys() {
  try {
    const raw = localStorage.getItem(KEYS_STORAGE);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(0, 4) : [];
  } catch (e) {
    return [];
  }
}

export function saveStoredApiKeys(list) {
  try {
    localStorage.setItem(KEYS_STORAGE, JSON.stringify((list || []).slice(0, 4)));
  } catch (e) {}
}

export function isPublicModeUnlocked() {
  try {
    return localStorage.getItem(PUBLIC_MODE_KEY) === "1";
  } catch (e) {
    return false;
  }
}

export function setPublicModeUnlocked(on) {
  try {
    if (on) localStorage.setItem(PUBLIC_MODE_KEY, "1");
    else localStorage.removeItem(PUBLIC_MODE_KEY);
  } catch (e) {}
}

function keyFor(provider) {
  const keys = getStoredApiKeys();
  const want = String(provider || "").toLowerCase();
  const aliases = {
    twelvedata: ["twelvedata", "twelve_data", "twelve-data", "12data"],
    coinbase: ["coinbase", "cb"],
    binance: ["binance", "binanceus"],
    coingecko: ["coingecko", "cg"],
    custom: ["custom"],
  };
  const names = aliases[want] || [want];
  const hit = keys.find(function (k) {
    if (!k || !k.value || !String(k.value).trim()) return false;
    const p = String(k.provider || "").toLowerCase();
    return names.indexOf(p) >= 0;
  });
  if (!hit) {
    // fallback: any slot whose pasted text mentions provider name
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!k || !k.value) continue;
      const raw = String(k.value);
      if (want === "twelvedata" && /twelve|12data/i.test(raw)) {
        return parseKeyInput(raw).value || raw.trim();
      }
    }
    return "";
  }
  const parsed = parseKeyInput(hit.value);
  return parsed.value || String(hit.value).trim();
}

export function hasAnyUserApiKey() {
  try {
    const keys = getStoredApiKeys();
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!k) continue;
      const parsed = parseKeyInput(k.value || "");
      const val = (parsed.value || k.value || "").trim();
      if (val.length >= 4) return true;
    }
  } catch (e) {}
  return ["coinbase", "twelvedata", "coingecko", "custom", "binance"].some(
    function (p) {
      return !!keyFor(p);
    }
  );
}

export function activeKeyProviders() {
  return ["twelvedata", "coinbase", "binance", "coingecko", "custom"].filter(
    function (p) {
      return !!keyFor(p);
    }
  );
}

const COINBASE = "https://api.exchange.coinbase.com";
const BINANCE_US = "https://api.binance.us/api/v3/klines";

const CB_GRANULARITY = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 21600,
  "1d": 86400,
};

const INTERVAL_SEC = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
  "1w": 604800,
};

/** Sort, dedupe, fix OHLC, optionally fill missing buckets so the chart is continuous. */
export function normalizeBars(bars, interval) {
  if (!bars || !bars.length) return [];
  const byT = new Map();
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b || !Number.isFinite(b.time)) continue;
    const open = Number(b.open);
    const high = Number(b.high);
    const low = Number(b.low);
    const close = Number(b.close);
    if (![open, high, low, close].every(Number.isFinite)) continue;
    const hi = Math.max(high, open, close);
    const lo = Math.min(low, open, close);
    const time = Math.floor(Number(b.time));
    // keep last write for duplicate timestamps
    byT.set(time, {
      time: time,
      open: open,
      high: hi,
      low: lo,
      close: close,
      volume: Number(b.volume) || 0,
    });
  }
  const times = Array.from(byT.keys()).sort(function (a, b) {
    return a - b;
  });
  if (!times.length) return [];

  const step = INTERVAL_SEC[interval] || 0;
  const out = [];
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const bar = byT.get(t);
    if (step > 0 && out.length) {
      const prev = out[out.length - 1];
      let cursor = prev.time + step;
      // Cap fill so a bad timestamp cannot explode memory
      let guard = 0;
      while (cursor < t && guard < 5000) {
        out.push({
          time: cursor,
          open: prev.close,
          high: prev.close,
          low: prev.close,
          close: prev.close,
          volume: 0,
        });
        cursor += step;
        guard++;
      }
    }
    out.push(bar);
  }
  return out;
}

function barDensity(bars, interval) {
  if (!bars || bars.length < 5) return 0;
  const step = INTERVAL_SEC[interval] || 0;
  if (!step) return 1;
  const span = bars[bars.length - 1].time - bars[0].time;
  if (span <= 0) return 1;
  const expected = span / step + 1;
  return bars.length / expected;
}


export function toCoinbaseProduct(symbol) {
  const s = symbol.toUpperCase().trim();
  if (s.includes("-")) return s;
  if (s.endsWith("USDT")) return s.slice(0, -4) + "-USD";
  if (s.endsWith("USD")) return s.slice(0, -3) + "-USD";
  return s + "-USD";
}

async function fetchCoinbaseOHLCV(symbol, interval, limit = 300) {
  if (interval === "4h" || interval === "1w") {
    throw new Error("Use Binance.US for 4h/1w");
  }
  const granularity = CB_GRANULARITY[interval];
  if (!granularity) throw new Error("Unsupported interval");
  const product = toCoinbaseProduct(symbol);
  const url = COINBASE + "/products/" + product + "/candles?granularity=" + granularity;
  const headers = { Accept: "application/json" };
  const cbKey = keyFor("coinbase");
  if (cbKey) headers["CB-ACCESS-KEY"] = cbKey;
  const res = await fetch(url, { headers: headers });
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
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("interval", interval);
  url.searchParams.set("limit", String(Math.min(1000, Math.max(50, limit || 500))));
  const headers = { Accept: "application/json" };
  const bnKey = keyFor("binance");
  if (bnKey) headers["X-MBX-APIKEY"] = bnKey;
  const res = await fetch(url.toString(), { headers: headers });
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
function ohlcvTtlMs() {
  return keyFor("twelvedata") ? 8 * 1000 : OHLCV_TTL_MS;
}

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

async function fetchDirectBest(symbol, interval, limit) {
  const iv = interval || "1d";
  const lim = limit || 500;
  let cb = null;
  let bn = null;
  try {
    cb = await fetchCoinbaseOHLCV(symbol, iv, Math.min(300, lim));
  } catch (_) {}
  try {
    bn = await fetchBinanceOHLCV(symbol, iv, lim);
  } catch (_) {}

  const cbN = cb ? normalizeBars(cb, iv) : [];
  const bnN = bn ? normalizeBars(bn, iv) : [];

  // Prefer denser continuous series (Binance usually fills empty buckets better on alts)
  const dCb = barDensity(cbN, iv);
  const dBn = barDensity(bnN, iv);

  if (bnN.length >= 30 && (dBn >= dCb || cbN.length < 30)) {
    return { bars: bnN, source: "binance" };
  }
  if (cbN.length >= 10) {
    return { bars: cbN, source: "coinbase" };
  }
  if (bnN.length) return { bars: bnN, source: "binance" };
  if (cbN.length) return { bars: cbN, source: "coinbase" };
  throw new Error("No OHLCV data");
}


const TD_INTERVAL = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1h",
  "4h": "4h",
  "1d": "1day",
  "1w": "1week",
};

/**
 * Universal internal symbols (BTCUSDT, BTC-USD, BTC/USD, eth)
 * -> provider-specific forms.
 */
export function toProviderSymbol(symbol, provider) {
  let s = String(symbol || "BTCUSDT").toUpperCase().replace(/\s+/g, "");
  s = s.replace("-USDT", "USDT").replace("_", "");
  // Extract base/quote
  let base = s;
  let quote = "USD";
  if (s.includes("/")) {
    const p = s.split("/");
    base = p[0];
    quote = p[1] || "USD";
  } else if (s.includes("-")) {
    const p = s.split("-");
    base = p[0];
    quote = p[1] || "USD";
  } else if (s.endsWith("USDT")) {
    base = s.slice(0, -4);
    quote = "USDT";
  } else if (s.endsWith("USD")) {
    base = s.slice(0, -3);
    quote = "USD";
  }

  if (provider === "twelvedata") {
    // Twelve Data crypto pairs use BASE/QUOTE with USD not USDT typically
    const q = quote === "USDT" ? "USD" : quote;
    return base + "/" + q;
  }
  if (provider === "coinbase") {
    const q = quote === "USDT" ? "USD" : quote;
    return base + "-" + q;
  }
  if (provider === "binance") {
    const q = quote === "USD" ? "USDT" : quote;
    return base + q;
  }
  return base + "USDT";
}

function toTwelveSymbol(symbol) {
  return toProviderSymbol(symbol, "twelvedata");
}

async function fetchTwelveDataOHLCV(symbol, interval, limit) {
  const apiKey = keyFor("twelvedata");
  if (!apiKey) throw new Error("No Twelve Data key");
  const iv = TD_INTERVAL[interval] || "15min";
  const sym = toTwelveSymbol(symbol);
  const url = new URL("https://api.twelvedata.com/time_series");
  url.searchParams.set("symbol", sym);
  url.searchParams.set("interval", iv);
  url.searchParams.set("outputsize", String(Math.min(5000, Math.max(50, limit || 500))));
  url.searchParams.set("apikey", apiKey);
  url.searchParams.set("format", "JSON");
  url.searchParams.set("timezone", "UTC");
  const res = await fetch(url.toString());
  if (!res.ok) throw new Error("Twelve Data HTTP " + res.status);
  const data = await res.json();
  if (data.status === "error" || (data.code && !data.values)) {
    throw new Error(data.message || data.status || "Twelve Data error for " + sym);
  }
  const values = data.values || [];
  const bars = values
    .slice()
    .reverse()
    .map(function (row) {
      var dt = String(row.datetime || "").trim();
      // "2024-01-15 14:30:00" as UTC
      if (dt.indexOf("T") < 0) dt = dt.replace(" ", "T");
      if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(dt)) dt = dt + "Z";
      var t = Math.floor(new Date(dt).getTime() / 1000);
      return {
        time: t,
        open: parseFloat(row.open),
        high: parseFloat(row.high),
        low: parseFloat(row.low),
        close: parseFloat(row.close),
        volume: parseFloat(row.volume) || 0,
      };
    })
    .filter(function (b) {
      return Number.isFinite(b.time) && Number.isFinite(b.close);
    });
  if (!bars.length) throw new Error("Twelve Data empty for " + sym);
  return bars;
}

/** Live-ish last price from Twelve Data quote endpoint */
export async function fetchTwelveDataQuote(symbol) {
  const apiKey = keyFor("twelvedata");
  if (!apiKey) throw new Error("No Twelve Data key");
  const sym = toTwelveSymbol(symbol);
  const url = new URL("https://api.twelvedata.com/quote");
  url.searchParams.set("symbol", sym);
  url.searchParams.set("apikey", apiKey);
  const res = await fetch(url.toString());
  if (!res.ok) throw new Error("Twelve Data quote " + res.status);
  const data = await res.json();
  if (data.status === "error") throw new Error(data.message || "quote error");
  const price = parseFloat(data.close || data.price || data.last);
  if (!Number.isFinite(price)) throw new Error("No quote price");
  return {
    price: price,
    symbol: sym,
    datetime: data.datetime || null,
    source: "twelvedata",
  };
}

async function fetchOHLCVUncached(symbol, interval, limit) {
  const iv = interval || "1d";
  const lim = limit || 500;
  const preferKeys = hasAnyUserApiKey();
  const publicOk = isPublicModeUnlocked();

  // 1) Twelve Data when key present (paid/user feed — preferred over free sockets for history)
  if (keyFor("twelvedata")) {
    try {
      const bars = await fetchTwelveDataOHLCV(symbol, iv, lim);
      return { bars: bars, source: "twelvedata" };
    } catch (e) {
      if (!publicOk && !keyFor("coinbase") && !keyFor("binance")) throw e;
    }
  }

  // 2) Without public-mode login, do not hit free Coinbase/Binance unless user has exchange keys
  if (!publicOk && !keyFor("coinbase") && !keyFor("binance") && !keyFor("twelvedata")) {
    throw new Error("Login for public feeds or add an API key (Twelve Data / Coinbase / Binance)");
  }

  // 3) Free public path (or exchange keys as headers) — existing Coinbase then Binance
  try {
    return await fetchViaProxy(symbol, iv, lim);
  } catch (_) {}
  try {
    const bars = await fetchCoinbaseOHLCV(symbol, iv, Math.min(300, lim));
    return { bars: bars, source: "coinbase" };
  } catch (e) {
    const bars = await fetchBinanceOHLCV(symbol, iv, lim);
    return { bars: bars, source: "binance" };
  }
}

export async function fetchOHLCV(symbol, interval, limit) {
  const key = ohlcvKey(symbol, interval, limit);
  const now = Date.now();
  const hit = ohlcvCache.get(key);
  if (hit && now - hit.at < ohlcvTtlMs()) {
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
