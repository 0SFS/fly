export interface DevUpdateNoticeOptions {
  document: Document;
  baseUrl: string;
}

interface DevUpdateState {
  generation: number;
  serverRevision: string;
}

const noop = (): void => {};

/** Keep the current flight alive after a dev edit and let the user choose when to apply it. */
export function createDevUpdateNotice({ document, baseUrl }: DevUpdateNoticeOptions): { dispose: () => void } {
  const view = document.defaultView;
  const fetchPage = view?.fetch?.bind(view);
  if (!view || !fetchPage || !document.body) return { dispose: noop };

  const notice = document.createElement("aside");
  notice.className = "flight-dev-update";
  notice.hidden = true;
  notice.setAttribute("role", "status");
  notice.setAttribute("aria-live", "polite");
  notice.innerHTML = `
    <p class="flight-dev-update__message"></p>
    <div class="flight-dev-update__actions">
      <button type="button" class="flight-dev-update__reload">Reload simulator</button>
      <button type="button" class="flight-dev-update__later">Later</button>
    </div>
  `;
  document.body.append(notice);
  const message = notice.querySelector<HTMLElement>(".flight-dev-update__message")!;
  const reload = notice.querySelector<HTMLButtonElement>(".flight-dev-update__reload")!;
  const later = notice.querySelector<HTMLButtonElement>(".flight-dev-update__later")!;
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/__osfs_dev_updates`;

  let baseline: DevUpdateState | null = null;
  let timer = 0;
  let requestPending = false;
  let disposed = false;

  const onReload = (): void => { view.location.reload(); };
  const onLater = (): void => { notice.hidden = true; };
  reload.addEventListener("click", onReload);
  later.addEventListener("click", onLater);

  const poll = async (): Promise<void> => {
    if (disposed || requestPending) return;
    requestPending = true;
    try {
      const response = await fetchPage(endpoint, { cache: "no-store" });
      if (!response.ok) return;
      const state = await response.json() as DevUpdateState;
      if (!Number.isFinite(state.generation) || typeof state.serverRevision !== "string") return;
      if (baseline && (state.serverRevision !== baseline.serverRevision || state.generation > baseline.generation)) {
        const changedFiles = Math.max(1, state.generation - baseline.generation);
        message.textContent = `Code changed (${changedFiles} file ${changedFiles === 1 ? "update" : "updates"}). This flight is still running on its loaded code. Reloading resets this flight.`;
        notice.hidden = false;
      }
      baseline = { generation: state.generation, serverRevision: state.serverRevision };
    } catch {
      // The local server may restart after a config edit; keep polling until it returns.
    } finally {
      requestPending = false;
    }
  };

  void poll();
  timer = view.setInterval(() => { void poll(); }, 2000);

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      view.clearInterval(timer);
      reload.removeEventListener("click", onReload);
      later.removeEventListener("click", onLater);
      notice.remove();
    },
  };
}
