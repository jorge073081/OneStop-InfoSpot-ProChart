export const config = { runtime: "edge" };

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
  "1d": 86400,
};

function json(data, status, cacheSec) {
  const sec = cacheSec != null ? cacheSec : 20;
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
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
  const product = toCoinbaseProduct(symbol);
  const g3 = CB_V3_GRANULARITY[interval];
  if (g3) {
    try {
      const end = Math.floor(Date.now() / 1000);
      const start = end - g3.sec * Math.min(300, limit || 300);
      const url3 =
        "https://api.coinbase.com/api/v3/brokerage/market/products/" +
        encodeURIComponent(product) +
        "/candles?start=" +
        start +
        "&end=" +
        end +
        "&granularity=" +
        g3.name;
      const res3 = await fetch(url3, {
        headers: {
          Accept: "application/json",
          "User-Agent": "OneStopInfoSpot-ProChart/1.0",
        },
      });
      if (res3.ok) {
        const data3 = await res3.json();
        const raw3 = data3 && data3.candles;
        if (Array.isArray(raw3) && raw3.length) {
          return raw3
            .slice(0, limit || 300)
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

  const granularity = CB_GRANULARITY[interval];
  if (!granularity) throw new Error("bad_interval");
  const url =
    "https://api.exchange.coinbase.com/products/" +
    encodeURIComponent(product) +
    "/candles?granularity=" +
    granularity;
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "OneStopInfoSpot-ProChart/1.0",
    },
  });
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

    return json(
      {
        bars: bars,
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
