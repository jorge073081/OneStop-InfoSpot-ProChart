export const config = { runtime: "edge" };

const CB_GRANULARITY = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "1d": 86400,
};

function json(data, status, cacheSec) {
  const sec = cacheSec != null ? cacheSec : 20;
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      // Shared edge cache for all visitors
      "Cache-Control":
        "public, s-maxage=" +
        sec +
        ", stale-while-revalidate=" +
        sec * 2 +
        ", max-age=10",
      "CDN-Cache-Control": "public, s-maxage=" + sec,
      "Vercel-CDN-Cache-Control": "public, s-maxage=" + sec,
    },
  });
}

function toCoinbaseProduct(symbol) {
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

async function fetchCoinbase(symbol, interval, limit) {
  if (interval === "4h" || interval === "1w") {
    throw new Error("coinbase_skip");
  }
  const granularity = CB_GRANULARITY[interval];
  if (!granularity) throw new Error("bad_interval");
  const product = toCoinbaseProduct(symbol);
  const url =
    "https://api.exchange.coinbase.com/products/" +
    encodeURIComponent(product) +
    "/candles?granularity=" +
    granularity;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error("Coinbase " + res.status);
  const raw = await res.json();
  if (!Array.isArray(raw) || !raw.length) throw new Error("Coinbase empty");
  return raw
    .slice(0, limit || 300)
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

async function fetchBinance(symbol, interval, limit) {
  const sym = toBinanceSymbol(symbol);
  const url = new URL("https://api.binance.us/api/v3/klines");
  url.searchParams.set("symbol", sym);
  url.searchParams.set("interval", interval || "1d");
  url.searchParams.set(
    "limit",
    String(Math.min(1000, Math.max(50, limit || 500)))
  );
  const res = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error("Binance.US " + res.status);
  const raw = await res.json();
  if (!Array.isArray(raw)) throw new Error("Binance empty");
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


function intervalSec(interval) {
  const m = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400, "1w": 604800 };
  return m[interval] || 0;
}

function normalizeBars(bars, interval) {
  if (!bars || !bars.length) return [];
  const byT = new Map();
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b || !Number.isFinite(b.time)) continue;
    const open = Number(b.open), high = Number(b.high), low = Number(b.low), close = Number(b.close);
    if (![open, high, low, close].every(Number.isFinite)) continue;
    const time = Math.floor(Number(b.time));
    byT.set(time, {
      time,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Number(b.volume) || 0,
    });
  }
  const times = Array.from(byT.keys()).sort((a, b) => a - b);
  const step = intervalSec(interval);
  const out = [];
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const bar = byT.get(t);
    if (step > 0 && out.length) {
      const prev = out[out.length - 1];
      let cursor = prev.time + step;
      let guard = 0;
      while (cursor < t && guard < 5000) {
        out.push({ time: cursor, open: prev.close, high: prev.close, low: prev.close, close: prev.close, volume: 0 });
        cursor += step;
        guard++;
      }
    }
    out.push(bar);
  }
  return out;
}


export default async function handler(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  }

  try {
    const url = new URL(request.url);
    const symbol = url.searchParams.get("symbol") || "BTCUSDT";
    const interval = url.searchParams.get("interval") || "1d";
    const limit = parseInt(url.searchParams.get("limit") || "500", 10);

    // Short TF cache less; daily/weekly cache longer
    let cacheSec = 20;
    if (interval === "1m" || interval === "5m") cacheSec = 12;
    if (interval === "1h" || interval === "4h") cacheSec = 30;
    if (interval === "1d" || interval === "1w") cacheSec = 60;

    let bars;
    let source;
    try {
      bars = await fetchCoinbase(symbol, interval, Math.min(limit, 300));
      source = "coinbase";
    } catch (_) {
      bars = await fetchBinance(symbol, interval, limit);
      source = "binance";
    }

    if (!bars || !bars.length) {
      return json({ error: "No bars", bars: [] }, 502, 5);
    }

    const cleaned = normalizeBars(bars, interval);
    return json(
      {
        bars: cleaned,
        source: source,
        symbol: symbol,
        interval: interval,
        cached: true,
      },
      200,
      cacheSec
    );
  } catch (e) {
    return json(
      { error: (e && e.message) || "ohlcv_failed", bars: [] },
      502,
      5
    );
  }
}
