import { extractPage } from "./extractor.js";

const DEFAULT_SERVER = "https://signalforge-9ny.pages.dev";
const SITES = {
  upwork: { label: "Upwork", color: "#14a800", letter: "Up" },
  linkedin: { label: "LinkedIn", color: "#0a66c2", letter: "in" },
  reddit: { label: "Reddit", color: "#ff4500", letter: "r/" },
  x: { label: "X", color: "#000000", letter: "X" },
  freelancer: { label: "Freelancer", color: "#29b2fe", letter: "F" },
  web: { label: "Web page", color: "#52525b", letter: "W" },
};

const el = (id) => document.getElementById(id);
const views = ["connect", "scan", "sending", "results"];
function show(view) {
  for (const v of views) el(`view-${v}`).classList.toggle("hidden", v !== view);
  el("footer").classList.toggle("hidden", view === "connect" || view === "sending");
}
const send = (msg) => chrome.runtime.sendMessage(msg);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

let cfg = { server: DEFAULT_SERVER, token: "", workspace: null };
let scan = null;
let picked = new Set();

function ring(score) {
  const s = Math.max(0, Math.min(100, score ?? 0));
  const color = s >= 75 ? "var(--success)" : s >= 55 ? "var(--warning)" : "var(--muted)";
  const c = 2 * Math.PI * 14;
  return `<div class="ring"><svg viewBox="0 0 34 34" style="transform:rotate(-90deg)"><circle cx="17" cy="17" r="14" stroke="var(--border)" stroke-width="3" fill="none"/><circle cx="17" cy="17" r="14" stroke="${color}" stroke-width="3" fill="none" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - s / 100)}"/></svg><span>${score ?? "–"}</span></div>`;
}

function money(b) {
  if (!b) return "";
  const f = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));
  const range = b.min != null && b.max != null && b.min !== b.max ? `${f(b.min)}–${f(b.max)}` : f(b.max ?? b.min);
  return `${b.currency === "USD" ? "$" : b.currency + " "}${range}${b.type === "hourly" ? "/hr" : ""}`;
}

/* ── Header ─────────────────────────────────────────────────────────────── */
function header(me) {
  if (!cfg.workspace) {
    el("ws-name").textContent = "SignalForge Capture";
    el("ws-sub").textContent = "Not connected";
    return;
  }
  el("ws-name").textContent = cfg.workspace.name;
  el("ws-sub").textContent = me?.ai ? `AI research today: ${me.ai.used}/${me.ai.budget}` : "Connected";
}

/* ── Connect ────────────────────────────────────────────────────────────── */
async function connect() {
  const token = el("token").value.trim();
  let server = (el("server").value.trim() || DEFAULT_SERVER).replace(/\/+$/, "");
  const errBox = el("connect-error");
  errBox.classList.add("hidden");
  if (!/^sfc_[A-Za-z0-9_-]{20,}$/.test(token)) {
    errBox.textContent = "That doesn't look like a connect token (it starts with sfc_).";
    errBox.classList.remove("hidden");
    return;
  }
  try {
    const origin = new URL(server).origin;
    server = origin;
    const known = [DEFAULT_SERVER, "https://signalforge.suhel-f75.workers.dev"];
    if (!known.includes(origin)) {
      const ok = await chrome.permissions.request({ origins: [`${origin}/*`] });
      if (!ok) throw new Error("Permission to reach that server was declined.");
    }
  } catch (e) {
    errBox.textContent = e.message || "Invalid server URL";
    errBox.classList.remove("hidden");
    return;
  }
  el("btn-connect").disabled = true;
  el("btn-connect").textContent = "Connecting…";
  const res = await send({ type: "verify", server, token });
  el("btn-connect").disabled = false;
  el("btn-connect").textContent = "Connect";
  if (!res?.ok) {
    errBox.textContent = res?.error || "Could not connect";
    errBox.classList.remove("hidden");
    return;
  }
  cfg = { server, token, workspace: res.data.workspace };
  header(res.data);
  await startScan();
}

/* ── Scan the current tab ───────────────────────────────────────────────── */
async function startScan() {
  show("scan");
  el("scan-error").classList.add("hidden");
  el("scan-list").innerHTML = "";
  el("btn-capture").disabled = true;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url || "")) {
    el("detect-title").textContent = "Nothing to capture here";
    el("detect-sub").textContent = "Open a project post or job page and try again.";
    return;
  }
  try {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractPage });
    scan = result;
  } catch (e) {
    el("detect-title").textContent = "Can't read this page";
    el("detect-sub").textContent = "Chrome blocks extensions on this page.";
    return;
  }
  renderScan();
}

