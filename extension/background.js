// SignalForge Capture — service worker.
// Sends captures to the workspace API so closing the popup never cancels a
// capture, keeps the latest result in session storage, and shows a badge.

const DEFAULT_SERVER = "https://signalforge-9ny.pages.dev";

async function settings() {
  const s = await chrome.storage.local.get(["server", "token", "workspace", "user"]);
  return { server: s.server || DEFAULT_SERVER, token: s.token || "", workspace: s.workspace || null, user: s.user || null };
}

async function call(server, token, path, init = {}) {
  let res;
  try {
    res = await fetch(`${server}/api${path}`, {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(init.headers || {}) },
    });
  } catch {
    throw new Error("Can't reach SignalForge. Check your connection or server URL.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error || `Request failed (${res.status})`;
    const err = new Error(res.status === 401 ? "Token is invalid or revoked. Reconnect in settings." : msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function setState(state) {
  await chrome.storage.session.set({ capture: { ...state, at: Date.now() } });
}

async function badge(text, color) {
  await chrome.action.setBadgeText({ text });
  if (color) await chrome.action.setBadgeBackgroundColor({ color });
}

async function verify({ server, token }) {
  const me = await call(server, token, "/ext/me");
  await chrome.storage.local.set({ server, token, workspace: me.workspace, user: me.user });
  return me;
}

async function capture({ items, source }) {
  const s = await settings();
  if (!s.token || !s.workspace) throw new Error("Connect SignalForge first.");
  await setState({ status: "sending", count: items.length, source });
  await badge("…", "#71717a");
  try {
    const data = await call(s.server, s.token, `/t/${s.workspace.id}/capture`, { method: "POST", body: JSON.stringify({ items }) });
    const leads = data.results.filter((r) => r.status === "lead").length;
    await setState({ status: "done", results: data.results, ai: data.aiCallsToday, source });
    await badge(leads ? String(leads) : "✓", leads ? "#16a34a" : "#71717a");
    setTimeout(() => badge(""), 15000);
    return data;
  } catch (e) {
    await setState({ status: "error", error: e.message, source });
    await badge("!", "#dc2626");
    throw e;
  }
}

async function promote({ researchId }) {
  const s = await settings();
  const data = await call(s.server, s.token, `/t/${s.workspace.id}/capture/${researchId}/promote`, { method: "POST", body: "{}" });
  const { capture: st } = await chrome.storage.session.get("capture");
  if (st?.results) {
    st.results = st.results.map((r) => (r.researchId === researchId ? { ...r, status: "lead", leadId: data.leadId, promoted: true } : r));
    await chrome.storage.session.set({ capture: st });
  }
  return data;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  const handlers = { verify, capture, promote, me: async () => verify(await settings()) };
  const fn = handlers[msg?.type];
  if (!fn) return false;
  fn(msg)
    .then((data) => reply({ ok: true, data }))
    .catch((e) => reply({ ok: false, error: e.message, status: e.status }));
  return true; // async reply
});
