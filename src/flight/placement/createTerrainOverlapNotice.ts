export interface TerrainOverlapNoticeState {
  /** Shown above the message while asking; hidden in the compact status. */
  title?: string;
  message: string;
  /**
   * The pilot already chose to fly on inside the surface: only the status and
   * any recovery move remain, without asking again.
   */
  compact?: boolean;
  onResume(): void;
  /** The resume button's label; "Stay here" by default. */
  resumeLabel?: string;
  /** The caller requests relocation consent before committing this action. */
  onTeleport?: () => void;
  /** The move button's label, such as "Move up". */
  teleportLabel?: string;
}

// The flight updates the notice every frame, mostly with nothing to show.
// Writing `hidden` again with the value it has still restyles the page, so
// each write is made only when it changes something.
function setHidden(element: HTMLElement, hidden: boolean): void {
  if (element.hidden !== hidden) element.hidden = hidden;
}

/** One small card; it never blocks the rest of the interface or moves the aircraft. */
export function createTerrainOverlapNotice(document: Document) {
  const card = document.createElement("section");
  card.className = "flight-terrain-overlap";
  card.setAttribute("aria-label", "Terrain overlap");
  card.hidden = true;
  const title = document.createElement("h2");
  title.className = "flight-loading-status__title";
  title.textContent = "Inside terrain";
  const message = document.createElement("p");
  message.className = "flight-loading-status__detail";
  message.setAttribute("role", "status");
  const actions = document.createElement("div");
  actions.className = "flight-loading-status__actions";
  const resume = document.createElement("button");
  resume.type = "button";
  resume.className = "flight-panel__command";
  resume.textContent = "Stay here";
  const teleport = document.createElement("button");
  teleport.type = "button";
  teleport.className = "flight-panel__command";
  teleport.textContent = "Move up";
  teleport.hidden = true;
  actions.append(resume, teleport);
  card.append(title, message, actions);
  document.body.append(card);
  let state: TerrainOverlapNoticeState | null = null;
  let disposed = false;
  let cardHidden = true;
  let lastCompact = false;
  let lastHeading = "Inside terrain";
  let lastMessage = "";
  let lastTeleportHidden = true;
  let lastTeleportLabel = "Move up";
  let lastResumeLabel = "Stay here";
  resume.addEventListener("click", () => { state?.onResume(); });
  teleport.addEventListener("click", () => { state?.onTeleport?.(); });
  // Camera gestures stay available everywhere outside this card. Releases
  // still reach the flight's held-input cleanup.
  for (const type of ["pointerdown", "pointermove", "pointerup", "wheel", "keydown"] as const) {
    card.addEventListener(type, event => event.stopPropagation());
  }
  return {
    update(next: TerrainOverlapNoticeState | null): void {
      if (disposed) return;
      if (next === null && state === null) return;
      state = next;
      const nextHidden = next === null;
      if (cardHidden !== nextHidden) {
        cardHidden = nextHidden;
        setHidden(card, nextHidden);
      }
      if (nextHidden) return;
      const compact = next.compact === true;
      if (lastCompact !== compact) {
        lastCompact = compact;
        card.classList.toggle("flight-terrain-overlap--compact", compact);
        setHidden(title, compact);
        setHidden(resume, compact);
      }
      const heading = next.title ?? "Inside terrain";
      if (lastHeading !== heading) {
        lastHeading = heading;
        title.textContent = heading;
      }
      const nextMessage = next.message ?? "";
      if (lastMessage !== nextMessage) {
        lastMessage = nextMessage;
        message.textContent = nextMessage;
      }
      const teleportHidden = !next.onTeleport;
      if (lastTeleportHidden !== teleportHidden) {
        lastTeleportHidden = teleportHidden;
        setHidden(teleport, teleportHidden);
      }
      const label = next.teleportLabel ?? "Move up";
      if (lastTeleportLabel !== label) {
        lastTeleportLabel = label;
        teleport.textContent = label;
      }
      const resumeLabel = next.resumeLabel ?? "Stay here";
      if (lastResumeLabel !== resumeLabel) {
        lastResumeLabel = resumeLabel;
        resume.textContent = resumeLabel;
      }
    },
    /** What the card shows and offers, in one line for a bug report; null while hidden. */
    describe(): string | null {
      if (!state) return null;
      const choices = [resume, teleport].filter(button => !button.hidden).map(button => button.textContent);
      return `${title.hidden ? "" : `${title.textContent}: `}${message.textContent} Choices: ${choices.join(", ") || "none"}.`;
    },
    dispose(): void {
      disposed = true;
      state = null;
      card.remove();
    },
  };
}
