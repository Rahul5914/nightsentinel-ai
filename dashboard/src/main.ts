import { actionable, decide, endpoint, mergeLogs, overview, read, sameDraft, validLog, type Action, type Group, type Proposal, type Route } from "./api.ts";
import { tasks, type View } from "./panels.ts";
import { render } from "./view.ts";

const view: View = { data: {}, errors: new Set(), stream: "Connecting" };
const el = (id: string) => document.getElementById(id)!;
const previous = new Map<string, string>();
const dialog = el("confirm") as HTMLDialogElement;
const password = el("token") as HTMLInputElement;
let token = "";
let intent: { draft: Proposal; action: Action } | undefined;

function paint() {
  for (const [id, markup] of Object.entries(render(view))) {
    if (previous.get(id) === markup.value) continue;
    const node = el(id);
    const focused = document.activeElement;
    // Don't close an open native filter menu on an incoming event.
    if (focused instanceof HTMLSelectElement && node.contains(focused)) continue;
    const controls = "button,select";
    const index = [...node.querySelectorAll(controls)].findIndex(control => control === focused);
    const offsets = [...node.querySelectorAll(".scroll")].map(n => n.scrollTop);
    node.innerHTML = markup.value;
    node.querySelectorAll(".scroll").forEach((n, i) => { n.scrollTop = offsets[i] ?? 0; });
    node.querySelectorAll<HTMLElement>(controls)[index]?.focus({ preventScroll: true });
    previous.set(id, markup.value);
  }
  (el("export") as HTMLButtonElement).disabled = !Object.keys(view.data).length;
  el("forget").hidden = !token;
  if (intent && !view.busy && (!view.data.status || !view.data.proposals?.some(p => actionable(p) && sameDraft(p, intent!.draft)))) dialog.close();
}