function renderScan() {
  const site = SITES[scan.site] || SITES.web;
  const badge = el("site-badge");
  badge.textContent = site.letter;
  badge.style.background = site.color;
  const n = scan.items.length;
  el("detect-title").textContent =
    scan.kind === "list" ? `${site.label} · ${n} post${n === 1 ? "" : "s"} on screen` : scan.kind === "single" ? `${site.label} post` : "Web page";
  el("detect-sub").textContent =
    scan.kind === "list" ? "Pick the posts to research." : scan.kind === "generic" ? "The main text of this page will be researched." : "Ready to research.";

  el("sel-toggle").classList.toggle("hidden", !scan.selection);
  if (scan.selection) el("use-selection").checked = scan.kind !== "list";

  picked = new Set(scan.items.map((_, i) => i));
  const list = el("scan-list");
  list.innerHTML = scan.items
    .map((it, i) => {
      const c = it.contacts || {};
      const contactCount = (c.emails?.length || 0) + (c.phones?.length || 0) + (c.links?.length || 0);
      return `<label class="item" style="margin:0;font-weight:400;cursor:pointer">
        ${scan.kind === "list" ? `<input type="checkbox" data-i="${i}" checked />` : ""}
        <div class="grow">
          <div class="t">${esc(it.title)}</div>
          <div class="meta">
            ${it.budget ? `<span class="chip">${esc(money(it.budget))}</span>` : ""}
            ${it.client?.country ? `<span class="chip">${esc(it.client.country)}</span>` : ""}
            ${it.client?.payment ? `<span class="chip success">Payment verified</span>` : ""}
            ${it.author ? `<span class="chip">${esc(it.author.slice(0, 30))}</span>` : ""}
            ${contactCount ? `<span class="chip info">${contactCount} contact${contactCount > 1 ? "s" : ""}</span>` : ""}
            ${(it.skills || []).slice(0, 3).map((s) => `<span class="chip">${esc(s)}</span>`).join("")}
          </div>
        </div>
      </label>`;
    })
    .join("");
  list.querySelectorAll("input[type=checkbox]").forEach((cb) =>
    cb.addEventListener("change", () => {
      const i = Number(cb.dataset.i);
      cb.checked ? picked.add(i) : picked.delete(i);
      updateCaptureButton();
    }),
  );
  el("pick-all-row").classList.toggle("hidden", scan.kind !== "list" || n < 2);
  if (!n && !scan.selection) {
    el("scan-error").textContent = "No readable post found. Highlight the text you want and open Capture again.";
    el("scan-error").classList.remove("hidden");
  }
  updateCaptureButton();
}

function selectedItems() {
  if (scan.selection && el("use-selection").checked) return [scan.selection];
  return scan.items.filter((_, i) => scan.kind !== "list" || picked.has(i));
}

function updateCaptureButton() {
  const n = selectedItems().length;
  el("pick-count").textContent = `${picked.size} of ${scan.items.length} selected`;
  el("btn-toggle-all").textContent = picked.size === scan.items.length ? "Select none" : "Select all";
  const btn = el("btn-capture");
  btn.disabled = n === 0;
  btn.textContent = n > 1 ? `Capture ${n} posts` : "Capture & research";
}

/* ── Send + results ─────────────────────────────────────────────────────── */
async function doCapture() {
  const items = selectedItems();
  if (!items.length) return;
  show("sending");
  el("sending-title").textContent = items.length > 1 ? `Researching ${items.length} posts…` : "Researching…";
  const res = await send({ type: "capture", items, source: scan.site });
  if (!res?.ok) {
    show("scan");
    el("scan-error").textContent = res?.error || "Capture failed";
    el("scan-error").classList.remove("hidden");
    if (res?.status === 401) setTimeout(() => showConnect(), 1200);
    return;
  }
  const { capture } = await chrome.storage.session.get("capture");
  renderResults(capture);
}

const STATUS = {
  lead: ["Lead added", "success"],
  filtered: ["Filtered out", "danger"],
  exists: ["Already captured", ""],
  queued: ["Queued", "warning"],
};

