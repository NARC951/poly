const state = {
  token: window.localStorage.getItem("polyedge-token") || "",
  user: null,
  authMode: "login",
  stripeConfigured: false,
  markets: [],
  constraints: [],
  opportunities: [],
  summary: null,
  selectedId: null,
  filter: "all",
  source: "Seeded research dataset",
};

const els = {
  opportunityTable: document.getElementById("opportunity-table"),
  marketList: document.getElementById("market-list"),
  constraintList: document.getElementById("constraint-list"),
  eventLog: document.getElementById("event-log"),
  leftMarket: document.getElementById("left-market"),
  rightMarket: document.getElementById("right-market"),
  relation: document.getElementById("relation"),
  capital: document.getElementById("capital-input"),
  depthSlider: document.getElementById("depth-slider"),
  depthValue: document.getElementById("depth-value"),
  profitFloor: document.getElementById("profit-floor"),
  executionResult: document.getElementById("execution-result"),
  metricOpportunities: document.getElementById("metric-opportunities"),
  metricEdge: document.getElementById("metric-edge"),
  metricGap: document.getElementById("metric-gap"),
  metricIterations: document.getElementById("metric-iterations"),
  marketSource: document.getElementById("market-source"),
  refreshBtn: document.getElementById("refresh-btn"),
  loadLiveBtn: document.getElementById("load-live-btn"),
  addConstraintBtn: document.getElementById("add-constraint-btn"),
  segments: Array.from(document.querySelectorAll(".segment")),
  commercialScreen: document.getElementById("commercial-screen"),
  authBox: document.getElementById("auth-box"),
  billingBox: document.getElementById("billing-box"),
  loginTab: document.getElementById("login-tab"),
  signupTab: document.getElementById("signup-tab"),
  authEmail: document.getElementById("auth-email"),
  authPassword: document.getElementById("auth-password"),
  authSubmit: document.getElementById("auth-submit"),
  authMessage: document.getElementById("auth-message"),
  billingMessage: document.getElementById("billing-message"),
  checkoutBtn: document.getElementById("checkout-btn"),
  devActivateBtn: document.getElementById("dev-activate-btn"),
  logoutBtn: document.getElementById("logout-btn"),
  appLogoutBtn: document.getElementById("app-logout-btn"),
  portalBtn: document.getElementById("portal-btn"),
};

function money(value) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value || 0);
}

function pct(value) {
  return `${Math.round((value || 0) * 100)}%`;
}

function price(value) {
  return Number(value || 0).toFixed(3);
}

function log(message, code = "") {
  const row = document.createElement("div");
  row.className = "event-item";
  row.innerHTML = `<time>${new Date().toLocaleTimeString()}</time><span>${message}</span>${code ? `<code>${code}</code>` : ""}`;
  els.eventLog.prepend(row);
  while (els.eventLog.children.length > 18) {
    els.eventLog.lastElementChild.remove();
  }
}

async function request(path, options = {}) {
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok && payload.type !== "error") {
    throw new Error(`Request failed with ${response.status}`);
  }
  return payload;
}

function settings() {
  return {
    capital: Number(els.capital.value || 5000),
    depthCap: Number(els.depthSlider.value || 50) / 100,
    profitFloor: Number(els.profitFloor.value || 0.05),
  };
}

async function bootstrap() {
  if (!state.token) {
    renderAccess();
    return;
  }
  const session = await send("/auth/session", { token: state.token });
  if (session.type === "error") {
    state.token = "";
    state.user = null;
    window.localStorage.removeItem("polyedge-token");
    renderAccess();
    return;
  }
  applyAuth(session);
  if (!hasAccess()) {
    renderAccess();
    return;
  }
  const payload = await request(`/api/bootstrap?token=${encodeURIComponent(state.token)}`);
  applyAnalysis(payload, "Seeded research dataset");
  log("Loaded seeded market set with known dependency examples.", "GET /api/bootstrap");
}

async function runScan() {
  log("Running scanner: linear checks, bundle constraints, dependency rules, execution simulation.");
  const payload = await request("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: state.token, markets: state.markets, constraints: state.constraints, settings: settings() }),
  });
  if (payload.type === "error") {
    handleAccessError(payload);
    return;
  }
  applyAnalysis(payload, state.source);
}

async function loadLiveMarkets() {
  log("Requesting public Polymarket snapshot. Dependency rules are cleared until you add verified relations.");
  const payload = await request(`/api/live-markets?token=${encodeURIComponent(state.token)}`);
  if (payload.type === "error") {
    handleAccessError(payload);
    return;
  }
  const source = payload.source === "seeded-fallback"
    ? `Live request unavailable: ${payload.warning}. Showing seeded fallback.`
    : "Public Polymarket snapshot";
  applyAnalysis(payload, source);
  log(source, payload.warning || "GET /api/live-markets");
}

