export const config = { runtime: "edge" };

function json(data, status, cacheSec) {
  const sec = cacheSec != null ? cacheSec : 20;
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control":
        "public, s-maxage=" + sec + ", stale-while-revalidate=" + sec * 2 + ", max-age=8",
      "Vercel-CDN-Cache-Control": "public, s-maxage=" + sec,
    },
  });
}

function toProduct(symbol) {
  const s = String(symbol || "BTCUSDT").toUpperCase().trim();
  if (s.includes("-")) return s;
  if (s.endsWith("USDT")) return s.slice(0, -4) + "-USD";
  return s + "-USD";
}

function toBinance(symbol) {
  let s = String(symbol || "BTCUSDT").toUpperCase();
  if (s.endsWith("-USD")) s = s.replace("-USD", "USDT");
  if (!s.endsWith("USDT")) s = s + "USDT";
  return s;
}

export default async function handler(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  }
  try {
    const url = new URL(request.url);
    const symbol = url.searchParams.get("symbol") || "BTCUSDT";
    try {
      const product = toProduct(symbol);
      const res = await fetch(
        "https://api.exchange.coinbase.com/products/" +
          encodeURIComponent(product) +
          "/stats",
        { headers: { Accept: "application/json" } }
      );
      if (res.ok) {
        const j = await res.json();
        const last = parseFloat(j.last);
        const open = parseFloat(j.open);
        const chg =
          open && open !== 0 && Number.isFinite(last)
            ? ((last - open) / open) * 100
            : null;
        if (Number.isFinite(last)) {
          return json(
            { price: last, changePct: chg, source: "coinbase" },
            200,
            15
          );
        }
      }
    } catch (_) {}
    const b = toBinance(symbol);
    const res = await fetch(
      "https://api.binance.us/api/v3/ticker/24hr?symbol=" + encodeURIComponent(b),
      { headers: { Accept: "application/json" } }
    );
    if (!res.ok) throw new Error("mark " + res.status);
    const j = await res.json();
    const last = parseFloat(j.lastPrice);
    const chg = parseFloat(j.priceChangePercent);
    return json(
      {
        price: last,
        changePct: Number.isFinite(chg) ? chg : null,
        source: "binance",
      },
      200,
      15
    );
  } catch (e) {
    return json({ error: (e && e.message) || "fail" }, 502, 5);
  }
}
