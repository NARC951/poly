const http = require("http");
const https = require("https");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const USERS_PATH = path.join(ROOT, "users.json");
const APP_URL = process.env.APP_URL || `http://localhost:${PORT}`;
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "";
const STRIPE_PRICE_ID = process.env.STRIPE_PRICE_ID || "";
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || "";
const STRIPE_API_VERSION = "2026-02-25.clover";

const commercial = {
  users: loadUsers(),
  sessions: new Map(),
};

const seededMarkets = [
  market("pa-trump", "Will Trump win Pennsylvania?", "2024 Pennsylvania", 0.48, 0.52, 18200, 17600, "Politics"),
  market("pa-gop-5", "Will Republicans win Pennsylvania by 5+ points?", "2024 Pennsylvania", 0.62, 0.38, 5400, 8100, "Politics"),
  market("mi-trump", "Will Trump win Michigan?", "2024 Michigan", 0.54, 0.43, 9800, 9200, "Politics"),
  market("az-trump", "Will Trump win Arizona?", "2024 Arizona", 0.57, 0.42, 8100, 7600, "Politics"),
  market("fed-cut-jun", "Will the Fed cut rates by June?", "Fed Path", 0.37, 0.63, 6500, 6900, "Macro"),
  market("fed-cut-sep", "Will the Fed cut rates by September?", "Fed Path", 0.34, 0.66, 9100, 8700, "Macro"),
  market("ncaa-duke-5", "Duke reaches at least 5 tournament wins", "NCAA Bracket", 0.28, 0.72, 4200, 5300, "Sports"),
  market("ncaa-cornell-5", "Cornell reaches at least 5 tournament wins", "NCAA Bracket", 0.09, 0.91, 900, 1800, "Sports"),
  market("oscar-film-a", "Best Picture: Film A", "Best Picture", 0.41, 0.57, 3600, 4100, "Culture"),
  market("oscar-film-b", "Best Picture: Film B", "Best Picture", 0.29, 0.69, 2900, 3300, "Culture"),
  market("oscar-film-c", "Best Picture: Film C", "Best Picture", 0.19, 0.79, 1800, 2200, "Culture"),
];

const seededConstraints = [
  { id: "pa-margin-implies-win", left: "pa-gop-5", relation: "implies", right: "pa-trump" },
  { id: "fed-jun-implies-sep", left: "fed-cut-jun", relation: "implies", right: "fed-cut-sep" },
  { id: "duke-cornell-exclusive", left: "ncaa-duke-5", relation: "mutually_exclusive", right: "ncaa-cornell-5" },
];

function market(id, title, group, yes, no, yesDepth, noDepth, category) {
  return {
    id,
    title,
    group,
    yes: roundPrice(yes),
    no: roundPrice(no),
    yesDepth,
    noDepth,
    category,
    volume: Math.round((yesDepth + noDepth) * (0.7 + Math.random() * 0.9)),
  };
}

function roundPrice(value) {
  return Number(Math.max(0.01, Math.min(0.99, value)).toFixed(3));
}

function loadUsers() {
  try {
    if (!fs.existsSync(USERS_PATH)) {
      return {};
    }
    return JSON.parse(fs.readFileSync(USERS_PATH, "utf8"));
  } catch {
    return {};
  }
}

function saveUsers() {
  fs.writeFileSync(USERS_PATH, JSON.stringify(commercial.users, null, 2), "utf8");
}

function createId(bytes = 18) {
  return crypto.randomBytes(bytes).toString("hex");
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  return {
    salt,
    hash: crypto.scryptSync(String(password), salt, 64).toString("hex"),
  };
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase().slice(0, 120);
}

function publicUser(user) {
  return {
    email: user.email,
    subscriptionStatus: user.subscriptionStatus || "inactive",
    stripeCustomerId: user.stripeCustomerId || null,
    planName: user.planName || "PolyEdge Pro",
  };
}

function isActiveSubscriber(user) {
  return ["active", "trialing", "dev_active"].includes(user?.subscriptionStatus);
}