function send(path, payload = {}) {
  return request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

function hasAccess() {
  return ["active", "trialing", "dev_active"].includes(state.user?.subscriptionStatus);
}

function applyAuth(payload) {
  state.token = payload.token || state.token;
  state.user = payload.user;
  state.stripeConfigured = !!payload.stripeConfigured;
  window.localStorage.setItem("polyedge-token", state.token);
  renderAccess();
}

function renderAccess() {
  const signedIn = !!state.user;
  const active = hasAccess();
  els.commercialScreen.classList.toggle("hidden", signedIn && active);
  els.authBox.classList.toggle("hidden", signedIn);
  els.billingBox.classList.toggle("hidden", !signedIn || active);
  els.devActivateBtn.classList.toggle("hidden", state.stripeConfigured);
  els.checkoutBtn.classList.toggle("hidden", !state.stripeConfigured);
  els.billingMessage.textContent = state.stripeConfigured
    ? `Signed in as ${state.user?.email}. Subscribe to unlock the workstation.`
    : `Signed in as ${state.user?.email}. Stripe keys are not set on this server, so use Dev Activate for local testing.`;
}

function setAuthMode(mode) {
  state.authMode = mode;
  els.loginTab.classList.toggle("active", mode === "login");
  els.signupTab.classList.toggle("active", mode === "signup");
  els.authSubmit.textContent = mode === "login" ? "Sign in" : "Create account";
  els.authMessage.textContent = mode === "login" ? "Use an account to manage billing and access." : "Create an account, then subscribe to unlock the dashboard.";
}

async function submitAuth() {
  const payload = await send(state.authMode === "login" ? "/auth/login" : "/auth/signup", {
    email: els.authEmail.value,
    password: els.authPassword.value,
  });
  if (payload.type === "error") {
    els.authMessage.textContent = payload.message;
    return;
  }
  els.authPassword.value = "";
  applyAuth(payload);
  if (hasAccess()) {
    bootstrap();
  }
}

async function startCheckout() {
  const payload = await send("/billing/checkout", { token: state.token });
  if (payload.type === "error") {
    els.billingMessage.textContent = payload.message;
    return;
  }
  window.location.href = payload.url;
}

async function openPortal() {
  const payload = await send("/billing/portal", { token: state.token });
  if (payload.type === "error") {
    log("Billing portal unavailable.", payload.message);
    return;
  }
  window.location.href = payload.url;
}

async function devActivate() {
  const payload = await send("/billing/dev-activate", { token: state.token });
  if (payload.type === "error") {
    els.billingMessage.textContent = payload.message;
    return;
  }
  applyAuth(payload);
  bootstrap();
}

async function logout() {
  if (state.token) {
    await send("/auth/logout", { token: state.token }).catch(() => null);
  }
  state.token = "";
  state.user = null;
  state.markets = [];
  state.constraints = [];
  state.opportunities = [];
  window.localStorage.removeItem("polyedge-token");
  renderAccess();
}

function handleAccessError(payload) {
  if (payload.user) {
    state.user = payload.user;
  }
  log("Access blocked.", payload.message);
  renderAccess();
}

function applyAnalysis(payload, source) {
  state.markets = payload.markets || [];
  state.constraints = payload.constraints || [];
  state.opportunities = payload.opportunities || [];
  state.summary = payload.summary || { count: 0, edge: 0, bregmanGap: 0, iterations: 0 };
  state.source = source;
  if (!state.opportunities.some((item) => item.id === state.selectedId)) {
    state.selectedId = state.opportunities[0]?.id || null;
  }
  render();
}

function render() {
  renderMetrics();
  renderMarketSelectors();
  renderOpportunities();
  renderMarkets();
  renderConstraints();
  renderExecution();
}

function renderMetrics() {
  els.metricOpportunities.textContent = state.summary.count;
  els.metricEdge.textContent = money(state.summary.edge);
  els.metricGap.textContent = Number(state.summary.bregmanGap || 0).toFixed(4);
  els.metricIterations.textContent = state.summary.iterations;
  els.marketSource.textContent = state.source;
  els.depthValue.textContent = `${els.depthSlider.value}%`;
}

function renderOpportunities() {
  const rows = state.opportunities.filter((item) => state.filter === "all" || item.type === state.filter);
  els.opportunityTable.innerHTML = `
    <div class="table-head">
      <span>Trade</span>
      <span>Markets</span>
      <span>Edge</span>
      <span>Net</span>
      <span>Status</span>
    </div>
  `;
  if (!rows.length) {
    els.opportunityTable.insertAdjacentHTML("beforeend", `<div class="table-row"><span>No opportunities match this filter.</span></div>`);
    return;
  }
  rows.forEach((item) => {
    const row = document.createElement("div");
    row.className = `table-row ${item.id === state.selectedId ? "selected" : ""}`;
    row.innerHTML = `
      <button type="button">
        <strong>${item.name}</strong>
        <div class="table-detail">${item.detail}</div>
      </button>
      <span class="type-pill">${item.type}</span>
      <span class="edge-pill">${price(item.edgePerShare)}</span>
      <code>${money(item.simulation.netProfit)}</code>
      <span class="status-pill">${item.status}</span>
    `;
    row.querySelector("button").addEventListener("click", () => {
      state.selectedId = item.id;
      renderOpportunities();
      renderExecution();
      log("Selected opportunity for execution sizing.", item.name);
    });
    els.opportunityTable.appendChild(row);
  });
}

function renderExecution() {
  const item = state.opportunities.find((entry) => entry.id === state.selectedId);
  if (!item) {
    els.executionResult.innerHTML = `<span>Select an opportunity</span><strong>No simulation yet</strong>`;
    return;
  }
  els.executionResult.innerHTML = `
    <span>${item.name}</span>
    <strong>${money(item.simulation.netProfit)}</strong>
    <p>Shares ${item.simulation.shares} · capital ${money(item.simulation.capitalUsed)} · slippage ${money(item.simulation.slippageCost)}</p>
    <p>Fill probability ${pct(item.simulation.fillProbability)} · Kelly cap ${pct(item.simulation.kellyFraction)}</p>
  `;
}

function renderMarkets() {
  els.marketList.innerHTML = "";
  state.markets.forEach((item) => {
    const row = document.createElement("div");
    row.className = "market-item";
    row.innerHTML = `
      <div>
        <div class="market-title">${item.title}</div>
        <div class="market-meta">${item.group} · ${item.category} · volume ${money(item.volume)}</div>
      </div>
      <div class="book-prices">
        <span><b>YES</b> ${price(item.yes)}</span>
        <span><b>NO</b> ${price(item.no)}</span>
      </div>
    `;
    els.marketList.appendChild(row);
  });
}

function renderMarketSelectors() {
  const options = state.markets.map((item) => `<option value="${item.id}">${item.title}</option>`).join("");
  const leftValue = els.leftMarket.value;
  const rightValue = els.rightMarket.value;
  els.leftMarket.innerHTML = options;
  els.rightMarket.innerHTML = options;
  if (state.markets.some((item) => item.id === leftValue)) {
    els.leftMarket.value = leftValue;
  }
  if (state.markets.some((item) => item.id === rightValue)) {
    els.rightMarket.value = rightValue;
  } else if (state.markets[1]) {
    els.rightMarket.value = state.markets[1].id;
  }
}

function renderConstraints() {
  els.constraintList.innerHTML = "";
  if (!state.constraints.length) {
    els.constraintList.innerHTML = `<div class="constraint-item"><div><strong>No dependency rules yet</strong><span>Add one after verifying the market logic.</span></div></div>`;
    return;
  }
  const byId = new Map(state.markets.map((item) => [item.id, item]));
  state.constraints.forEach((rule) => {
    const row = document.createElement("div");
    row.className = "constraint-item";
    const relation = rule.relation === "implies" ? "implies" : "is mutually exclusive with";
    row.innerHTML = `
      <div>
        <strong>${byId.get(rule.left)?.title || rule.left}</strong>
        <span>${relation} ${byId.get(rule.right)?.title || rule.right}</span>
      </div>
      <button type="button" aria-label="Remove constraint">Remove</button>
    `;
    row.querySelector("button").addEventListener("click", () => {
      state.constraints = state.constraints.filter((item) => item.id !== rule.id);
      runScan();
    });
    els.constraintList.appendChild(row);
  });
}

function addConstraint() {
  if (!els.leftMarket.value || !els.rightMarket.value || els.leftMarket.value === els.rightMarket.value) {
    log("Constraint rejected because both sides must be different markets.");
    return;
  }
  state.constraints.push({
    id: `rule-${Date.now()}`,
    left: els.leftMarket.value,
    relation: els.relation.value,
    right: els.rightMarket.value,
  });
  runScan();
}

els.refreshBtn.addEventListener("click", runScan);
els.loadLiveBtn.addEventListener("click", loadLiveMarkets);
els.addConstraintBtn.addEventListener("click", addConstraint);
els.loginTab.addEventListener("click", () => setAuthMode("login"));
els.signupTab.addEventListener("click", () => setAuthMode("signup"));
els.authSubmit.addEventListener("click", submitAuth);
els.authPassword.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    submitAuth();
  }
});
els.checkoutBtn.addEventListener("click", startCheckout);
els.devActivateBtn.addEventListener("click", devActivate);
els.logoutBtn.addEventListener("click", logout);
els.appLogoutBtn.addEventListener("click", logout);
els.portalBtn.addEventListener("click", openPortal);
els.depthSlider.addEventListener("input", () => {
  els.depthValue.textContent = `${els.depthSlider.value}%`;
});
[els.depthSlider, els.capital, els.profitFloor].forEach((input) => input.addEventListener("change", runScan));
els.segments.forEach((button) => {
  button.addEventListener("click", () => {
    els.segments.forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    state.filter = button.dataset.filter;
    renderOpportunities();
  });
});

setAuthMode("login");
renderAccess();
bootstrap().catch((error) => {
  log("Failed to bootstrap scanner.", error.message);
});
