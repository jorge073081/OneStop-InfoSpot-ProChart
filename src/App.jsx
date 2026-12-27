import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CandleChart from "./components/CandleChart.jsx";
import MiniChart from "./components/MiniChart.jsx";
import {
  fetchOHLCV,
  toCoinbaseProduct,
  isPublicModeUnlocked,
  setPublicModeUnlocked,
} from "./lib/ohlcv.js";
import { INTERVALS, displaySymbol, normalizeSymbol } from "./lib/symbols.js";

const INTERVAL_SECONDS = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
  "1w": 604800,
};

/** Multi-TF bias from close vs SMA20. Returns "bull" | "bear" | "neutral" | null */
function tfBias(bars) {
  if (!bars || bars.length < 25) return null;
  let sum = 0;
  const n = 20;
  for (let i = bars.length - n; i < bars.length; i++) sum += bars[i].close;
  const sma = sum / n;
  const close = bars[bars.length - 1].close;
  if (close > sma * 1.001) return "bull";
  if (close < sma * 0.999) return "bear";
  return "neutral";
}

function alignmentSummary(b15, b1h, b4h) {
  const parts = [
    { tf: "15m", bias: b15 },
    { tf: "1H", bias: b1h },
    { tf: "4H", bias: b4h },
  ];
  const known = parts.filter((p) => p.bias);
  if (!known.length) {
    return { label: "TF —", title: "Alignment loading or unavailable", tone: "muted" };
  }
  const bulls = known.filter((p) => p.bias === "bull").length;
  const bears = known.filter((p) => p.bias === "bear").length;
  const detail = parts
    .map((p) => {
      const arrow = p.bias === "bull" ? "↑" : p.bias === "bear" ? "↓" : p.bias === "neutral" ? "→" : "·";
      return p.tf + arrow;
    })
    .join(" ");
  if (bulls === known.length && bulls >= 2) {
    return { label: "ALIGNED ↑", title: detail + " (all bullish vs SMA20)", tone: "up" };
  }
  if (bears === known.length && bears >= 2) {
    return { label: "ALIGNED ↓", title: detail + " (all bearish vs SMA20)", tone: "down" };
  }
  if (bulls >= 2) {
    return { label: "LEAN ↑", title: detail, tone: "up" };
  }
  if (bears >= 2) {
    return { label: "LEAN ↓", title: detail, tone: "down" };
  }
  return { label: "MIXED", title: detail, tone: "muted" };
}


function encodeDrawings(drawings) {
  try {
    if (!drawings || !drawings.length) return "";
    const json = JSON.stringify(drawings);
    // base64url
    const b64 = btoa(unescape(encodeURIComponent(json)));
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  } catch {
    return "";
  }
}

function decodeDrawings(raw) {
  try {
    if (!raw) return null;
    let b64 = String(raw).replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    const json = decodeURIComponent(escape(atob(b64)));
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr : null;
  } catch {
    return null;
  }
}

function readParams() {
  const q = new URLSearchParams(window.location.search);
  const symbol = normalizeSymbol(q.get("symbol") || q.get("ticker") || "BTCUSDT");
  const interval = q.get("interval") || q.get("tf") || "1d";
  const valid = INTERVALS.some((i) => i.id === interval) ? interval : "1d";
  const fromUrl = decodeDrawings(q.get("d") || q.get("drawings") || "");
  return { symbol, interval: valid, drawingsFromUrl: fromUrl };
}

function writeParams(symbol, interval, drawings) {
  const q = new URLSearchParams();
  q.set("symbol", symbol);
  q.set("interval", interval);
  const enc = encodeDrawings(drawings);
  // keep URLs usable — skip drawings payload if huge
  if (enc && enc.length < 1800) q.set("d", enc);
  const url = window.location.pathname + "?" + q.toString();
  window.history.replaceState({}, "", url);
  return window.location.origin + url;
}

const TOOL_GROUPS = [
  [
    {
      id: "none",
      label: "Crosshair / Navigate",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M12 2v20M2 12h20" />
          <circle cx="12" cy="12" r="2" fill="currentColor" />
        </svg>
      ),
    },
  ],
  [
    {
      id: "hline",
      label: "Horizontal Line",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <line x1="3" y1="12" x2="21" y2="12" />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" />
        </svg>
      ),
    },
    {
      id: "hline_dot",
      label: "Dashed Horizontal Level",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeDasharray="3 3">
          <line x1="3" y1="12" x2="21" y2="12" />
        </svg>
      ),
    },
    {
      id: "vline",
      label: "Vertical Line",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <line x1="12" y1="3" x2="12" y2="21" />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" />
        </svg>
      ),
    },
  ],
  [
    {
      id: "trend",
      label: "Trend Line",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <line x1="4" y1="19" x2="20" y2="5" />
          <circle cx="4" cy="19" r="2.2" fill="currentColor" />
          <circle cx="20" cy="5" r="2.2" fill="currentColor" />
        </svg>
      ),
    },
    {
      id: "ray",
      label: "Ray (Forward Extension)",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <line x1="4" y1="19" x2="21" y2="4" />
          <circle cx="4" cy="19" r="2.2" fill="currentColor" />
          <circle cx="13" cy="11" r="2" fill="currentColor" />
        </svg>
      ),
    },
    {
      id: "extend",
      label: "Extended Line",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <line x1="2" y1="21" x2="22" y2="3" />
          <circle cx="8" cy="15.5" r="2" fill="currentColor" />
          <circle cx="16" cy="8.5" r="2" fill="currentColor" />
        </svg>
      ),
    },
    {
      id: "channel",
      label: "Parallel Channel",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <line x1="3" y1="15" x2="18" y2="4" />
          <line x1="6" y1="20" x2="21" y2="9" />
        </svg>
      ),
    },
  ],
  [
    {
      id: "rect",
      label: "Rectangle / Zone",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="4" y="6" width="16" height="12" rx="1.5" fill="currentColor" fillOpacity="0.12" />
        </svg>
      ),
    },
    {
      id: "fib",
      label: "Fibonacci Retracement",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
          <line x1="3" y1="5" x2="21" y2="5" />
          <line x1="3" y1="10" x2="21" y2="10" strokeDasharray="2 2" />
          <line x1="3" y1="14.5" x2="21" y2="14.5" strokeDasharray="2 2" />
          <line x1="3" y1="19" x2="21" y2="19" />
        </svg>
      ),
    },
    {
      id: "fibext",
      label: "Fibonacci Extension",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
          <path d="M4 18L11 9L16 13" />
          <line x1="12" y1="4" x2="21" y2="4" />
          <line x1="12" y1="8" x2="21" y2="8" strokeDasharray="2 2" />
          <line x1="12" y1="19" x2="21" y2="19" />
        </svg>
      ),
    },
    {
      id: "measure",
      label: "Price & % Measure",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="3" y="8" width="18" height="8" rx="1.5" />
          <line x1="7" y1="8" x2="7" y2="11" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="17" y1="8" x2="17" y2="11" />
        </svg>
      ),
    },
  ],
  [
    {
      id: "long",
      label: "Long Entry Marker",
      extraClass: "long-btn",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
          <path d="M12 19V5" />
          <path d="M6 11l6-6 6 6" />
        </svg>
      ),
    },
    {
      id: "short",
      label: "Short Entry Marker",
      extraClass: "short-btn",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
          <path d="M12 5v14" />
          <path d="M6 13l6 6 6-6" />
        </svg>
      ),
    },
  ],,

  [
    {
      id: "eraser",
      label: "Eraser (click near a drawing)",
      icon: (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M7 21h10" />
          <path d="M5 13l6-6 6 6-3 3H8l-3-3z" />
          <path d="M11 7l4 4" />
        </svg>
      ),
    },
  ],

];


async function fetchOrderBook(symbol) {
  // Coinbase level-2 book (free, no key)
  const product = (() => {
    const s = String(symbol || "").toUpperCase();
    if (s.includes("-")) return s;
    if (s.endsWith("USDT")) return s.slice(0, -4) + "-USD";
    return s + "-USD";
  })();
  try {
    const res = await fetch(
      "https://api.exchange.coinbase.com/products/" +
        encodeURIComponent(product) +
        "/book?level=2"
    );
    if (!res.ok) throw new Error("Coinbase book " + res.status);
    const data = await res.json();
    const bids = (data.bids || []).slice(0, 24).map((r) => ({
      price: parseFloat(r[0]),
      size: parseFloat(r[1]),
    }));
    const asks = (data.asks || []).slice(0, 24).map((r) => ({
      price: parseFloat(r[0]),
      size: parseFloat(r[1]),
    }));
    return { bids, asks, source: "coinbase" };
  } catch (e1) {
    // Binance.US depth fallback
    const sym = String(symbol || "BTCUSDT").toUpperCase().replace("-USD", "USDT");
    const res = await fetch(
      "https://api.binance.us/api/v3/depth?symbol=" +
        encodeURIComponent(sym) +
        "&limit=20"
    );
    if (!res.ok) throw new Error("Book unavailable");
    const data = await res.json();
    const bids = (data.bids || []).map((r) => ({
      price: parseFloat(r[0]),
      size: parseFloat(r[1]),
    }));
    const asks = (data.asks || []).map((r) => ({
      price: parseFloat(r[0]),
      size: parseFloat(r[1]),
    }));
    return { bids, asks, source: "binance" };
  }
}

function bookHeatRows(book) {
  if (!book || !book.bids || !book.asks) return [];
  const maxSize = Math.max(
    0.0001,
    ...book.bids.map((b) => b.size),
    ...book.asks.map((a) => a.size)
  );
  // asks high→low (top), then bids high→low
  const asks = book.asks
    .slice()
    .sort((a, b) => b.price - a.price)
    .map((a) => ({
      side: "ask",
      price: a.price,
      size: a.size,
      pct: Math.min(100, (a.size / maxSize) * 100),
    }));
  const bids = book.bids
    .slice()
    .sort((a, b) => b.price - a.price)
    .map((b) => ({
      side: "bid",
      price: b.price,
      size: b.size,
      pct: Math.min(100, (b.size / maxSize) * 100),
    }));
  return asks.concat(bids);
}



function isBtcSymbol(symbol) {
  const s = String(symbol || "").toUpperCase();
  return s === "BTCUSDT" || s === "BTC-USD" || s === "BTCUSD" || s === "BTC";
}

/** Align asset & BTC bars by time; return relative strength stats (accurate price math). */
function vsBtcStats(assetBars, btcBars) {
  if (!assetBars?.length || !btcBars?.length) return null;
  const btcMap = new Map(btcBars.map((b) => [b.time, b.close]));
  const pairs = [];
  for (let i = 0; i < assetBars.length; i++) {
    const c = btcMap.get(assetBars[i].time);
    if (c != null && c > 0 && assetBars[i].close > 0) {
      pairs.push({
        time: assetBars[i].time,
        asset: assetBars[i].close,
        btc: c,
        ratio: assetBars[i].close / c,
      });
    }
  }
  if (pairs.length < 2) return null;
  const first = pairs[0];
  const last = pairs[pairs.length - 1];
  const assetPct = ((last.asset / first.asset) - 1) * 100;
  const btcPct = ((last.btc / first.btc) - 1) * 100;
  const rel = assetPct - btcPct;
  const ratioPct = ((last.ratio / first.ratio) - 1) * 100;
  return {
    ratio: last.ratio,
    assetPct,
    btcPct,
    rel,
    ratioPct,
    points: pairs.length,
  };
}



function toFuturesSymbol(symbol) {
  let s = String(symbol || "BTCUSDT").toUpperCase().replace(/\s+/g, "");
  if (s.endsWith("-USD")) s = s.replace("-USD", "USDT");
  if (s.endsWith("-USDT")) s = s.replace("-USDT", "USDT");
  if (!s.endsWith("USDT")) s = s + "USDT";
  return s;
}

async function fetchFundingRate(symbol) {
  const sym = toFuturesSymbol(symbol);

  // Prefer same-origin Vercel proxy (avoids browser CORS)
  try {
    const res = await fetch(
      "/api/funding?symbol=" + encodeURIComponent(sym)
    );
    if (res.status === 404) {
      throw new Error("API not deployed");
    }
    const data = await res.json();
    if (!res.ok) {
      throw new Error(
        (data && data.error) ||
          "Funding API " + res.status
      );
    }
    if (data && typeof data.ratePct === "number") return data;
    if (data && typeof data.rate === "number") {
      return { ...data, ratePct: data.rate * 100 };
    }
    throw new Error("Bad funding payload");
  } catch (proxyErr) {
    // Direct public endpoints (may fail CORS in browser)
    const errors = [proxyErr.message || String(proxyErr)];
    try {
      const res = await fetch(
        "https://fapi.binance.com/fapi/v1/premiumIndex?symbol=" +
          encodeURIComponent(sym)
      );
      if (!res.ok) throw new Error("Binance " + res.status);
      const data = await res.json();
      const rate = parseFloat(data.lastFundingRate);
      if (!Number.isFinite(rate)) throw new Error("Binance no rate");
      return {
        symbol: sym,
        rate,
        ratePct: rate * 100,
        mark: parseFloat(data.markPrice) || null,
        nextFundingTime: data.nextFundingTime
          ? Number(data.nextFundingTime)
          : null,
        source: "Binance Futures",
      };
    } catch (e) {
      errors.push(e.message || String(e));
    }
    try {
      const res = await fetch(
        "https://api.bybit.com/v5/market/tickers?category=linear&symbol=" +
          encodeURIComponent(sym)
      );
      if (!res.ok) throw new Error("Bybit " + res.status);
      const data = await res.json();
      const row = data && data.result && data.result.list && data.result.list[0];
      if (!row) throw new Error("Bybit empty");
      const rate = parseFloat(row.fundingRate);
      if (!Number.isFinite(rate)) throw new Error("Bybit no rate");
      return {
        symbol: sym,
        rate,
        ratePct: rate * 100,
        mark: parseFloat(row.markPrice) || null,
        nextFundingTime: row.nextFundingTime
          ? Number(row.nextFundingTime)
          : null,
        source: "Bybit",
      };
    } catch (e) {
      errors.push(e.message || String(e));
    }
    throw new Error(errors.join(" · "));
  }
}




/** London 08:00 UTC & NY 13:30 UTC — intraday only; snapped to real bars (safe on 1D/1W). */
function buildSessionMarkers(bars, interval) {
  if (!bars || bars.length < 2) return [];
  // Daily/weekly: session opens are not meaningful as intraday vlines and can crash markers
  if (interval === "1d" || interval === "1w") return [];

  const times = bars.map(function (b) {
    return b.time;
  });
  const tFirst = times[0];
  const tLast = times[times.length - 1];

  function nearestBarTime(target) {
    let best = times[0];
    let bestD = Math.abs(times[0] - target);
    for (let i = 1; i < times.length; i++) {
      const d = Math.abs(times[i] - target);
      if (d < bestD) {
        best = times[i];
        bestD = d;
      }
    }
    // reject if nothing close (avoid bogus markers)
    const maxDist =
      interval === "4h" ? 3 * 3600 : interval === "1h" ? 3600 : 15 * 60 * 4;
    if (bestD > maxDist) return null;
    return best;
  }

  const d0 = new Date(tFirst * 1000);
  let day =
    Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate()) / 1000;
  const end = tLast + 86400;
  const out = [];
  const used = {};

  while (day <= end && out.length < 80) {
    const targets = [
      { id: "sess-lon-" + day, time: day + 8 * 3600, session: "London" },
      { id: "sess-ny-" + day, time: day + 13 * 3600 + 30 * 60, session: "NY" },
    ];
    for (let k = 0; k < targets.length; k++) {
      const tg = targets[k];
      if (tg.time < tFirst - 3600 || tg.time > tLast + 3600) continue;
      const snapped = nearestBarTime(tg.time);
      if (snapped == null) continue;
      if (used[snapped]) continue;
      used[snapped] = true;
      out.push({
        id: tg.id,
        type: "vline",
        time: snapped,
        price: 0,
        session: tg.session,
      });
    }
    day += 86400;
  }
  return out;
}





/** Comprehensive technical readout from loaded OHLCV only (no paid data). Not a guarantee of future price. */

function baseAsset(symbol) {
  let s = String(symbol || "").toUpperCase().replace(/\s+/g, "");
  s = s.replace("-USD", "").replace("-USDT", "").replace("USDT", "").replace("USD", "");
  return s || "BTC";
}

function userKeyValue(provider) {
  try {
    const raw = localStorage.getItem("chart_desk_user_api_keys_v1");
    const arr = raw ? JSON.parse(raw) : [];
    const hit = (arr || []).find(function (k) {
      return k && k.provider === provider && k.value && String(k.value).trim();
    });
    return hit ? String(hit.value).trim() : "";
  } catch (e) {
    return "";
  }
}

function cgFetchHeaders() {
  const h = { Accept: "application/json" };
  const k = userKeyValue("coingecko");
  if (k) {
    h["x-cg-demo-api-key"] = k;
    h["x-cg-pro-api-key"] = k;
  }
  return h;
}

/** Free market context: Binance.US 24h + CoinGecko mcap when available. Fail soft. */
async function fetchMarketContext(symbol) {
  // Prefer server enrich route (Vercel secrets: CoinGecko, Twelve Data, FRED)
  try {
    const res = await fetch(
      "/api/enrich?symbol=" +
        encodeURIComponent(symbol || "BTCUSDT") +
        "&_t=" +
        Date.now()
    );
    if (res.ok) {
      const en = await res.json();
      const out = {
        base: en.base,
        price: (en.coingecko && en.coingecko.price) || (en.twelvedata && en.twelvedata.price) || null,
        change24h: en.coingecko && en.coingecko.change24h,
        change7d: en.coingecko && en.coingecko.change7d,
        volume24h: en.coingecko && en.coingecko.volume24h,
        marketCap: en.coingecko && en.coingecko.marketCap,
        rank: en.coingecko && en.coingecko.rank,
        cgName: en.coingecko && en.coingecko.cgName,
        macro: en.macro || {},
        analysisHints: en.analysisHints || [],
        keysConfigured: en.keysConfigured || {},
        source: [],
        notes: en.notes || [],
        liquidity: null,
      };
      if (en.keysConfigured) {
        if (en.keysConfigured.coingecko) out.source.push("CoinGecko(key)");
        if (en.keysConfigured.twelvedata) out.source.push("TwelveData(key)");
        if (en.keysConfigured.fred) out.source.push("FRED(key)");
      }
      if (out.volume24h != null && out.marketCap != null && out.marketCap > 0) {
        const ratio = out.volume24h / out.marketCap;
        if (ratio < 0.01) out.liquidity = "Thin relative volume";
        else if (ratio > 0.15) out.liquidity = "Heavy relative volume";
        else out.liquidity = "Normal relative volume";
      }
      return out;
    }
  } catch (_) {}
  // Fallback: public CoinGecko-less soft context
  return {
    base: String(symbol || "").replace(/USDT|USD|-/g, "") || "BTC",
    source: [],
    notes: ["Enrich API unavailable — using chart-only context"],
    analysisHints: [],
    macro: {},
  };
}

function formatUsd(n) {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n >= 1e12) return "$" + (n / 1e12).toFixed(2) + "T";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return "$" + n.toFixed(2);
}


function analyzeChart(bars, symbol) {
  if (!bars || bars.length < 30) {
    return {
      bias: "Insufficient data",
      tone: "muted",
      score: 0,
      summary: "Need at least ~30 candles for a stable readout.",
      factors: [],
    };
  }

  const n = bars.length;
  const closes = bars.map(function (b) {
    return b.close;
  });
  const vols = bars.map(function (b) {
    return b.volume || 0;
  });
  const last = bars[n - 1];
  const prev = bars[n - 2];

  function smaAt(period) {
    if (n < period) return null;
    let s = 0;
    for (let i = n - period; i < n; i++) s += closes[i];
    return s / period;
  }

  function rsiVal(period) {
    period = period || 14;
    if (n < period + 1) return null;
    let gains = 0;
    let losses = 0;
    for (let i = n - period; i < n; i++) {
      const d = closes[i] - closes[i - 1];
      if (d >= 0) gains += d;
      else losses -= d;
    }
    const ag = gains / period;
    const al = losses / period;
    if (al === 0) return 100;
    const rs = ag / al;
    return 100 - 100 / (1 + rs);
  }

  const sma20 = smaAt(20);
  const sma50 = smaAt(50);
  const sma200 = smaAt(200);
  const rsi = rsiVal(14);

  // Momentum windows
  const ret = function (len) {
    if (n <= len) return null;
    return ((closes[n - 1] / closes[n - 1 - len]) - 1) * 100;
  };
  const r5 = ret(5);
  const r20 = ret(20);

  // Volume vs avg
  let volAvg = 0;
  const volN = Math.min(20, n);
  for (let i = n - volN; i < n; i++) volAvg += vols[i];
  volAvg = volAvg / volN || 1;
  const volRatio = (last.volume || 0) / volAvg;

  // Simple structure: last 10 swing direction
  const slice = bars.slice(-12);
  let hh = 0;
  let hl = 0;
  let lh = 0;
  let ll = 0;
  for (let i = 2; i < slice.length; i++) {
    if (slice[i].high > slice[i - 1].high && slice[i - 1].high > slice[i - 2].high) hh++;
    if (slice[i].low > slice[i - 1].low && slice[i - 1].low > slice[i - 2].low) hl++;
    if (slice[i].high < slice[i - 1].high && slice[i - 1].high < slice[i - 2].high) lh++;
    if (slice[i].low < slice[i - 1].low && slice[i - 1].low < slice[i - 2].low) ll++;
  }

  // MACD-ish: EMA12 - EMA26 approx via SMA for stability without full series
  function emaLast(period) {
    const k = 2 / (period + 1);
    let e = closes[0];
    for (let i = 1; i < n; i++) e = closes[i] * k + e * (1 - k);
    return e;
  }
  const macdLine = emaLast(12) - emaLast(26);
  // prior macd rough
  const closesPrior = closes.slice(0, Math.max(1, n - 3));
  let macdRising = false;
  if (closesPrior.length >= 5) {
    let e12 = closesPrior[0];
    let e26 = closesPrior[0];
    const k12 = 2 / 13;
    const k26 = 2 / 27;
    for (let i = 1; i < closesPrior.length; i++) {
      e12 = closesPrior[i] * k12 + e12 * (1 - k12);
      e26 = closesPrior[i] * k26 + e26 * (1 - k26);
    }
    const macdPrior = e12 - e26;
    macdRising = macdLine > macdPrior;
  }

  const factors = [];
  let score = 0; // -10..+10

  // Trend
  if (sma50 != null) {
    if (last.close > sma50) {
      score += 2;
      factors.push({ name: "Price vs SMA50", detail: "Above — bullish bias", dir: "up" });
    } else {
      score -= 2;
      factors.push({ name: "Price vs SMA50", detail: "Below — bearish bias", dir: "down" });
    }
  }
  if (sma20 != null && sma50 != null) {
    if (sma20 > sma50) {
      score += 1;
      factors.push({ name: "SMA20 / SMA50", detail: "Short MA above long — uptrend stack", dir: "up" });
    } else {
      score -= 1;
      factors.push({ name: "SMA20 / SMA50", detail: "Short MA below long — downtrend stack", dir: "down" });
    }
  }
  if (sma200 != null) {
    if (last.close > sma200) {
      score += 1;
      factors.push({ name: "Price vs SMA200", detail: "Above long-term mean", dir: "up" });
    } else {
      score -= 1;
      factors.push({ name: "Price vs SMA200", detail: "Below long-term mean", dir: "down" });
    }
  }

  // RSI
  if (rsi != null) {
    if (rsi >= 70) {
      score -= 1;
      factors.push({ name: "RSI(14)", detail: rsi.toFixed(1) + " — overbought risk", dir: "down" });
    } else if (rsi <= 30) {
      score += 1;
      factors.push({ name: "RSI(14)", detail: rsi.toFixed(1) + " — oversold bounce zone", dir: "up" });
    } else if (rsi >= 55) {
      score += 1;
      factors.push({ name: "RSI(14)", detail: rsi.toFixed(1) + " — bullish momentum zone", dir: "up" });
    } else if (rsi <= 45) {
      score -= 1;
      factors.push({ name: "RSI(14)", detail: rsi.toFixed(1) + " — bearish momentum zone", dir: "down" });
    } else {
      factors.push({ name: "RSI(14)", detail: rsi.toFixed(1) + " — neutral", dir: "flat" });
    }
  }

  // Momentum
  if (r5 != null) {
    if (r5 > 1) {
      score += 1;
      factors.push({ name: "5-bar momentum", detail: (r5 >= 0 ? "+" : "") + r5.toFixed(2) + "%", dir: "up" });
    } else if (r5 < -1) {
      score -= 1;
      factors.push({ name: "5-bar momentum", detail: r5.toFixed(2) + "%", dir: "down" });
    } else {
      factors.push({ name: "5-bar momentum", detail: (r5 >= 0 ? "+" : "") + r5.toFixed(2) + "% — flat", dir: "flat" });
    }
  }
  if (r20 != null) {
    if (r20 > 3) {
      score += 1;
      factors.push({ name: "20-bar momentum", detail: "+" + r20.toFixed(2) + "%", dir: "up" });
    } else if (r20 < -3) {
      score -= 1;
      factors.push({ name: "20-bar momentum", detail: r20.toFixed(2) + "%", dir: "down" });
    } else {
      factors.push({ name: "20-bar momentum", detail: (r20 >= 0 ? "+" : "") + r20.toFixed(2) + "%", dir: "flat" });
    }
  }

  // MACD direction
  if (macdRising && macdLine > 0) {
    score += 1;
    factors.push({ name: "MACD trend", detail: "Positive & rising", dir: "up" });
  } else if (!macdRising && macdLine < 0) {
    score -= 1;
    factors.push({ name: "MACD trend", detail: "Negative & falling", dir: "down" });
  } else if (macdRising) {
    factors.push({ name: "MACD trend", detail: "Rising (improving)", dir: "up" });
    score += 0.5;
  } else {
    factors.push({ name: "MACD trend", detail: "Softening", dir: "down" });
    score -= 0.5;
  }

  // Volume
  if (volRatio >= 1.5 && last.close >= last.open) {
    score += 1;
    factors.push({ name: "Volume", detail: volRatio.toFixed(2) + "× avg on green bar — demand", dir: "up" });
  } else if (volRatio >= 1.5 && last.close < last.open) {
    score -= 1;
    factors.push({ name: "Volume", detail: volRatio.toFixed(2) + "× avg on red bar — supply", dir: "down" });
  } else {
    factors.push({ name: "Volume", detail: volRatio.toFixed(2) + "× 20-bar avg", dir: "flat" });
  }

  // Structure
  if (hh + hl > lh + ll + 1) {
    score += 1;
    factors.push({ name: "Swing structure", detail: "Higher highs/lows lean", dir: "up" });
  } else if (lh + ll > hh + hl + 1) {
    score -= 1;
    factors.push({ name: "Swing structure", detail: "Lower highs/lows lean", dir: "down" });
  } else {
    factors.push({ name: "Swing structure", detail: "Mixed / range-like", dir: "flat" });
  }

  // —— Strict candlestick patterns (shape match only, not signals) ——
  function barParts(b) {
    const range = Math.max(1e-12, b.high - b.low);
    const body = Math.abs(b.close - b.open);
    const upper = b.high - Math.max(b.open, b.close);
    const lower = Math.min(b.open, b.close) - b.low;
    const bodyRatio = body / range;
    const bull = b.close >= b.open;
    return { range: range, body: body, upper: upper, lower: lower, bodyRatio: bodyRatio, bull: bull };
  }

  const patterns = [];
  const c0 = barParts(last);
  const c1 = barParts(prev);
  const prev2 = n >= 3 ? bars[n - 3] : null;

  // Doji: very small body relative to range
  if (c0.bodyRatio <= 0.08 && c0.range > 0) {
    patterns.push({
      name: "Doji",
      detail: "Body ≤8% of range — indecision (shape only)",
      dir: "flat",
      weight: 0,
    });
  }

  // Hammer: long lower wick, small body near top, little upper wick
  if (
    c0.lower >= c0.body * 2.2 &&
    c0.lower >= c0.range * 0.55 &&
    c0.upper <= c0.range * 0.15 &&
    c0.bodyRatio <= 0.35
  ) {
    patterns.push({
      name: "Hammer",
      detail: "Long lower wick, body near highs — rejection of lows (shape only)",
      dir: "up",
      weight: 0.75,
    });
  }

  // Shooting star: long upper wick, small body near bottom
  if (
    c0.upper >= c0.body * 2.2 &&
    c0.upper >= c0.range * 0.55 &&
    c0.lower <= c0.range * 0.15 &&
    c0.bodyRatio <= 0.35
  ) {
    patterns.push({
      name: "Shooting star",
      detail: "Long upper wick, body near lows — rejection of highs (shape only)",
      dir: "down",
      weight: -0.75,
    });
  }

  // Bullish engulfing: prior bearish body, current bullish body fully covers prior body
  if (
    !c1.bull &&
    c0.bull &&
    last.open <= prev.close &&
    last.close >= prev.open &&
    c0.body > c1.body * 1.05 &&
    c0.bodyRatio >= 0.35
  ) {
    patterns.push({
      name: "Bullish engulfing",
      detail: "Current body fully covers prior bearish body (strict)",
      dir: "up",
      weight: 1,
    });
  }

  // Bearish engulfing
  if (
    c1.bull &&
    !c0.bull &&
    last.open >= prev.close &&
    last.close <= prev.open &&
    c0.body > c1.body * 1.05 &&
    c0.bodyRatio >= 0.35
  ) {
    patterns.push({
      name: "Bearish engulfing",
      detail: "Current body fully covers prior bullish body (strict)",
      dir: "down",
      weight: -1,
    });
  }

  // Inside bar: full range inside prior range
  if (last.high <= prev.high && last.low >= prev.low && c0.range < c1.range * 0.98) {
    patterns.push({
      name: "Inside bar",
      detail: "Range inside prior bar — compression (shape only)",
      dir: "flat",
      weight: 0,
    });
  }

  // Strong close (kept, softer than named patterns)
  if (c0.bull && c0.bodyRatio > 0.65 && c0.upper <= c0.range * 0.2) {
    patterns.push({
      name: "Strong bullish close",
      detail: "Body >65% of range, close near highs",
      dir: "up",
      weight: 0.5,
    });
  } else if (!c0.bull && c0.bodyRatio > 0.65 && c0.lower <= c0.range * 0.2) {
    patterns.push({
      name: "Strong bearish close",
      detail: "Body >65% of range, close near lows",
      dir: "down",
      weight: -0.5,
    });
  }

  // Deduplicate by name; apply volume confirmation soft boost
  const seen = {};
  const uniquePatterns = [];
  for (let pi = 0; pi < patterns.length; pi++) {
    const p = patterns[pi];
    if (seen[p.name]) continue;
    seen[p.name] = true;
    let w = p.weight || 0;
    let detail = p.detail;
    if (w !== 0 && volRatio >= 1.4) {
      w = w * 1.15;
      detail = detail + " · volume " + volRatio.toFixed(2) + "× avg";
    }
    uniquePatterns.push({
      name: "Pattern: " + p.name,
      detail: detail,
      dir: p.dir,
    });
    score += w;
  }

  if (!uniquePatterns.length) {
    factors.push({
      name: "Candle patterns",
      detail: "No strict doji / hammer / star / engulfing / inside on last bar(s)",
      dir: "flat",
    });
  } else {
    for (let pi = 0; pi < uniquePatterns.length; pi++) {
      factors.push(uniquePatterns[pi]);
    }
  }

  score = Math.max(-10, Math.min(10, score));
  const abs = Math.abs(score);
  let bias;
  let tone;
  let summary;
  if (score >= 4) {
    bias = "Bullish bias";
    tone = "up";
    summary =
      "Factors stack toward upside continuation. Still wait for your levels — this is bias, not a guarantee.";
  } else if (score <= -4) {
    bias = "Bearish bias";
    tone = "down";
    summary =
      "Factors stack toward downside pressure. Confirmation at structure still matters.";
  } else if (score >= 1.5) {
    bias = "Mild bullish";
    tone = "up";
    summary = "Slight upside lean; easy to flip — treat as soft bias only.";
  } else if (score <= -1.5) {
    bias = "Mild bearish";
    tone = "down";
    summary = "Slight downside lean; chop risk is high.";
  } else {
    bias = "Neutral / range";
    tone = "muted";
    summary = "Mixed signals. Better to wait for break of structure than force a call.";
  }

  return {
    bias: bias,
    tone: tone,
    score: Math.round(score * 10) / 10,
    summary: summary,
    factors: factors,
    patterns: uniquePatterns,
    symbol: symbol,
    last: last.close,
  };
}



