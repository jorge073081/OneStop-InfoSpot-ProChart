export const config = { runtime: "edge" };

function json(data, status, cacheSec) {
  const sec = cacheSec != null ? cacheSec : 900; // 15 min default — regime data is slow-moving
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control":
        "public, s-maxage=" + sec + ", stale-while-revalidate=" + sec * 2,
    },
  });
}

function baseAsset(symbol) {
  let s = String(symbol || "BTC").toUpperCase().replace(/\s+/g, "");
  s = s.replace("-USD", "").replace("-USDT", "").replace("USDT", "").replace("USD", "");
  return s || "BTC";
}

async function fredSeries(seriesId, apiKey) {
  const url = new URL("https://api.stlouisfed.org/fred/series/observations");
  url.searchParams.set("series_id", seriesId);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("file_type", "json");
  url.searchParams.set("sort_order", "desc");
  url.searchParams.set("limit", "8");
  const res = await fetch(url.toString());
  if (!res.ok) throw new Error("FRED " + seriesId + " " + res.status);
  const data = await res.json();
  const obs = (data.observations || []).filter(function (o) {
    return o.value != null && o.value !== ".";
  });
  if (!obs.length) return null;
  const latest = parseFloat(obs[0].value);
  const prev = obs[1] ? parseFloat(obs[1].value) : null;
  // Prefer ~5 business observations back for regime (day-to-day change is often ~0)
  const back = obs[Math.min(5, obs.length - 1)]
    ? parseFloat(obs[Math.min(5, obs.length - 1)].value)
    : null;
  const change = prev != null && Number.isFinite(prev) ? latest - prev : null;
  const change5 = back != null && Number.isFinite(back) ? latest - back : change;
  return {
    id: seriesId,
    date: obs[0].date,
    value: latest,
    prev: prev,
    change: change,
    change5: change5,
  };
}

// Skip /search for common bases — cuts CG usage ~50% per enrich
const CG_ID_MAP = {
  BTC: "bitcoin",
  ETH: "ethereum",
  XRP: "ripple",
  ADA: "cardano",
  SOL: "solana",
  DOGE: "dogecoin",
  DOT: "polkadot",
  AVAX: "avalanche-2",
  LINK: "chainlink",
  MATIC: "matic-network",
  POL: "matic-network",
  LTC: "litecoin",
  BCH: "bitcoin-cash",
  ATOM: "cosmos",
  UNI: "uniswap",
  AAVE: "aave",
  NEAR: "near",
  APT: "aptos",
  ARB: "arbitrum",
  OP: "optimism",
  SUI: "sui",
  PEPE: "pepe",
  SHIB: "shiba-inu",
  TON: "the-open-network",
  TRX: "tron",
  XLM: "stellar",
  ALGO: "algorand",
  FIL: "filecoin",
  ICP: "internet-computer",
  HBAR: "hedera-hashgraph",
  VET: "vechain",
  MKR: "maker",
  CRV: "curve-dao-token",
  INJ: "injective-protocol",
  SEI: "sei-network",
  TIA: "celestia",
  RENDER: "render-token",
  FET: "fetch-ai",
  WIF: "dogwifcoin",
  BONK: "bonk",
};

async function coinGeckoContext(base, apiKey) {
  const headers = { Accept: "application/json" };
  const cleanKey = String(apiKey || "").trim();
  if (cleanKey) {
    headers["x-cg-demo-api-key"] = cleanKey;
  }

  const b = String(base || "").toUpperCase();
  let coinId = CG_ID_MAP[b] || null;

  // Only hit /search when not in the static map (saves 1 call per known coin)
  if (!coinId) {
    const searchUrl =
      "https://api.coingecko.com/api/v3/search?query=" + encodeURIComponent(base);
    const q = await fetch(searchUrl, { headers: headers });
    if (!q.ok) throw new Error("CoinGecko search " + q.status);
    const sj = await q.json();
    const coin = (sj.coins || [])[0];
    if (!coin || !coin.id) return { notes: ["No CoinGecko match for " + base] };
    coinId = coin.id;
  }

  const mUrl =
    "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=" +
    encodeURIComponent(coinId) +
    "&price_change_percentage=24h,7d,30d";
  const m = await fetch(mUrl, { headers: headers });
  if (!m.ok) throw new Error("CoinGecko markets " + m.status);
  const arr = await m.json();
  const row = arr && arr[0];
  if (!row) return { notes: ["CoinGecko markets empty"] };

  return {
    cgName: row.name,
    rank: row.market_cap_rank,
    marketCap: row.market_cap,
    volume24h: row.total_volume,
    change24h: row.price_change_percentage_24h,
    change7d: row.price_change_percentage_7d_in_currency,
    change30d: row.price_change_percentage_30d_in_currency,
    price: row.current_price,
    source: "coingecko",
  };
}

