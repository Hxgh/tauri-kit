const MODIFIER_CODES = new Set([
  "MetaLeft", "MetaRight", "ControlLeft", "ControlRight",
  "AltLeft", "AltRight", "ShiftLeft", "ShiftRight",
  "CapsLock", "NumLock", "ScrollLock", "Fn",
]);

const CODE_TOKENS: Record<string, string> = {
  Space: "Space", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]",
  Backslash: "\\", Semicolon: ";", Quote: "'", Backquote: "`", Comma: ",", Period: ".", Slash: "/",
  Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
  ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight",
};

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  const p = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform
    ?? navigator.platform ?? navigator.userAgent;
  return /mac/i.test(p);
}

export function isWindowsPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const p = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform
    ?? navigator.platform ?? navigator.userAgent;
  return /win/i.test(p);
}

// The scroll container owns all sections, independent of the native toolbar.
export function sections(panel: HTMLElement) {
  const pane = panel.querySelector<HTMLElement>(".kit-scroll")!;
  const links = Array.from(panel.querySelectorAll<HTMLButtonElement>("[data-section]"));
  const blocks = links.map(link => panel.querySelector<HTMLElement>("#" + link.dataset.section)!);
  const update = () => {
    const top = pane.getBoundingClientRect().top + 28;
    let active = 0;
    if (pane.clientHeight && pane.scrollTop > 0) blocks.forEach((block, i) => { if (block.getBoundingClientRect().top <= top) active = i; });
    if (pane.scrollTop > 0 && pane.scrollHeight - pane.clientHeight - pane.scrollTop < 2) active = links.length - 1;
    links[active]?.parentElement?.style.setProperty("--active", String(active));
    links.forEach((link, i) => link.setAttribute("aria-current", String(i === active)));
    if (matchMedia("(max-width: 767px)").matches) {
      links[active]?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };
  const events = new AbortController();
  const options = { signal: events.signal };
  links.forEach((link, i) => link.addEventListener("click", () => {
    pane.scrollTo({
      top: pane.scrollTop + blocks[i].getBoundingClientRect().top - pane.getBoundingClientRect().top - 20,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }, options));
  pane.addEventListener("scroll", update, options);
  const observer = new ResizeObserver(update);
  observer.observe(pane);
  blocks.forEach(block => observer.observe(block));
  update();
  return () => { events.abort(); observer.disconnect(); };
}

export function choiceMenu(trigger: HTMLButtonElement, menu: HTMLElement) {
  const items = Array.from(menu.querySelectorAll("button"));
  const position = () => {
    const box = trigger.getBoundingClientRect();
    menu.style.right = Math.max(8, innerWidth - box.right) + "px";
    menu.style.top = box.bottom + 6 + "px";
  };
  trigger.setAttribute("aria-haspopup", "menu");
  menu.setAttribute("role", "menu");
  items.forEach(b => b.setAttribute("role", "menuitemradio"));
  const events = new AbortController();
  const signal = events.signal;
  const close = () => {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    window.removeEventListener("resize", position);
  };
  trigger.addEventListener("click", () => {
    if (!menu.hidden) return close();
    position();
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    window.addEventListener("resize", position, { signal });
    (items.find(b => b.getAttribute("aria-checked") === "true") ?? items[0])?.focus({ preventScroll: true });
  }, { signal });
  menu.addEventListener("click", close, { signal });
  document.addEventListener("pointerdown", event => {
    if (!menu.hidden && !menu.contains(event.target as Node) && !trigger.contains(event.target as Node)) close();
  }, { signal });
  window.addEventListener("blur", close, { signal });
  menu.addEventListener("keydown", event => {
    if (event.key === "Escape" || event.key === "Tab") { close(); trigger.focus(); return; }
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      items[(i + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  }, { signal });
  return () => { close(); events.abort(); };
}

export interface RecordedShortcut {
  shortcut: string | null;
  cancelled?: boolean;
  preview?: string;
  errorCode?: "escape" | "invalid";
}

export function keyboardEventToShortcut(
  event: Pick<KeyboardEvent, "code" | "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  isMac = isMacPlatform(),
): RecordedShortcut {
  if (MODIFIER_CODES.has(event.code)) {
    const parts = isMac
      ? [event.ctrlKey && "⌃", event.altKey && "⌥", event.shiftKey && "⇧", event.metaKey && "⌘", "…"]
      : [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Win", "…"];
    return { shortcut: null, preview: parts.filter(Boolean).join(" ") };
  }
  if (event.code === "Escape" && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
    return { shortcut: null, cancelled: true };
  }
  if (event.code === "Escape") {
    return { shortcut: null, errorCode: "escape" };
  }
  let token: string | null = null;
  if (/^Key[A-Z]$/.test(event.code)) token = event.code.slice(3);
  else if (/^Digit[0-9]$/.test(event.code)) token = event.code.slice(5);
  else if (/^Numpad[0-9]$/.test(event.code)) token = event.code;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(event.code)) token = event.code;
  else token = CODE_TOKENS[event.code] ?? null;
  if (!token) return { shortcut: null, errorCode: "invalid" };
  const mods = [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && "Super",
    token,
  ].filter(Boolean);
  return { shortcut: mods.join("+") };
}

export function formatShortcutParts(shortcut: string | null | undefined, isMac = isMacPlatform()): string[] {
  const raw = shortcut?.trim();
  if (!raw) return [];
  return raw.split("+").map(s => s.trim()).filter(Boolean).map(token => {
    const u = token.toUpperCase();
    if (u === "COMMANDORCONTROL" || u === "CMDORCTRL" || u === "COMMANDORCTRL" || u === "CMDORCONTROL") {
      return isMac ? "⌘" : "Ctrl";
    }
    if (u === "SUPER" || u === "COMMAND" || u === "CMD" || u === "META") return isMac ? "⌘" : "Win";
    if (u === "CTRL" || u === "CONTROL") return isMac ? "⌃" : "Ctrl";
    if (u === "ALT" || u === "OPTION") return isMac ? "⌥" : "Alt";
    if (u === "SHIFT") return isMac ? "⇧" : "Shift";
    if (u === "SPACE") return isMac ? "␣" : "Space";
    if (u === "ARROWLEFT" || u === "LEFT") return "←";
    if (u === "ARROWRIGHT" || u === "RIGHT") return "→";
    if (u === "ARROWUP" || u === "UP") return "↑";
    if (u === "ARROWDOWN" || u === "DOWN") return "↓";
    if (u === "ENTER" || u === "RETURN") return isMac ? "↩" : "Enter";
    if (u === "BACKSPACE") return isMac ? "⌫" : "Backspace";
    if (u === "DELETE") return isMac ? "⌦" : "Del";
    if (u === "TAB") return isMac ? "⇥" : "Tab";
    if (u === "PAGEUP") return isMac ? "⇞" : "PgUp";
    if (u === "PAGEDOWN") return isMac ? "⇟" : "PgDn";
    if (u === "MINUS") return "-";
    if (u === "EQUAL") return "=";
    if (u === "COMMA") return ",";
    if (u === "PERIOD") return ".";
    if (u === "SLASH") return "/";
    if (u === "BACKSLASH") return "\\";
    if (u === "BRACKETLEFT") return "[";
    if (u === "BRACKETRIGHT") return "]";
    if (u === "SEMICOLON") return ";";
    if (u === "QUOTE") return "'";
    if (u === "BACKQUOTE") return "`";
    if (/^KEY[A-Z]$/.test(u)) return u.slice(3);
    if (/^DIGIT[0-9]$/.test(u)) return u.slice(5);
    if (/^NUMPAD[0-9]$/.test(u)) return "Num" + u.slice(6);
    return token.length === 1 ? token.toUpperCase() : token;
  });
}

export function formatShortcutReadable(shortcut: string | null | undefined, isMac = isMacPlatform()): string {
  const parts = formatShortcutParts(shortcut, isMac);
  return isMac ? parts.join(" ") : parts.join(" + ");
}

export interface WindowChromeBridge {
  minimize(): Promise<void> | void;
  toggleMaximize(): Promise<void> | void;
  isMaximized(): Promise<boolean>;
  close(): Promise<void> | void;
  onResized?(cb: () => void): Promise<(() => void) | void> | void;
  onFocusChanged?(cb: (focused: boolean) => void): Promise<(() => void) | void> | void;
  syncSnapButton?(rect: { visible: boolean; x: number; y: number; width: number; height: number }): Promise<void> | void;
  onSnapState?(cb: (state: { hover: boolean; active: boolean }) => void): Promise<(() => void) | void> | void;
}

export function setupWindowChrome(
  bar: HTMLElement,
  bridge?: WindowChromeBridge,
  winControls?: HTMLElement | null,
) {
  const isWin = isWindowsPlatform();
  const root = document.documentElement;
  root.classList.toggle("os-windows", isWin);
  root.classList.toggle("os-macos", !isWin);
  bar.toggleAttribute("data-win", isWin);
  bar.toggleAttribute("data-mac", !isWin);
  if (!winControls) return;
  winControls.hidden = !isWin;
  if (!isWin || !bridge) return;

  const minBtn = winControls.querySelector<HTMLButtonElement>("[data-win-min]");
  const maxBtn = winControls.querySelector<HTMLButtonElement>("[data-win-max]");
  const closeBtn = winControls.querySelector<HTMLButtonElement>("[data-win-close]");
  minBtn?.addEventListener("click", () => void bridge.minimize());
  maxBtn?.addEventListener("click", () => void bridge.toggleMaximize());
  closeBtn?.addEventListener("click", () => void bridge.close());

  const maxIcon = maxBtn?.querySelector("path");
  const refreshMax = async () => {
    if (!maxBtn || !maxIcon) return;
    const zoomed = await bridge.isMaximized().catch(() => false);
    maxIcon.setAttribute("d", zoomed ? "M3 3V1.5h5.5V7H7M1.5 3H7v5.5H1.5z" : "M1.5 1.5h7v7h-7z");
  };
  let lastSnap = "";
  let raf = 0;
  const syncSnap = () => {
    raf = 0;
    if (!maxBtn || !bridge.syncSnapButton) return;
    const r = maxBtn.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    let visible = !document.hidden && r.width > 0 && r.height > 0 && !document.querySelector("dialog[open]");
    if (visible) {
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      visible = !!hit && (hit === maxBtn || maxBtn.contains(hit));
    }
    const x = Math.round(r.left * dpr);
    const y = Math.round(r.top * dpr);
    const width = Math.max(0, Math.round(r.right * dpr) - x);
    const height = Math.max(0, Math.round(r.bottom * dpr) - y);
    const key = `${visible}:${x}:${y}:${width}:${height}`;
    if (key === lastSnap) return;
    lastSnap = key;
    void bridge.syncSnapButton({ visible, x, y, width, height });
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(syncSnap); };
  root.classList.toggle("is-unfocused", !document.hasFocus());
  void bridge.onFocusChanged?.(focused => { root.classList.toggle("is-unfocused", !focused); schedule(); });
  void bridge.onSnapState?.(state => {
    maxBtn?.classList.toggle("is-hover", !!state.hover);
    maxBtn?.classList.toggle("is-active", !!state.active);
  });
  void bridge.onResized?.(() => { void refreshMax(); schedule(); });
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
  ro?.observe(bar);
  if (maxBtn) ro?.observe(maxBtn);
  const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(schedule) : null;
  document.querySelectorAll("dialog").forEach(d => mo?.observe(d, { attributes: true, attributeFilter: ["open"] }));
  window.addEventListener("resize", schedule);
  document.addEventListener("visibilitychange", schedule);
  void refreshMax();
  schedule();
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

export function renderReleaseNotes(container: HTMLElement, raw: string | null | undefined, emptyText: string) {
  container.replaceChildren();
  const clean = (raw ?? "").trim();
  if (!clean) {
    const p = document.createElement("p");
    p.textContent = emptyText;
    container.append(p);
    return;
  }
  const appendInline = (parent: HTMLElement, text: string) => {
    for (const part of text.split(/(`[^`]+`)/g)) {
      if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
        const code = document.createElement("code");
        code.textContent = part.slice(1, -1);
        parent.append(code);
      } else if (part) {
        parent.append(document.createTextNode(part));
      }
    }
  };
  let list: HTMLUListElement | null = null;
  const flush = () => { if (list) { container.append(list); list = null; } };
  for (const line of clean.split("\n")) {
    const t = line.trim();
    if (!t) { flush(); continue; }
    const h = t.match(/^#{1,4}\s+(.+)$/);
    if (h?.[1]) {
      flush();
      const el = document.createElement("h3");
      el.textContent = h[1];
      container.append(el);
      continue;
    }
    const b = t.match(/^[-*]\s+(.+)$/);
    if (b?.[1]) {
      if (!list) list = document.createElement("ul");
      const li = document.createElement("li");
      appendInline(li, b[1]);
      list.append(li);
      continue;
    }
    flush();
    const p = document.createElement("p");
    appendInline(p, t);
    container.append(p);
  }
  flush();
}