/** Apply one trade into an OHLCV series for a given bucket size (live multi-TF). */
function applyLiveTrade(prevBars, price, tradeSize, tradeTime, bucketSec) {
  if (!prevBars || !prevBars.length || !bucketSec) return prevBars;
  if (price == null || !Number.isFinite(price)) return prevBars;
  const candleStart = Math.floor(Number(tradeTime) / bucketSec) * bucketSec;
  const lastBar = prevBars[prevBars.length - 1];
  if (!lastBar || !Number.isFinite(lastBar.time)) return prevBars;
  if (candleStart === lastBar.time) {
    const updated = prevBars.slice();
    updated[updated.length - 1] = {
      time: lastBar.time,
      open: lastBar.open,
      high: Math.max(lastBar.high, price),
      low: Math.min(lastBar.low, price),
      close: price,
      volume: (lastBar.volume || 0) + (tradeSize || 0),
    };
    return updated;
  }
  if (candleStart > lastBar.time) {
    // Only append when we advanced exactly one (or a few) buckets — large gaps need REST resync
    const gap = candleStart - lastBar.time;
    if (gap > bucketSec * 3) {
      // Too large a hole: keep last state; caller should resync from REST
      return prevBars;
    }
    var next = prevBars.slice();
    var t = lastBar.time + bucketSec;
    var bridgeClose = lastBar.close;
    while (t < candleStart) {
      next.push({
        time: t,
        open: bridgeClose,
        high: bridgeClose,
        low: bridgeClose,
        close: bridgeClose,
        volume: 0,
      });
      t += bucketSec;
    }
    next.push({
      time: candleStart,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: tradeSize || 0,
    });
    if (next.length > 800) next = next.slice(next.length - 800);
    return next;
  }
  return prevBars;
}

/** Merge REST bars with a live tip so resync does not yank the last tick. */
function mergeResyncBars(restBars, liveBars) {
  if (!restBars || !restBars.length) return liveBars || [];
  if (!liveBars || !liveBars.length) return restBars;
  const lastRest = restBars[restBars.length - 1];
  const lastLive = liveBars[liveBars.length - 1];
  if (!lastRest || !lastLive) return restBars;
  // Same bucket: keep live OHLC tip (more recent ticks) but prefer REST open if present
  if (lastRest.time === lastLive.time) {
    const merged = restBars.slice();
    merged[merged.length - 1] = {
      time: lastRest.time,
      open: lastRest.open,
      high: Math.max(lastRest.high, lastLive.high),
      low: Math.min(lastRest.low, lastLive.low),
      close: lastLive.close,
      volume: Math.max(lastRest.volume || 0, lastLive.volume || 0),
    };
    return merged;
  }
  // Live ahead by one bucket: append live tip
  if (lastLive.time > lastRest.time) {
    return restBars.concat([lastLive]);
  }
  return restBars;
}


function companionIntervals(current) {
  const map = {
    "1m": ["15m", "1h"],
    "5m": ["15m", "1h"],
    "15m": ["1h", "4h"],
    "1h": ["15m", "4h"],
    "4h": ["1h", "1d"],
    "1d": ["4h", "1w"],
    "1w": ["1d", "4h"],
  };
  return map[current] || ["1h", "4h"];
}


/** Spot setup suggestion from loaded bars + optional TF/funding/context. Not financial advice. */

/** Macro + market context regime from /api/enrich (FRED / CoinGecko / Twelve Data). */
function buildRegime(marketCtx) {
  if (!marketCtx) {
    return {
      label: "Regime —",
      tone: "muted",
      score: 0,
      summary: "Open Analysis or Setup to load live context.",
      factors: [],
    };
  }
  const factors = [];
  let score = 0; // risk-on positive, risk-off negative

  const macro = marketCtx.macro || {};
  const macroKeys = Object.keys(macro);
  if (!macroKeys.length) {
    factors.push({
      name: "Macro",
      detail: "No FRED series loaded — regime leans on asset context only",
      dir: "flat",
    });
  }

  const vix = macro.VIXCLS;
  if (vix && Number.isFinite(vix.value)) {
    if (vix.value >= 28) {
      score -= 2;
      factors.push({ name: "VIX", detail: Number(vix.value).toFixed(1) + " elevated — risk-off pressure", dir: "down" });
    } else if (vix.value >= 22) {
      score -= 1.5;
      factors.push({ name: "VIX", detail: vix.value.toFixed(1) + " elevated", dir: "down" });
    } else if (vix.value >= 18) {
      score -= 0.5;
      factors.push({ name: "VIX", detail: vix.value.toFixed(1) + " firm", dir: "down" });
    } else if (vix.value <= 13) {
      score += 1.5;
      factors.push({ name: "VIX", detail: vix.value.toFixed(1) + " calm", dir: "up" });
    } else if (vix.value <= 16) {
      score += 0.5;
      factors.push({ name: "VIX", detail: vix.value.toFixed(1) + " soft", dir: "up" });
    } else {
      factors.push({ name: "VIX", detail: vix.value.toFixed(1) + " mid", dir: "flat" });
    }
  }

  const y10 = macro.DGS10;
  if (y10 && Number.isFinite(y10.value)) {
    // Prefer multi-day move (change5) — daily change is often ~0 around holidays
    const yCh =
      y10.change5 != null && Number.isFinite(y10.change5)
        ? y10.change5
        : y10.change;
    if (yCh != null && yCh > 0.05) {
      score -= 1;
      factors.push({
        name: "10Y",
        detail: y10.value.toFixed(2) + "% rising (" + (yCh > 0 ? "+" : "") + yCh.toFixed(2) + ") — tighter bias",
        dir: "down",
      });
    } else if (yCh != null && yCh < -0.05) {
      score += 1;
      factors.push({
        name: "10Y",
        detail: y10.value.toFixed(2) + "% falling (" + yCh.toFixed(2) + ") — easier bias",
        dir: "up",
      });
    } else {
      factors.push({
        name: "10Y",
        detail: y10.value.toFixed(2) + "%" + (y10.date ? " · " + y10.date : ""),
        dir: "flat",
      });
    }
  }

  const curve = macro.T10Y2Y;
  if (curve && Number.isFinite(curve.value)) {
    if (curve.value < 0) {
      score -= 1;
      factors.push({ name: "Curve", detail: "Inverted " + curve.value.toFixed(2), dir: "down" });
    } else if (curve.value < 0.25) {
      score -= 0.5;
      factors.push({ name: "Curve", detail: "Flat " + curve.value.toFixed(2), dir: "down" });
    } else {
      factors.push({ name: "Curve", detail: curve.value.toFixed(2) + " (normal)", dir: "flat" });
    }
  }

  const dxy = macro.DTWEXBGS;
  if (dxy && Number.isFinite(dxy.value)) {
    const dCh =
      dxy.change5 != null && Number.isFinite(dxy.change5)
        ? dxy.change5
        : dxy.change;
    if (dCh != null && dCh > 0.35) {
      score -= 0.5;
      factors.push({ name: "Dollar", detail: "Rising — headwind for risk", dir: "down" });
    } else if (dCh != null && dCh < -0.35) {
      score += 0.5;
      factors.push({ name: "Dollar", detail: "Softening — softer headwind", dir: "up" });
    } else if (dCh != null) {
      factors.push({ name: "Dollar", detail: "Steady (" + dCh.toFixed(2) + ")", dir: "flat" });
    }
  }

  const cg = marketCtx;
  if (cg.change24h != null && Number.isFinite(cg.change24h)) {
    if (cg.change24h >= 3) {
      score += 1;
      factors.push({ name: "Asset 24h", detail: "+" + cg.change24h.toFixed(1) + "%", dir: "up" });
    } else if (cg.change24h <= -3) {
      score -= 1;
      factors.push({ name: "Asset 24h", detail: cg.change24h.toFixed(1) + "%", dir: "down" });
    } else if (Math.abs(cg.change24h) >= 1.5) {
      score += cg.change24h > 0 ? 0.5 : -0.5;
      factors.push({
        name: "Asset 24h",
        detail: (cg.change24h > 0 ? "+" : "") + cg.change24h.toFixed(1) + "%",
        dir: cg.change24h > 0 ? "up" : "down",
      });
    }
  }
  if (cg.change7d != null && Number.isFinite(cg.change7d)) {
    if (cg.change7d >= 8) {
      score += 0.5;
      factors.push({ name: "Asset 7d", detail: "+" + cg.change7d.toFixed(1) + "%", dir: "up" });
    } else if (cg.change7d <= -8) {
      score -= 0.5;
      factors.push({ name: "Asset 7d", detail: cg.change7d.toFixed(1) + "%", dir: "down" });
    }
  }
  if (cg.rank != null && cg.rank > 100) {
    score -= 0.5;
    factors.push({ name: "Rank", detail: "#" + cg.rank + " (higher vol risk)", dir: "down" });
  } else if (cg.rank != null && cg.rank <= 20) {
    factors.push({ name: "Rank", detail: "#" + cg.rank + " large-cap", dir: "flat" });
  }
  if (cg.liquidity && String(cg.liquidity).indexOf("Thin") >= 0) {
    score -= 0.5;
    factors.push({ name: "Liquidity", detail: cg.liquidity, dir: "down" });
  }

  const hints = marketCtx.analysisHints || [];
  for (let i = 0; i < hints.length && i < 4; i++) {
    factors.push({ name: "Hint", detail: hints[i], dir: "flat" });
  }

  let label;
  let tone;
  let summary;
  if (score <= -2) {
    label = "Risk-off";
    tone = "down";
    summary = "Macro/context leans defensive. Prefer smaller size, clearer structure, or wait.";
  } else if (score >= 2) {
    label = "Risk-on";
    tone = "up";
    summary = "Macro/context leans constructive. Still respect structure — this is regime, not a signal.";
  } else if (score <= -0.5) {
    label = "Cautious";
    tone = "down";
    summary = "Slight defensive lean. Treat long setups as lower conviction.";
  } else if (score >= 0.5) {
    label = "Mild risk-on";
    tone = "up";
    summary = "Slight constructive lean. Do not force entries.";
  } else {
    label = "Neutral";
    tone = "muted";
    summary = macroKeys.length
      ? "Macro mixed / quiet. Chart structure matters more than regime today."
      : "Macro series missing — Neutral by default. Check FRED key / Analysis status.";
  }

  return {
    label: label,
    tone: tone,
    score: Math.round(score * 10) / 10,
    summary: summary,
    factors: factors,
  };
}


function buildSpotSetup(bars, alignInfo, funding, marketCtx, setupMode) {
  // setupMode: "normal" | "middle" | "strict" | "arm"
  // arm = softer early map (not a full trigger)
  const mode = setupMode === "strict" || setupMode === "middle" || setupMode === "normal" || setupMode === "arm"
    ? setupMode
    : setupMode
      ? "strict"
      : "normal";
  const isArm = mode === "arm";
  const strict = mode === "strict" || mode === "middle"; // shared confluence gates
  const strictRegime = mode === "strict"; // only full strict hard-blocks Cautious longs
  const emptyChecklist = function () {
    return [
      { id: "tech", label: "Tech score", status: "fail", detail: "—" },
      { id: "tf", label: "TF alignment", status: "fail", detail: "—" },
      { id: "volume", label: "Volume", status: "warn", detail: "—" },
      { id: "funding", label: "Funding", status: "warn", detail: "No data" },
      { id: "pdh", label: "Prior day (PDH/PDL)", status: "warn", detail: "—" },
    ];
  };

  if (!bars || bars.length < 30) {
    return {
      ok: false,
      title: "Need more candles",
      detail: "Load at least ~30 bars for structure-based levels.",
      side: null,
      score: 0,
      reasons: [],
      failed: ["Insufficient history (< 30 bars)"],
      passed: [],
      checklist: emptyChecklist(),
      breakdown: [],
      canPin: false,
    };
  }

  const n = bars.length;
  const last = bars[n - 1];
  const price = last.close;

  let atrSum = 0;
  const atrN = Math.min(14, n - 1);
  for (let i = n - atrN; i < n; i++) {
    const prev = bars[i - 1];
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prev.close),
      Math.abs(bars[i].low - prev.close)
    );
    atrSum += tr;
  }
  const atr = atrSum / atrN || price * 0.01;

  const win = bars.slice(-20);
  let swingHigh = win[0].high;
  let swingLow = win[0].low;
  for (let i = 1; i < win.length; i++) {
    if (win[i].high > swingHigh) swingHigh = win[i].high;
    if (win[i].low < swingLow) swingLow = win[i].low;
  }

  const tech = analyzeChart(bars, "");
  const score = tech.score || 0;

  const tfTone = (alignInfo && alignInfo.tone) || "muted";
  const tfLabel = (alignInfo && alignInfo.label) || "TF —";

  let volAvg = 0;
  const vn = Math.min(20, n);
  for (let i = n - vn; i < n; i++) volAvg += bars[i].volume || 0;
  volAvg = volAvg / vn || 1;
  // Peak of last 3 bars — live partial candle often has low volume mid-bar
  let volPeak = last.volume || 0;
  for (let i = Math.max(0, n - 3); i < n; i++) {
    if ((bars[i].volume || 0) > volPeak) volPeak = bars[i].volume || 0;
  }
  const volRatio = volPeak / volAvg;

  let fundingNote = null;
  let fundingCaution = false;
  let fundingRate = null;
  if (funding && typeof funding.ratePct === "number") {
    fundingRate = funding.ratePct;
    if (funding.ratePct >= 0.05) {
      fundingCaution = true;
      fundingNote = "Funding elevated (+" + funding.ratePct.toFixed(3) + "%) — longs crowded";
    } else if (funding.ratePct <= -0.05) {
      fundingCaution = true;
      fundingNote = "Funding negative (" + funding.ratePct.toFixed(3) + "%) — shorts crowded";
    } else {
      fundingNote = "Funding moderate (" + funding.ratePct.toFixed(3) + "%)";
    }
  }

  let liqNote = null;
  if (marketCtx && marketCtx.liquidity) {
    liqNote = marketCtx.liquidity;
    if (String(marketCtx.liquidity).indexOf("Thin") >= 0) fundingCaution = true;
  }

  // Prior day relative to last price
  let pd = null;
  try {
    pd = priorDayLevels(bars);
  } catch (_) {}
  let pdDetail = "Need more day structure";
  let pdStatus = "warn";
  // pdApproach: for ARM pre-move — "upper half → PDH" / "lower half → PDL" while still inside range
  let pdApproach = null; // "high" | "low" | null
  if (pd) {
    if (price > pd.high) {
      pdDetail = "Above PDH " + Number(pd.high).toPrecision(6);
      pdApproach = "high";
      // ARM is pre-break only — outside is Strict territory
      if (isArm) {
        pdStatus = "fail";
        pdDetail = "Already above PDH " + Number(pd.high).toPrecision(6) + " — ARM pre-break only";
      } else {
        pdStatus = "pass";
      }
    } else if (price < pd.low) {
      pdDetail = "Below PDL " + Number(pd.low).toPrecision(6);
      pdApproach = "low";
      if (isArm) {
        pdStatus = "fail";
        pdDetail = "Already below PDL " + Number(pd.low).toPrecision(6) + " — ARM pre-break only";
      } else {
        pdStatus = "pass";
      }
    } else {
      const range = Math.max(pd.high - pd.low, Math.abs(price) * 0.001);
      const mid = (pd.high + pd.low) / 2;
      // Tight door band (still used for messaging)
      const nearBand = Math.max(Math.abs(price) * 0.0025, range * 0.03);
      const nearHigh = price >= pd.high - nearBand;
      const nearLow = price <= pd.low + nearBand;
      // Pre-move zones: upper 45% of day range (toward PDH) / lower 45% (toward PDL)
      const upperGate = pd.low + range * 0.55;
      const lowerGate = pd.low + range * 0.45;
      const upperHalf = price >= upperGate;
      const lowerHalf = price <= lowerGate;

      if (isArm && (nearHigh || upperHalf)) {
        pdApproach = "high";
        pdDetail = nearHigh
          ? "Near PDH " + Number(pd.high).toPrecision(6) + " (arm)"
          : "Approaching PDH · upper range (arm pre-move)";
        pdStatus = "pass";
      } else if (isArm && (nearLow || lowerHalf)) {
        pdApproach = "low";
        pdDetail = nearLow
          ? "Near PDL " + Number(pd.low).toPrecision(6) + " (arm)"
          : "Approaching PDL · lower range (arm pre-move)";
        pdStatus = "pass";
      } else {
        pdDetail = "Inside prior day range";
        // Strict: fail. Arm only in upper/lower approach zones (not dead mid-range).
        pdStatus = mode === "strict" ? "fail" : "warn";
      }
    }
  }

  const breakdown = [];
  const passed = [];
  const failed = [];

  // Tech factor
  let techStatus = "fail";
  if (score >= 2) {
    techStatus = "pass";
    passed.push("Tech score " + score + " (bullish)");
  } else if (score <= -2) {
    techStatus = "pass";
    passed.push("Tech score " + score + " (bearish)");
  } else if (Math.abs(score) >= 1.5) {
    // Arm hardened: mild 1.5 is not enough — need |score| ≥ 2 like a clear lean
    techStatus = strict || isArm ? "fail" : "warn";
    failed.push(
      isArm
        ? "Arm: tech score " + score + " needs |score| ≥ 2"
        : strict
          ? (mode === "middle" ? "Middle" : "Strict") + ": tech score " + score + " needs |score| ≥ 2"
          : "Tech score only " + score + " (need clearer lean)"
    );
  } else {
    failed.push("Tech score " + score + " too neutral");
  }
  breakdown.push({
    label: "Technical score",
    value: String(score),
    status: techStatus,
    note: tech.bias || tech.summary || "",
  });

  // TF factor
  let tfStatus = "warn";
  if (tfTone === "up" || tfTone === "down") {
    tfStatus = "pass";
    passed.push("TF alignment: " + tfLabel);
  } else {
    tfStatus = "fail";
    failed.push(
      strict
        ? (mode === "middle" ? "Middle" : "Strict") + ": TF must LEAN ↑ or ↓ (" + tfLabel + ")"
        : "TF alignment mixed/unavailable (" + tfLabel + ")"
    );
  }
  breakdown.push({
    label: "Multi-TF badge",
    value: tfLabel,
    status: tfStatus,
    note: (alignInfo && alignInfo.title) || "",
  });

  // Volume
  let volStatus = "warn";
  const volNeed = mode === "strict" ? 1.3 : mode === "middle" ? 1.15 : mode === "arm" ? 1.25 : 1.3;
  if (volRatio >= volNeed) {
    volStatus = "pass";
    passed.push("Volume " + volRatio.toFixed(2) + "× average");
  } else if (volRatio < 0.7 || (strict && volRatio < volNeed)) {
    volStatus = "fail";
    failed.push(
      strict && volRatio >= 0.7
        ? (mode === "middle" ? "Middle" : "Strict") +
            ": volume " +
            volRatio.toFixed(2) +
            "× needs ≥ " +
            volNeed +
            "×"
        : "Volume light (" + volRatio.toFixed(2) + "× avg)"
    );
  } else {
    failed.push("Volume only " + volRatio.toFixed(2) + "× avg (not strong)");
  }
  breakdown.push({
    label: "Volume vs 20-bar avg",
    value: volRatio.toFixed(2) + "×",
    status: volStatus,
    note: "",
  });

  // Funding
  let fundStatus = "warn";
  if (fundingRate == null) {
    fundStatus = "warn";
  } else if (!fundingCaution) {
    fundStatus = "pass";
    passed.push(fundingNote || "Funding OK");
  } else {
    fundStatus = "fail";
    failed.push(fundingNote || "Funding caution");
  }
  breakdown.push({
    label: "Funding",
    value: fundingRate == null ? "n/a" : fundingRate.toFixed(3) + "%",
    status: fundStatus,
    note: fundingNote || "Open Funding panel to load",
  });

  // PDH/PDL
  breakdown.push({
    label: "Prior day location",
    value: pd ? "mapped" : "n/a",
    status: pdStatus,
    note: pdDetail,
  });
  if (pdStatus === "pass") passed.push(pdDetail);
  else if (pd) failed.push("Price still inside prior day range");

  const checklist = [
    {
      id: "tech",
      label: "Tech score",
      status: techStatus,
      detail: "Score " + score + (tech.bias ? " · " + tech.bias : ""),
    },
    {
      id: "tf",
      label: "TF alignment",
      status: tfStatus,
      detail: tfLabel,
    },
    {
      id: "volume",
      label: "Volume",
      status: volStatus,
      detail: volRatio.toFixed(2) + "× average",
    },
    {
      id: "funding",
      label: "Funding",
      status: fundStatus,
      detail: fundingNote || "No funding loaded",
    },
    {
      id: "pdh",
      label: "Prior day (PDH/PDL)",
      status: pdStatus,
      detail: pdDetail,
    },
  ];


  // Regime from enrich (FRED / CG) — adjusts checklist + pin confidence
  const regime = buildRegime(marketCtx);
  let regimeStatus = "warn";
  if (regime.tone === "up" && regime.score >= 1) {
    regimeStatus = "pass";
    passed.push("Regime: " + regime.label);
  } else if (regime.tone === "down" && regime.score <= -1) {
    regimeStatus = "fail";
    failed.push("Regime: " + regime.label + " — size down / wait");
  } else {
    failed.push("Regime: " + (regime.label || "neutral"));
  }
  breakdown.push({
    label: "Macro regime",
    value: regime.label + " (" + regime.score + ")",
    status: regimeStatus,
    note: regime.summary || "",
  });
  checklist.push({
    id: "regime",
    label: "Macro regime",
    status: regimeStatus,
    detail: regime.label + (regime.summary ? " · " + regime.summary : ""),
  });

  // Decide side
  let side = null;

  let reasons = [];

  if (isArm) {
    // ARM hardened one notch: clear tech (|score| ≥ 2) + TF lean + near/outside PD + vol ≥ 1.25×
    // Still earlier than Strict: allows "near" PDH/PDL, no regime hard-block, vol 1.25 vs 1.3
    if (score >= 2 && tfTone === "up") {
      side = "long";
      reasons.push("Arm: tech " + score + " + TF ↑");
    } else if (score <= -2 && tfTone === "down") {
      side = "short";
      reasons.push("Arm: tech " + score + " + TF ↓");
    } else {
      if (tfTone !== "up" && tfTone !== "down") {
        failed.push("Arm: need TF LEAN ↑ or ↓");
      }
      if (Math.abs(score) < 2) {
        failed.push("Arm: |tech score| needs ≥ 2");
      }
    }
  } else if (strict) {
    // Strict: need clear tech AND matching TF lean (no mild path)
    if (score >= 2 && tfTone === "up") {
      side = "long";
      reasons.push("Strict: tech " + score + " + TF LEAN ↑");
    } else if (score <= -2 && tfTone === "down") {
      side = "short";
      reasons.push("Strict: tech " + score + " + TF LEAN ↓");
    } else {
      if (score >= 2 && tfTone !== "up") {
        failed.push("Strict: bullish tech needs TF LEAN ↑");
      }
      if (score <= -2 && tfTone !== "down") {
        failed.push("Strict: bearish tech needs TF LEAN ↓");
      }
      if (Math.abs(score) < 2) {
        failed.push("Strict: |tech score| must be ≥ 2");
      }
    }
  } else if (score >= 2 && tfTone !== "down") {
    side = "long";
    reasons.push("Tech score " + score + " (bullish lean)");
  } else if (score <= -2 && tfTone !== "up") {
    side = "short";
    reasons.push("Tech score " + score + " (bearish lean)");
  } else if (score >= 1.5 && tfTone === "up") {
    side = "long";
    reasons.push("Mild tech + TF lean up");
  } else if (score <= -1.5 && tfTone === "down") {
    side = "short";
    reasons.push("Mild tech + TF lean down");
  } else {
    if (score >= 2 && tfTone === "down") {
      failed.push("Bullish tech blocked by TF lean down");
    }
    if (score <= -2 && tfTone === "up") {
      failed.push("Bearish tech blocked by TF lean up");
    }
    return {
      ok: true,
      side: null,
      title: "No clear spot setup",
      detail:
        "Mixed or weak confluence. Wait for clearer structure instead of forcing an entry.",
      price: price,
      score: score,
      tfLabel: tfLabel,
      reasons: reasons,
      passed: passed,
      failed: failed,
      checklist: checklist,
      breakdown: breakdown,
      fundingNote: fundingNote,
      liqNote: liqNote,
      canPin: false,
      strict: mode === "strict",
      mode: mode,
      modeLabel: mode === "strict" ? "Strict" : mode === "middle" ? "Middle" : mode === "arm" ? "Arm" : "Normal",
      regime: buildRegime(marketCtx),
      disclaimer: true,
    };
  }

  reasons.push("TF: " + tfLabel);
  if (volRatio >= 1.3) reasons.push("Volume " + volRatio.toFixed(2) + "× avg (supportive)");
  else if (volRatio < 0.7) reasons.push("Volume light — weaker conviction");

  // Extra gates after side chosen (middle + strict share most; regime differs)
  if (isArm && side) {
    if (volStatus !== "pass") {
      failed.push("Arm: volume must be ≥ 1.25×");
      side = null;
    }
    if (tfStatus !== "pass") {
      failed.push("Arm: TF must LEAN");
      side = null;
    }
    if (techStatus !== "pass") {
      failed.push("Arm: tech must pass (|score| ≥ 2)");
      side = null;
    }
    // Pre-break structure only: approach/near PDH/PDL while STILL INSIDE the day range
    if (side && pd) {
      if (price > pd.high || price < pd.low) {
        failed.push("Arm: already outside prior day — pre-break only (Strict handles break)");
        side = null;
      } else if (pdStatus !== "pass") {
        failed.push("Arm: need upper/lower approach or near PDH/PDL (not mid-range)");
        side = null;
      } else if (side === "long" && pdApproach === "low") {
        failed.push("Arm long: price leaning PDL — wait for upper range / PDH approach");
        side = null;
      } else if (side === "short" && pdApproach === "high") {
        failed.push("Arm short: price leaning PDH — wait for lower range / PDL approach");
        side = null;
      }
    }
  }
  if (strict && side) {
    if (side === "long" && regime && regime.score <= -2) {
      failed.push(
        (mode === "middle" ? "Middle" : "Strict") +
          ": long blocked in hard risk-off (" +
          regime.label +
          ")"
      );
      side = null;
    } else if (
      strictRegime &&
      side === "long" &&
      regime &&
      regime.score <= -1
    ) {
      failed.push("Strict: long blocked in " + regime.label + " regime");
      side = null;
    } else if (
      mode === "middle" &&
      side === "long" &&
      regime &&
      regime.score <= -1 &&
      regime.score > -2
    ) {
      // Cautious: warn only in Middle — do not clear side
      failed.push(
        "Middle: Cautious regime — size down (long still allowed)"
      );
      reasons.push("Cautious regime warning — reduce size");
    }
    if (side === "short" && regime && regime.score >= 1.5) {
      failed.push(
        (mode === "middle" ? "Middle" : "Strict") +
          ": short blocked in " +
          regime.label +
          " regime"
      );
      side = null;
    }
    if (side === "long" && fundingCaution && fundingRate != null && fundingRate >= 0.05) {
      failed.push("Strict: long blocked — funding elevated");
      side = null;
    }
    if (side === "short" && fundingCaution && fundingRate != null && fundingRate <= -0.05) {
      failed.push("Strict: short blocked — funding depressed");
      side = null;
    }
    if (side && mode === "strict" && pdStatus === "fail") {
      failed.push("Strict: still inside prior-day range");
      side = null;
    }
    if (side && volStatus !== "pass") {
      failed.push(
        (mode === "middle" ? "Middle" : "Strict") + ": volume must pass"
      );
      side = null;
    }
    if (side && tfStatus !== "pass") {
      failed.push(
        (mode === "middle" ? "Middle" : "Strict") + ": TF must pass"
      );
      side = null;
    }
    if (side && techStatus !== "pass") {
      failed.push(
        (mode === "middle" ? "Middle" : "Strict") + ": tech must pass"
      );
      side = null;
    }
  }


  // If strict cleared side, skip levels
  if (!side) {
    return {
      ok: true,
      side: null,
      title: "No clear spot setup",
      detail: strict
        ? "Strict mode: confluence failed (TF / volume / regime / tech)."
        : "Mixed or weak confluence. Wait for clearer structure instead of forcing an entry.",
      price: price,
      score: score,
      tfLabel: tfLabel,
      reasons: reasons,
      passed: passed,
      failed: failed,
      checklist: checklist,
      breakdown: breakdown,
      canPin: false,
      strict: mode === "strict",
      mode: mode,
      modeLabel: mode === "strict" ? "Strict" : mode === "middle" ? "Middle" : mode === "arm" ? "Arm" : "Normal",
      regime: buildRegime(marketCtx),
      disclaimer: true,
    };
  }

  let entryLow, entryHigh, stop, t1, t2;
  if (side === "long") {
    const pull = Math.max(swingLow, price - atr * 0.8);
    entryLow = Math.min(price, pull);
    entryHigh = Math.max(price, pull + atr * 0.25);
    if (price > swingLow + atr * 1.2) {
      const mid = (swingHigh + swingLow) / 2;
      entryHigh = Math.min(price, mid + atr * 0.15);
      entryLow = Math.max(swingLow, mid - atr * 0.4);
      reasons.push("Price extended — prefer dip into zone, not chase");
    }
    stop = Math.min(entryLow, swingLow) - atr * 0.35;
    const risk = Math.max(price * 0.001, entryHigh - stop);
    t1 = price + risk * 1.5;
    t2 = price + risk * 2.5;
    if (swingHigh > price && swingHigh < t2) t1 = Math.min(t1, swingHigh);
  } else {
    const bounce = Math.min(swingHigh, price + atr * 0.8);
    entryHigh = Math.max(price, bounce);
    entryLow = Math.min(price, bounce - atr * 0.25);
    if (price < swingHigh - atr * 1.2) {
      const mid = (swingHigh + swingLow) / 2;
      entryLow = Math.max(price, mid - atr * 0.15);
      entryHigh = Math.min(swingHigh, mid + atr * 0.4);
      reasons.push("Price extended lower — prefer bounce into zone");
    }
    stop = Math.max(entryHigh, swingHigh) + atr * 0.35;
    const risk = Math.max(price * 0.001, stop - entryLow);
    t1 = price - risk * 1.5;
    t2 = price - risk * 2.5;
    if (swingLow < price && swingLow > t2) t1 = Math.max(t1, swingLow);
  }

  if (fundingCaution && side === "long" && fundingRate != null && fundingRate > 0) {
    reasons.push("Size down: positive funding (longs crowded)");
  }
  if (fundingCaution && side === "short" && fundingRate != null && fundingRate < 0) {
    reasons.push("Size down: negative funding (shorts crowded)");
  }

  // Reject "already won" setups — stops ARM spam that HITs on the same bar
  if (side && Number.isFinite(t1) && Number.isFinite(price) && price > 0) {
    const room = side === "long" ? (t1 - price) / price : (price - t1) / price;
    const minRoom = isArm ? 0.004 : 0.0025; // ARM needs ~0.4% room to T1
    if (room <= 0) {
      failed.push(
        (isArm ? "Arm" : "Setup") +
          ": price already at/through T1 — not a fresh map"
      );
      side = null;
    } else if (room < minRoom) {
      failed.push(
        (isArm ? "Arm" : "Setup") +
          ": T1 too close (" +
          (room * 100).toFixed(2) +
          "%) — would instant-HIT"
      );
      side = null;
    }
  }

  if (!side) {
    return {
      ok: true,
      side: null,
      title: "No clear spot setup",
      detail: "Levels too tight to current price or already through T1.",
      price: price,
      score: score,
      tfLabel: tfLabel,
      reasons: reasons,
      passed: passed,
      failed: failed,
      checklist: checklist,
      breakdown: breakdown,
      canPin: false,
      strict: mode === "strict",
      mode: mode,
      modeLabel: mode === "strict" ? "Strict" : mode === "middle" ? "Middle" : mode === "arm" ? "Arm" : "Normal",
      regime: buildRegime(marketCtx),
      disclaimer: true,
    };
  }

  const fmt = function (x) {
    if (!Number.isFinite(x)) return "—";
    if (x >= 1000) return x.toLocaleString(undefined, { maximumFractionDigits: 2 });
    if (x >= 1) return x.toFixed(4);
    return x.toPrecision(4);
  };

  const checksPass = checklist.filter(function (c) {
    return c.status === "pass";
  }).length;
  const regimeHard = regime && regime.score <= -2;

  const minPass = strict ? 4 : isArm ? 3 : 2;
  const canPin =
    !!side &&
    !isArm &&
    checksPass >= minPass &&
    !regimeHard &&
    (!strict || (techStatus === "pass" && tfStatus === "pass" && volStatus === "pass"));


  const sizeNote =
    "Suggestion only — size only what you can risk; levels are structural, not guarantees.";

  return {
    ok: true,
    side: side,
    title: isArm
      ? (side === "long" ? "Arm long (early map)" : "Arm short (early map)")
      : side === "long"
        ? "Spot long setup (suggestion)"
        : "Spot short setup (suggestion)",
    detail: tech.summary || "",
    price: price,
    score: score,
    tfLabel: tfLabel,
    atr: atr,
    entryLow: entryLow,
    entryHigh: entryHigh,
    stop: stop,
    t1: t1,
    t2: t2,
    fmt: fmt,
    reasons: reasons,
    passed: passed,
    failed: failed,
    checklist: checklist,
    breakdown: breakdown,
    fundingNote: fundingNote,
    liqNote: liqNote,
    sizeNote: sizeNote,
    canPin: canPin,
    checksPass: checksPass,
    strict: mode === "strict",
    mode: mode,
    modeLabel: mode === "strict" ? "Strict" : mode === "middle" ? "Middle" : mode === "arm" ? "Arm" : "Normal",
    stage: isArm ? "arm" : "trigger",
    regime: buildRegime(marketCtx),
    disclaimer: true,
  };
}