const pending = new Set<string>();
async function load<K extends Route>(route: K, key?: string) {
  const path = endpoint(route, key);
  if (pending.has(path) && route !== "logs") return;
  pending.add(path);
  const relevant = () => (route !== "report" || key === view.report) && (route !== "ledger" || key === view.task);
  try {
    if (route === "logs") {
      const history = await read(fetch, "logs");
      view.data.logs = mergeLogs(history, view.data.logs ?? []);
    } else {
      const result = await read(fetch, route, key);
      if (!relevant()) return;
      view.data[route] = result;
    }
    view.errors.delete(route);
  } catch {
    if (!relevant()) return;
    if (route !== "logs") delete view.data[route];
    view.errors.add(route);
  } finally {
    pending.delete(path);
    if (route === "tasks") selectTask(view.task);
    if (route === "status" && view.errors.has("status")) token = "";
    if (route === "reports") selectReport(selectedReport);
    paint();
  }
}
function selectTask(id?: string) {
  const list = tasks(view);
  const next = list.find(t => t.id === id) ?? list[0];
  if (view.task !== next?.id) {
    delete view.data.ledger;
    view.errors.delete("ledger");
    view.task = next?.id;
  }
  if (view.task) void load("ledger", view.task);
}
let selectedReport: string | undefined;
function selectReport(name?: string) {
  const names = view.data.reports?.filter(n => /\.md$/i.test(n));
  const next = name && names?.includes(name) ? name : names?.find(n => n.startsWith("morning-")) ?? names?.[0];
  if (view.report !== next) {
    delete view.data.report;
    view.errors.delete("report");
    view.report = next;
  }
  if (next && (view.data.report === undefined || next.startsWith("morning-"))) void load("report", next);
}
function refresh() {
  for (const route of overview) if (route !== "proposals" || !view.busy) void load(route);
  if (!pending.has(endpoint("logs")) && (view.stream !== "Live" || view.errors.has("logs"))) void load("logs");
}
function download(name: string, content: string, type: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function ask(draft: Proposal, action: Action) {
  if (view.busy || !view.data.status || !actionable(draft)) return;
  intent = { draft, action };
  const approval = action === "approve";
  el("question").textContent = `${approval ? "Approve" : "Reject"} ${draft.repoId} #${draft.number}?`;
  el("identity").textContent = `${draft.title} · ${draft.branch} @ ${draft.commit}`;
  el("effect").textContent = approval ? "Requests review on GitHub and comments. Does not merge." : "Records rejection and comments on GitHub. Does not close the pull request.";
  el("token-label").hidden = !!token;
  password.required = !token;
  el("submit").textContent = approval ? "Confirm approval" : "Confirm rejection";
  dialog.showModal();
}
dialog.onclose = () => { password.value = ""; intent = undefined; };
el("cancel").onclick = () => dialog.close();
el("decision").onsubmit = async event => {
  event.preventDefault();
  if (view.busy || !intent || !view.data.status) return;
  const { draft, action } = intent;
  token ||= password.value.trim();
  password.value = "";
  dialog.close();
  view.busy = true;
  view.message = "Checking the draft and recording your decision…";
  paint();
  const result = await decide(fetch, draft, action, token);
  if (result !== "saved") token = "";
  view.message = {
    saved: `Decision recorded for #${draft.number}.`, invalid: "Check the draft and token.",
    denied: "Authorization failed. Check NS_API_TOKEN on the API server.", disabled: "GitHub is not configured.",
    changed: "Proposal changed or is already decided. Review the latest draft.",
    uncertain: "Decision not confirmed. Check GitHub before trying again.",
  }[result];
  view.busy = false;
  delete view.data.proposals;
  void load("proposals");
  paint();
};

document.addEventListener("click", e => {
  const button = (e.target as Element).closest("button");
  if (!button) return;
  const { task, group, action, key } = button.dataset;
  if (task) selectTask(task);
  if (group) {
    view.group = view.group === group ? undefined : group as Group;
    selectTask(view.task);
  }
  if (action === "approve" || action === "reject") {
    const draft = view.data.proposals?.find(p => p.findingKey === key);
    if (draft) ask(draft, action);
  }
  if (button.id === "forget") token = "";
  if (button.id === "retry") refresh();
  if (button.id === "export") {
    const entries = Object.entries(view.data).map(([key, data]) => [endpoint(key as Route, key === "report" ? view.report : view.task), data]);
    download("nightsentinel.json", JSON.stringify(Object.fromEntries(entries), null, 2), "application/json");
  }
  if (button.id === "markdown" && view.report && view.data.report !== undefined) download(view.report, view.data.report, "text/markdown");
  paint();
});
document.addEventListener("change", e => {
  const field = e.target as HTMLSelectElement;
  if (field.id === "report") {
    selectedReport = field.value;
    selectReport(selectedReport);
  }
  if (field.id === "agent" || field.id === "level") view[field.id] = field.value;
  field.blur();
  paint();
});

paint();
refresh();
setInterval(refresh, 5000);
setInterval(paint, 1000);
let stream: EventSource;
function connect() {
  stream = new EventSource("/api/events");
  stream.onopen = () => {
    view.stream = "Live";
    // The server tails from connection time. Backfill after opening even if
    // a fallback log poll was already running when the stream reconnected.
    void load("logs");
    paint();
  };
  stream.onmessage = event => {
    try {
      const entry = JSON.parse(event.data);
      if (!validLog(entry)) throw new Error();
      view.data.logs = mergeLogs(view.data.logs ?? [], [entry]);
      if (entry.event.startsWith("step.") || entry.event.startsWith("worker.")) void load("status");
      if (entry.event.startsWith("task.")) void load("tasks");
    } catch { view.errors.add("logs"); }
    paint();
  };
  stream.onerror = () => {
    view.stream = "Reconnecting";
    if (stream.readyState === EventSource.CLOSED) setTimeout(connect, 5000);
    paint();
  };
}
connect();
window.addEventListener("pagehide", () => { token = ""; password.value = ""; stream.close(); });
window.addEventListener("pageshow", e => { if (e.persisted) { refresh(); connect(); } });