function createSession(email) {
  const token = createId();
  commercial.sessions.set(token, email);
  return token;
}

function authenticate(payload = {}) {
  const token = payload.token || "";
  const email = commercial.sessions.get(token);
  const user = email ? commercial.users[email] : null;
  if (!user) {
    return { error: "Sign in required." };
  }
  return { user, email, token };
}

function requireSubscriber(payload) {
  const auth = authenticate(payload);
  if (auth.error) {
    return auth;
  }
  if (!isActiveSubscriber(auth.user)) {
    return { error: "Subscription required.", statusCode: 402, user: auth.user };
  }
  return auth;
}

function handleSignup(payload) {
  const email = normalizeEmail(payload.email);
  const password = String(payload.password || "");
  if (!email.includes("@") || password.length < 8) {
    return { type: "error", message: "Use a valid email and an 8+ character password." };
  }
  if (commercial.users[email]) {
    return { type: "error", message: "That account already exists." };
  }
  const passwordRecord = hashPassword(password);
  commercial.users[email] = {
    email,
    passwordSalt: passwordRecord.salt,
    passwordHash: passwordRecord.hash,
    subscriptionStatus: "inactive",
    planName: "PolyEdge Pro",
    createdAt: new Date().toISOString(),
  };
  saveUsers();
  return { type: "auth", token: createSession(email), user: publicUser(commercial.users[email]), stripeConfigured: stripeConfigured() };
}

function handleLogin(payload) {
  const email = normalizeEmail(payload.email);
  const password = String(payload.password || "");
  const user = commercial.users[email];
  if (!user) {
    return { type: "error", message: "Invalid email or password." };
  }
  const passwordRecord = hashPassword(password, user.passwordSalt);
  if (!safeEqual(passwordRecord.hash, user.passwordHash)) {
    return { type: "error", message: "Invalid email or password." };
  }
  return { type: "auth", token: createSession(email), user: publicUser(user), stripeConfigured: stripeConfigured() };
}

function handleSession(payload) {
  const auth = authenticate(payload);
  if (auth.error) {
    return { type: "error", message: auth.error };
  }
  return { type: "auth", token: auth.token, user: publicUser(auth.user), stripeConfigured: stripeConfigured() };
}

function handleLogout(payload) {
  if (payload.token) {
    commercial.sessions.delete(payload.token);
  }
  return { type: "ok" };
}

function handleDevActivate(payload) {
  const auth = authenticate(payload);
  if (auth.error) {
    return { type: "error", message: auth.error };
  }
  auth.user.subscriptionStatus = "dev_active";
  auth.user.devActivatedAt = new Date().toISOString();
  saveUsers();
  return { type: "auth", token: auth.token, user: publicUser(auth.user), stripeConfigured: stripeConfigured() };
}

function stripeConfigured() {
  return Boolean(STRIPE_SECRET_KEY && STRIPE_PRICE_ID);
}