/** Prior completed UTC day high/low/close from loaded bars (free, accurate). */
function priorDayLevels(bars) {
  if (!bars || bars.length < 5) return null;
  const days = [];
  let curKey = null;
  let cur = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const key = new Date(b.time * 1000).toISOString().slice(0, 10);
    if (key !== curKey) {
      if (cur) days.push(cur);
      curKey = key;
      cur = { key, high: b.high, low: b.low, close: b.close, open: b.open };
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
    }
  }
  if (cur) days.push(cur);
  if (days.length < 2) {
    // Daily TF: previous candle is prior day
    if (bars.length >= 2 && (bars[bars.length - 1].time - bars[bars.length - 2].time) >= 80000) {
      const p = bars[bars.length - 2];
      return { high: p.high, low: p.low, close: p.close };
    }
    return null;
  }
  // Last bucket may be "today" (incomplete); use the one before
  const prior = days[days.length - 2];
  return { high: prior.high, low: prior.low, close: prior.close };
}



/** Session background zones (London / NY) as rect overlays — free, time-based. */
function buildSessionBands(bars, interval) {
  if (!bars || bars.length < 2) return [];
  if (interval === "1d" || interval === "1w") return [];

  const tFirst = bars[0].time;
  const tLast = bars[bars.length - 1].time;
  const d0 = new Date(tFirst * 1000);
  let day =
    Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate()) / 1000;
  const end = tLast + 86400;
  const out = [];

  function rangeHL(t0, t1) {
    let hi = null;
    let lo = null;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (b.time < t0 || b.time > t1) continue;
      hi = hi == null ? b.high : Math.max(hi, b.high);
      lo = lo == null ? b.low : Math.min(lo, b.low);
    }
    return hi != null ? { hi: hi, lo: lo } : null;
  }

  while (day <= end && out.length < 40) {
    const lon0 = day + 8 * 3600;
    const lon1 = day + 16 * 3600;
    const ny0 = day + 13 * 3600 + 30 * 60;
    const ny1 = day + 20 * 3600;

    if (lon1 >= tFirst && lon0 <= tLast) {
      const hl = rangeHL(lon0, lon1);
      if (hl) {
        out.push({
          id: "sess-band-lon-" + day,
          type: "rect",
          t1: lon0,
          t2: lon1,
          p1: hl.lo,
          p2: hl.hi,
          sessionBand: true,
          color: "rgba(167,139,250,0.55)",
        });
      }
    }
    if (ny1 >= tFirst && ny0 <= tLast) {
      const hl = rangeHL(ny0, ny1);
      if (hl) {
        out.push({
          id: "sess-band-ny-" + day,
          type: "rect",
          t1: ny0,
          t2: ny1,
          p1: hl.lo,
          p2: hl.hi,
          sessionBand: true,
          color: "rgba(251,146,60,0.5)",
        });
      }
    }
    day += 86400;
  }
  return out;
}

function bookWallLevels(book) {
  if (!book || !book.bids || !book.asks) return [];
  const levels = [];
  const bids = book.bids
    .slice()
    .sort(function (a, b) {
      return b.size - a.size;
    })
    .slice(0, 2);
  const asks = book.asks
    .slice()
    .sort(function (a, b) {
      return b.size - a.size;
    })
    .slice(0, 2);
  bids.forEach(function (b, i) {
    if (!Number.isFinite(b.price)) return;
    levels.push({
      id: "wall-bid-" + i,
      price: b.price,
      title: i === 0 ? "Bid wall" : "",
      color: i === 0 ? "rgba(57,255,20,0.9)" : "rgba(57,255,20,0.3)",
      lineWidth: i === 0 ? 2 : 1,
      lineStyle: 2,
      axisLabelVisible: i === 0,
    });
  });
  asks.forEach(function (b, i) {
    if (!Number.isFinite(b.price)) return;
    levels.push({
      id: "wall-ask-" + i,
      price: b.price,
      title: i === 0 ? "Ask wall" : "",
      color: i === 0 ? "rgba(255,7,58,0.9)" : "rgba(255,7,58,0.3)",
      lineWidth: i === 0 ? 2 : 1,
      lineStyle: 2,
      axisLabelVisible: i === 0,
    });
  });
  return levels;
}


function structureLongShortLevels(bars) {
  if (!bars || bars.length < 30) return [];
  const n = bars.length;
  const last = bars[n - 1];
  const price = last.close;
  let atrSum = 0;
  const atrN = Math.min(14, n - 1);
  for (let i = n - atrN; i < n; i++) {
    const prev = bars[i - 1];
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prev.close),
      Math.abs(bars[i].low - prev.close)
    );
    atrSum += tr;
  }
  const atr = atrSum / atrN || price * 0.01;
  const win = bars.slice(-20);
  let swingHigh = win[0].high;
  let swingLow = win[0].low;
  for (let i = 1; i < win.length; i++) {
    if (win[i].high > swingHigh) swingHigh = win[i].high;
    if (win[i].low < swingLow) swingLow = win[i].low;
  }
  const levels = [];
  // Long structure
  const lEntry = Math.max(swingLow, price - atr * 0.5);
  const lStop = swingLow - atr * 0.35;
  const lRisk = Math.max(price * 0.001, price - lStop);
  levels.push({
    id: "ls-l-entry",
    price: lEntry,
    title: "Long",
    color: "rgba(57,255,20,0.7)",
    lineWidth: 2,
    lineStyle: 2,
    axisLabelVisible: true,
  });
  levels.push({
    id: "ls-l-stop",
    price: lStop,
    title: "",
    color: "rgba(255,7,58,0.35)",
    lineWidth: 1,
    lineStyle: 3,
    axisLabelVisible: false,
  });
  levels.push({
    id: "ls-l-t1",
    price: price + lRisk * 1.5,
    title: "",
    color: "rgba(57,255,20,0.3)",
    lineWidth: 1,
    lineStyle: 3,
    axisLabelVisible: false,
  });
  // Short structure
  const sEntry = Math.min(swingHigh, price + atr * 0.5);
  const sStop = swingHigh + atr * 0.35;
  const sRisk = Math.max(price * 0.001, sStop - price);
  levels.push({
    id: "ls-s-entry",
    price: sEntry,
    title: "Short",
    color: "rgba(255,7,58,0.7)",
    lineWidth: 2,
    lineStyle: 2,
    axisLabelVisible: true,
  });
  levels.push({
    id: "ls-s-stop",
    price: sStop,
    title: "",
    color: "rgba(57,255,20,0.35)",
    lineWidth: 1,
    lineStyle: 3,
    axisLabelVisible: false,
  });
  levels.push({
    id: "ls-s-t1",
    price: price - sRisk * 1.5,
    title: "",
    color: "rgba(255,7,58,0.3)",
    lineWidth: 1,
    lineStyle: 3,
    axisLabelVisible: false,
  });
  return levels;
}



/** High-volume nodes — max 3 labeled peaks, rest silent. */
function volumeLiquidityLevels(bars) {
  if (!bars || bars.length < 20) return [];
  const slice = bars.slice(-80);
  let lo = slice[0].low;
  let hi = slice[0].high;
  for (let i = 1; i < slice.length; i++) {
    if (slice[i].low < lo) lo = slice[i].low;
    if (slice[i].high > hi) hi = slice[i].high;
  }
  const range = hi - lo || 1;
  const buckets = 20;
  const step = range / buckets;
  const vol = new Array(buckets).fill(0);
  const mid = new Array(buckets).fill(0);
  for (let i = 0; i < slice.length; i++) {
    const b = slice[i];
    const px = (b.high + b.low + b.close) / 3;
    let idx = Math.floor((px - lo) / step);
    if (idx < 0) idx = 0;
    if (idx >= buckets) idx = buckets - 1;
    vol[idx] += b.volume || 0;
    mid[idx] = lo + (idx + 0.5) * step;
  }
  let maxV = 0;
  for (let i = 0; i < buckets; i++) if (vol[i] > maxV) maxV = vol[i];
  if (!(maxV > 0)) return [];
  const ranked = [];
  for (let i = 0; i < buckets; i++) {
    const strength = vol[i] / maxV;
    if (strength < 0.65) continue;
    ranked.push({ i: i, strength: strength, price: mid[i] });
  }
  ranked.sort(function (a, b) {
    return b.strength - a.strength;
  });
  const levels = [];
  ranked.slice(0, 3).forEach(function (r, n) {
    levels.push({
      id: "liq-vol-" + r.i,
      price: r.price,
      title: n === 0 ? "HVN" : "",
      color:
        n === 0
          ? "rgba(56, 189, 248, 0.85)"
          : "rgba(56, 189, 248, 0.35)",
      lineWidth: n === 0 ? 2 : 1,
      lineStyle: 2,
      axisLabelVisible: n === 0,
    });
  });
  return levels;
}

/** Deeper book — silent lines; only strongest labeled. */
function bookLiquidityLevels(book) {
  if (!book || !book.bids || !book.asks) return [];
  const levels = [];
  const bids = book.bids
    .slice()
    .sort(function (a, b) {
      return b.size - a.size;
    })
    .slice(0, 4);
  const asks = book.asks
    .slice()
    .sort(function (a, b) {
      return b.size - a.size;
    })
    .slice(0, 4);
  let maxS = 0.0001;
  bids.forEach(function (b) {
    if (b.size > maxS) maxS = b.size;
  });
  asks.forEach(function (b) {
    if (b.size > maxS) maxS = b.size;
  });
  bids.forEach(function (b, i) {
    if (!Number.isFinite(b.price)) return;
    const w = b.size / maxS;
    levels.push({
      id: "liq-bid-" + i,
      price: b.price,
      title: i === 0 && w > 0.75 ? "Bid liq" : "",
      color: "rgba(57,255,20," + (0.2 + w * 0.45).toFixed(2) + ")",
      lineWidth: i === 0 ? 2 : 1,
      lineStyle: 3,
      axisLabelVisible: i === 0 && w > 0.75,
    });
  });
  asks.forEach(function (b, i) {
    if (!Number.isFinite(b.price)) return;
    const w = b.size / maxS;
    levels.push({
      id: "liq-ask-" + i,
      price: b.price,
      title: i === 0 && w > 0.75 ? "Ask liq" : "",
      color: "rgba(255,7,58," + (0.2 + w * 0.45).toFixed(2) + ")",
      lineWidth: i === 0 ? 2 : 1,
      lineStyle: 3,
      axisLabelVisible: i === 0 && w > 0.75,
    });
  });
  return levels;
}



/** One-way lag estimate: median(local − exchange) minus best-case clock offset. */
function estimateFeedLagMs(exchMs, samplesRef) {
  if (!Number.isFinite(exchMs)) return null;
  const raw = Date.now() - exchMs;
  const buf = samplesRef.current;
  buf.push(raw);
  if (buf.length > 40) buf.shift();
  const sorted = buf.slice().sort(function (a, b) {
    return a - b;
  });
  const median = sorted[Math.floor(sorted.length / 2)];
  const best = sorted[0]; // most negative / smallest = clock skew floor
  // Network-ish component after removing stable clock offset
  let net = median - best;
  if (net < 0) net = 0;
  // If clocks are tightly aligned and path is fast, net can be ~0–2ms — show that
  // honestly as a small band, not "zero latency"
  return {
    raw: raw,
    net: Math.round(net),
    median: Math.round(median),
    samples: buf.length,
  };
}


const LAYOUT_KEY = "chart_desk_layout_";

function loadSymbolLayout(sym) {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY + String(sym || "").toUpperCase());
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveSymbolLayout(sym, layout) {
  try {
    localStorage.setItem(
      LAYOUT_KEY + String(sym || "").toUpperCase(),
      JSON.stringify(layout)
    );
  } catch {}
}



/** Free spot mark: Coinbase stats, Binance.US 24h fallback. */
async function fetchSpotMark(symbol) {
  const sym = normalizeSymbol(symbol);
  try {
    const res = await fetch(
      "/api/mark?symbol=" + encodeURIComponent(sym)
    );
    if (res.ok) {
      const j = await res.json();
      if (j && Number.isFinite(j.price)) {
        return {
          price: j.price,
          changePct: j.changePct != null ? j.changePct : null,
          source: (j.source || "proxy") + "+edge",
        };
      }
    }
  } catch (_) {}
  try {
    const product = toCoinbaseProduct(sym);
    const res = await fetch(
      "https://api.exchange.coinbase.com/products/" +
        encodeURIComponent(product) +
        "/stats"
    );
    if (res.ok) {
      const j = await res.json();
      const last = parseFloat(j.last);
      const open = parseFloat(j.open);
      const chg =
        open && Number.isFinite(open) && open !== 0 && Number.isFinite(last)
          ? ((last - open) / open) * 100
          : null;
      if (Number.isFinite(last)) {
        return { price: last, changePct: chg, source: "coinbase" };
      }
    }
  } catch (_) {}
  try {
    let b = String(sym).toUpperCase().replace("-USD", "USDT").replace("-USDT", "USDT");
    if (!b.endsWith("USDT") && !b.endsWith("USD")) b = b + "USDT";
    b = b.replace("USDUSDT", "USDT");
    const res = await fetch(
      "https://api.binance.us/api/v3/ticker/24hr?symbol=" + encodeURIComponent(b)
    );
    if (res.ok) {
      const j = await res.json();
      const last = parseFloat(j.lastPrice);
      const chg = parseFloat(j.priceChangePercent);
      if (Number.isFinite(last)) {
        return {
          price: last,
          changePct: Number.isFinite(chg) ? chg : null,
          source: "binance",
        };
      }
    }
  } catch (_) {}
  return null;
}



const TEMPLATES_KEY = "chart_desk_draw_templates_v1";