function renderResults(state) {
  show("results");
  const results = state?.results || [];
  const leads = results.filter((r) => r.status === "lead").length;
  el("results-title").textContent = results.length > 1 ? `${leads} of ${results.length} became leads` : leads ? "Lead added" : "Result";
  el("results-list").innerHTML = results
    .map((r) => {
      const [label, tone] = STATUS[r.status] || [r.status, ""];
      const why = (r.reasons || []).slice(0, 2).join(" · ");
      const open = r.leadId ? `<button class="outline xs" data-open="${esc(r.leadId)}">Open</button>` : "";
      const add = r.status === "filtered" && r.researchId ? `<button class="outline xs" data-add="${esc(r.researchId)}">Add anyway</button>` : "";
      return `<div class="item">
        ${r.score != null ? ring(r.score) : ""}
        <div class="grow">
          <div class="t">${esc(r.title)}</div>
          <div class="meta"><span class="chip ${tone}">${label}</span>${r.demandType && r.demandType !== "none" ? `<span class="chip">${esc(r.demandType)}</span>` : ""}</div>
          ${why ? `<div class="why">${esc(why)}</div>` : ""}
          ${open || add ? `<div class="row" style="margin-top:8px">${open}${add}</div>` : ""}
        </div>
      </div>`;
    })
    .join("");
  el("results-list").querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => openLead(b.dataset.open)));
  el("results-list").querySelectorAll("[data-add]").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      b.textContent = "Adding…";
      const res = await send({ type: "promote", researchId: b.dataset.add });
      if (res?.ok) {
        const { capture } = await chrome.storage.session.get("capture");
        renderResults(capture);
      } else {
        b.textContent = res?.error || "Failed";
      }
    }),
  );
  el("btn-capture").classList.add("hidden");
}

function openLead(id) {
  chrome.tabs.create({ url: `${cfg.server}/w/${cfg.workspace.id}/leads/${id}` });
}

function showConnect() {
  show("connect");
  el("server").value = cfg.server || DEFAULT_SERVER;
  el("token").value = "";
  el("token").focus();
  header();
}

/* ── Boot ───────────────────────────────────────────────────────────────── */
el("btn-connect").addEventListener("click", connect);
el("token").addEventListener("keydown", (e) => e.key === "Enter" && connect());
el("btn-capture").addEventListener("click", doCapture);
el("use-selection").addEventListener("change", updateCaptureButton);
el("btn-toggle-all").addEventListener("click", () => {
  const all = picked.size !== scan.items.length;
  picked = new Set(all ? scan.items.map((_, i) => i) : []);
  el("scan-list").querySelectorAll("input[type=checkbox]").forEach((cb) => (cb.checked = all));
  updateCaptureButton();
});
el("btn-board").addEventListener("click", () => chrome.tabs.create({ url: `${cfg.server}/w/${cfg.workspace?.id ?? ""}/leads` }));
el("btn-again").addEventListener("click", async () => {
  await chrome.storage.session.remove("capture");
  await chrome.action.setBadgeText({ text: "" });
  el("btn-capture").classList.remove("hidden");
  startScan();
});
el("btn-settings").addEventListener("click", async () => {
  if (cfg.workspace && !confirm(`Disconnect from ${cfg.workspace.name}?`)) return;
  await chrome.storage.local.remove(["token", "workspace", "user"]);
  cfg = { server: cfg.server, token: "", workspace: null };
  showConnect();
});

(async function boot() {
  const s = await chrome.storage.local.get(["server", "token", "workspace"]);
  cfg = { server: s.server || DEFAULT_SERVER, token: s.token || "", workspace: s.workspace || null };
  if (!cfg.token || !cfg.workspace) return showConnect();
  header();
  // Show a recent result (e.g. a capture that finished after the popup closed).
  const { capture } = await chrome.storage.session.get("capture");
  if (capture?.status === "sending" && Date.now() - capture.at < 90_000) {
    show("sending");
    chrome.storage.session.onChanged.addListener((ch) => ch.capture?.newValue?.status !== "sending" && renderResults(ch.capture.newValue));
  } else if (capture?.status === "done" && Date.now() - capture.at < 10 * 60_000) {
    renderResults(capture);
  } else {
    startScan();
  }
  send({ type: "me" }).then((r) => {
    if (r?.ok) {
      cfg.workspace = r.data.workspace;
      header(r.data);
      if (!r.data.workspace.ready) {
        el("scan-error").textContent = "Finish onboarding in SignalForge before capturing.";
        el("scan-error").classList.remove("hidden");
      }
    } else if (r?.status === 401) showConnect();
  });
})();