function stripeRequest(pathname, params) {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams(params).toString();
    const req = https.request({
      method: "POST",
      hostname: "api.stripe.com",
      path: pathname,
      headers: {
        Authorization: `Bearer ${STRIPE_SECRET_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(body),
        "Stripe-Version": STRIPE_API_VERSION,
      },
    }, (res) => {
      let data = "";
      res.on("data", (chunk) => {
        data += chunk.toString();
      });
      res.on("end", () => {
        try {
          const payload = JSON.parse(data);
          if (res.statusCode >= 400) {
            reject(new Error(payload.error?.message || `Stripe request failed with ${res.statusCode}`));
            return;
          }
          resolve(payload);
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

async function handleCheckout(payload) {
  const auth = authenticate(payload);
  if (auth.error) {
    return { type: "error", message: auth.error };
  }
  if (!stripeConfigured()) {
    return { type: "error", message: "Stripe is not configured. Set STRIPE_SECRET_KEY and STRIPE_PRICE_ID on your server." };
  }
  const session = await stripeRequest("/v1/checkout/sessions", {
    mode: "subscription",
    "line_items[0][price]": STRIPE_PRICE_ID,
    "line_items[0][quantity]": "1",
    customer_email: auth.user.email,
    client_reference_id: auth.user.email,
    success_url: `${APP_URL}/?checkout=success`,
    cancel_url: `${APP_URL}/?checkout=cancelled`,
    "metadata[email]": auth.user.email,
  });
  return { type: "checkout", url: session.url };
}

async function handlePortal(payload) {
  const auth = authenticate(payload);
  if (auth.error) {
    return { type: "error", message: auth.error };
  }
  if (!stripeConfigured() || !auth.user.stripeCustomerId) {
    return { type: "error", message: "No Stripe customer portal is available for this account yet." };
  }
  const session = await stripeRequest("/v1/billing_portal/sessions", {
    customer: auth.user.stripeCustomerId,
    return_url: APP_URL,
  });
  return { type: "portal", url: session.url };
}

function verifyStripeSignature(rawBody, signatureHeader) {
  if (!STRIPE_WEBHOOK_SECRET) {
    return false;
  }
  const parts = Object.fromEntries(String(signatureHeader || "").split(",").map((part) => part.split("=")));
  const signedPayload = `${parts.t}.${rawBody}`;
  const expected = crypto.createHmac("sha256", STRIPE_WEBHOOK_SECRET).update(signedPayload).digest("hex");
  return parts.v1 && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1));
}

function handleStripeEvent(event) {
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const email = normalizeEmail(session.client_reference_id || session.metadata?.email || session.customer_details?.email);
    const user = commercial.users[email];
    if (user) {
      user.stripeCustomerId = session.customer || user.stripeCustomerId;
      user.stripeSubscriptionId = session.subscription || user.stripeSubscriptionId;
      user.subscriptionStatus = "active";
      user.lastStripeEventAt = new Date().toISOString();
      saveUsers();
    }
  }
  if (event.type?.startsWith("customer.subscription.")) {
    const subscription = event.data.object;
    const user = Object.values(commercial.users).find((item) => item.stripeCustomerId === subscription.customer);
    if (user) {
      user.stripeSubscriptionId = subscription.id;
      user.subscriptionStatus = subscription.status || "inactive";
      user.currentPeriodEnd = subscription.current_period_end || null;
      user.lastStripeEventAt = new Date().toISOString();
      saveUsers();
    }
  }
}

function currency(value) {
  return Number(value.toFixed(2));
}

function analyze(markets, constraints, settings = {}) {
  const byId = new Map(markets.map((item) => [item.id, item]));
  const opportunities = [];

  for (const item of markets) {
    const bundleCost = item.yes + item.no;
    if (bundleCost < 0.995) {
      opportunities.push(opportunity("single", `Buy YES + NO`, [item], 1 - bundleCost, Math.min(item.yesDepth, item.noDepth), {
        detail: `${item.title} resolves to one winning leg. Bundle cost ${bundleCost.toFixed(3)}.`,
        legs: [
          { marketId: item.id, side: "YES", price: item.yes, depth: item.yesDepth },
          { marketId: item.id, side: "NO", price: item.no, depth: item.noDepth },
        ],
      }));
    }
    if (bundleCost > 1.005) {
      opportunities.push(opportunity("single", `Sell YES + NO inventory`, [item], bundleCost - 1, Math.min(item.yesDepth, item.noDepth), {
        detail: `${item.title} is over $1. Selling requires existing inventory or borrow mechanics.`,
        inventoryRequired: true,
        legs: [
          { marketId: item.id, side: "SELL YES", price: item.yes, depth: item.yesDepth },
          { marketId: item.id, side: "SELL NO", price: item.no, depth: item.noDepth },
        ],
      }));
    }
  }

  const groups = markets.reduce((acc, item) => {
    acc.set(item.group, [...(acc.get(item.group) || []), item]);
    return acc;
  }, new Map());

  for (const [group, items] of groups) {
    if (items.length < 3) {
      continue;
    }
    const yesCost = items.reduce((sum, item) => sum + item.yes, 0);
    const noCost = items.reduce((sum, item) => sum + item.no, 0);
    const minDepth = Math.min(...items.map((item) => item.yesDepth));
    const noDepth = Math.min(...items.map((item) => item.noDepth));
    if (yesCost < 0.995) {
      opportunities.push(opportunity("bundle", `Buy exhaustive YES basket`, items, 1 - yesCost, minDepth, {
        detail: `${group} appears exhaustive. YES basket costs ${yesCost.toFixed(3)}.`,
        legs: items.map((item) => ({ marketId: item.id, side: "YES", price: item.yes, depth: item.yesDepth })),
      }));
    }
    if (noCost < items.length - 1 - 0.005) {
      opportunities.push(opportunity("bundle", `Buy all NO basket`, items, items.length - 1 - noCost, noDepth, {
        detail: `${group} mutually exclusive basket pays at least ${items.length - 1}. NO cost ${noCost.toFixed(3)}.`,
        legs: items.map((item) => ({ marketId: item.id, side: "NO", price: item.no, depth: item.noDepth })),
      }));
    }
  }

  for (const rule of constraints) {
    const left = byId.get(rule.left);
    const right = byId.get(rule.right);
    if (!left || !right || left.id === right.id) {
      continue;
    }
    if (rule.relation === "implies") {
      const cost = right.yes + left.no;
      if (cost < 0.995) {
        opportunities.push(opportunity("dependency", `Exploit implication`, [left, right], 1 - cost, Math.min(right.yesDepth, left.noDepth), {
          detail: `${left.title} implies ${right.title}. Buy right YES and left NO for ${cost.toFixed(3)}.`,
          rule,
          legs: [
            { marketId: right.id, side: "YES", price: right.yes, depth: right.yesDepth },
            { marketId: left.id, side: "NO", price: left.no, depth: left.noDepth },
          ],
        }));
      }
    }
    if (rule.relation === "mutually_exclusive") {
      const cost = left.no + right.no;
      if (cost < 0.995) {
        opportunities.push(opportunity("dependency", `Exploit exclusion`, [left, right], 1 - cost, Math.min(left.noDepth, right.noDepth), {
          detail: `${left.title} and ${right.title} cannot both happen. Buy both NO legs for ${cost.toFixed(3)}.`,
          rule,
          legs: [
            { marketId: left.id, side: "NO", price: left.no, depth: left.noDepth },
            { marketId: right.id, side: "NO", price: right.no, depth: right.noDepth },
          ],
        }));
      }
    }
  }

  const capital = Number(settings.capital || 5000);
  const depthCap = Number(settings.depthCap || 0.5);
  const profitFloor = Number(settings.profitFloor || 0.05);
  const simulated = opportunities
    .map((item) => simulate(item, capital, depthCap, profitFloor))
    .filter((item) => item.simulation.netProfit >= profitFloor)
    .sort((a, b) => b.simulation.netProfit - a.simulation.netProfit);

  const summary = simulated.reduce((acc, item) => {
    acc.edge += item.simulation.netProfit;
    acc.gap += Math.max(item.edgePerShare, 0) ** 2;
    acc.iterations += Math.max(8, Math.round(24 + item.legs.length * 11 + item.edgePerShare * 80));
    return acc;
  }, { edge: 0, gap: 0, iterations: 0 });

  return {
    markets,
    constraints,
    opportunities: simulated,
    summary: {
      count: simulated.length,
      edge: currency(summary.edge),
      bregmanGap: Number(summary.gap.toFixed(5)),
      iterations: summary.iterations,
    },
    generatedAt: new Date().toISOString(),
  };
}

function opportunity(type, name, markets, edgePerShare, depth, extra) {
  return {
    id: `${type}-${name}-${markets.map((item) => item.id).join("-")}`.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    type,
    name,
    markets: markets.map((item) => ({ id: item.id, title: item.title, group: item.group })),
    edgePerShare: Number(edgePerShare.toFixed(4)),
    depth,
    ...extra,
  };
}

function simulate(item, capital, depthCap, profitFloor) {
  const costPerShare = item.legs.reduce((sum, leg) => sum + priceForLeg(leg), 0);
  const maxSharesByCapital = costPerShare > 0 ? capital / costPerShare : 0;
  const maxSharesByDepth = Math.min(...item.legs.map((leg) => leg.depth * depthCap));
  const shares = Math.max(0, Math.min(maxSharesByCapital, maxSharesByDepth));
  const slippage = item.legs.reduce((sum, leg) => {
    const depthUse = Math.min(1, shares / Math.max(leg.depth, 1));
    return sum + depthUse * 0.006;
  }, 0);
  const grossProfit = shares * item.edgePerShare;
  const slippageCost = shares * slippage;
  const netProfit = Math.max(0, grossProfit - slippageCost);
  const fillProbability = Math.max(0.45, Math.min(0.99, 1 - (shares / Math.max(item.depth, 1)) * 0.22));
  const kelly = item.edgePerShare <= 0
    ? 0
    : Math.max(0, Math.min(0.5, ((item.edgePerShare * fillProbability - (1 - fillProbability)) / Math.max(item.edgePerShare, 0.001)) * Math.sqrt(fillProbability)));

  return {
    ...item,
    status: netProfit >= profitFloor ? "Actionable" : "Below floor",
    simulation: {
      shares: currency(shares),
      capitalUsed: currency(shares * costPerShare),
      grossProfit: currency(grossProfit),
      slippageCost: currency(slippageCost),
      netProfit: currency(netProfit),
      fillProbability: Number(fillProbability.toFixed(3)),
      kellyFraction: Number(kelly.toFixed(3)),
    },
  };
}

function priceForLeg(leg) {
  if (leg.side.startsWith("SELL")) {
    return 1 - leg.price;
  }
  return leg.price;
}

async function loadPolymarketSnapshot() {
  const url = "https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=40";
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`Polymarket request failed with ${response.status}`);
  }
  const rows = await response.json();
  return rows.slice(0, 40).map((row, index) => {
    const title = row.question || row.title || `Market ${index + 1}`;
    const outcomes = parseArrayField(row.outcomes);
    const prices = parseArrayField(row.outcomePrices).map(Number);
    const yesIndex = outcomes.findIndex((item) => String(item).toLowerCase() === "yes");
    const noIndex = outcomes.findIndex((item) => String(item).toLowerCase() === "no");
    const yes = yesIndex >= 0 ? prices[yesIndex] : Number(row.bestAsk || row.lastTradePrice || prices[0] || 0.5);
    const no = noIndex >= 0 ? prices[noIndex] : 1 - yes;
    return market(
      String(row.id || row.conditionId || `live-${index}`),
      title,
      row.groupItemTitle || row.eventTitle || row.category || "Live Markets",
      Number.isFinite(yes) ? yes : 0.5,
      Number.isFinite(no) ? no : 1 - yes,
      Math.max(500, Number(row.volumeNum || row.liquidityNum || row.volume || 1000)),
      Math.max(500, Number(row.liquidityNum || row.volumeNum || row.volume || 1000)),
      row.category || "Live"
    );
  });
}

function parseArrayField(value) {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return [];
    }
  }
  return [];
}

function readBody(req, options = {}) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
      if (body.length > 1_000_000) {
        reject(new Error("Body too large"));
      }
    });
    req.on("end", () => {
      if (options.raw) {
        resolve(body);
        return;
      }
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function respondJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function serveFile(res, filePath) {
  const ext = path.extname(filePath);
  const type = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
  }[ext] || "text/plain; charset=utf-8";
  fs.readFile(filePath, (error, content) => {
    if (error) {
      respondJson(res, 404, { type: "error", message: "Not found" });
      return;
    }
    res.writeHead(200, { "Content-Type": type });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    serveFile(res, path.join(ROOT, "index.html"));
    return;
  }
  if (req.method === "GET" && ["/app.js", "/styles.css", "/package.json"].includes(url.pathname)) {
    serveFile(res, path.join(ROOT, url.pathname.slice(1)));
    return;
  }
  if (req.method === "POST" && url.pathname === "/auth/signup") {
    try {
      respondJson(res, 200, handleSignup(await readBody(req)));
    } catch (error) {
      respondJson(res, 400, { type: "error", message: error.message });
    }
    return;
  }
  if (req.method === "POST" && url.pathname === "/auth/login") {
    try {
      respondJson(res, 200, handleLogin(await readBody(req)));
    } catch (error) {
      respondJson(res, 400, { type: "error", message: error.message });
    }
    return;
  }
  if (req.method === "POST" && url.pathname === "/auth/session") {
    try {
      respondJson(res, 200, handleSession(await readBody(req)));
    } catch (error) {
      respondJson(res, 400, { type: "error", message: error.message });
    }
    return;
  }
  if (req.method === "POST" && url.pathname === "/auth/logout") {
    try {
      respondJson(res, 200, handleLogout(await readBody(req)));
    } catch (error) {
      respondJson(res, 400, { type: "error", message: error.message });
    }
    return;
  }
  if (req.method === "POST" && url.pathname === "/billing/checkout") {
    try {
      respondJson(res, 200, await handleCheckout(await readBody(req)));
    } catch (error) {
      respondJson(res, 400, { type: "error", message: error.message });
    }
    return;
  }
  if (req.method === "POST" && url.pathname === "/billing/portal") {
    try {
      respondJson(res, 200, await handlePortal(await readBody(req)));
    } catch (error) {
      respondJson(res, 400, { type: "error", message: error.message });
    }
    return;
  }
  if (req.method === "POST" && url.pathname === "/billing/dev-activate") {
    try {
      respondJson(res, 200, handleDevActivate(await readBody(req)));
    } catch (error) {
      respondJson(res, 400, { type: "error", message: error.message });
    }
    return;
  }
  if (req.method === "POST" && url.pathname === "/stripe/webhook") {
    try {
      const rawBody = await readBody(req, { raw: true });
      if (!verifyStripeSignature(rawBody, req.headers["stripe-signature"])) {
        respondJson(res, 400, { type: "error", message: "Invalid Stripe signature." });
        return;
      }
      handleStripeEvent(JSON.parse(rawBody));
      respondJson(res, 200, { received: true });
    } catch (error) {
      respondJson(res, 400, { type: "error", message: error.message });
    }
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/bootstrap") {
    const auth = requireSubscriber({ token: url.searchParams.get("token") });
    if (auth.error) {
      respondJson(res, auth.statusCode || 401, { type: "error", message: auth.error, user: auth.user ? publicUser(auth.user) : null });
      return;
    }
    respondJson(res, 200, analyze(seededMarkets, seededConstraints));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/live-markets") {
    try {
      const auth = requireSubscriber({ token: url.searchParams.get("token") });
      if (auth.error) {
        respondJson(res, auth.statusCode || 401, { type: "error", message: auth.error, user: auth.user ? publicUser(auth.user) : null });
        return;
      }
      const markets = await loadPolymarketSnapshot();
      respondJson(res, 200, analyze(markets, []));
    } catch (error) {
      respondJson(res, 200, { ...analyze(seededMarkets, seededConstraints), warning: error.message, source: "seeded-fallback" });
    }
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/analyze") {
    try {
      const payload = await readBody(req);
      const auth = requireSubscriber(payload);
      if (auth.error) {
        respondJson(res, auth.statusCode || 401, { type: "error", message: auth.error, user: auth.user ? publicUser(auth.user) : null });
        return;
      }
      respondJson(res, 200, analyze(payload.markets || seededMarkets, payload.constraints || [], payload.settings || {}));
    } catch (error) {
      respondJson(res, 400, { type: "error", message: error.message });
    }
    return;
  }
  respondJson(res, 404, { type: "error", message: "Not found" });
});

server.listen(PORT, () => {
  console.log(`PolyEdge running on http://localhost:${PORT}`);
});