function loadDrawTemplates() {
  try {
    const raw = localStorage.getItem(TEMPLATES_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveDrawTemplates(list) {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(list.slice(0, 40)));
  } catch {}
}

function cloneDrawingsWithNewIds(list) {
  const ts = Date.now();
  return (list || []).map(function (d, i) {
    return Object.assign({}, d, { id: (d.type || "d") + "-tpl-" + ts + "-" + i });
  });
}



class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { err: null };
  }
  static getDerivedStateFromError(err) {
    return { err: err };
  }
  componentDidCatch(err, info) {
    try {
      console.error("ProChart crash:", err, info && info.componentStack);
    } catch (_) {}
  }
  render() {
    if (this.state.err) {
      return (
        <div
          className="app auth-screen"
          style={{ padding: 24, textAlign: "center" }}
        >
          <div className="auth-card">
            <div className="auth-brand">Something went wrong</div>
            <p className="auth-note">
              The chart hit an unexpected error. Your login and keys are fine —
              reload to recover.
            </p>
            <pre
              style={{
                textAlign: "left",
                fontSize: "0.65rem",
                color: "#fca5a5",
                maxHeight: 120,
                overflow: "auto",
                background: "#0b0e11",
                padding: 8,
                borderRadius: 8,
              }}
            >
              {String(this.state.err && (this.state.err.message || this.state.err))}
            </pre>
            <button
              type="button"
              className="interval-btn active"
              style={{ width: "100%", marginTop: 12 }}
              onClick={function () {
                window.location.reload();
              }}
            >
              Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}



const SETUP_LOG_KEY = "chart_desk_setup_log_v1";
const SETUP_LOG_MAX = 150;

function loadSetupLog() {
  try {
    const raw = localStorage.getItem(SETUP_LOG_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function saveSetupLog(list) {
  try {
    localStorage.setItem(SETUP_LOG_KEY, JSON.stringify(list.slice(0, SETUP_LOG_MAX)));
  } catch (e) {}
}

function setupEventKey(symbol, interval, mode, side, barTime) {
  return [
    String(symbol || ""),
    String(interval || ""),
    String(mode || ""),
    String(side || ""),
    String(barTime || ""),
  ].join("|");
}

function checklistDigest(setup) {
  if (!setup || !setup.checklist) return [];
  return setup.checklist.map(function (c) {
    return {
      id: c.id,
      label: c.label,
      status: c.status,
      detail: c.detail || "",
    };
  });
}


function AppShell() {

  const [authReady, setAuthReady] = useState(false);
  const [publicMode, setPublicMode] = useState(false);
  const [loginUser, setLoginUser] = useState("");
  const [loginPass, setLoginPass] = useState("");
  const [loginError, setLoginError] = useState("");


  const initial = useMemo(() => readParams(), []);
  const [symbolInput, setSymbolInput] = useState(displaySymbol(initial.symbol));
  const [symbol, setSymbol] = useState(initial.symbol);
  const [interval, setInterval] = useState(initial.interval);
  const [bars, setBars] = useState([]);
  const [dataSource, setDataSource] = useState("coinbase");
  const [status, setStatus] = useState("Loading…");
  const [liveState, setLiveState] = useState("Connecting…");

  useEffect(function () {
    const pub = isPublicModeUnlocked();
    setPublicMode(pub);
    setAuthReady(true);
  }, []);

  const canUseApp = publicMode;
  const [liveLagMs, setLiveLagMs] = useState(null);
  const lagSamplesRef = useRef([]);
  const lagUiAtRef = useRef(0);
  const [error, setError] = useState("");
  const [alignInfo, setAlignInfo] = useState({ label: "TF —", title: "Multi-TF alignment", tone: "muted" });
  const [watchlist, setWatchlist] = useState(() => {
    try {
      const raw = localStorage.getItem("chart_desk_watchlist");
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  });
  const [showWatch, setShowWatch] = useState(false);
  const [watchMarks, setWatchMarks] = useState({});
  const [showLiq, setShowLiq] = useState(false);
  const [showBookWalls, setShowBookWalls] = useState(false);
  const [showOverlayBox, setShowOverlayBox] = useState(false);
  const [showPriorDay, setShowPriorDay] = useState(false);
  const [showLiveLine, setShowLiveLine] = useState(false);
  const [showSetupLevels, setShowSetupLevels] = useState(false);
  const [showLongShort, setShowLongShort] = useState(false);
  const [showLiqOverlay, setShowLiqOverlay] = useState(false);
  const [overlayPreset, setOverlayPreset] = useState("clean");

  const applyOverlayPreset = (name) => {
    setOverlayPreset(name);
    if (name === "clean") {
      setShowPriorDay(false);
      setShowLiveLine(false);
      setShowSetupLevels(false);
      setShowLongShort(false);
      setShowBookWalls(false);
      setShowLiqOverlay(false);
    } else if (name === "intraday") {
      setShowPriorDay(true);
      setShowLiveLine(true);
      setShowSetupLevels(false);
      setShowLongShort(false);
      setShowBookWalls(false);
      setShowLiqOverlay(false);
    } else if (name === "scalp") {
      setShowPriorDay(false);
      setShowLiveLine(true);
      setShowSetupLevels(false);
      setShowLongShort(false);
      setShowBookWalls(true);
      setShowLiqOverlay(true);
    } else if (name === "structure") {
      setShowPriorDay(true);
      setShowLiveLine(true);
      setShowSetupLevels(true);
      setShowLongShort(true);
      setShowBookWalls(false);
      setShowLiqOverlay(false);
    }
  };

  const [book, setBook] = useState(null);
  const [bookStatus, setBookStatus] = useState("");
  const [showVsBtc, setShowVsBtc] = useState(false);
  const [vsBtc, setVsBtc] = useState(null);
  const [vsBtcStatus, setVsBtcStatus] = useState("");
  const [showFunding, setShowFunding] = useState(false);
  const [showSessions, setShowSessions] = useState(false);
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [showSetup, setShowSetup] = useState(false);
  const [setupMode, setSetupMode] = useState(function () {
    try {
      const m = localStorage.getItem("chart_desk_setup_mode");
      if (m === "strict" || m === "middle" || m === "normal") return m;
      // migrate old boolean key
      if (localStorage.getItem("chart_desk_setup_strict") === "1") return "strict";
      return "normal";
    } catch (e) {
      return "normal";
    }
  });

  const [scannerOn, setScannerOn] = useState(function () {
    try {
      return localStorage.getItem("chart_desk_scanner_on") === "1";
    } catch (e) {
      return false;
    }
  });
  const [showSetupLog, setShowSetupLog] = useState(false);
  const [setupLogFilter, setSetupLogFilter] = useState("hits"); // hits | all | miss | open
  const [setupLogShowOther, setSetupLogShowOther] = useState(false);
  const [scannerStatus, setScannerStatus] = useState("");
  const [setupLog, setSetupLog] = useState(function () {
    return loadSetupLog();
  });
  const scannerSeenRef = useRef({});
  const scannerMissCooldownRef = useRef({}); // symbol|side -> unix barTime of last miss
  // After first STRICT while outside PD, block more ARM/STRICT on that side until price re-enters day range
  const scannerBreakoutLockRef = useRef({}); // symbol|side -> { locked: true, dir: "high"|"low" }
  const setupLogRef = useRef([]);
  const scannerBarsRef = useRef(null);
  const scannerMetaRef = useRef({});
  const scannerTfBarsRef = useRef({ "15m": null, "1h": null });
  const scannerLastBarRef = useRef(null);
  const [replayOn, setReplayOn] = useState(false);
  const [replayIndex, setReplayIndex] = useState(0);
  const fullBarsRef = useRef([]);
  const [showMultiTf, setShowMultiTf] = useState(false);
  const [showCompare, setShowCompare] = useState(false);
  const [compareInput, setCompareInput] = useState("ETH-USD");
  const [compareSymbol, setCompareSymbol] = useState("ETHUSDT");
  const [compareBars, setCompareBars] = useState([]);
  const [compareStatus, setCompareStatus] = useState("");
  const [compareDrawings, setCompareDrawings] = useState([]);
  const [compareTrendDraft, setCompareTrendDraft] = useState(null);
  const [paneFocus, setPaneFocus] = useState("main"); // main | compare | p0|p1|p2|p3
  const [wsOn, setWsOn] = useState(false);
  const [wsLayout, setWsLayout] = useState(2); // 2 | 4
  const [wsPanes, setWsPanes] = useState([
    { id: "p0", symbol: "BTCUSDT", interval: "15m" },
    { id: "p1", symbol: "ETHUSDT", interval: "15m" },
    { id: "p2", symbol: "SOLUSDT", interval: "1h" },
    { id: "p3", symbol: "BTCUSDT", interval: "4h" },
  ]);
  const [wsBars, setWsBars] = useState({});
  const [wsStatus, setWsStatus] = useState({});
  const [wsDrawings, setWsDrawings] = useState({});
  const [wsDrafts, setWsDrafts] = useState({});
  const [multiBarsA, setMultiBarsA] = useState([]);
  const [multiBarsB, setMultiBarsB] = useState([]);
  const [multiLabelA, setMultiLabelA] = useState("");
  const [multiLabelB, setMultiLabelB] = useState("");
  const [multiStatus, setMultiStatus] = useState("");
  const showMultiTfRef = useRef(false);
  const multiPairRef = useRef(["1h", "4h"]);
  useEffect(() => {
    showMultiTfRef.current = showMultiTf;
  }, [showMultiTf]);
  useEffect(() => {
    multiPairRef.current = companionIntervals(interval);
  }, [interval]);
  const [marketCtx, setMarketCtx] = useState(null);
  const [marketCtxStatus, setMarketCtxStatus] = useState("");
  const [funding, setFunding] = useState(null);
  const [fundingStatus, setFundingStatus] = useState("");
  const [alertsOn, setAlertsOn] = useState(() => {
    try {
      return localStorage.getItem("chart_desk_alerts_on") === "1";
    } catch {
      return false;
    }
  });
  const [alertsRespectMacro, setAlertsRespectMacro] = useState(() => {
    try {
      return localStorage.getItem("chart_desk_alerts_macro") !== "0";
    } catch {
      return true;
    }
  });
  const [alertLog, setAlertLog] = useState([]);
  const [alertPanelOpen, setAlertPanelOpen] = useState(false);
  const [alertFlash, setAlertFlash] = useState(false);
  const alertFlashTimer = useRef(null);
  const lastPriceRef = useRef(null);
  const firedRef = useRef({});

  useEffect(() => {
    try {
      localStorage.setItem("chart_desk_watchlist", JSON.stringify(watchlist));
    } catch {}
  }, [watchlist]);

  

    // Watchlist marks: public spot only (NO CoinGecko/enrich) — saves API quota
  useEffect(function () {
    if (!watchlist.length) return undefined;
    let cancelled = false;
    const run = async function () {
      const next = {};
      for (let i = 0; i < watchlist.length; i++) {
        if (cancelled) return;
        const sym = watchlist[i];
        let mark = null;
        try {
          mark = await fetchSpotMark(sym);
        } catch (_) {}
        if (mark) next[sym] = mark;
        await new Promise(function (r) {
          window.setTimeout(r, 400);
        });
      }
      if (!cancelled && Object.keys(next).length) {
        setWatchMarks(function (prev) {
          return Object.assign({}, prev, next);
        });
      }
    };
    run();
    // 3 minutes — prices only, not regime
    const timer = window.setInterval(run, 180 * 1000);
    return function () {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [watchlist]);


  useEffect(() => {
    try {
      localStorage.setItem("chart_desk_alerts_on", alertsOn ? "1" : "0");
    } catch {}
  }, [alertsOn]);

  useEffect(function () {
    try {
      localStorage.setItem("chart_desk_setup_mode", setupMode);
    } catch (e) {}
  }, [setupMode]);

  useEffect(function () {
    try {
      localStorage.setItem("chart_desk_scanner_on", scannerOn ? "1" : "0");
    } catch (e) {}
  }, [scannerOn]);

  useEffect(function () {
    // New chart context → allow fresh setup keys
    scannerSeenRef.current = {};
  }, [symbol, interval]);

  // Dual scanner feeds: always keep 15m + 1H bars for current symbol
  // IMPORTANT: do NOT depend on `bars` — live ticks would restart this effect every trade
  useEffect(function () {
    if (!scannerOn || !symbol) return undefined;
    let cancelled = false;
    async function loadTf(tfId) {
      try {
        const meta = INTERVALS.find(function (i) {
          return i.id === tfId;
        });
        const binanceInterval = (meta && meta.binance) || tfId;
        const res = await fetchOHLCV(symbol, binanceInterval, 500);
        if (cancelled) return;
        scannerTfBarsRef.current[tfId] = res.bars || [];
      } catch (e) {
        /* keep prior cache */
      }
    }
    function refresh() {
      const liveBars = scannerBarsRef.current;
      // Prefer live main chart bars when TF matches
      if (interval === "15m" && liveBars && liveBars.length) {
        scannerTfBarsRef.current["15m"] = liveBars;
      }
      if (interval === "1h" && liveBars && liveBars.length) {
        scannerTfBarsRef.current["1h"] = liveBars;
      }
      // REST refresh both TFs on a fixed cadence (not every tick)
      loadTf("15m");
      loadTf("1h");
    }
    refresh();
    const t = window.setInterval(refresh, 20000);
    return function () {
      cancelled = true;
      window.clearInterval(t);
    };
  }, [scannerOn, symbol, interval]);

  // Keep 15m/1h scanner cache pointed at live bars between REST refreshes
  useEffect(function () {
    if (!scannerOn) return;
    if (interval === "15m" && bars && bars.length) {
      scannerTfBarsRef.current["15m"] = bars;
    }
    if (interval === "1h" && bars && bars.length) {
      scannerTfBarsRef.current["1h"] = bars;
    }
  }, [scannerOn, interval, bars]);


  useEffect(function () {
    scannerBarsRef.current = bars;
    scannerMetaRef.current = {
      symbol: symbol,
      interval: interval,
      alignInfo: alignInfo,
      funding: funding,
      marketCtx: marketCtx,
    };
  }, [bars, symbol, interval, alignInfo, funding, marketCtx]);

  useEffect(function () {
    setupLogRef.current = setupLog || [];
    saveSetupLog(setupLog);
  }, [setupLog]);

  useEffect(() => {
    try {
      localStorage.setItem(
        "chart_desk_alerts_macro",
        alertsRespectMacro ? "1" : "0"
      );
    } catch {}
  }, [alertsRespectMacro]);

  const addToWatchlist = () => {
    const sym = symbol;
    if (!sym) return;
    setWatchlist((prev) => {
      if (prev.includes(sym)) return prev;
      return prev.concat([sym]).slice(-30); // cap 30
    });
  };

  const removeFromWatchlist = (sym) => {
    setWatchlist((prev) => prev.filter((s) => s !== sym));
  };

  const openWatchSymbol = (sym) => {
    const next = normalizeSymbol(sym);
    setSymbol(next);
    setSymbolInput(displaySymbol(next));
    setShowWatch(false);
  };
  const [showIndBox, setShowIndBox] = useState(false);
  const [showSma50, setShowSma50] = useState(true);
  const [showSma200, setShowSma200] = useState(false);
  const [showEma9, setShowEma9] = useState(false);
  const [showEma21, setShowEma21] = useState(false);
  const [showEma50, setShowEma50] = useState(false);
  const [showBb, setShowBb] = useState(false);
  const [showVwap, setShowVwap] = useState(false);
  const [showRsi, setShowRsi] = useState(true);
  const [showMacd, setShowMacd] = useState(false);
  const [showStoch, setShowStoch] = useState(false);
  const [showAtr, setShowAtr] = useState(false);

  const [drawTool, setDrawTool] = useState("none");
  const [drawings, setDrawings] = useState(() => {
    if (initial.drawingsFromUrl && initial.drawingsFromUrl.length) {
      return initial.drawingsFromUrl;
    }
    try {
      const saved = localStorage.getItem(`chart_desk_drawings_${initial.symbol}`);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [shareHint, setShareHint] = useState("");
  const [trendDraft, setTrendDraft] = useState(null);
  const [fitNonce, setFitNonce] = useState(0);
  const [showPalette, setShowPalette] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [drawTemplates, setDrawTemplates] = useState(() => loadDrawTemplates());
  const paletteInputRef = useRef(null);

  const drawingsSymbolRef = useRef(symbol);
  useEffect(() => {
    // On symbol change, skip saving prior chart's drawings into the new symbol key
    if (drawingsSymbolRef.current !== symbol) {
      drawingsSymbolRef.current = symbol;
      try {
        writeParams(symbol, interval, drawings);
      } catch {}
      return;
    }
    try {
      localStorage.setItem("chart_desk_drawings_" + symbol, JSON.stringify(drawings));
    } catch {}
    try {
      writeParams(symbol, interval, drawings);
    } catch {}
  }, [drawings, symbol, interval]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("chart_desk_drawings_" + symbol);
      setDrawings(saved ? JSON.parse(saved) : []);
    } catch {
      setDrawings([]);
    }
    setTrendDraft(null);
  }, [symbol]);

  // Restore per-symbol layout (TF, overlays, panes)
  useEffect(() => {
    const lay = loadSymbolLayout(symbol);
    if (!lay || typeof lay !== "object") return;
    try {
      if (lay.interval && INTERVALS.some((i) => i.id === lay.interval)) {
        setInterval(lay.interval);
      }
      if (lay.overlayPreset) setOverlayPreset(lay.overlayPreset);
      if (typeof lay.showPriorDay === "boolean") setShowPriorDay(lay.showPriorDay);
      if (typeof lay.showLiveLine === "boolean") setShowLiveLine(lay.showLiveLine);
      if (typeof lay.showSetupLevels === "boolean") setShowSetupLevels(lay.showSetupLevels);
      if (typeof lay.showLongShort === "boolean") setShowLongShort(lay.showLongShort);
      if (typeof lay.showBookWalls === "boolean") setShowBookWalls(lay.showBookWalls);
      if (typeof lay.showLiqOverlay === "boolean") setShowLiqOverlay(lay.showLiqOverlay);
      if (typeof lay.showMultiTf === "boolean") setShowMultiTf(lay.showMultiTf);
      if (typeof lay.showCompare === "boolean") setShowCompare(lay.showCompare);
      if (lay.compareSymbol) {
        setCompareSymbol(lay.compareSymbol);
        setCompareInput(displaySymbol(lay.compareSymbol));
      }
      if (typeof lay.showSma50 === "boolean") setShowSma50(lay.showSma50);
      if (typeof lay.showSma200 === "boolean") setShowSma200(lay.showSma200);
      if (typeof lay.showEma9 === "boolean") setShowEma9(lay.showEma9);
      if (typeof lay.showEma21 === "boolean") setShowEma21(lay.showEma21);
      if (typeof lay.showEma50 === "boolean") setShowEma50(lay.showEma50);
      if (typeof lay.showBb === "boolean") setShowBb(lay.showBb);
      if (typeof lay.showVwap === "boolean") setShowVwap(lay.showVwap);
      if (typeof lay.showRsi === "boolean") setShowRsi(lay.showRsi);
      if (typeof lay.showMacd === "boolean") setShowMacd(lay.showMacd);
      if (typeof lay.showStoch === "boolean") setShowStoch(lay.showStoch);
      if (typeof lay.showAtr === "boolean") setShowAtr(lay.showAtr);
    } catch (_) {}
  }, [symbol]);

  useEffect(() => {
    const t = window.setTimeout(function () {
      saveSymbolLayout(symbol, {
        interval: interval,
        overlayPreset: overlayPreset,
        showPriorDay: showPriorDay,
        showLiveLine: showLiveLine,
        showSetupLevels: showSetupLevels,
        showLongShort: showLongShort,
        showBookWalls: showBookWalls,
        showLiqOverlay: showLiqOverlay,
        showMultiTf: showMultiTf,
        showCompare: showCompare,
        compareSymbol: compareSymbol,
        showSma50: showSma50,
        showSma200: showSma200,
        showEma9: showEma9,
        showEma21: showEma21,
        showEma50: showEma50,
        showBb: showBb,
        showVwap: showVwap,
        showRsi: showRsi,
        showMacd: showMacd,
        showStoch: showStoch,
        showAtr: showAtr,
      });
    }, 400);
    return () => window.clearTimeout(t);
  }, [
    symbol,
    interval,
    overlayPreset,
    showPriorDay,
    showLiveLine,
    showSetupLevels,
    showLongShort,
    showBookWalls,
    showLiqOverlay,
    showMultiTf,
    showCompare,
    compareSymbol,
    showSma50,
    showSma200,
    showEma9,
    showEma21,
    showEma50,
    showBb,
    showVwap,
    showRsi,
    showMacd,
    showStoch,
    showAtr,
  ]);




  // Per-symbol drawings for compare workspace
  useEffect(() => {
    if (!showCompare) return;
    try {
      const saved = localStorage.getItem("chart_desk_drawings_" + compareSymbol);
      setCompareDrawings(saved ? JSON.parse(saved) : []);
    } catch {
      setCompareDrawings([]);
    }
    setCompareTrendDraft(null);
  }, [compareSymbol, showCompare]);

  useEffect(() => {
    if (!showCompare || !compareSymbol) return;
    try {
      localStorage.setItem(
        "chart_desk_drawings_" + compareSymbol,
        JSON.stringify(compareDrawings)
      );
    } catch {}
  }, [compareDrawings, compareSymbol, showCompare]);


  // Keep workspace pane 0 aligned with main chart symbol/TF
  useEffect(() => {
    setWsPanes((prev) => {
      if (!prev.length) return prev;
      if (prev[0].symbol === symbol && prev[0].interval === interval) return prev;
      const next = prev.slice();
      next[0] = { ...next[0], symbol: symbol, interval: interval };
      return next;
    });
  }, [symbol, interval]);

  // Load drawings for workspace panes
  useEffect(() => {
    if (!wsOn) return;
    const n = wsLayout === 4 ? 4 : 2;
    setWsDrawings((prev) => {
      const out = { ...prev };
      for (let i = 0; i < n; i++) {
        const p = wsPanes[i];
        if (!p) continue;
        const key = p.symbol + "_" + p.interval;
        if (out[p.id] != null) continue;
        try {
          const saved = localStorage.getItem("chart_desk_drawings_" + p.symbol);
          out[p.id] = saved ? JSON.parse(saved) : [];
        } catch {
          out[p.id] = [];
        }
      }
      return out;
    });
  }, [wsOn, wsLayout, wsPanes]);

  // Persist focused workspace pane drawings when they change
  useEffect(() => {
    if (!wsOn || !String(paneFocus).startsWith("p")) return;
    const p = wsPanes.find((x) => x.id === paneFocus);
    const drawings = wsDrawings[paneFocus];
    if (!p || !drawings) return;
    try {
      localStorage.setItem(
        "chart_desk_drawings_" + p.symbol,
        JSON.stringify(drawings)
      );
    } catch {}
  }, [wsDrawings, paneFocus, wsOn, wsPanes]);


  // Pane 0 (main-linked) shares drawings with the main chart
  useEffect(() => {
    if (!wsOn) return;
    setWsDrawings((prev) => {
      const cur = prev.p0;
      // Avoid loop: only update if different length/ids
      const mainIds = (drawings || []).map((d) => d.id).join(",");
      const curIds = (cur || []).map((d) => d.id).join(",");
      if (mainIds === curIds) return prev;
      return Object.assign({}, prev, { p0: drawings.slice() });
    });
  }, [drawings, wsOn]);


  const wsPaneKey = (wsPanes || [])
    .slice(0, wsLayout === 4 ? 4 : 2)
    .map(function (p) {
      return p.id + ":" + p.symbol + ":" + p.interval;
    })
    .join("|");

  // Fetch OHLCV for each visible workspace pane
  useEffect(() => {
    if (!wsOn) return undefined;
    let cancelled = false;
    const n = wsLayout === 4 ? 4 : 2;
    const active = wsPanes.slice(0, n);

    const loadOne = async (p) => {
      try {
        const binanceInterval =
          (INTERVALS.find((i) => i.id === p.interval) || {}).binance || "1d";
        const res = await fetchOHLCV(p.symbol, binanceInterval, 500);
        if (cancelled) return;
        setWsBars((prev) => ({ ...prev, [p.id]: res.bars || [] }));
        setWsStatus((prev) => ({
          ...prev,
          [p.id]: (res.source || "ok") + " · " + displaySymbol(p.symbol),
        }));
      } catch (e) {
        if (!cancelled) {
          setWsStatus((prev) => ({
            ...prev,
            [p.id]: e.message || "Load failed",
          }));
        }
      }
    };

    active.forEach(loadOne);
    const timer = window.setInterval(function () {
      active.forEach(loadOne);
    }, 45 * 1000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [wsOn, wsLayout, wsPaneKey]);



  // Order book liquidity panel — only while open; never touches chart bars
  useEffect(() => {
    if (!showLiq && !showBookWalls && !showLiqOverlay) return undefined;
    let cancelled = false;
    let timer = null;

    const run = async () => {
      if (cancelled) return;
      try {
        const data = await fetchOrderBook(symbol);
        if (cancelled) return;
        setBook(data);
        setBookStatus((data.source || "book") + " · " + new Date().toLocaleTimeString());
      } catch (e) {
        if (!cancelled) {
          setBookStatus(e.message || "Book unavailable");
        }
      }
    };

    run();
    timer = window.setInterval(function () {
      run();
    }, 15 * 1000);

    return () => {
      cancelled = true;
      if (timer != null) window.clearInterval(timer);
    };
  }, [symbol, showLiq, showBookWalls, showLiqOverlay]);


  // Price alerts on horizontal drawings — uses live last price; never mutates bars




  // vs BTC — fetch BTC same TF; compare to chart bars (does not clear chart)
  useEffect(() => {
    if (!showVsBtc) return undefined;

    if (isBtcSymbol(symbol)) {
      setVsBtc(null);
      setVsBtcStatus("This chart is already BTC");
      return undefined;
    }

    let cancelled = false;
    setVsBtcStatus("Loading BTC…");

    (async () => {
      try {
        const binanceInterval =
          (INTERVALS.find((i) => i.id === interval) || {}).binance || "1d";
        const btcRes = await fetchOHLCV("BTCUSDT", binanceInterval, 500);
        if (cancelled) return;

        let assetBars = bars;
        if (!assetBars || assetBars.length < 2) {
          const assetRes = await fetchOHLCV(symbol, binanceInterval, 500);
          if (cancelled) return;
          assetBars = assetRes.bars;
        }

        const stats = vsBtcStats(assetBars, btcRes.bars);
        if (cancelled) return;
        if (!stats) {
          setVsBtc(null);
          setVsBtcStatus("No overlapping candles with BTC");
          return;
        }
        setVsBtc(stats);
        setVsBtcStatus(
          (btcRes.source || "exchange") + " · " + stats.points + " matched bars"
        );
      } catch (e) {
        if (!cancelled) {
          setVsBtc(null);
          setVsBtcStatus(e.message || "Failed to load BTC");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [showVsBtc, symbol, interval, bars]);

  // Funding rate panel — public futures APIs; never touches chart bars
  useEffect(() => {
    if (!showFunding && !scannerOn) return undefined;
    let cancelled = false;
    let timer = null;

    const run = async (isInitial) => {
      if (cancelled) return;
      if (isInitial) setFundingStatus("Loading funding...");
      try {
        const data = await fetchFundingRate(symbol);
        if (cancelled) return;
        setFunding(data);
        setFundingStatus(data.source + " · " + new Date().toLocaleTimeString());
      } catch (e) {
        if (!cancelled) {
          setFunding(null);
          setFundingStatus(e.message || "Funding unavailable");
        }
      }
    };

    run(true);
    timer = window.setInterval(function () {
      run(false);
    }, 60 * 1000);

    return () => {
      cancelled = true;
      if (timer != null) window.clearInterval(timer);
    };
  }, [showFunding, scannerOn, symbol]);

  // Market context — CoinGecko/FRED via /api/enrich. Slow poll to protect monthly quota.
  useEffect(() => {
    if (!showAnalysis && !showSetup && !scannerOn) return undefined;
    let cancelled = false;
    const load = async function (isInitial) {
      if (cancelled) return;
      if (isInitial) setMarketCtxStatus("Loading market context...");
      try {
        const ctx = await fetchMarketContext(symbol);
        if (cancelled) return;
        setMarketCtx(ctx);
        setMarketCtxStatus(
          ((ctx.source && ctx.source.length && ctx.source.join(" + ")) ||
            "Limited data") +
            " · " +
            new Date().toLocaleTimeString()
        );
      } catch (e) {
        if (!cancelled) {
          setMarketCtxStatus(e.message || "Context unavailable");
        }
      }
    };
    load(true);
    // Regime does not need 45s updates — 15 minutes is enough
    const timer = window.setInterval(function () {
      load(false);
    }, 15 * 60 * 1000);
    return function () {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [showAnalysis, showSetup, scannerOn, symbol]);

  useEffect(() => {
    if (!showMultiTf) return undefined;
    let cancelled = false;
    let pollTimer = null;
    const pair = companionIntervals(interval);
    setMultiLabelA(pair[0].toUpperCase());
    setMultiLabelB(pair[1].toUpperCase());

    const loadSide = async (isInitial) => {
      if (cancelled) return;
      if (isInitial) setMultiStatus("Loading " + pair[0] + " / " + pair[1] + "...");
      try {
        const ia = INTERVALS.find((i) => i.id === pair[0]);
        const ib = INTERVALS.find((i) => i.id === pair[1]);
        const [ra, rb] = await Promise.all([
          fetchOHLCV(symbol, (ia && ia.binance) || pair[0], 300),
          fetchOHLCV(symbol, (ib && ib.binance) || pair[1], 300),
        ]);
        if (cancelled) return;
        setMultiBarsA(ra.bars || []);
        setMultiBarsB(rb.bars || []);
        setMultiStatus("live");
      } catch (e) {
        if (!cancelled && isInitial) {
          setMultiBarsA([]);
          setMultiBarsB([]);
          setMultiStatus(e.message || "Multi-TF load failed");
        }
      }
    };

    loadSide(true);
    // REST refresh keeps side panes honest; tape also patches last bar when on Coinbase
    pollTimer = window.setInterval(function () {
      loadSide(false);
    }, 30 * 1000);

    return () => {
      cancelled = true;
      if (pollTimer != null) window.clearInterval(pollTimer);
    };
  }, [showMultiTf, symbol, interval]);

  // Multi-asset compare pane — same interval, second symbol
  useEffect(() => {

    // Public feeds require ProChart login (client-side gate).
    if (!isPublicModeUnlocked()) {
      setLiveState("Login required");
      return undefined;
    }


    if (!showCompare) return undefined;
    let cancelled = false;
    let poll = null;
    setCompareStatus("Loading " + displaySymbol(compareSymbol) + "...");

    const load = async (initial) => {
      if (cancelled) return;
      try {
        const binanceInterval =
          (INTERVALS.find((i) => i.id === interval) || {}).binance || "1d";
        const res = await fetchOHLCV(compareSymbol, binanceInterval, 500);
        if (cancelled) return;
        setCompareBars(res.bars || []);
        setCompareStatus(
          displaySymbol(compareSymbol) + " · " + (res.source || "ok")
        );
      } catch (e) {
        if (!cancelled && initial) {
          setCompareBars([]);
          setCompareStatus(e.message || "Compare load failed");
        }
      }
    };

    load(true);
    poll = window.setInterval(function () {
      load(false);
    }, 30 * 1000);

    return () => {
      cancelled = true;
      if (poll != null) window.clearInterval(poll);
    };
  }, [showCompare, compareSymbol, interval]);











  const load = useCallback(async (sym, tf) => {
    setStatus("Loading…");
    setError("");
    setTrendDraft(null);
    setDrawTool("none");
    try {
      const saved = localStorage.getItem(`chart_desk_drawings_${sym}`);
      setDrawings(saved ? JSON.parse(saved) : []);
    } catch {
      setDrawings([]);
    }

    try {
      const binanceInterval = INTERVALS.find((i) => i.id === tf)?.binance || "1d";
      const { bars: data, source } = await fetchOHLCV(sym, binanceInterval, 500);
      setBars(data);
      setDataSource(source);
      writeParams(sym, tf, undefined);
      const last = data[data.length - 1];
      const prev = data[data.length - 2];
      const chg = prev ? ((last.close / prev.close - 1) * 100).toFixed(2) : "0.00";
      const sign = Number(chg) >= 0 ? "+" : "";
      setStatus(`${displaySymbol(sym)} · ${tf.toUpperCase()} · last ${last.close} (${sign}${chg}%)`);
    } catch (e) {
      setBars([]);
      setError(e.message || String(e));
      setStatus("Failed to load");
    }
  }, []);

  useEffect(() => {
    load(symbol, interval);
  }, [symbol, interval, load]);


  // Multi-TF alignment badge (15m / 1H / 4H). Independent of main chart bars.
  // Failures never clear the chart — only update the badge.
  // NOTE: chart timeframe state is also named setInterval — always use window.setInterval here.
  useEffect(() => {
    let cancelled = false;
    let timer = null;

    const run = async (isInitial) => {
      if (cancelled) return;
      if (isInitial) {
        setAlignInfo({ label: "TF …", title: "Loading 15m / 1H / 4H bias", tone: "muted" });
      }
      try {
        const [r15, r1h, r4h] = await Promise.all([
          fetchOHLCV(symbol, "15m", 80).catch(() => null),
          fetchOHLCV(symbol, "1h", 80).catch(() => null),
          fetchOHLCV(symbol, "4h", 80).catch(() => null),
        ]);
        if (cancelled) return;
        const b15 = r15 && r15.bars ? tfBias(r15.bars) : null;
        const b1h = r1h && r1h.bars ? tfBias(r1h.bars) : null;
        const b4h = r4h && r4h.bars ? tfBias(r4h.bars) : null;
        const summary = alignmentSummary(b15, b1h, b4h);
        const when = new Date().toLocaleTimeString();
        setAlignInfo({
          ...summary,
          title: (summary.title || "") + " · refreshed " + when,
        });
      } catch (_) {
        if (!cancelled && isInitial) {
          setAlignInfo({ label: "TF —", title: "Alignment unavailable", tone: "muted" });
        }
      }
    };

    run(true);
    // 60s so you can verify; still light on free APIs (3 small requests/min)
    timer = window.setInterval(function () {
      run(false);
    }, 60 * 1000);

    return () => {
      cancelled = true;
      if (timer != null) window.clearInterval(timer);
    };
  }, [symbol]);


  // Real-time WebSocket updates (Coinbase ticker primary, Binance.US kline fallback)
  useEffect(() => {
    if (!bars.length) return undefined;

    let ws = null;
    let reconnectTimer = null;
    let heartbeatTimer = null;
    let isCancelled = false;
    let attempt = 0;

    const clearTimers = () => {
      if (reconnectTimer != null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (heartbeatTimer != null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const closeWs = () => {
      if (!ws) return;
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (
          ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING
        ) {
          ws.close();
        }
      } catch (_) {}
      ws = null;
    };

    const scheduleReconnect = (connectFn) => {
      if (isCancelled) return;
      clearTimers();
      const delay = Math.min(10000, 1000 * Math.pow(1.6, attempt));
      attempt += 1;
      setLiveState("Reconnecting…");
      reconnectTimer = window.setTimeout(function () {
        connectFn();
      }, delay);
    };

    let pendingTrade = null;
    let tradeRaf = null;

    const flushTrade = () => {
      tradeRaf = null;
      const t = pendingTrade;
      pendingTrade = null;
      if (!t) return;
      const price = t.price;
      const tradeSize = t.tradeSize;
      const tradeTime = t.tradeTime;
      const bucketSec = INTERVAL_SECONDS[interval] || 86400;
      const candleStart = Math.floor(tradeTime / bucketSec) * bucketSec;

      setBars((prevBars) => {
        return applyLiveTrade(prevBars, price, tradeSize, tradeTime, bucketSec);
      });

      if (showMultiTfRef.current) {
        const pair = multiPairRef.current || [];
        const secA = INTERVAL_SECONDS[pair[0]] || 3600;
        const secB = INTERVAL_SECONDS[pair[1]] || 14400;
        setMultiBarsA((prev) =>
          applyLiveTrade(prev, price, tradeSize, tradeTime, secA)
        );
        setMultiBarsB((prev) =>
          applyLiveTrade(prev, price, tradeSize, tradeTime, secB)
        );
      }
    };

    const applyCoinbaseTrade = (price, tradeSize, tradeTime) => {
      // Coalesce many ticks into one React update per animation frame
      if (pendingTrade) {
        pendingTrade.price = price;
        pendingTrade.tradeSize = (pendingTrade.tradeSize || 0) + (tradeSize || 0);
        pendingTrade.tradeTime = tradeTime;
      } else {
        pendingTrade = { price: price, tradeSize: tradeSize || 0, tradeTime: tradeTime };
      }
      if (tradeRaf == null) {
        tradeRaf = window.requestAnimationFrame(flushTrade);
      }
    };

    const connectCoinbase = () => {
      if (isCancelled) return;
      closeWs();
      setLiveState("Connecting…");
      setLiveLagMs(null);
      lagSamplesRef.current = [];
      const product = toCoinbaseProduct(symbol);

      try {
        ws = new WebSocket("wss://ws-feed.exchange.coinbase.com");
      } catch (_) {
        scheduleReconnect(connectCoinbase);
        return;
      }

      ws.onopen = () => {
        if (isCancelled) return;
        attempt = 0;
        try {
          ws.send(
            JSON.stringify({
              type: "subscribe",
              product_ids: [product],
              channels: ["ticker"],
            })
          );
        } catch (_) {}
        setLiveState("● LIVE (Coinbase)");
        // Coinbase may drop idle sockets; lightweight heartbeat subscribe refresh
        heartbeatTimer = window.setInterval(function () {
          if (!ws || ws.readyState !== WebSocket.OPEN) return;
          try {
            ws.send(
              JSON.stringify({
                type: "subscribe",
                product_ids: [product],
                channels: ["ticker"],
              })
            );
          } catch (_) {}
        }, 25000);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type !== "ticker" || !msg.price) return;
          const price = parseFloat(msg.price);
          if (!Number.isFinite(price)) return;
          const tradeSize = parseFloat(msg.last_size || 0) || 0;
          const exchMs = msg.time ? new Date(msg.time).getTime() : NaN;
          const tradeTime = Number.isFinite(exchMs)
            ? Math.floor(exchMs / 1000)
            : Math.floor(Date.now() / 1000);
          if (Number.isFinite(exchMs)) {
            const est = estimateFeedLagMs(exchMs, lagSamplesRef);
            if (est) {
              const now = Date.now();
              // UI at most ~4Hz — avoids render spam; value is rolling estimate
              if (now - lagUiAtRef.current > 250) {
                lagUiAtRef.current = now;
                setLiveLagMs(est.net);
              }
            }
          }
          applyCoinbaseTrade(price, tradeSize, tradeTime);
        } catch (_) {}
      };

      ws.onerror = () => {
        if (!isCancelled) setLiveState("Reconnecting…");
      };

      ws.onclose = () => {
        clearTimers();
        if (!isCancelled) scheduleReconnect(connectCoinbase);
      };
    };

    const connectBinance = () => {
      if (isCancelled) return;
      closeWs();
      setLiveState("Connecting…");
      const binanceInterval =
        (INTERVALS.find((i) => i.id === interval) || {}).binance || "1d";
      const streamSym = String(symbol || "BTCUSDT")
        .toUpperCase()
        .replace("-USD", "USDT")
        .replace("-USDT", "USDT")
        .toLowerCase();
      const streamName = streamSym + "@kline_" + binanceInterval;

      try {
        ws = new WebSocket(
          "wss://stream.binance.us:9443/ws/" + streamName
        );
      } catch (_) {
        scheduleReconnect(connectBinance);
        return;
      }

      ws.onopen = () => {
        if (isCancelled) return;
        attempt = 0;
        setLiveState("● LIVE (Binance.US)");
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (!msg.k) return;
          const k = msg.k;
          const liveBar = {
            time: Math.floor(k.t / 1000),
            open: parseFloat(k.o),
            high: parseFloat(k.h),
            low: parseFloat(k.l),
            close: parseFloat(k.c),
            volume: parseFloat(k.v),
          };
          if (!Number.isFinite(liveBar.close)) return;
          try {
            const evtMs = Number(k.T || k.E || liveBar.time * 1000);
            if (Number.isFinite(evtMs)) {
              const est = estimateFeedLagMs(evtMs, lagSamplesRef);
              if (est) {
                const now = Date.now();
                if (now - lagUiAtRef.current > 250) {
                  lagUiAtRef.current = now;
                  setLiveLagMs(est.net);
                }
              }
            }
          } catch (_) {}

          setBars((prevBars) => {
            if (!prevBars.length) return prevBars;
            const lastBar = prevBars[prevBars.length - 1];
            if (lastBar.time === liveBar.time) {
              const updated = prevBars.slice();
              updated[updated.length - 1] = liveBar;
              return updated;
            }
            if (liveBar.time > lastBar.time) {
              // Use shared gap logic (no slice(1) drift)
              return applyLiveTrade(
                prevBars,
                liveBar.close,
                liveBar.volume || 0,
                liveBar.time,
                INTERVAL_SECONDS[interval] || 86400
              );
            }
            return prevBars;
          });

          if (showMultiTfRef.current) {
            const pair = multiPairRef.current || [];
            const secA = INTERVAL_SECONDS[pair[0]] || 3600;
            const secB = INTERVAL_SECONDS[pair[1]] || 14400;
            setMultiBarsA((prev) =>
              applyLiveTrade(prev, liveBar.close, 0, liveBar.time, secA)
            );
            setMultiBarsB((prev) =>
              applyLiveTrade(prev, liveBar.close, 0, liveBar.time, secB)
            );
          }
        } catch (_) {}
      };

      ws.onerror = () => {
        if (!isCancelled) setLiveState("Reconnecting…");
      };

      ws.onclose = () => {
        if (!isCancelled) scheduleReconnect(connectBinance);
      };
    };

    if (dataSource === "coinbase") {
      connectCoinbase();
    } else {
      connectBinance();
    }

    // Periodic REST resync — stops live candles from drifting after long sessions / tab sleep
    let resyncTimer = null;
    const RESYNC_MS = 120 * 1000; // 2 minutes
    const doResync = async function () {
      if (isCancelled) return;
      try {
        const binanceInterval =
          (INTERVALS.find(function (i) {
            return i.id === interval;
          }) || {}).binance || "1d";
        const res = await fetchOHLCV(symbol, binanceInterval, 500);
        if (isCancelled || !res || !res.bars || !res.bars.length) return;
        setBars(function (prev) {
          return mergeResyncBars(res.bars, prev);
        });
        if (res.source) setDataSource(res.source);
      } catch (_) {
        // soft fail — keep live stream
      }
    };
    resyncTimer = window.setInterval(doResync, RESYNC_MS);
    // Also resync when tab becomes visible again (common cause of misaligned candles)
    const onVis = function () {
      if (document.visibilityState === "visible") doResync();
    };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      isCancelled = true;
      clearTimers();
      closeWs();
      if (resyncTimer != null) {
        try {
          window.clearInterval(resyncTimer);
        } catch (_) {}
        resyncTimer = null;
      }
      try {
        document.removeEventListener("visibilitychange", onVis);
      } catch (_) {}
      if (tradeRaf != null) {
        try {
          window.cancelAnimationFrame(tradeRaf);
        } catch (_) {}
        tradeRaf = null;
      }
      pendingTrade = null;
    };
  }, [symbol, interval, dataSource, bars.length > 0]);



  const onSubmit = (e) => {
    e.preventDefault();
    const next = normalizeSymbol(symbolInput);
    setSymbol(next);
    setSymbolInput(displaySymbol(next));
  };


  // Keyboard shortcuts (ignore when typing in inputs)
  useEffect(() => {
    const onKey = (e) => {
      // Command palette: Ctrl+K / Cmd+K always available
      if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        setShowPalette(function (v) {
          return !v;
        });
        setPaletteQuery("");
        setPaletteIndex(0);
        return;
      }

      if (showPalette) {
        if (e.key === "Escape") {
          e.preventDefault();
          setShowPalette(false);
          return;
        }
        return; // let palette handle arrows/enter in its own handler
      }

      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || (e.target && e.target.isContentEditable)) return;

      if (e.key === "Escape") {
        setDrawTool("none");
        setTrendDraft(null);
        setCompareTrendDraft(null);
        setShowIndBox(false);
        setShowOverlayBox(false);
        setShowWatch(false);
        setShowSetup(false);
        setShowAnalysis(false);
        return;
      }
      if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        setFitNonce((n) => n + 1);
        return;
      }
      if (e.key >= "1" && e.key <= "7") {
        const idx = parseInt(e.key, 10) - 1;
        if (INTERVALS[idx]) {
          e.preventDefault();
          setInterval(INTERVALS[idx].id);
        }
        return;
      }
      if (e.key === "a" || e.key === "A") {
        e.preventDefault();
        setAlertsOn((v) => !v);
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showPalette]);



  const updateWsPane = (id, patch) => {
    setWsPanes((prev) =>
      prev.map((p) => (p.id === id ? { ...p, ...patch } : p))
    );
    // If editing main-linked pane, push to global symbol/interval
    if (id === "p0") {
      if (patch.symbol) {
        setSymbol(patch.symbol);
        setSymbolInput(displaySymbol(patch.symbol));
      }
      if (patch.interval) setInterval(patch.interval);
    }
  };


  const getFocusedDrawings = useCallback(() => {
    if (wsOn && String(paneFocus).startsWith("p")) {
      if (paneFocus === "p0") return drawings || [];
      return wsDrawings[paneFocus] || [];
    }
    if (showCompare && paneFocus === "compare") return compareDrawings || [];
    return drawings || [];
  }, [wsOn, paneFocus, drawings, wsDrawings, showCompare, compareDrawings]);

  const setFocusedDrawings = useCallback(
    (updater) => {
      const apply = (prev) =>
        typeof updater === "function" ? updater(prev || []) : updater || [];
      if (wsOn && String(paneFocus).startsWith("p")) {
        if (paneFocus === "p0") {
          setDrawings(apply);
          return;
        }
        setWsDrawings((prev) => {
          const next = apply(prev[paneFocus] || []);
          return Object.assign({}, prev, { [paneFocus]: next });
        });
        return;
      }
      if (showCompare && paneFocus === "compare") {
        setCompareDrawings(apply);
        return;
      }
      setDrawings(apply);
    },
    [wsOn, paneFocus, showCompare]
  );

  const saveTemplateFromFocus = useCallback(
    (name) => {
      const list = getFocusedDrawings();
      if (!list.length) return false;
      const entry = {
        id: "tpl-" + Date.now(),
        name: name || "Template " + (drawTemplates.length + 1),
        drawings: list.map(function (d) {
          const copy = Object.assign({}, d);
          delete copy.id;
          return copy;
        }),
        at: new Date().toISOString(),
      };
      setDrawTemplates(function (prev) {
        const next = [entry].concat(prev).slice(0, 40);
        saveDrawTemplates(next);
        return next;
      });
      return true;
    },
    [getFocusedDrawings, drawTemplates.length]
  );

  const applyTemplateToFocus = useCallback(
    (tpl) => {
      if (!tpl || !tpl.drawings) return;
      const cloned = cloneDrawingsWithNewIds(tpl.drawings);
      setFocusedDrawings(function (prev) {
        return (prev || []).concat(cloned);
      });
    },
    [setFocusedDrawings]
  );

  const deleteTemplate = useCallback((id) => {
    setDrawTemplates(function (prev) {
      const next = prev.filter(function (t) {
        return t.id !== id;
      });
      saveDrawTemplates(next);
      return next;
    });
  }, []);


  const pinSetupToChart = () => {
    if (!spotSetup || !spotSetup.side) return;
    if (spotSetup.canPin === false) {
      // still allow pin but user was warned in UI
    }
    const ts = Date.now();
    const add = [];
    const pushH = (price, label) => {
      if (!Number.isFinite(price)) return;
      add.push({
        id: "setup-pin-" + label + "-" + ts,
        type: "hline",
        price: price,
        label: label,
      });
    };
    pushH(spotSetup.entryHigh, "Entry");
    if (
      Number.isFinite(spotSetup.entryLow) &&
      Number.isFinite(spotSetup.entryHigh) &&
      Math.abs(spotSetup.entryHigh - spotSetup.entryLow) /
        Math.max(Math.abs(spotSetup.entryHigh), 1e-9) >
        0.0005
    ) {
      pushH(spotSetup.entryLow, "EntryLo");
    }
    pushH(spotSetup.stop, "Stop");
    pushH(spotSetup.t1, "T1");
    pushH(spotSetup.t2, "T2");
    if (!add.length) return;
    setDrawings((prev) => prev.concat(add));
    setShowSetupLevels(true);
    setPaneFocus("main");
  };


  const paletteCommands = useMemo(() => {
    const cmds = [];
    cmds.push({
      id: "fit",
      label: "Fit chart",
      hint: "F",
      run: function () {
        setFitNonce(function (n) {
          return n + 1;
        });
      },
    });
    cmds.push({
      id: "clear-draw",
      label: "Clear drawings (focused pane)",
      hint: "Trash",
      run: function () {
        setFocusedDrawings(function () {
          return [];
        });
      },
    });
    cmds.push({
      id: "save-tpl",
      label: "Save drawing template from focused pane…",
      hint: "Template",
      run: function () {
        const name = window.prompt(
          "Template name",
          "Levels " + displaySymbol(symbol)
        );
        if (name == null) return;
        const ok = saveTemplateFromFocus(name.trim() || "Template");
        if (!ok) window.alert("No drawings on the focused pane to save.");
      },
    });
    drawTemplates.forEach(function (tpl) {
      cmds.push({
        id: "apply-" + tpl.id,
        label: "Apply template: " + tpl.name,
        hint: (tpl.drawings && tpl.drawings.length) + " items",
        run: function () {
          applyTemplateToFocus(tpl);
        },
      });
      cmds.push({
        id: "del-" + tpl.id,
        label: "Delete template: " + tpl.name,
        hint: "Remove",
        run: function () {
          deleteTemplate(tpl.id);
        },
      });
    });
    INTERVALS.forEach(function (iv, i) {
      cmds.push({
        id: "tf-" + iv.id,
        label: "Timeframe " + iv.label,
        hint: String(i + 1),
        run: function () {
          if (wsOn && String(paneFocus).startsWith("p") && paneFocus !== "p0") {
            updateWsPane(paneFocus, { interval: iv.id });
          } else {
            setInterval(iv.id);
          }
        },
      });
    });
    cmds.push({
      id: "ws",
      label: wsOn ? "Close multi-pane workspace" : "Open multi-pane workspace",
      hint: "Workspace",
      run: function () {
        setWsOn(function (v) {
          return !v;
        });
        if (!wsOn) {
          setShowMultiTf(false);
          setShowCompare(false);
          setPaneFocus("p0");
        } else {
          setPaneFocus("main");
        }
      },
    });
    cmds.push({
      id: "mtf",
      label: showMultiTf ? "Close Multi-TF split" : "Open Multi-TF split",
      hint: "Multi-TF",
      run: function () {
        setShowMultiTf(function (v) {
          const next = !v;
          if (next) {
            setWsOn(false);
            setShowCompare(false);
            setPaneFocus("main");
          }
          return next;
        });
      },
    });
    cmds.push({
      id: "cmp",
      label: showCompare ? "Close Compare" : "Open Compare",
      hint: "Compare",
      run: function () {
        setShowCompare(function (v) {
          const next = !v;
          if (next) {
            setWsOn(false);
            setShowMultiTf(false);
          }
          return next;
        });
      },
    });
    cmds.push({
      id: "alerts",
      label: alertsOn ? "Turn alerts off" : "Turn alerts on",
      hint: "A",
      run: function () {
        setAlertsOn(function (v) {
          return !v;
        });
      },
    });
    cmds.push({
      id: "ov-clean",
      label: "Overlays: Clean",
      hint: "Preset",
      run: function () {
        applyOverlayPreset("clean");
      },
    });
    cmds.push({
      id: "ov-intra",
      label: "Overlays: Intraday",
      hint: "Preset",
      run: function () {
        applyOverlayPreset("intraday");
      },
    });
    cmds.push({
      id: "ov-scalp",
      label: "Overlays: Scalp",
      hint: "Preset",
      run: function () {
        applyOverlayPreset("scalp");
      },
    });
    cmds.push({
      id: "tool-hline",
      label: "Tool: Horizontal line",
      hint: "Draw",
      run: function () {
        setDrawTool("hline");
      },
    });
    cmds.push({
      id: "tool-trend",
      label: "Tool: Trend line",
      hint: "Draw",
      run: function () {
        setDrawTool("trend");
      },
    });
    cmds.push({
      id: "tool-eraser",
      label: "Tool: Eraser",
      hint: "Draw",
      run: function () {
        setDrawTool("eraser");
      },
    });
    cmds.push({
      id: "tool-none",
      label: "Tool: Crosshair / navigate",
      hint: "Esc",
      run: function () {
        setDrawTool("none");
      },
    });
    return cmds;
  }, [
    drawTemplates,
    wsOn,
    showMultiTf,
    showCompare,
    alertsOn,
    paneFocus,
    setFocusedDrawings,
    saveTemplateFromFocus,
    applyTemplateToFocus,
    deleteTemplate,
  ]);

  const paletteFiltered = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return paletteCommands;
    return paletteCommands.filter(function (c) {
      return (
        c.label.toLowerCase().indexOf(q) >= 0 ||
        (c.hint && String(c.hint).toLowerCase().indexOf(q) >= 0)
      );
    });
  }, [paletteCommands, paletteQuery]);

  useEffect(() => {
    if (!showPalette) return;
    setPaletteIndex(0);
    const t = window.setTimeout(function () {
      try {
        paletteInputRef.current && paletteInputRef.current.focus();
      } catch (_) {}
    }, 30);
    return () => window.clearTimeout(t);
  }, [showPalette]);

  const runPaletteCommand = (cmd) => {
    if (!cmd) return;
    try {
      cmd.run();
    } catch (_) {}
    setShowPalette(false);
    setPaletteQuery("");
  };


  const last = bars[bars.length - 1];
  const sessionOverlay = useMemo(() => {
    if (!showSessions) return [];
    if (interval === "1d" || interval === "1w") return [];
    try {
      const marks = buildSessionMarkers(bars, interval);
      const bands = buildSessionBands(bars, interval);
      return marks.concat(bands);
    } catch (_) {
      return [];
    }
  }, [showSessions, bars, interval]);

  // Keep a full copy for offline replay (freeze while replaying)
  useEffect(() => {
    if (replayOn) return;
    if (bars && bars.length) fullBarsRef.current = bars.slice();
  }, [bars, replayOn]);

  const chartBars = useMemo(() => {
    if (!replayOn) return bars;
    const full = fullBarsRef.current || bars || [];
    if (!full.length) return bars;
    const idx = Math.max(30, Math.min(replayIndex, full.length));
    return full.slice(0, idx);
  }, [bars, replayOn, replayIndex]);

  const regimeInfo = useMemo(function () {
    return buildRegime(marketCtx);
  }, [marketCtx]);

  const chartAnalysis = useMemo(() => {
    if (!showAnalysis) return null;
    const series = chartBars && chartBars.length ? chartBars : bars;
    if (!series || series.length < 5) {
      return {
        bias: "Waiting",
        tone: "muted",
        score: 0,
        summary: "Need more candles loaded before analysis can run.",
        factors: [],
      };
    }
    try {
      return analyzeChart(series, symbol);
    } catch (err) {
      return {
        bias: "Error",
        tone: "muted",
        score: 0,
        summary:
          "Analysis failed on this dataset" +
          (err && err.message ? ": " + err.message : "."),
        factors: [],
      };
    }
  }, [showAnalysis, chartBars, bars, symbol]);


  const spotSetup = useMemo(() => {
    if (!showSetup) return null;
    try {
      return buildSpotSetup(chartBars, alignInfo, funding, marketCtx, setupMode);
    } catch (_) {
      return {
        ok: false,
        title: "Setup error",
        detail: "Could not build levels from this data.",
        side: null,
      };
    }
  }, [showSetup, bars, alignInfo, funding, marketCtx, setupMode]);

  const chartOverlays = useMemo(() => {
    const levels = [];
    if (showPriorDay) {
      const pd = priorDayLevels(bars);
      if (pd) {
        levels.push({
          id: "pdh",
          price: pd.high,
          title: "PDH",
          color: "rgba(244,114,182,0.85)",
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
        });
        levels.push({
          id: "pdl",
          price: pd.low,
          title: "PDL",
          color: "rgba(56,189,248,0.85)",
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
        });
        levels.push({
          id: "pdc",
          price: pd.close,
          title: "",
          color: "rgba(148,163,184,0.35)",
          lineWidth: 1,
          lineStyle: 3,
          axisLabelVisible: false,
        });
      }
    }
    if (showLiveLine) {
      const last = bars && bars.length ? bars[bars.length - 1] : null;
      if (last && Number.isFinite(last.close)) {
        levels.push({
          id: "live",
          price: last.close,
          title: "Live",
          color: "rgba(226,232,240,0.75)",
          lineWidth: 1,
          lineStyle: 0,
          axisLabelVisible: true,
        });
      }
    }
    if (showSetupLevels && showSetup && spotSetup && spotSetup.side) {
      const isLong = spotSetup.side === "long";
      if (Number.isFinite(spotSetup.entryLow) && Number.isFinite(spotSetup.entryHigh)) {
        levels.push({
          id: "setup-entry-hi",
          price: spotSetup.entryHigh,
          title: "Entry",
          color: isLong ? "#39FF14" : "#FF073A",
          lineWidth: 2,
          lineStyle: 0,
        });
        if (Math.abs(spotSetup.entryHigh - spotSetup.entryLow) / spotSetup.entryHigh > 0.0005) {
          levels.push({
            id: "setup-entry-lo",
            price: spotSetup.entryLow,
            title: "Entry lo",
            color: isLong ? "#39FF14" : "#FF073A",
            lineWidth: 1,
            lineStyle: 2,
          });
        }
      }
      if (Number.isFinite(spotSetup.stop)) {
        levels.push({
          id: "setup-stop",
          price: spotSetup.stop,
          title: "Stop",
          color: "#FF073A",
          lineWidth: 2,
          lineStyle: 2,
        });
      }
      if (Number.isFinite(spotSetup.t1)) {
        levels.push({
          id: "setup-t1",
          price: spotSetup.t1,
          title: "",
          color: "rgba(57,255,20,0.4)",
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: false,
        });
      }
      if (Number.isFinite(spotSetup.t2)) {
        levels.push({
          id: "setup-t2",
          price: spotSetup.t2,
          title: "",
          color: "rgba(57,255,20,0.25)",
          lineWidth: 1,
          lineStyle: 3,
          axisLabelVisible: false,
        });
      }
    }
    if (showLongShort) {
      try {
        const ls = structureLongShortLevels(bars);
        for (let i = 0; i < ls.length; i++) levels.push(ls[i]);
      } catch (_) {}
    }
    if (showBookWalls) {
      try {
        const walls = bookWallLevels(book);
        for (let i = 0; i < walls.length; i++) levels.push(walls[i]);
      } catch (_) {}
    }
    if (showLiqOverlay) {
      try {
        const hvn = volumeLiquidityLevels(bars);
        for (let i = 0; i < hvn.length; i++) levels.push(hvn[i]);
      } catch (_) {}
      try {
        const depth = bookLiquidityLevels(book);
        for (let i = 0; i < depth.length; i++) levels.push(depth[i]);
      } catch (_) {}
    }
    return levels;
  }, [
    bars,
    showSetup,
    spotSetup,
    book,
    showBookWalls,
    showPriorDay,
    showLiveLine,
    showSetupLevels,
    showLongShort,
    showLiqOverlay,
  ]);

  useEffect(() => {
    if (!alertsOn || !bars.length) return;
    const price = bars[bars.length - 1].close;
    if (price == null || !Number.isFinite(price)) return;

    const prev = lastPriceRef.current;
    lastPriceRef.current = price;
    if (prev == null || !Number.isFinite(prev) || prev === price) return;

    // Macro gate (must be in this effect scope)
    var regime = { label: "—", score: 0 };
    try {
      if (typeof buildRegime === "function") {
        regime = buildRegime(marketCtx) || regime;
      }
    } catch (_) {}
    var macroBlocksLong =
      !!alertsRespectMacro && regime && regime.score <= -2;
    var macroBlocksShort =
      !!alertsRespectMacro && regime && regime.score >= 2;

    const drawLevels = drawings
      .filter(
        (d) =>
          (d.type === "hline" || d.type === "hline_dot") &&
          Number.isFinite(d.price)
      )
      .map((d) => ({
        id: "draw-" + String(d.id || d.price),
        price: d.price,
        label: "H-line",
      }));

    // Overlay alerts (same sources as chart lines; independent of chartOverlays order)
    const ovLevels = [];
    if (showPriorDay) {
      try {
        const pd = priorDayLevels(bars);
        if (pd) {
          ovLevels.push({ id: "ov-pdh", price: pd.high, label: "PDH" });
          ovLevels.push({ id: "ov-pdl", price: pd.low, label: "PDL" });
        }
      } catch (_) {}
    }
    if (showSetupLevels && showSetup && spotSetup && spotSetup.side) {
      if (Number.isFinite(spotSetup.entryHigh)) {
        ovLevels.push({
          id: "ov-setup-entry",
          price: spotSetup.entryHigh,
          label: "Setup entry",
        });
      }
      if (Number.isFinite(spotSetup.stop)) {
        ovLevels.push({
          id: "ov-setup-stop",
          price: spotSetup.stop,
          label: "Setup stop",
        });
      }
    }
    if (showBookWalls && book) {
      try {
        const walls = bookWallLevels(book);
        walls.forEach(function (w) {
          if (w.id === "wall-bid-0" || w.id === "wall-ask-0") {
            ovLevels.push({
              id: "ov-" + w.id,
              price: w.price,
              label: w.title || "Wall",
            });
          }
        });
      } catch (_) {}
    }

    const levels = drawLevels.concat(ovLevels);
    if (!levels.length) return;

    const symLabel = displaySymbol(symbol);
    const fired = firedRef.current;

    levels.forEach((d) => {
      const level = d.price;
      const key = String(d.id || level);
      const away = Math.abs(price - level) / level > 0.0015;
      if (away && fired[key]) {
        delete fired[key];
      }

      const crossUp = prev < level && price >= level;
      const crossDown = prev > level && price <= level;
      if (!crossUp && !crossDown) return;
      if (fired[key]) return;

      // Macro-aware filter (optional): suppress long-biased crosses in hard risk-off
      // and short-biased crosses in hard risk-on.
      var lbl = String(d.label || "").toLowerCase();
      var longBias =
        crossUp &&
        (lbl.indexOf("entry") >= 0 ||
          lbl.indexOf("pdl") >= 0 ||
          lbl.indexOf("support") >= 0 ||
          lbl.indexOf("bid") >= 0);
      var shortBias =
        crossDown &&
        (lbl.indexOf("entry") >= 0 ||
          lbl.indexOf("pdh") >= 0 ||
          lbl.indexOf("resist") >= 0 ||
          lbl.indexOf("ask") >= 0);
      if (spotSetup && spotSetup.side === "long") {
        if (crossUp && (lbl.indexOf("setup") >= 0 || lbl.indexOf("entry") >= 0))
          longBias = true;
        if (crossDown && lbl.indexOf("stop") >= 0) longBias = true; // stop hit still alerts
      }
      if (spotSetup && spotSetup.side === "short") {
        if (crossDown && (lbl.indexOf("setup") >= 0 || lbl.indexOf("entry") >= 0))
          shortBias = true;
      }
      if (macroBlocksLong && longBias && !(lbl.indexOf("stop") >= 0)) {
        return;
      }
      if (macroBlocksShort && shortBias && !(lbl.indexOf("stop") >= 0)) {
        return;
      }

      fired[key] = true;

      const dir = crossUp ? "↑" : "↓";
      var macroNote = "";
      if (alertsRespectMacro && regime && Math.abs(regime.score) >= 1.5) {
        macroNote = " · regime " + regime.label;
      }
      const msg =
        symLabel +
        " " +
        dir +
        " " +
        (d.label || "level") +
        " " +
        level +
        " @ " +
        price +
        macroNote;
      const entry = {
        id: key + "-" + Date.now(),
        text: msg,
        at: new Date().toLocaleTimeString(),
      };
      setAlertLog((log) => [entry].concat(log).slice(0, 12));
      setAlertPanelOpen(true);
      setAlertFlash(true);
      if (alertFlashTimer.current) window.clearTimeout(alertFlashTimer.current);
      alertFlashTimer.current = window.setTimeout(function () {
        setAlertFlash(false);
      }, 700);

      try {
        if (
          typeof Notification !== "undefined" &&
          Notification.permission === "granted"
        ) {
          new Notification("Chart Desk alert", { body: msg, tag: key });
        }
      } catch (_) {}
    });
  }, [bars, drawings, alertsOn, alertsRespectMacro, marketCtx, symbol, showPriorDay, showSetupLevels, showSetup, spotSetup, showBookWalls, book]);





  // Setup scanner: dual 15m+1H Strict — stable timer, always refresh status
  useEffect(function () {
    if (!scannerOn) return undefined;
    if (replayOn) return undefined;

    const SCAN_MS = 12000;

    function trackLevelHits(price, last, barTime, sym) {
      const trackSym = sym || symbol;
      setSetupLog(function (prev) {
        let changed = false;
        const next = prev.map(function (ev) {
          if (ev.symbol !== trackSym) return ev;
          if (ev.outcome === "hit" || ev.outcome === "miss") return ev;
          const touches = Object.assign({}, ev.touches || {});
          const levels = ev.levels || {};
          function mark(name, lvl) {
            if (lvl == null || !Number.isFinite(lvl)) return;
            if (touches[name]) return;
            const tol = Math.max(Math.abs(lvl) * 0.001, price * 0.0005);
            if (
              Math.abs(price - lvl) <= tol ||
              (last.low <= lvl && last.high >= lvl)
            ) {
              touches[name] = {
                at: new Date().toISOString(),
                price: price,
                barTime: barTime,
              };
              changed = true;
            }
          }
          mark("entry", levels.entry);
          mark("entryLow", levels.entryLow);
          mark("entryHigh", levels.entryHigh);
          mark("stop", levels.stop);
          mark("t1", levels.t1);
          mark("t2", levels.t2);

          let outcome = ev.outcome || null;
          if (!outcome || outcome === "open") {
            if (ev.side === "long") {
              if (touches.stop && !touches.t1) outcome = "miss";
              else if (touches.t1) outcome = "hit";
            } else if (ev.side === "short") {
              if (touches.stop && !touches.t1) outcome = "miss";
              else if (touches.t1) outcome = "hit";
            }
            if (outcome && outcome !== ev.outcome) changed = true;
          }
          return Object.assign({}, ev, {
            touches: touches,
            outcome: outcome || ev.outcome || "open",
            lastPrice: price,
            updatedAt: new Date().toISOString(),
          });
        });
        return changed ? next : prev;
      });
    }

    function evaluateSetups() {
      try {
        const meta = scannerMetaRef.current || {};
        const sym = meta.symbol || symbol;
        const align = meta.alignInfo || alignInfo;
        const fund = meta.funding != null ? meta.funding : funding;
        const mctx = meta.marketCtx != null ? meta.marketCtx : marketCtx;
        // Refresh miss cooldowns from current outcomes
        try {
          const logSnap = setupLogRef.current || [];
          for (let li = 0; li < logSnap.length; li++) {
            const ev = logSnap[li];
            if (!ev || ev.outcome !== "miss" || !ev.side) continue;
            const ck = String(ev.symbol || "") + "|" + String(ev.side);
            const bt = Number(ev.barTime) || 0;
            const prevCd = scannerMissCooldownRef.current[ck] || 0;
            if (bt > prevCd) scannerMissCooldownRef.current[ck] = bt;
          }
        } catch (_) {}

        // ARM on 15m (early map); TRIGGER = strict on 15m + 1h (1h preferred for less spam)
        const scanPlan = [
          { iv: "15m", modes: ["arm", "strict"] },
          { iv: "1h", modes: ["strict"] },
        ];
        const newEvents = [];
        const whyBits = [];
        const nowStr = new Date().toLocaleTimeString();
        const MISS_COOLDOWN_SEC = 3600;

        const mainBars = scannerBarsRef.current || bars;
        if (mainBars && mainBars.length) {
          const lastMain = mainBars[mainBars.length - 1];
          if (lastMain && Number.isFinite(lastMain.close)) {
            trackLevelHits(lastMain.close, lastMain, lastMain.time, sym);
          }
        }

        const curIv = meta.interval || interval;
        if (curIv === "15m" && mainBars && mainBars.length >= 30) {
          scannerTfBarsRef.current["15m"] = mainBars;
        }
        if (curIv === "1h" && mainBars && mainBars.length >= 30) {
          scannerTfBarsRef.current["1h"] = mainBars;
        }

        for (let t = 0; t < scanPlan.length; t++) {
          const iv = scanPlan[t].iv;
          const modes = scanPlan[t].modes;
          let barsTf = scannerTfBarsRef.current[iv];
          if (
            (!barsTf || barsTf.length < 30) &&
            curIv === iv &&
            mainBars &&
            mainBars.length >= 30
          ) {
            barsTf = mainBars;
          }
          if (!barsTf || barsTf.length < 30) {
            whyBits.push(iv + ": waiting for bars");
            continue;
          }
          const last = barsTf[barsTf.length - 1];
          if (!last || !Number.isFinite(last.close)) {
            whyBits.push(iv + ": bad candle");
            continue;
          }
          const barTime = last.time;
          const price = last.close;

          for (let i = 0; i < modes.length; i++) {
            const mode = modes[i];
            let setup = null;
            try {
              setup = buildSpotSetup(barsTf, align, fund, mctx, mode);
            } catch (err) {
              whyBits.push(iv + "/" + mode + ": setup error");
              continue;
            }
            if (!setup || !setup.side) {
              if (setup && setup.failed && setup.failed.length) {
                whyBits.push(iv + "/" + mode + ": " + String(setup.failed[0]).slice(0, 44));
              } else if (setup && setup.title) {
                whyBits.push(iv + "/" + mode + ": " + String(setup.title).slice(0, 36));
              } else {
                whyBits.push(iv + "/" + mode + ": no side");
              }
              continue;
            }

            // After a MISS on this symbol+side, skip ARM for cooldown window
            if (mode === "arm") {
              const ck = String(sym) + "|" + String(setup.side);
              const lastMiss = scannerMissCooldownRef.current[ck] || 0;
              if (lastMiss && barTime - lastMiss < MISS_COOLDOWN_SEC) {
                whyBits.push(iv + ": arm cooldown after miss");
                continue;
              }
              // Only one open ARM per symbol+side (stops 15m spam)
              const openArm = (setupLogRef.current || []).find(function (e) {
                return (
                  e &&
                  e.stage === "arm" &&
                  e.symbol === sym &&
                  e.side === setup.side &&
                  (e.outcome === "open" || !e.outcome) &&
                  !e.triggerId
                );
              });
              if (openArm) {
                whyBits.push(iv + ": arm already open");
                continue;
              }
              // Also block if a recent ARM exists on this side within 45m (even if HIT)
              const recentArm = (setupLogRef.current || []).find(function (e) {
                if (!e || e.stage !== "arm" || e.symbol !== sym || e.side !== setup.side)
                  return false;
                const bt = Number(e.barTime) || 0;
                return barTime - bt < 45 * 60;
              });
              if (recentArm) {
                whyBits.push(iv + ": arm cooldown 45m same side");
                continue;
              }
            }

            // Skip if setup levels imply instant HIT at current price
            if (setup.t1 != null && Number.isFinite(setup.t1)) {
              const t1n = Number(setup.t1);
              if (setup.side === "long" && price >= t1n * 0.999) {
                whyBits.push(iv + "/" + mode + ": already at T1");
                continue;
              }
              if (setup.side === "short" && price <= t1n * 1.001) {
                whyBits.push(iv + "/" + mode + ": already at T1");
                continue;
              }
            }

            // Breakout episode lock: one STRICT per side while price stays outside PDH/PDL
            try {
              let pdNow = null;
              try {
                pdNow = priorDayLevels(barsTf);
              } catch (_) {}
              const ckLock = String(sym) + "|" + String(setup.side);
              if (pdNow && Number.isFinite(pdNow.high) && Number.isFinite(pdNow.low)) {
                const outsideHigh = price > pdNow.high;
                const outsideLow = price < pdNow.low;
                const inside = !outsideHigh && !outsideLow;
                if (inside) {
                  delete scannerBreakoutLockRef.current[ckLock];
                } else {
                  const lock = scannerBreakoutLockRef.current[ckLock];
                  if (lock && lock.locked) {
                    whyBits.push(iv + "/" + mode + ": breakout already logged (wait re-enter)");
                    continue;
                  }
                }
                // ARM must not log when already outside (double-check)
                if (mode === "arm" && (outsideHigh || outsideLow)) {
                  whyBits.push(iv + ": arm blocked — already outside PD (pre-break only)");
                  continue;
                }
              }
            } catch (_) {}

            const key = setupEventKey(sym, iv, mode, setup.side, barTime);
            if (scannerSeenRef.current[key]) {
              whyBits.push(iv + "/" + mode + ": already logged");
              continue;
            }
            scannerSeenRef.current[key] = true;

            const entry =
              setup.entryHigh != null && setup.entryLow != null
                ? (Number(setup.entryHigh) + Number(setup.entryLow)) / 2
                : setup.entryHigh != null
                  ? Number(setup.entryHigh)
                  : null;

            const evId = key + "_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
            const stage = mode === "arm" ? "arm" : "trigger";

            // Link trigger → open arm same symbol+side (most recent open arm without trigger link)
            let armedId = null;
            if (stage === "trigger") {
              try {
                const openArm = (setupLogRef.current || [])
                  .concat(newEvents)
                  .find(function (e) {
                    return (
                      e &&
                      e.stage === "arm" &&
                      e.symbol === sym &&
                      e.side === setup.side &&
                      (e.outcome === "open" || !e.outcome) &&
                      !e.triggerId
                    );
                  });
                if (openArm) armedId = openArm.id;
              } catch (_) {}
            }

            newEvents.push({
              id: evId,
              key: key,
              at: new Date().toISOString(),
              barTime: barTime,
              symbol: sym,
              interval: iv,
              mode: mode,
              stage: stage,
              armedId: armedId,
              triggerId: null,
              side: setup.side,
              canPin: !!setup.canPin,
              score: setup.score,
              tfLabel: setup.tfLabel,
              price: price,
              regime: setup.regime
                ? { label: setup.regime.label, score: setup.regime.score }
                : null,
              passed: setup.passed || [],
              failed: setup.failed || [],
              checklist: checklistDigest(setup),
              levels: {
                entry: entry,
                entryLow:
                  setup.entryLow != null ? Number(setup.entryLow) : null,
                entryHigh:
                  setup.entryHigh != null ? Number(setup.entryHigh) : null,
                stop: setup.stop != null ? Number(setup.stop) : null,
                t1: setup.t1 != null ? Number(setup.t1) : null,
                t2: setup.t2 != null ? Number(setup.t2) : null,
              },
              touches: {},
              outcome: "open",
              note: stage === "arm" ? "early map — pre-break only" : "",
              scannedAt: "dual-arm-trigger",
            });

            // Lock this side for the breakout episode after first STRICT while outside
            if (stage === "trigger" && setup.side) {
              try {
                let pdLock = null;
                try {
                  pdLock = priorDayLevels(barsTf);
                } catch (_) {}
                if (
                  pdLock &&
                  (price > pdLock.high || price < pdLock.low)
                ) {
                  const ckL = String(sym) + "|" + String(setup.side);
                  scannerBreakoutLockRef.current[ckL] = {
                    locked: true,
                    at: barTime,
                    dir: price > pdLock.high ? "high" : "low",
                  };
                }
              } catch (_) {}
            }
          }
        }

        // Back-link arms that were matched by a trigger in this batch
        for (let ni = 0; ni < newEvents.length; ni++) {
          const tr = newEvents[ni];
          if (tr.stage !== "trigger" || !tr.armedId) continue;
          for (let aj = 0; aj < newEvents.length; aj++) {
            if (newEvents[aj].id === tr.armedId) {
              newEvents[aj] = Object.assign({}, newEvents[aj], {
                triggerId: tr.id,
                note: "armed → triggered",
              });
            }
          }
        }

        if (newEvents.length) {
          setSetupLog(function (prev) {
            // Link new triggers to existing open arms in the log
            const linkedEvents = newEvents.map(function (ev) {
              if (ev.stage !== "trigger" || ev.armedId) return ev;
              const openArm = (prev || []).find(function (e) {
                return (
                  e &&
                  e.stage === "arm" &&
                  e.symbol === ev.symbol &&
                  e.side === ev.side &&
                  (e.outcome === "open" || !e.outcome) &&
                  !e.triggerId
                );
              });
              if (!openArm) return ev;
              return Object.assign({}, ev, { armedId: openArm.id });
            });
            let merged = linkedEvents.concat(prev || []);
            // Stamp triggerId on arms that were linked
            merged = merged.map(function (e) {
              if (!e || e.stage !== "arm" || e.triggerId) return e;
              const tr = linkedEvents.find(function (t) {
                return t.stage === "trigger" && t.armedId === e.id;
              });
              if (!tr) return e;
              return Object.assign({}, e, {
                triggerId: tr.id,
                note: "armed → triggered",
              });
            });
            function isHit(ev) {
              if (!ev) return false;
              if (ev.outcome === "hit") return true;
              const t = ev.touches || {};
              return !!(t.t1 || t.t2);
            }
            if (merged.length <= SETUP_LOG_MAX) return merged;
            const hits = merged.filter(isHit);
            const rest = merged.filter(function (ev) {
              return !isHit(ev);
            });
            return hits.concat(rest).slice(0, SETUP_LOG_MAX);
          });
          setScannerStatus(
            "Checking · logged " +
              newEvents.length +
              " · " +
              newEvents
                .map(function (e) {
                  return (
                    (e.stage === "arm" ? "ARM" : "TRIG") +
                    " " +
                    e.interval +
                    " " +
                    e.side
                  );
                })
                .join(", ") +
              " · " +
              nowStr
          );
        } else {
          setScannerStatus(
            "Checking · " +
              (whyBits.slice(0, 2).join(" · ") || "no arm/trigger") +
              " · " +
              nowStr
          );
        }
      } catch (e) {
        setScannerStatus(
          "Checking · error " +
            (e && e.message ? e.message : "unknown") +
            " · " +
            new Date().toLocaleTimeString()
        );
      }
    }

    evaluateSetups();
    const timer = window.setInterval(evaluateSetups, SCAN_MS);
    return function () {
      window.clearInterval(timer);
    };
    // Stable deps: data read from refs so live ticks don't kill the timer
  }, [scannerOn, symbol, replayOn]);

  const overlayLegend = useMemo(() => {
    const chips = [];
    if (showPriorDay) chips.push({ id: "pd", label: "PDH/PDL", color: "#f472b6" });
    if (showSetupLevels && showSetup) chips.push({ id: "setup", label: "Setup", color: "#39FF14" });
    if (showLongShort) chips.push({ id: "ls", label: "L/S", color: "#a78bfa" });
    if (showBookWalls) chips.push({ id: "walls", label: "Walls", color: "#FF073A" });
    if (showLiqOverlay) chips.push({ id: "liq", label: "Liquidity", color: "#38bdf8" });
    if (showSessions) chips.push({ id: "sess", label: "Sessions", color: "#fb923c" });
    return chips;
  }, [
    showPriorDay,
    showLiveLine,
    showSetupLevels,
    showSetup,
    showLongShort,
    showBookWalls,
    showLiqOverlay,
    showSessions,
  ]);





  const prev = bars[bars.length - 2];
  const chgPct = last && prev ? ((last.close / prev.close - 1) * 100) : null;
  const chgSign = chgPct != null && chgPct >= 0 ? "+" : "";
  const chgText = chgPct != null ? chgPct.toFixed(2) : "0.00";

  
  if (!authReady) {
    return (
      <div className="app" style={{ display: "grid", placeItems: "center" }}>
        <div style={{ color: "#8b9bb4" }}>Loading…</div>
      </div>
    );
  }


  if (!canUseApp) {
    return (
      <div className="app auth-screen">
        <div className="auth-card">
          <div className="auth-brand">OneStop-InfoSpot ProChart</div>
          <p className="auth-note">
            Private access. Sign in to use free public Coinbase / Binance.US
            chart feeds in this browser.
          </p>
          <div className="auth-label">Login</div>
          <input
            className="auth-input"
            placeholder="Username"
            value={loginUser}
            onChange={function (e) {
              setLoginUser(e.target.value);
            }}
          />
          <input
            className="auth-input"
            type="password"
            placeholder="Password"
            value={loginPass}
            onChange={function (e) {
              setLoginPass(e.target.value);
            }}
          />
          {loginError ? <div className="auth-error">{loginError}</div> : null}
          <button
            type="button"
            className="interval-btn active"
            style={{ width: "100%", marginTop: 8 }}
            onClick={function () {
              if (
                loginUser.trim() === "ProChart" &&
                loginPass === "OneStop-InfoSpot"
              ) {
                setPublicModeUnlocked(true);
                setPublicMode(true);
                setLoginError("");
              } else {
                setLoginError("Invalid username or password");
              }
            }}
          >
            Sign in
          </button>
          <p className="auth-foot">
            Client-side gate only (not bank-grade security). Data from public
            exchange feeds. Not affiliated with Coinbase or Binance.
          </p>
        </div>
      </div>
    );
  }

return (
    <div className="app">
      <header className="topbar">
        <div className="brand">OneStop-InfoSpot ProChart</div>

        <form className="symbol-form" onSubmit={onSubmit}>
          <input
            value={symbolInput}
            onChange={(e) => setSymbolInput(e.target.value)}
            placeholder="BTC-USD or BTCUSDT"
            aria-label="Symbol"
            title="Press Enter to load"
          />
          <span className="meta symbol-ticker price-box" title="Last price">
            {last ? (
              <>
                <strong className="price-val">{last.close}</strong>
                {chgPct != null && (
                  <span className={chgPct >= 0 ? "up" : "down"}>
                    {chgSign}
                    {chgText}%
                  </span>
                )}
              </>
            ) : (
              <strong className="price-val">—</strong>
            )}
          </span>
        </form>

        <div style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            className={"interval-btn" + (showWatch ? " active" : "")}
            onClick={() => {
              setShowWatch((v) => !v);
              if (!showWatch) {
                setShowIndBox(false);
                setShowLiq(false);
                setShowVsBtc(false);
                setShowFunding(false);
                setShowAnalysis(false);
                setShowSetup(false);
              }
            }}
            title="Watchlist"
            style={{ fontSize: "0.72rem", padding: "4px 10px" }}
          >
            ★ {watchlist.length || ""}
          </button>
          <button
            type="button"
            className="interval-btn"
            onClick={addToWatchlist}
            title={"Add " + displaySymbol(symbol)}
            style={{ fontSize: "0.72rem", padding: "4px 8px", minWidth: 28 }}
          >
            +
          </button>
          {showWatch ? (
            <div
              role="listbox"
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                left: 0,
                zIndex: 500,
                width: 240,
                maxHeight: 280,
                overflowY: "auto",
                padding: "6px",
                borderRadius: 10,
                border: "1px solid rgba(148,163,184,0.22)",
                background: "#0f141c",
                boxShadow: "0 12px 28px rgba(0,0,0,0.55)",
              }}
            >
              <div
                style={{
                  fontSize: "0.65rem",
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "#6b7c93",
                  padding: "2px 6px 6px",
                }}
              >
                Watchlist
              </div>
              {watchlist.length === 0 ? (
                <div style={{ fontSize: "0.72rem", color: "#8b9bb4", padding: "6px" }}>
                  No tickers yet
                </div>
              ) : (
                watchlist.map((sym) => {
                  const mark = watchMarks[sym];
                  const chg = mark && mark.changePct;
                  return (
                  <div
                    key={sym}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 4,
                      marginBottom: 2,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => openWatchSymbol(sym)}
                      style={{
                        flex: 1,
                        textAlign: "left",
                        fontSize: "0.72rem",
                        padding: "5px 8px",
                        borderRadius: 6,
                        border: "none",
                        cursor: "pointer",
                        background: symbol === sym ? "rgba(34, 211, 238, 0.15)" : "transparent",
                        color: symbol === sym ? "#22d3ee" : "#c5d0e0",
                        fontWeight: symbol === sym ? 600 : 500,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        minWidth: 0,
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                        {displaySymbol(sym)}
                      </span>
                      <span
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "flex-end",
                          fontVariantNumeric: "tabular-nums",
                          flex: "0 0 auto",
                        }}
                      >
                        <span style={{ fontSize: "0.68rem", color: "#e8eef7" }} title={mark && mark.source ? String(mark.source) : ""}>
                          {mark && mark.price != null
                            ? mark.price >= 1000
                              ? mark.price.toLocaleString(undefined, {
                                  maximumFractionDigits: 2,
                                })
                              : mark.price >= 1
                                ? mark.price.toFixed(4)
                                : mark.price.toPrecision(4)
                            : "—"}
                        </span>
                        <span
                          style={{
                            fontSize: "0.62rem",
                            color:
                              chg == null
                                ? "#6b7c93"
                                : chg >= 0
                                  ? "#39FF14"
                                  : "#FF073A",
                          }}
                        >
                          {chg == null
                            ? ""
                            : (chg >= 0 ? "+" : "") + chg.toFixed(2) + "%"}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      title="Remove"
                      onClick={() => removeFromWatchlist(sym)}
                      style={{
                        border: "none",
                        background: "transparent",
                        color: "#6b7c93",
                        cursor: "pointer",
                        fontSize: "0.8rem",
                        padding: "2px 6px",
                        lineHeight: 1,
                      }}
                    >
                      ×
                    </button>
                  </div>
                  );
                })
              )}
            </div>
          ) : null}
        </div>



        <div className="intervals">
          {INTERVALS.map((i) => (
            <button
              key={i.id}
              type="button"
              className={`interval-btn${interval === i.id ? " active" : ""}`}
              onClick={() => setInterval(i.id)}
            >
              {i.label}
            </button>
          ))}
        </div>


        <div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
          
          <span
            className={
              "interval-btn regime-chip" +
              (regimeInfo.tone === "up"
                ? " regime-up"
                : regimeInfo.tone === "down"
                  ? " regime-down"
                  : "")
            }
            title={regimeInfo.summary || "Macro regime"}
            style={{ cursor: "default", maxWidth: 140 }}
          >
            {regimeInfo.label}
            {regimeInfo.score != null ? " " + (regimeInfo.score > 0 ? "+" : "") + regimeInfo.score : ""}
          </span>
<button
            type="button"
            className={"interval-btn" + (showSetup ? " active" : "")}
            title="Spot setup suggestion"
            style={{ fontSize: "0.72rem", padding: "4px 10px" }}
            onClick={() => {
              setShowSetup((v) => !v);
              if (!showSetup) {
                setShowIndBox(false);
                setShowWatch(false);
                setShowLiq(false);
                setShowVsBtc(false);
                setShowFunding(false);
                setShowAnalysis(false);
              }
            }}
          >
            Setup
          </button>
          {showSetup && spotSetup ? (
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                right: 0,
                zIndex: 500,
                width: 300,
                maxHeight: 420,
                overflowY: "auto",
                padding: "10px",
                borderRadius: 10,
                border: "1px solid rgba(148,163,184,0.22)",
                background: "#0f141c",
                boxShadow: "0 12px 28px rgba(0,0,0,0.55)",
                fontSize: "0.72rem",
                color: "#c5d0e0",
              }}
            >
              <div
                style={{
                  fontSize: "0.65rem",
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "#6b7c93",
                  marginBottom: 6,
                }}
              >
                Spot setup
              </div>
              <div
                style={{
                  fontWeight: 700,
                  fontSize: "0.88rem",
                  marginBottom: 6,
                  color:
                    spotSetup.side === "long"
                      ? "#4ade80"
                      : spotSetup.side === "short"
                        ? "#f87171"
                        : "#e2e8f0",
                }}
              >
                
                <div style={{ marginBottom: 10, paddingBottom: 8, borderBottom: "1px solid rgba(148,163,184,0.12)" }}>
                  <div style={{ fontSize: "0.62rem", letterSpacing: "0.06em", textTransform: "uppercase", color: "#6b7c93" }}>
                    Regime
                  </div>
                  <div style={{
                    fontSize: "0.85rem",
                    fontWeight: 600,
                    color: regimeInfo.tone === "up" ? "#39FF14" : regimeInfo.tone === "down" ? "#FF073A" : "#e8eef7",
                  }}>
                    {regimeInfo.label}
                    {regimeInfo.score != null ? " (" + (regimeInfo.score > 0 ? "+" : "") + regimeInfo.score + ")" : ""}
                  </div>
                  <div style={{ fontSize: "0.68rem", color: "#8b9bb4", marginTop: 2 }}>
                    {regimeInfo.summary}
                  </div>
                </div>
{spotSetup.title}
              </div>
              <div style={{ color: "#94a3b8", marginBottom: 8, lineHeight: 1.35 }}>
                {spotSetup.detail}
              </div>
              {spotSetup.side ? (
                <div style={{ display: "grid", gap: 6, marginBottom: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#8b9bb4" }}>Last</span>
                    <span style={{ fontVariantNumeric: "tabular-nums" }}>
                      {spotSetup.fmt(spotSetup.price)}
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#8b9bb4" }}>Entry zone</span>
                    <span style={{ fontVariantNumeric: "tabular-nums" }}>
                      {spotSetup.fmt(spotSetup.entryLow)} – {spotSetup.fmt(spotSetup.entryHigh)}
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#8b9bb4" }}>Stop</span>
                    <span style={{ color: "#f87171", fontVariantNumeric: "tabular-nums" }}>
                      {spotSetup.fmt(spotSetup.stop)}
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#8b9bb4" }}>Target 1</span>
                    <span style={{ color: "#4ade80", fontVariantNumeric: "tabular-nums" }}>
                      {spotSetup.fmt(spotSetup.t1)}
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#8b9bb4" }}>Target 2</span>
                    <span style={{ color: "#4ade80", fontVariantNumeric: "tabular-nums" }}>
                      {spotSetup.fmt(spotSetup.t2)}
                    </span>
                  </div>
                </div>
              ) : null}
              <div style={{ display: "grid", gap: 4, marginBottom: 8 }}>
                {(spotSetup.reasons || []).map(function (r, i) {
                  return (
                    <div key={i} style={{ color: "#94a3b8" }}>
                      · {r}
                    </div>
                  );
                })}
                {spotSetup.fundingNote ? (
                  <div style={{ color: "#fbbf24" }}>· {spotSetup.fundingNote}</div>
                ) : null}
                {spotSetup.liqNote ? (
                  <div style={{ color: "#8b9bb4" }}>· {spotSetup.liqNote}</div>
                ) : null}
                {spotSetup.sizeNote ? (
                  <div style={{ color: "#8b9bb4" }}>· {spotSetup.sizeNote}</div>
                ) : null}
              </div>
                            
              {spotSetup.checklist && spotSetup.checklist.length ? (
                <div style={{ marginBottom: 10 }}>
                  <div
                    style={{
                      fontSize: "0.62rem",
                      letterSpacing: "0.06em",
                      textTransform: "uppercase",
                      color: "#6b7c93",
                      marginBottom: 6,
                    }}
                  >
                    Checklist before pin
                  </div>
                  {spotSetup.checklist.map(function (c) {
                    const color =
                      c.status === "pass"
                        ? "#39FF14"
                        : c.status === "fail"
                          ? "#FF073A"
                          : "#eab308";
                    return (
                      <div
                        key={c.id}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: "0.68rem",
                          padding: "3px 0",
                          borderBottom: "1px solid rgba(148,163,184,0.06)",
                        }}
                      >
                        <span style={{ color: color, fontWeight: 600 }}>
                          {c.status === "pass" ? "✓" : c.status === "fail" ? "✗" : "·"}{" "}
                          {c.label}
                        </span>
                        <span style={{ color: "#94a3b8", textAlign: "right" }}>{c.detail}</span>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {spotSetup.breakdown && spotSetup.breakdown.length ? (
                <div style={{ marginBottom: 10 }}>
                  <div
                    style={{
                      fontSize: "0.62rem",
                      letterSpacing: "0.06em",
                      textTransform: "uppercase",
                      color: "#6b7c93",
                      marginBottom: 6,
                    }}
                  >
                    Score breakdown
                  </div>
                  {spotSetup.breakdown.map(function (b, i) {
                    const color =
                      b.status === "pass"
                        ? "#39FF14"
                        : b.status === "fail"
                          ? "#FF073A"
                          : "#eab308";
                    return (
                      <div key={i} style={{ marginBottom: 4, fontSize: "0.68rem" }}>
                        <div style={{ display: "flex", justifyContent: "space-between" }}>
                          <span style={{ color: "#c5d0e0" }}>{b.label}</span>
                          <span style={{ color: color, fontWeight: 600 }}>{b.value}</span>
                        </div>
                        {b.note ? (
                          <div style={{ color: "#6b7c93", fontSize: "0.62rem" }}>{b.note}</div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {spotSetup.failed && spotSetup.failed.length ? (
                <div style={{ marginBottom: 8, fontSize: "0.68rem", color: "#fca5a5" }}>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>What failed / weak</div>
                  <ul style={{ margin: 0, paddingLeft: 16 }}>
                    {spotSetup.failed.map(function (f, i) {
                      return <li key={i}>{f}</li>;
                    })}
                  </ul>
                </div>
              ) : null}

              {spotSetup.passed && spotSetup.passed.length ? (
                <div style={{ marginBottom: 8, fontSize: "0.68rem", color: "#86efac" }}>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>What passed</div>
                  <ul style={{ margin: 0, paddingLeft: 16 }}>
                    {spotSetup.passed.map(function (f, i) {
                      return <li key={i}>{f}</li>;
                    })}
                  </ul>
                </div>
              ) : null}

              <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="interval-btn"
                  style={{ fontSize: "0.68rem", padding: "4px 8px" }}
                  onClick={function () {
                    const full = fullBarsRef.current || bars || [];
                    if (full.length < 40) return;
                    setReplayOn(true);
                    setReplayIndex(Math.max(30, full.length - 40));
                  }}
                  title="Replay last bars offline with the same setup rules"
                >
                  Replay
                </button>
                {replayOn ? (
                  <>
                    <button
                      type="button"
                      className="interval-btn"
                      style={{ fontSize: "0.68rem", padding: "4px 8px" }}
                      onClick={function () {
                        setReplayIndex(function (i) {
                          const full = fullBarsRef.current || [];
                          return Math.min(full.length, i + 1);
                        });
                      }}
                    >
                      Step +1
                    </button>
                    <button
                      type="button"
                      className="interval-btn"
                      style={{ fontSize: "0.68rem", padding: "4px 8px" }}
                      onClick={function () {
                        setReplayIndex(function (i) {
                          return Math.max(30, i - 1);
                        });
                      }}
                    >
                      Step −1
                    </button>
                    <button
                      type="button"
                      className="interval-btn active"
                      style={{ fontSize: "0.68rem", padding: "4px 8px" }}
                      onClick={function () {
                        setReplayOn(false);
                        setReplayIndex(0);
                      }}
                    >
                      Exit replay
                    </button>
                    <span style={{ fontSize: "0.62rem", color: "#6b7c93", alignSelf: "center" }}>
                      bar {replayIndex}/{(fullBarsRef.current || []).length}
                    </span>
                  </>
                ) : null}
              </div>
{spotSetup.side ? (
                <button
                  type="button"
                  className="interval-btn active"
                  onClick={pinSetupToChart}
                  title={
                    spotSetup.canPin
                      ? "Add entry/stop/targets as horizontal drawings"
                      : "Weak checklist — you can still pin, but confluence is low"
                  }
                  style={{
                    width: "100%",
                    marginBottom: 8,
                    fontSize: "0.72rem",
                    padding: "6px 10px",
                    opacity: spotSetup.canPin ? 1 : 0.65,
                  }}
                >
                  {spotSetup.canPin
                    ? "Pin levels to chart"
                    : "Pin anyway (weak checklist)"}
                </button>
              ) : null}
<div
                style={{
                  borderTop: "1px solid rgba(148,163,184,0.12)",
                  paddingTop: 8,
                  fontSize: "0.62rem",
                  color: "#6b7c93",
                  lineHeight: 1.35,
                }}
              >
                Rules-based levels from your chart (structure, ATR, tech score, TF badge).
                Optional funding/context when already loaded. Not financial advice — not a
                guaranteed entry or exit.
              </div>
            </div>
          ) : null}
        </div>


        <span
          className={
            "interval-btn" + (alignInfo.tone === "up" ? " active" : "")
          }
          title={alignInfo.title}
          style={{
            cursor: "default",
            pointerEvents: "none",
            fontSize: "0.72rem",
            fontWeight: 600,
            color:
              alignInfo.tone === "up"
                ? "#39FF14"
                : alignInfo.tone === "down"
                  ? "#FF073A"
                  : undefined,
            borderColor:
              alignInfo.tone === "up"
                ? "rgba(57,255,20,0.45)"
                : alignInfo.tone === "down"
                  ? "rgba(255,7,58,0.45)"
                  : undefined,
          }}
        >
          {alignInfo.label}
        </span>

        <button
          type="button"
          className={
            "interval-btn" +
            (setupMode !== "normal" ? " active" : "")
          }
          title={
            setupMode === "normal"
              ? "Setup NORMAL — looser gates (signals / exploration). Click → Middle."
              : setupMode === "middle"
                ? "Setup MIDDLE — strict confluence; Cautious = warning only; hard risk-off blocks longs. Click → Strict."
                : "Setup STRICT — full gates including Cautious long block. Click → Normal."
          }
          style={{
            fontSize: "0.72rem",
            padding: "4px 10px",
            color:
              setupMode === "strict"
                ? "#fbbf24"
                : setupMode === "middle"
                  ? "#38bdf8"
                  : undefined,
            borderColor:
              setupMode === "strict"
                ? "rgba(251,191,36,0.5)"
                : setupMode === "middle"
                  ? "rgba(56,189,248,0.5)"
                  : undefined,
          }}
          onClick={function () {
            setSetupMode(function (m) {
              if (m === "normal") return "middle";
              if (m === "middle") return "strict";
              return "normal";
            });
          }}
        >
          {setupMode === "strict"
            ? "Strict"
            : setupMode === "middle"
              ? "Middle"
              : "Normal"}
        </button>


        <button
          type="button"
          className={"interval-btn" + (scannerOn ? " active" : "")}
          title={
            scannerOn
              ? "Setup scanner ON — 15m ARM + Strict trigger (15m/1H). Click to stop."
              : "Setup scanner OFF — click to scan ARM (15m) + Strict trigger (15m/1H)."
          }
          style={{
            fontSize: "0.72rem",
            padding: "4px 10px",
            color: scannerOn ? "#39FF14" : undefined,
            borderColor: scannerOn ? "rgba(57,255,20,0.45)" : undefined,
          }}
          onClick={function () {
            setScannerOn(function (v) {
              return !v;
            });
          }}
        >
          {scannerOn ? "Scan·2TF" : "Scan"}
        </button>

        <div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
          <button
            type="button"
            className={"interval-btn" + (showSetupLog ? " active" : "")}
            title="Open setup scanner log (hits / levels / modes)"
            style={{ fontSize: "0.72rem", padding: "4px 10px" }}
            onClick={function () {
              setShowSetupLog(function (v) {
                return !v;
              });
            }}
          >
            Log{setupLog.length ? " " + Math.min(setupLog.length, 99) : ""}
          </button>
          {showSetupLog ? (
            <div
              className="side-flyout"
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                left: 0,
                zIndex: 600,
                width: 340,
                maxHeight: 420,
                overflowY: "auto",
                padding: 10,
              }}
            >
              <div
                className="side-flyout-title"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <span>Setup log</span>
                <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="interval-btn"
                    style={{ fontSize: "0.6rem", padding: "2px 6px", height: 22 }}
                    title="Remove only non-hit rows"
                    onClick={function () {
                      setSetupLog(function (prev) {
                        return prev.filter(function (ev) {
                          if (ev.outcome === "hit") return true;
                          const t = ev.touches || {};
                          return !!(t.t1 || t.t2);
                        });
                      });
                    }}
                  >
                    Keep hits
                  </button>
                  <button
                    type="button"
                    className="interval-btn"
                    style={{ fontSize: "0.6rem", padding: "2px 6px", height: 22 }}
                    title="Clear all logged setups"
                    onClick={function () {
                      setSetupLog([]);
                      scannerSeenRef.current = {};
                    }}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    className="interval-btn"
                    style={{ fontSize: "0.6rem", padding: "2px 6px", height: 22 }}
                    onClick={function () {
                      setShowSetupLog(false);
                    }}
                  >
                    ✕
                  </button>
                </span>
              </div>

              <div className="side-flyout-note" style={{ marginBottom: 6 }}>
                {scannerOn ? "Scanner on · " : "Scanner off · "}
                Strict dual · Strict only · Hits filter for study
                {scannerStatus ? (
                  <div style={{ marginTop: 4, color: "#94a3b8" }}>{scannerStatus}</div>
                ) : null}
              </div>

              {(function () {
                function isHitRow(ev) {
                  if (!ev) return false;
                  if (ev.outcome === "hit") return true;
                  const t = ev.touches || {};
                  return !!(t.t1 || t.t2);
                }
                function isMissRow(ev) {
                  return ev && (ev.outcome === "miss" || (ev.touches && ev.touches.stop && !isHitRow(ev)));
                }
                const hits = setupLog.filter(isHitRow);
                const misses = setupLog.filter(isMissRow);
                const openRows = setupLog.filter(function (ev) {
                  return !isHitRow(ev) && !isMissRow(ev);
                });
                const byMode = { strict: 0 };
                hits.forEach(function (ev) {
                  if (byMode[ev.mode] != null) byMode[ev.mode]++;
                  else byMode[ev.mode] = 1;
                });

                let visible = setupLog;
                if (setupLogFilter === "hits") visible = hits;
                else if (setupLogFilter === "miss") visible = misses;
                else if (setupLogFilter === "open") visible = openRows;

                function renderRow(ev) {
                  const touchList = Object.keys(ev.touches || {});
                  return (
                    <div
                      key={ev.id}
                      className="side-alert-row"
                      style={{
                        borderBottom: "1px solid rgba(148,163,184,0.12)",
                        paddingBottom: 8,
                        marginBottom: 8,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 6,
                          alignItems: "flex-start",
                        }}
                      >
                        <div style={{ fontWeight: 600, color: "#e8eef7", flex: 1, fontSize: "0.72rem" }}>
                          {ev.side === "long" ? "▲" : "▼"}{" "}
                          {ev.stage === "arm"
                            ? "ARM"
                            : String(ev.mode || "strict").toUpperCase()}{" "}
                          · {displaySymbol(ev.symbol)} · {ev.interval}
                          {ev.stage === "arm" && ev.triggerId ? (
                            <span style={{ color: "#38bdf8" }}> · →TRIG</span>
                          ) : null}
                          {ev.stage === "trigger" && ev.armedId ? (
                            <span style={{ color: "#38bdf8" }}> · from ARM</span>
                          ) : null}
                          {isHitRow(ev) ? (
                            <span style={{ color: "#39FF14" }}> · HIT</span>
                          ) : ev.outcome === "miss" ? (
                            <span style={{ color: "#FF073A" }}> · MISS</span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="interval-btn"
                          title="Remove this entry"
                          style={{ fontSize: "0.58rem", padding: "2px 6px", height: 20 }}
                          onClick={function () {
                            setSetupLog(function (prev) {
                              return prev.filter(function (row) {
                                return row.id !== ev.id;
                              });
                            });
                          }}
                        >
                          ✕
                        </button>
                      </div>
                      <div className="side-flyout-note">
                        {ev.at ? new Date(ev.at).toLocaleString() : ""} ·{" "}
                        {ev.price != null ? Number(ev.price).toPrecision(6) : "—"}
                        {ev.regime && ev.regime.label ? " · " + ev.regime.label : ""}
                      </div>
                      <div className="side-flyout-note">
                        TF {ev.tfLabel || "—"} · score {ev.score != null ? ev.score : "—"}
                        {touchList.length ? " · touched " + touchList.join(",") : ""}
                        {ev.note ? " · " + ev.note : ""}
                      </div>
                      <div
                        style={{
                          marginTop: 4,
                          padding: "6px 8px",
                          borderRadius: 6,
                          background: "rgba(15, 23, 42, 0.9)",
                          border: "1px solid rgba(148,163,184,0.15)",
                          fontSize: "0.68rem",
                          fontVariantNumeric: "tabular-nums",
                          color: "#e8eef7",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                          <span style={{ color: "#8b9bb4" }}>Entry</span>
                          <span>
                            {ev.levels && ev.levels.entry != null
                              ? Number(ev.levels.entry).toPrecision(6)
                              : ev.levels && ev.levels.entryLow != null
                                ? Number(ev.levels.entryLow).toPrecision(6)
                                : "—"}
                          </span>
                        </div>
                        {ev.levels &&
                        ev.levels.entryLow != null &&
                        ev.levels.entryHigh != null &&
                        Math.abs(ev.levels.entryHigh - ev.levels.entryLow) /
                          Math.max(Math.abs(ev.levels.entryHigh), 1e-9) >
                          0.0001 ? (
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              gap: 8,
                              color: "#8b9bb4",
                              fontSize: "0.62rem",
                            }}
                          >
                            <span>Entry zone</span>
                            <span>
                              {Number(ev.levels.entryLow).toPrecision(6)} –{" "}
                              {Number(ev.levels.entryHigh).toPrecision(6)}
                            </span>
                          </div>
                        ) : null}
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                          <span style={{ color: "#FF073A" }}>Stop</span>
                          <span>
                            {ev.levels && ev.levels.stop != null
                              ? Number(ev.levels.stop).toPrecision(6)
                              : "—"}
                          </span>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                          <span style={{ color: "#39FF14" }}>Target (T1)</span>
                          <span>
                            {ev.levels && ev.levels.t1 != null
                              ? Number(ev.levels.t1).toPrecision(6)
                              : "—"}
                          </span>
                        </div>
                        {ev.levels && ev.levels.t2 != null ? (
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              gap: 8,
                              color: "#86efac",
                              fontSize: "0.62rem",
                            }}
                          >
                            <span>Target (T2)</span>
                            <span>{Number(ev.levels.t2).toPrecision(6)}</span>
                          </div>
                        ) : null}
                      </div>
                      <div style={{ display: "flex", gap: 4, marginTop: 4, flexWrap: "wrap" }}>
                        {["hit", "miss", "skipped", "open"].map(function (o) {
                          return (
                            <button
                              key={o}
                              type="button"
                              className={"interval-btn" + (ev.outcome === o ? " active" : "")}
                              style={{ fontSize: "0.55rem", padding: "2px 5px", height: 18, textTransform: "capitalize" }}
                              onClick={function () {
                                setSetupLog(function (prev) {
                                  return prev.map(function (row) {
                                    if (row.id !== ev.id) return row;
                                    return Object.assign({}, row, { outcome: o });
                                  });
                                });
                              }}
                            >
                              {o}
                            </button>
                          );
                        })}
                      </div>
                      {(function () {
                        const showDetail =
                          isHitRow(ev) ||
                          ev.outcome === "miss" ||
                          setupLogFilter === "hits";
                        const passed = ev.passed || [];
                        const failed = ev.failed || [];
                        const checks = ev.checklist || [];
                        if (!showDetail && !passed.length && !failed.length && !checks.length) {
                          return null;
                        }
                        return (
                          <div
                            style={{
                              marginTop: 6,
                              padding: "6px 8px",
                              borderRadius: 6,
                              background: isHitRow(ev)
                                ? "rgba(57,255,20,0.06)"
                                : "rgba(15,23,42,0.85)",
                              border: "1px solid rgba(148,163,184,0.12)",
                              fontSize: "0.62rem",
                              lineHeight: 1.35,
                            }}
                          >
                            <div
                              style={{
                                color: "#94a3b8",
                                textTransform: "uppercase",
                                letterSpacing: "0.04em",
                                marginBottom: 4,
                                fontSize: "0.58rem",
                              }}
                            >
                              Checklist at signal
                            </div>
                            {checks.length
                              ? checks.map(function (c, idx) {
                                  const st = c.status || "";
                                  const col =
                                    st === "pass"
                                      ? "#86efac"
                                      : st === "fail"
                                        ? "#fca5a5"
                                        : "#fde68a";
                                  return (
                                    <div key={c.id || idx} style={{ color: col }}>
                                      {st === "pass" ? "✓" : st === "fail" ? "✗" : "•"}{" "}
                                      {c.label || c.id}
                                      {c.detail ? " — " + c.detail : ""}
                                    </div>
                                  );
                                })
                              : null}
                            {passed.length ? (
                              <div style={{ color: "#86efac", marginTop: checks.length ? 4 : 0 }}>
                                <span style={{ color: "#94a3b8" }}>Passed: </span>
                                {passed.join(" · ")}
                              </div>
                            ) : null}
                            {failed.length ? (
                              <div style={{ color: "#fca5a5", marginTop: 2 }}>
                                <span style={{ color: "#94a3b8" }}>Failed / weak: </span>
                                {failed.join(" · ")}
                              </div>
                            ) : null}
                            {!checks.length && !passed.length && !failed.length ? (
                              <div style={{ color: "#8b9bb4" }}>
                                No checklist snapshot stored on this older row.
                              </div>
                            ) : null}
                          </div>
                        );
                      })()}
                    </div>
                  );
                }

                return (
                  <div>
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "1fr 1fr 1fr",
                        gap: 6,
                        marginBottom: 8,
                        fontSize: "0.65rem",
                      }}
                    >
                      <div style={{ color: "#39FF14" }}>Hits {hits.length}</div>
                      <div style={{ color: "#FF073A" }}>Miss {misses.length}</div>
                      <div style={{ color: "#8b9bb4" }}>Other {openRows.length}</div>
                    </div>
                    <div className="side-flyout-note" style={{ marginBottom: 8 }}>
                      Hit modes — Strict {byMode.strict || 0}
                      {" · total "}
                      {setupLog.length}
                    </div>
                    <div style={{ display: "flex", gap: 4, marginBottom: 10, flexWrap: "wrap" }}>
                      {[
                        { id: "hits", label: "Hits" },
                        { id: "miss", label: "Miss" },
                        { id: "open", label: "Open" },
                        { id: "all", label: "All" },
                      ].map(function (f) {
                        return (
                          <button
                            key={f.id}
                            type="button"
                            className={"interval-btn" + (setupLogFilter === f.id ? " active" : "")}
                            style={{ fontSize: "0.62rem", padding: "3px 8px" }}
                            onClick={function () {
                              setSetupLogFilter(f.id);
                            }}
                          >
                            {f.label}
                          </button>
                        );
                      })}
                    </div>
                    {!visible.length ? (
                      <div className="side-flyout-note">
                        Nothing in this filter. Try All, or wait for T1 touches / mark Hit.
                      </div>
                    ) : (
                      visible.map(renderRow)
                    )}
                  </div>
                );
              })()}
            </div>
          ) : null}
        </div>

        <div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
          <button
            type="button"
            className={"interval-btn" + (showAnalysis ? " active" : "")}
            title="Technical + market context analysis"
            style={{ fontSize: "0.72rem", padding: "4px 10px" }}
            onClick={() => {
              setShowAnalysis((v) => !v);
              if (!showAnalysis) {
                setShowIndBox(false);
                setShowWatch(false);
                setShowLiq(false);
                setShowVsBtc(false);
                setShowFunding(false);
              }
            }}
          >
            Analysis
          </button>
          {showAnalysis && chartAnalysis ? (
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                right: 0,
                zIndex: 500,
                width: 280,
                maxHeight: 360,
                overflowY: "auto",
                padding: "10px",
                borderRadius: 10,
                border: "1px solid rgba(148,163,184,0.22)",
                background: "#0f141c",
                boxShadow: "0 12px 28px rgba(0,0,0,0.55)",
                fontSize: "0.72rem",
                color: "#c5d0e0",
              }}
            >
              <div
                style={{
                  fontSize: "0.65rem",
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "#6b7c93",
                  marginBottom: 6,
                }}
              >
                Chart analysis
              </div>
              <div
                style={{
                  fontWeight: 700,
                  fontSize: "0.9rem",
                  color:
                    chartAnalysis.tone === "up"
                      ? "#4ade80"
                      : chartAnalysis.tone === "down"
                        ? "#f87171"
                        : "#e2e8f0",
                  marginBottom: 4,
                }}
              >
                {chartAnalysis.bias}{" "}
                <span style={{ color: "#8b9bb4", fontWeight: 500 }}>
                  ({chartAnalysis.score > 0 ? "+" : ""}
                  {chartAnalysis.score})
                </span>
              </div>
              <div style={{ color: "#94a3b8", marginBottom: 8, lineHeight: 1.35 }}>
                
                <div style={{ marginBottom: 8 }}>
                  <div style={{ fontSize: "0.62rem", letterSpacing: "0.06em", textTransform: "uppercase", color: "#6b7c93" }}>
                    Regime (macro + asset)
                  </div>
                  <div style={{
                    fontWeight: 600,
                    color: regimeInfo.tone === "up" ? "#39FF14" : regimeInfo.tone === "down" ? "#FF073A" : "#e8eef7",
                  }}>
                    {regimeInfo.label} ({regimeInfo.score > 0 ? "+" : ""}{regimeInfo.score})
                  </div>
                  <div style={{ fontSize: "0.68rem", color: "#8b9bb4" }}>{regimeInfo.summary}</div>
                </div>
{chartAnalysis.summary}
              </div>
                {chartAnalysis.patterns && chartAnalysis.patterns.length ? (
                  <div style={{ marginTop: 8, marginBottom: 6 }}>
                    <div
                      style={{
                        fontSize: "0.62rem",
                        letterSpacing: "0.06em",
                        textTransform: "uppercase",
                        color: "#6b7c93",
                        marginBottom: 4,
                      }}
                    >
                      Strict candle patterns
                    </div>
                    {chartAnalysis.patterns.map(function (p, i) {
                      return (
                        <div
                          key={i}
                          style={{
                            fontSize: "0.7rem",
                            color:
                              p.dir === "up"
                                ? "#86efac"
                                : p.dir === "down"
                                  ? "#fca5a5"
                                  : "#c5d0e0",
                            marginBottom: 2,
                          }}
                        >
                          {p.name.replace("Pattern: ", "")} — {p.detail}
                        </div>
                      );
                    })}
                    <div style={{ fontSize: "0.6rem", color: "#6b7c93", marginTop: 4 }}>
                      Shape match only — not a trade signal.
                    </div>
                  </div>
                ) : null}

              <div style={{ display: "grid", gap: 5 }}>
                {(chartAnalysis.factors || []).map(function (f, i) {
                  return (
                    <div
                      key={f.name + "-" + i}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "6px 1fr",
                        gap: 8,
                        alignItems: "start",
                      }}
                    >
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          marginTop: 4,
                          borderRadius: 99,
                          background:
                            f.dir === "up"
                              ? "#4ade80"
                              : f.dir === "down"
                                ? "#f87171"
                                : "#64748b",
                        }}
                      />
                      <div>
                        <div style={{ fontWeight: 600 }}>{f.name}</div>
                        <div style={{ color: "#8b9bb4" }}>{f.detail}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div
                style={{
                  marginTop: 12,
                  paddingTop: 8,
                  borderTop: "1px solid rgba(148,163,184,0.15)",
                }}
              >
                <div
                  style={{
                    fontSize: "0.65rem",
                    letterSpacing: "0.06em",
                    textTransform: "uppercase",
                    color: "#6b7c93",
                    marginBottom: 6,
                  }}
                >
                  Market context
                </div>
                {!marketCtx ? (
                  <div style={{ color: "#8b9bb4" }}>
                    {marketCtxStatus || "Loading..."}
                  </div>
                ) : (
                  <div style={{ display: "grid", gap: 5 }}>
                    {marketCtx.cgName ? (
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "#8b9bb4" }}>Name</span>
                        <span>{marketCtx.cgName}</span>
                      </div>
                    ) : null}
                    {marketCtx.rank != null ? (
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "#8b9bb4" }}>MCap rank</span>
                        <span>#{marketCtx.rank}</span>
                      </div>
                    ) : null}
                    {marketCtx.marketCap != null ? (
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "#8b9bb4" }}>Market cap</span>
                        <span>{formatUsd(marketCtx.marketCap)}</span>
                      </div>
                    ) : null}
                    {marketCtx.volume24h != null ? (
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "#8b9bb4" }}>24h volume</span>
                        <span>{formatUsd(marketCtx.volume24h)}</span>
                      </div>
                    ) : null}
                    {marketCtx.change24h != null ? (
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "#8b9bb4" }}>24h change</span>
                        <span
                          style={{
                            color: marketCtx.change24h >= 0 ? "#4ade80" : "#f87171",
                          }}
                        >
                          {(marketCtx.change24h >= 0 ? "+" : "") +
                            marketCtx.change24h.toFixed(2)}
                          %
                        </span>
                      </div>
                    ) : null}
                    {marketCtx.liquidity ? (
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "#8b9bb4" }}>Liquidity</span>
                        <span>{marketCtx.liquidity}</span>
                      </div>
                    ) : null}
                    <div style={{ fontSize: "0.62rem", color: "#6b7c93", marginTop: 4 }}>
                      {marketCtxStatus}
                      {marketCtx.notes && marketCtx.notes.length
                        ? " · " + marketCtx.notes.join(" · ")
                        : ""}
                    </div>
                  </div>
                )}
              </div>
              <div
                style={{
                  marginTop: 10,
                  paddingTop: 8,
                  borderTop: "1px solid rgba(148,163,184,0.12)",
                  fontSize: "0.62rem",
                  color: "#6b7c93",
                  lineHeight: 1.35,
                }}
              >
                Technical = your chart candles. Context = free public market stats when
                available (not full fundamental research). Not financial advice and not a
                prediction of future price.
              </div>
            </div>
          ) : null}
        </div>

<button
          type="button"
          className={"interval-btn" + (showSessions ? " active" : "")}
          title="Session markers (intraday): London 08:00 UTC, NY 13:30 UTC — off on 1D/1W"
          style={{ fontSize: "0.72rem", padding: "4px 10px" }}
          onClick={() => setShowSessions((v) => !v)}
        >
          Sessions
        </button>

<div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
          <button
            type="button"
            className={"interval-btn" + (showFunding ? " active" : "")}
            title="Perp funding rate"
            style={{ fontSize: "0.72rem", padding: "4px 10px" }}
            onClick={() => {
              setShowFunding((v) => !v);
              if (!showFunding) {
                setShowIndBox(false);
                setShowWatch(false);
                setShowLiq(false);
                setShowVsBtc(false);
              }
            }}
          >
            Funding
          </button>
          {showFunding ? (
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                left: 0,
                zIndex: 120,
                width: 220,
                minHeight: 72,
                padding: "8px",
                borderRadius: 10,
                border: "1px solid rgba(148,163,184,0.22)",
                background: "#0f141c",
                boxShadow: "0 12px 28px rgba(0,0,0,0.55)",
                fontSize: "0.72rem",
                color: "#c5d0e0",
              }}
            >
              <div
                style={{
                  fontSize: "0.65rem",
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "#6b7c93",
                  padding: "2px 4px 8px",
                }}
              >
                Funding rate
              </div>
              {!funding ? (
                <div style={{ color: "#8b9bb4", padding: "8px 4px", lineHeight: 1.4 }}>
                  {fundingStatus || "Loading…"}
                </div>
              ) : (
                <div style={{ display: "grid", gap: 6, padding: "0 4px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#8b9bb4" }}>Symbol</span>
                    <span>{funding.symbol}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                    <span style={{ color: "#8b9bb4" }}>Rate</span>
                    <span
                      style={{
                        color: funding.ratePct >= 0 ? "#4ade80" : "#f87171",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {(funding.ratePct >= 0 ? "+" : "") + funding.ratePct.toFixed(4)}%
                    </span>
                  </div>
                  {funding.mark != null ? (
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span style={{ color: "#8b9bb4" }}>Mark</span>
                      <span style={{ fontVariantNumeric: "tabular-nums" }}>
                        {funding.mark < 1
                          ? funding.mark.toPrecision(5)
                          : funding.mark.toLocaleString(undefined, { maximumFractionDigits: 4 })}
                      </span>
                    </div>
                  ) : null}
                  {funding.nextFundingTime ? (
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span style={{ color: "#8b9bb4" }}>Next</span>
                      <span style={{ fontSize: "0.68rem" }}>
                        {new Date(funding.nextFundingTime).toLocaleTimeString()}
                      </span>
                    </div>
                  ) : null}
                  <div style={{ fontSize: "0.62rem", color: "#6b7c93", marginTop: 4 }}>
                    {fundingStatus}
                    <br />
                    Perp funding (not spot). + = longs pay shorts.
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>

<div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
          <button
            type="button"
            className={"interval-btn" + (showVsBtc ? " active" : "")}
            title="vs BTC relative strength"
            style={{ fontSize: "0.72rem", padding: "4px 10px" }}
            onClick={() => {
              setShowVsBtc((v) => !v);
              if (!showVsBtc) {
                setShowIndBox(false);
                setShowWatch(false);
                setShowLiq(false);
                setShowFunding(false);
              }
            }}
          >
            vs BTC
          </button>
          {showVsBtc ? (
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                left: 0,
                zIndex: 120,
                width: 220,
                minHeight: 72,
                padding: "8px",
                borderRadius: 10,
                border: "1px solid rgba(148,163,184,0.22)",
                background: "#0f141c",
                boxShadow: "0 12px 28px rgba(0,0,0,0.55)",
                fontSize: "0.72rem",
                color: "#c5d0e0",
              }}
            >
              <div
                style={{
                  fontSize: "0.65rem",
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "#6b7c93",
                  padding: "2px 4px 8px",
                }}
              >
                vs BTC
              </div>
              {!vsBtc ? (
                <div style={{ color: "#8b9bb4", padding: "8px 4px", lineHeight: 1.4 }}>
                  {vsBtcStatus || "Open this menu to load vs BTC…"}
                </div>
              ) : (
                <div style={{ display: "grid", gap: 6, padding: "0 4px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#8b9bb4" }}>Ratio</span>
                    <span style={{ fontVariantNumeric: "tabular-nums" }}>
                      {vsBtc.ratio < 0.0001
                        ? vsBtc.ratio.toExponential(3)
                        : vsBtc.ratio.toPrecision(5)}
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#8b9bb4" }}>Asset</span>
                    <span
                      style={{
                        color: vsBtc.assetPct >= 0 ? "#4ade80" : "#f87171",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {(vsBtc.assetPct >= 0 ? "+" : "") + vsBtc.assetPct.toFixed(2)}%
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#8b9bb4" }}>BTC</span>
                    <span
                      style={{
                        color: vsBtc.btcPct >= 0 ? "#4ade80" : "#f87171",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {(vsBtc.btcPct >= 0 ? "+" : "") + vsBtc.btcPct.toFixed(2)}%
                    </span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginTop: 4,
                      paddingTop: 6,
                      borderTop: "1px solid rgba(148,163,184,0.12)",
                      fontWeight: 600,
                    }}
                  >
                    <span>Relative</span>
                    <span
                      style={{
                        color: vsBtc.rel >= 0 ? "#22d3ee" : "#fbbf24",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {(vsBtc.rel >= 0 ? "+" : "") + vsBtc.rel.toFixed(2)}%
                    </span>
                  </div>
                  <div style={{ fontSize: "0.62rem", color: "#6b7c93", marginTop: 4 }}>
                    Same window as chart · ratio Δ{" "}
                    {(vsBtc.ratioPct >= 0 ? "+" : "") + vsBtc.ratioPct.toFixed(2)}%
                    {vsBtcStatus ? " · " + vsBtcStatus : ""}
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>

        
<div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
          <button
            type="button"
            className={"interval-btn" + (showLiq ? " active" : "")}
            onClick={() => {
              setShowLiq((v) => !v);
              if (!showLiq) {
                setShowIndBox(false);
                setShowWatch(false);
                setShowVsBtc(false);
                setShowFunding(false);
              }
            }}
            title="Order book depth panel"
            style={{ fontSize: "0.72rem", padding: "4px 10px" }}
          >
            Book
          </button>
          {showLiq ? (
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                left: 0,
                zIndex: 500,
                width: 220,
                maxHeight: 340,
                overflowY: "auto",
                padding: "8px",
                borderRadius: 10,
                border: "1px solid rgba(148,163,184,0.22)",
                background: "#0f141c",
                boxShadow: "0 12px 28px rgba(0,0,0,0.55)",
              }}
            >
              <div
                style={{
                  fontSize: "0.65rem",
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "#6b7c93",
                  padding: "2px 4px 6px",
                  display: "flex",
                  justifyContent: "space-between",
                }}
              >
                <span>Book depth</span>
                <span style={{ textTransform: "none", letterSpacing: 0 }}>{bookStatus}</span>
              </div>
              {!book ? (
                <div style={{ fontSize: "0.72rem", color: "#8b9bb4", padding: 8 }}>
                  Loading book…
                </div>
              ) : (
                bookHeatRows(book).map((row, i) => (
                  <div
                    key={row.side + "-" + row.price + "-" + i}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "64px 1fr 52px",
                      gap: 6,
                      alignItems: "center",
                      marginBottom: 3,
                      fontSize: "0.68rem",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    <span style={{ color: row.side === "ask" ? "#f87171" : "#4ade80" }}>
                      {row.price < 1
                        ? row.price.toPrecision(4)
                        : row.price.toLocaleString(undefined, { maximumFractionDigits: 4 })}
                    </span>
                    <div
                      style={{
                        height: 8,
                        borderRadius: 3,
                        background: "rgba(148,163,184,0.08)",
                        overflow: "hidden",
                      }}
                    >
                      <div
                        style={{
                          height: "100%",
                          width: row.pct + "%",
                          borderRadius: 3,
                          background:
                            row.side === "ask"
                              ? "linear-gradient(90deg, rgba(239,68,68,0.15), rgba(239,68,68,0.85))"
                              : "linear-gradient(90deg, rgba(34,197,94,0.15), rgba(34,197,94,0.85))",
                        }}
                      />
                    </div>
                    <span style={{ color: "#8b9bb4", textAlign: "right" }}>
                      {row.size >= 1000
                        ? (row.size / 1000).toFixed(1) + "k"
                        : row.size < 1
                          ? row.size.toPrecision(3)
                          : row.size.toFixed(2)}
                    </span>
                  </div>
                ))
              )}
              <div
                style={{
                  marginTop: 6,
                  fontSize: "0.62rem",
                  color: "#6b7c93",
                  padding: "4px 2px 0",
                }}
              >
                Asks (red) · Bids (green) · depth size
              </div>
            </div>
          ) : null}
        </div>


        <div className="topbar-right">
          <div
            className={
              "top-live-chip" +
              (String(liveState).indexOf("LIVE") >= 0 ? " on" : "")
            }
            title={
              liveLagMs != null
                ? "Estimated feed lag ~" +
                  liveLagMs +
                  " ms after clock-offset correction (rolling median)."
                : "Live feed status"
            }
          >
            <span className="top-live-dot" />
            <span>
              {String(liveState).indexOf("LIVE") >= 0
                ? String(liveState).replace("● ", "")
                : liveState}
            </span>
            {liveLagMs != null && String(liveState).indexOf("LIVE") >= 0 ? (
              <span className="top-live-lag">{liveLagMs}ms</span>
            ) : null}
          </div>
          <button
            type="button"
            className="interval-btn"
            title="Sign out"
            onClick={function () {
              setPublicModeUnlocked(false);
              setPublicMode(false);
            }}
          >
            Sign out
          </button>
        </div>

      </header>

      <div className="workspace">
        <aside className="draw-sidebar" aria-label="Chart tools">

          <div className="side-group" title="Share">
            <button
              type="button"
              className="tool-btn"
              title={shareHint || "Copy shareable chart link"}
              aria-label="Share"
              onClick={async function () {
                const url = writeParams(symbol, interval, drawings);
                try {
                  await navigator.clipboard.writeText(url);
                  setShareHint("OK");
                } catch (e) {
                  try {
                    window.prompt("Copy link:", url);
                    setShareHint("Copy");
                  } catch (e2) {
                    setShareHint("Err");
                  }
                }
                window.setTimeout(function () {
                  setShareHint("");
                }, 2000);
              }}
            >
              {shareHint === "OK" || shareHint === "Link copied" ? "✓" : "⤴"}
            </button>
          </div>

          {/* —— Analysis tools —— */}
          <div className="side-group" title="Analysis">
            <div style={{ position: "relative", width: "100%" }}>
              <button
                type="button"
                title="Indicators"
                aria-label="Indicators"
                className={"tool-btn" + (showIndBox ? " active" : "")}
                onClick={() => {
                  setShowIndBox((v) => !v);
                  if (!showIndBox) {
                    setShowOverlayBox(false);
                    setShowWatch(false);
                    setShowLiq(false);
                  }
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M4 19V5" />
                  <path d="M4 19h16" />
                  <path d="M8 15v-3" />
                  <path d="M12 15V8" />
                  <path d="M16 15v-5" />
                </svg>
              </button>
              {showIndBox ? (
                <div className="side-flyout">
                  <div className="side-flyout-title">Indicators</div>
                  {[
                    ["SMA 50", showSma50, setShowSma50],
                    ["SMA 200", showSma200, setShowSma200],
                    ["EMA 9", showEma9, setShowEma9],
                    ["EMA 21", showEma21, setShowEma21],
                    ["EMA 50", showEma50, setShowEma50],
                    ["BB", showBb, setShowBb],
                    ["VWAP", showVwap, setShowVwap],
                    ["RSI", showRsi, setShowRsi],
                    ["MACD", showMacd, setShowMacd],
                    ["Stoch", showStoch, setShowStoch],
                    ["ATR", showAtr, setShowAtr],
                  ].map(([label, val, set]) => (
                    <label key={label} className={"side-check" + (val ? " on" : "")}>
                      <input
                        type="checkbox"
                        checked={val}
                        onChange={(e) => set(e.target.checked)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              ) : null}
            </div>

            <div style={{ position: "relative", width: "100%" }}>
              <button
                type="button"
                title="Overlays"
                aria-label="Overlays"
                className={"tool-btn" + (showOverlayBox ? " active" : "")}
                onClick={() => {
                  setShowOverlayBox((v) => !v);
                  if (!showOverlayBox) setShowIndBox(false);
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <rect x="3" y="3" width="7" height="7" rx="1" />
                  <rect x="14" y="3" width="7" height="7" rx="1" />
                  <rect x="3" y="14" width="7" height="7" rx="1" />
                  <rect x="14" y="14" width="7" height="7" rx="1" />
                </svg>
              </button>
              {showOverlayBox ? (
                <div className="side-flyout" style={{ width: 210 }}>
                  <div className="side-flyout-title">Overlays</div>
                  <div className="side-presets">
                    {[
                      ["clean", "Clean"],
                      ["intraday", "Intraday"],
                      ["scalp", "Scalp"],
                      ["structure", "Structure"],
                    ].map(function (p) {
                      return (
                        <button
                          key={p[0]}
                          type="button"
                          className={"side-preset" + (overlayPreset === p[0] ? " active" : "")}
                          onClick={function () {
                            applyOverlayPreset(p[0]);
                          }}
                        >
                          {p[1]}
                        </button>
                      );
                    })}
                  </div>
                  {[
                    ["Prior day (PDH/PDL/PDC)", showPriorDay, setShowPriorDay],
                    ["Live price line", showLiveLine, setShowLiveLine],
                    ["Setup levels", showSetupLevels, setShowSetupLevels],
                    ["Long + short structure", showLongShort, setShowLongShort],
                    ["Book walls", showBookWalls, setShowBookWalls],
                    ["Liquidity overlay", showLiqOverlay, setShowLiqOverlay],
                  ].map(function (row) {
                    return (
                      <label
                        key={row[0]}
                        className={"side-check" + (row[1] ? " on" : "")}
                      >
                        <input
                          type="checkbox"
                          checked={row[1]}
                          onChange={function (e) {
                            row[2](e.target.checked);
                          }}
                        />
                        {row[0]}
                      </label>
                    );
                  })}
                  <div className="side-flyout-note">
                    Sessions stay on the Sessions control. Walls use the live book.
                  </div>
                </div>
              ) : null}
            </div>

            <button
              type="button"
              title="Multi-timeframe split"
              aria-label="Multi-TF"
              className={"tool-btn" + (showMultiTf ? " active" : "")}
              onClick={() =>
                setShowMultiTf((v) => {
                  const next = !v;
                  if (next) {
                    setShowCompare(false);
                    setWsOn(false);
                    setPaneFocus("main");
                  }
                  return next;
                })
              }
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="3" y="3" width="8" height="18" rx="1" />
                <rect x="13" y="3" width="8" height="8" rx="1" />
                <rect x="13" y="13" width="8" height="8" rx="1" />
              </svg>
            </button>

            <div style={{ position: "relative", width: "100%" }}>
              <button
                type="button"
                title="Compare asset"
                aria-label="Compare"
                className={"tool-btn" + (showCompare ? " active" : "")}
                onClick={() => {
                  setShowCompare((v) => {
                    const next = !v;
                    if (next) {
                      setShowMultiTf(false);
                      setWsOn(false);
                    }
                    return next;
                  });
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M4 6h16" />
                  <path d="M4 12h10" />
                  <path d="M4 18h13" />
                  <path d="M18 10l2 2-2 2" />
                </svg>
              </button>
              {showCompare ? (
                <div className="side-flyout" style={{ width: 180 }}>
                  <div className="side-flyout-title">Compare</div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const next = normalizeSymbol(compareInput.trim() || "ETH-USD");
                      setCompareSymbol(next);
                      setCompareInput(displaySymbol(next));
                      setPaneFocus("compare");
                    }}
                    className="side-compare-form"
                  >
                    <input
                      value={compareInput}
                      onChange={(e) => setCompareInput(e.target.value)}
                      onBlur={() => {
                        const next = normalizeSymbol(compareInput.trim() || compareSymbol);
                        setCompareSymbol(next);
                        setCompareInput(displaySymbol(next));
                      }}
                      placeholder="ETH-USD"
                      autoComplete="off"
                    />
                    <button type="submit">Go</button>
                  </form>
                  <div className="side-flyout-note">
                    Same timeframe as main chart. {compareStatus || ""}
                  </div>
                </div>
              ) : null}
            </div>

            <div style={{ position: "relative", width: "100%" }}>
              <button
                type="button"
                title="Price alerts — click to show/hide log (stays armed)"
                aria-label="Alerts"
                className={"tool-btn" + (alertsOn ? " active" : "")}
                onClick={async () => {
                  if (!alertsOn) {
                    try {
                      if (
                        typeof Notification !== "undefined" &&
                        Notification.permission === "default"
                      ) {
                        await Notification.requestPermission();
                      }
                    } catch (_) {}
                    firedRef.current = {};
                    lastPriceRef.current = bars.length
                      ? bars[bars.length - 1].close
                      : null;
                    setAlertsOn(true);
                    setAlertPanelOpen(true);
                  } else {
                    // Alerts stay on — bell only shows/hides the log panel
                    setAlertPanelOpen(function (v) {
                      return !v;
                    });
                  }
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                  <path d="M10 18a2 2 0 0 0 4 0" />
                </svg>
              </button>
          <button
            type="button"
            className={"interval-btn" + (alertsRespectMacro ? " active" : "")}
            title="When on: suppress long-biased alerts in hard risk-off (and short-biased in hard risk-on). Stop hits still fire."
            onClick={function () {
              setAlertsRespectMacro(function (v) {
                return !v;
              });
            }}
          >
            Macro
          </button>

              {alertsOn && alertPanelOpen && alertLog.length ? (
                <div className="side-flyout" style={{ width: 240, maxHeight: 260 }}>
                  <div
                    className="side-flyout-title"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <span>Recent alerts</span>
                    <span style={{ display: "inline-flex", gap: 4 }}>
                      <button
                        type="button"
                        className="interval-btn"
                        title="Clear history"
                        style={{ fontSize: "0.6rem", padding: "2px 6px", height: 22 }}
                        onClick={function () {
                          setAlertLog([]);
                          setAlertPanelOpen(false);
                        }}
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        className="interval-btn"
                        title="Turn alerts off"
                        style={{ fontSize: "0.6rem", padding: "2px 6px", height: 22 }}
                        onClick={function () {
                          setAlertsOn(false);
                          setAlertPanelOpen(false);
                        }}
                      >
                        Off
                      </button>
                      <button
                        type="button"
                        className="interval-btn"
                        title="Close panel — alerts stay ON"
                        style={{ fontSize: "0.6rem", padding: "2px 6px", height: 22 }}
                        onClick={function () {
                          setAlertPanelOpen(false);
                        }}
                      >
                        ✕
                      </button>
                    </span>
                  </div>
                  {alertLog.map((a) => (
                    <div key={a.id} className="side-alert-row">
                      <div>{a.text}</div>
                      <div className="side-flyout-note">{a.at}</div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>


            <div style={{ position: "relative", width: "100%" }}>
              <button
                type="button"
                title="Multi-pane workspace"
                aria-label="Workspace"
                className={"tool-btn" + (wsOn ? " active" : "")}
                onClick={() => {
                  setWsOn((v) => {
                    const next = !v;
                    if (next) {
                      setShowMultiTf(false);
                      setShowCompare(false);
                      setPaneFocus("p0");
                      // seed p0 from main
                      setWsPanes((prev) => {
                        const n = prev.slice();
                        n[0] = { ...n[0], symbol: symbol, interval: interval };
                        return n;
                      });
                    } else {
                      setPaneFocus("main");
                    }
                    return next;
                  });
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <rect x="3" y="3" width="8" height="8" rx="1" />
                  <rect x="13" y="3" width="8" height="8" rx="1" />
                  <rect x="3" y="13" width="8" height="8" rx="1" />
                  <rect x="13" y="13" width="8" height="8" rx="1" />
                </svg>
              </button>
              {wsOn ? (
                <div className="side-flyout" style={{ width: 160 }}>
                  <div className="side-flyout-title">Workspace</div>
                  <div className="side-presets">
                    <button
                      type="button"
                      className={"side-preset" + (wsLayout === 2 ? " active" : "")}
                      onClick={() => setWsLayout(2)}
                    >
                      2 panes
                    </button>
                    <button
                      type="button"
                      className={"side-preset" + (wsLayout === 4 ? " active" : "")}
                      onClick={() => setWsLayout(4)}
                    >
                      4 panes
                    </button>
                  </div>
                  <div className="side-flyout-note">
                    Each pane has its own symbol &amp; TF. Click a pane to draw on it.
                    Pane 1 tracks the main ticker.
                  </div>
                </div>
              ) : null}
            </div>

          <div className="draw-divider" />

          {/* —— Drawing tools —— */}
          {TOOL_GROUPS.map((group, gi) => (
            <div key={gi} style={{ display: "contents" }}>
              {gi > 0 && <div className="draw-divider" />}
              {group.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  title={t.label}
                  aria-label={t.label}
                  className={`tool-btn ${t.extraClass || ""}${drawTool === t.id ? " active" : ""}`}
                  onClick={() => {
                    setDrawTool(t.id);
                    setTrendDraft(null);
                  }}
                >
                  {t.icon}
                </button>
              ))}
            </div>
          ))}

          <div className="draw-divider" />

          <button
            type="button"
            title="Clear All Drawings"
            aria-label="Clear All Drawings"
            className="tool-btn danger"
            onClick={() => {
              if (wsOn && String(paneFocus).startsWith("p")) {
                if (paneFocus === "p0") {
                  setDrawings([]);
                  setTrendDraft(null);
                }
                setWsDrawings(function (prev) {
                  return Object.assign({}, prev, { [paneFocus]: [] });
                });
                setWsDrafts(function (prev) {
                  return Object.assign({}, prev, { [paneFocus]: null });
                });
              } else if (showCompare && paneFocus === "compare") {
                setCompareDrawings([]);
                setCompareTrendDraft(null);
              } else {
                setDrawings([]);
                setTrendDraft(null);
              }
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
              <path d="M10 11v6M14 11v6" />
              <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
            </svg>
          </button>
        </aside>

        <main className={"chart-wrap" + (showMultiTf ? " multi-tf" : "") + (showCompare ? " compare-assets" : "") + (alertFlash ? " alert-flash" : "")}>

          {wsOn ? (
            <div className={"ws-grid " + (wsLayout === 4 ? "ws-4" : "ws-2")}>
              {wsPanes.slice(0, wsLayout === 4 ? 4 : 2).map(function (p) {
                const barsP = wsBars[p.id] || [];
                const focused = paneFocus === p.id;
                return (
                  <div
                    key={p.id}
                    className={"ws-pane" + (focused ? " focused" : "")}
                    onMouseDown={function () {
                      setPaneFocus(p.id);
                    }}
                  >
                    <div className="ws-pane-bar">
                      <form
                        className="ws-pane-form"
                        onSubmit={function (e) {
                          e.preventDefault();
                          const input = e.target.elements.sym;
                          const next = normalizeSymbol(input.value);
                          updateWsPane(p.id, { symbol: next });
                        }}
                      >
                        <input
                          name="sym"
                          defaultValue={displaySymbol(p.symbol)}
                          key={p.id + "-" + p.symbol}
                          title="Symbol"
                        />
                        <button type="submit">Go</button>
                      </form>
                      <div className="ws-pane-tfs">
                        {INTERVALS.map(function (iv) {
                          return (
                            <button
                              key={iv.id}
                              type="button"
                              className={
                                "ws-tf" + (p.interval === iv.id ? " active" : "")
                              }
                              onClick={function () {
                                updateWsPane(p.id, { interval: iv.id });
                              }}
                            >
                              {iv.label}
                            </button>
                          );
                        })}
                      </div>
                      <span className="ws-pane-status">
                        {focused ? "DRAW · " : ""}
                        {wsStatus[p.id] || "…"}
                      </span>
                    </div>
                    <div className="ws-pane-chart">
                      {barsP.length > 0 ? (
                        <CandleChart
                          bars={barsP}
                          symbol={p.symbol}
                          interval={p.interval}
                          showSma50={showSma50}
                          showSma200={showSma200}
                          showEma9={showEma9}
                          showEma21={showEma21}
                          showEma50={showEma50}
                          showBb={showBb}
                          showVwap={showVwap}
                          showRsi={showRsi}
                          showMacd={showMacd}
                          showStoch={showStoch}
                          showAtr={showAtr}
                          drawTool={focused ? drawTool : "none"}
                          drawings={p.id === "p0" ? drawings : wsDrawings[p.id] || []}
                          onAddDrawing={function (d) {
                            if (p.id === "p0") {
                              setDrawings(function (prev) {
                                return prev.concat([d]);
                              });
                              return;
                            }
                            setWsDrawings(function (prev) {
                              const cur = prev[p.id] || [];
                              return Object.assign({}, prev, {
                                [p.id]: cur.concat([d]),
                              });
                            });
                          }}
                          onRemoveNear={function (pt) {
                            const removeFrom = function (list) {
                              if (!list || !list.length) return list || [];
                              let best = null;
                              let bestScore = Infinity;
                              for (let i = 0; i < list.length; i++) {
                                const d = list[i];
                                let score = Infinity;
                                if (d.price != null && pt.price != null) {
                                  score = Math.abs(d.price - pt.price) / Math.max(Math.abs(pt.price), 1e-9);
                                } else if (d.t1 != null && pt.time != null) {
                                  score = Math.abs(d.t1 - pt.time) / 86400;
                                } else if (d.time != null && pt.time != null) {
                                  score = Math.abs(d.time - pt.time) / 86400;
                                }
                                if (score < bestScore) {
                                  bestScore = score;
                                  best = d.id;
                                }
                              }
                              if (best == null || bestScore > 0.01) return list;
                              return list.filter(function (d) {
                                return d.id !== best;
                              });
                            };
                            if (p.id === "p0") {
                              setDrawings(removeFrom);
                              return;
                            }
                            setWsDrawings(function (prev) {
                              return Object.assign({}, prev, {
                                [p.id]: removeFrom(prev[p.id] || []),
                              });
                            });
                          }}
                          trendDraft={wsDrafts[p.id] || null}
                          onTrendDraft={function (d) {
                            setWsDrafts(function (prev) {
                              return Object.assign({}, prev, { [p.id]: d });
                            });
                          }}
                          overlayLevels={[]}
                          fitNonce={focused ? fitNonce : 0}
                        />
                      ) : (
                        <div
                          className="chart-panel"
                          style={{
                            display: "grid",
                            placeItems: "center",
                            color: "#8b9bb4",
                            fontSize: "0.75rem",
                          }}
                        >
                          {wsStatus[p.id] || "Loading…"}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}


          <div
            className={
              "ws-legacy" +
              (showMultiTf ? " multi-tf-inner" : "") +
              (showCompare ? " compare-inner" : "")
            }
            style={{
              display: wsOn ? "none" : undefined,
              flex: 1,
              minHeight: 0,
              height: "100%",
              width: "100%",
            }}
          >

          {drawTool !== "none" ? (
            <div className="draw-banner">
              <span>
                {{
                  hline: "Horizontal Line: Click anywhere on chart to place",
                  hline_dot: "Dashed Level: Click anywhere on chart to place",
                  vline: "Vertical Marker: Click any bar or future space to place",
                  trend: trendDraft ? "Trend Line: Click 2nd point" : "Trend Line: Click 1st point",
                  ray: trendDraft ? "Ray: Click direction point" : "Ray: Click start point",
                  extend: trendDraft ? "Extended Line: Click 2nd point" : "Extended Line: Click 1st point",
                  rect: trendDraft ? "Rectangle Zone: Click opposite corner" : "Rectangle Zone: Click first corner",
                  fib: trendDraft ? "Fibonacci Retracement: Click 2nd swing" : "Fibonacci Retracement: Click 1st swing",
                  fibext: trendDraft ? "Fibonacci Extension: Click 2nd swing" : "Fibonacci Extension: Click 1st swing",
                  channel: !trendDraft
                    ? "Parallel Channel: Click point 1 (base start)"
                    : trendDraft.points?.length === 1
                      ? "Parallel Channel: Click point 2 (base end)"
                      : "Parallel Channel: Click point 3 (channel width)",
                  measure: trendDraft ? "Measure: Click end point" : "Measure: Click start point",
                  long: "Long Marker: Click on chart to place entry",
                  short: "Short Marker: Click on chart to place entry",
                }[drawTool] || "Draw mode"}
                {drawings.length ? ` · ${drawings.length} saved` : ""}
              </span>
              <button
                type="button"
                onClick={() => {
                  setDrawTool("none");
                  setTrendDraft(null);
                }}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "inherit",
                  cursor: "pointer",
                  fontSize: "0.78rem",
                  textDecoration: "underline",
                }}
              >
                Done
              </button>
            </div>
          ) : null}

          <div
            className={"multi-main" + (paneFocus === "main" ? " focused" : "")}
            style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column" }}
            onMouseDown={() => setPaneFocus("main")}
          >
          {overlayLegend.length ? (
            <div className="overlay-legend" aria-label="Active overlays">
              {overlayLegend.map(function (c) {
                return (
                  <span
                    key={c.id}
                    className="overlay-chip"
                    style={{ borderColor: c.color, color: c.color }}
                  >
                    {c.label}
                  </span>
                );
              })}
            </div>
          ) : null}

          {bars.length > 0 ? (
            <CandleChart
              bars={chartBars}
              symbol={symbol}
              interval={interval}
              showSma50={showSma50}
              showSma200={showSma200}
              showEma9={showEma9}
              showEma21={showEma21}
              showEma50={showEma50}
              showBb={showBb}
              showVwap={showVwap}
              showRsi={showRsi}
              showMacd={showMacd}
              showStoch={showStoch}
              showAtr={showAtr}
              drawTool={paneFocus === "main" ? drawTool : "none"}
              drawings={showSessions ? drawings.concat(sessionOverlay) : drawings}
              onAddDrawing={(d) => setDrawings((prev) => [...prev, d])}
              onRemoveNear={(pt) => {
                setDrawings((list) => {
                  if (!list || !list.length) return list || [];
                  let best = null;
                  let bestScore = Infinity;
                  for (let i = 0; i < list.length; i++) {
                    const d = list[i];
                    let score = Infinity;
                    if (d.price != null && pt.price != null) {
                      score = Math.abs(d.price - pt.price) / Math.max(Math.abs(pt.price), 1e-9);
                    } else if (d.time != null && pt.time != null) {
                      score = Math.abs(d.time - pt.time) / 86400;
                    } else if (d.t1 != null && pt.time != null) {
                      score = Math.abs(d.t1 - pt.time) / 86400;
                    }
                    if (score < bestScore) {
                      bestScore = score;
                      best = d.id;
                    }
                  }
                  if (best == null || bestScore > 0.01) return list;
                  return list.filter((d) => d.id !== best);
                });
              }}
              trendDraft={trendDraft}
              onTrendDraft={setTrendDraft}
              overlayLevels={chartOverlays}
              fitNonce={fitNonce}
            />
          ) : (
            <div className="chart-panel" style={{ display: "grid", placeItems: "center", color: "#8b9bb4" }}>
              {error || "No data"}
            </div>
          )}
          </div>
          {showMultiTf ? (
            <>
              <MiniChart bars={multiBarsA} label={(multiLabelA || "TF-A") + (multiStatus ? " · " + multiStatus : "")} />
              <MiniChart bars={multiBarsB} label={multiLabelB || "TF-B"} />
            </>
          ) : null}
                    {showCompare ? (
            <div
              className={
                "compare-workspace" + (paneFocus === "compare" ? " focused" : "")
              }
              onMouseDown={() => setPaneFocus("compare")}
            >
              <div className="pane-label">
                {displaySymbol(compareSymbol)} · {String(interval).toUpperCase()}
                {paneFocus === "compare" ? " · drawing" : ""}
                {compareStatus ? " · " + compareStatus : ""}
              </div>
              {compareBars.length > 0 ? (
                <CandleChart
                  bars={compareBars}
                  symbol={compareSymbol}
                  interval={interval}
                  showSma50={showSma50}
                  showSma200={showSma200}
                  showEma9={showEma9}
                  showEma21={showEma21}
                  showEma50={showEma50}
                  showBb={showBb}
                  showVwap={showVwap}
                  showRsi={showRsi}
                  showMacd={showMacd}
                  showStoch={showStoch}
                  showAtr={showAtr}
                  drawTool={paneFocus === "compare" ? drawTool : "none"}
                  drawings={compareDrawings}
                  onAddDrawing={(d) =>
                    setCompareDrawings((prev) => prev.concat([d]))
                  }
                  trendDraft={compareTrendDraft}
                  onTrendDraft={setCompareTrendDraft}
                  overlayLevels={[]}
                />
              ) : (
                <div className="chart-panel" style={{ display: "grid", placeItems: "center", color: "#8b9bb4" }}>
                  {compareStatus || "Load compare symbol"}
                </div>
              )}
            </div>
          ) : null}

        
          </div>
</main>
      </div>

      <footer className={`status${error ? " error" : ""}`}>
        {error || (
          <>
            <span
              className={liveState.startsWith("● LIVE") ? "live-pulse" : ""}
              style={{
                color: liveState.startsWith("● LIVE") ? "#39FF14" : "#8b9bb4",
                fontWeight: 600,
              }}
            >
              {liveState}
            </span>
            {" · "}
            {last
              ? `${displaySymbol(symbol)} · ${interval.toUpperCase()} · last ${last.close} (${chgSign}${chgText}%)`
              : status}
          </>
        )}
        <span className="hint"> · Ctrl/⌘K palette · F fit · Esc · 1–7 TF · templates in palette · $0 stack: LWC (Apache-2.0) · feeds depend on login/keys · not affiliated with venues</span>
      </footer>

      
      

{showPalette ? (
        <div
          className="palette-backdrop"
          onClick={function () {
            setShowPalette(false);
          }}
        >
          <div
            className="palette-modal"
            onClick={function (e) {
              e.stopPropagation();
            }}
            onKeyDown={function (e) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setPaletteIndex(function (i) {
                  return Math.min(i + 1, Math.max(0, paletteFiltered.length - 1));
                });
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setPaletteIndex(function (i) {
                  return Math.max(i - 1, 0);
                });
              } else if (e.key === "Enter") {
                e.preventDefault();
                runPaletteCommand(paletteFiltered[paletteIndex]);
              }
            }}
          >
            <div className="palette-title">
              Command palette
              <span className="palette-focus-tag">
                focus:{" "}
                {wsOn && String(paneFocus).startsWith("p")
                  ? "workspace " + paneFocus
                  : showCompare && paneFocus === "compare"
                    ? "compare"
                    : "main"}
              </span>
            </div>
            <input
              ref={paletteInputRef}
              className="palette-input"
              value={paletteQuery}
              placeholder="Type a command… (templates, TF, fit, workspace)"
              onChange={function (e) {
                setPaletteQuery(e.target.value);
                setPaletteIndex(0);
              }}
            />
            <div className="palette-list">
              {paletteFiltered.length === 0 ? (
                <div className="palette-empty">No matches</div>
              ) : (
                paletteFiltered.map(function (cmd, i) {
                  return (
                    <button
                      key={cmd.id}
                      type="button"
                      className={
                        "palette-item" + (i === paletteIndex ? " active" : "")
                      }
                      onMouseEnter={function () {
                        setPaletteIndex(i);
                      }}
                      onClick={function () {
                        runPaletteCommand(cmd);
                      }}
                    >
                      <span>{cmd.label}</span>
                      {cmd.hint ? (
                        <span className="palette-hint">{cmd.hint}</span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
            <div className="palette-foot">
              ↑↓ navigate · Enter run · Esc close · Ctrl/⌘ K toggle
            </div>
          </div>
        </div>
      ) : null}

    </div>
  );
}

export default function ProChartRoot() {
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}