async function twelveQuote(symbol, apiKey) {
  let s = String(symbol || "BTCUSDT").toUpperCase();
  let base = s;
  let quote = "USD";
  if (s.includes("/")) {
    const p = s.split("/");
    base = p[0];
    quote = p[1] || "USD";
  } else if (s.includes("-")) {
    const p = s.split("-");
    base = p[0];
    quote = p[1] === "USDT" ? "USD" : p[1] || "USD";
  } else if (s.endsWith("USDT")) {
    base = s.slice(0, -4);
    quote = "USD";
  } else if (s.endsWith("USD")) {
    base = s.slice(0, -3);
  }
  const tdSym = base + "/" + quote;
  const url = new URL("https://api.twelvedata.com/quote");
  url.searchParams.set("symbol", tdSym);
  url.searchParams.set("apikey", apiKey);
  const res = await fetch(url.toString());
  if (!res.ok) throw new Error("Twelve Data " + res.status);
  const data = await res.json();
  if (data.status === "error") throw new Error(data.message || "TD error");
  return {
    symbol: tdSym,
    price: parseFloat(data.close || data.price),
    percentChange: parseFloat(data.percent_change),
    volume: parseFloat(data.volume),
    source: "twelvedata",
  };
}

export default async function handler(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  }

  const url = new URL(request.url);
  const symbol = url.searchParams.get("symbol") || "BTCUSDT";
  const base = baseAsset(symbol);

  // Server-only secrets (set in Vercel -> Settings -> Environment Variables)
  const CG = (process.env.COINGECKO_API_KEY || process.env.CG_API_KEY || "").trim();
  const TD = (process.env.TWELVE_DATA_API_KEY || process.env.TWELVEDATA_API_KEY || "").trim();
  const FRED = (process.env.FRED_API_KEY || "").trim();

  const out = {
    base: base,
    symbol: symbol,
    keysConfigured: {
      coingecko: !!CG,
      twelvedata: !!TD,
      fred: !!FRED,
    },
    coingecko: null,
    twelvedata: null,
    macro: {},
    notes: [],
    analysisHints: [],
  };

  // CoinGecko
  try {
    out.coingecko = await coinGeckoContext(base, CG);
    if (out.coingecko && out.coingecko.change24h != null) {
      const c = out.coingecko.change24h;
      if (c >= 5)
        out.analysisHints.push("CoinGecko 24h strong green (+" + c.toFixed(1) + "%)");
      else if (c <= -5)
        out.analysisHints.push("CoinGecko 24h weak (" + c.toFixed(1) + "%)");
      if (out.coingecko.rank && out.coingecko.rank <= 20)
        out.analysisHints.push("Large-cap rank #" + out.coingecko.rank);
      else if (out.coingecko.rank && out.coingecko.rank > 100)
        out.analysisHints.push("Smaller-cap rank #" + out.coingecko.rank + " (higher volatility risk)");
    }
  } catch (e) {
    out.notes.push("CoinGecko: " + ((e && e.message) || "failed"));
  }

  // Twelve Data quote
  if (TD) {
    try {
      out.twelvedata = await twelveQuote(symbol, TD);
      if (out.twelvedata && Number.isFinite(out.twelvedata.price)) {
        out.analysisHints.push(
          "Twelve Data quote " +
            out.twelvedata.symbol +
            " @ " +
            out.twelvedata.price
        );
      }
    } catch (e) {
      out.notes.push("Twelve Data: " + ((e && e.message) || "failed"));
    }
  } else {
    out.notes.push("Twelve Data key not set on server");
  }

  // FRED macro
  if (FRED) {
    try {
      const series = [
        { id: "DGS10", label: "10Y yield" },
        { id: "T10Y2Y", label: "10Y-2Y spread" },
        { id: "VIXCLS", label: "VIX" },
        { id: "DTWEXBGS", label: "Dollar index" },
      ];
      for (let i = 0; i < series.length; i++) {
        try {
          const row = await fredSeries(series[i].id, FRED);
          if (row) {
            out.macro[series[i].id] = Object.assign({ label: series[i].label }, row);
          }
        } catch (e1) {
          out.notes.push(series[i].id + ": " + ((e1 && e1.message) || "fail"));
        }
      }
      // Hints from macro
      const vix = out.macro.VIXCLS;
      if (vix && vix.value >= 25)
        out.analysisHints.push("VIX elevated (" + vix.value.toFixed(1) + ") — risk-off tape risk");
      else if (vix && vix.value <= 15)
        out.analysisHints.push("VIX low (" + vix.value.toFixed(1) + ") — calm regime");
      const y10 = out.macro.DGS10;
      if (y10 && y10.change != null && y10.change > 0.05)
        out.analysisHints.push("10Y yield rising — tighter financial conditions bias");
      else if (y10 && y10.change != null && y10.change < -0.05)
        out.analysisHints.push("10Y yield falling — easier conditions bias");
      const curve = out.macro.T10Y2Y;
      if (curve && curve.value < 0)
        out.analysisHints.push("Yield curve inverted (" + curve.value.toFixed(2) + ")");
    } catch (e) {
      out.notes.push("FRED: " + ((e && e.message) || "failed"));
    }
  } else {
    out.notes.push("FRED key not set on server");
  }

  if (!CG) out.notes.push("CoinGecko key not set (public tier may rate-limit)");

  return json(out, 200, 90);
}
