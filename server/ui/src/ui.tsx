// Shared presentational pieces: icons, status marks, markdown, tabs.
import type { ComponentChildren, JSX } from "preact";
import { useMemo } from "preact/hooks";
import { jobTone, type JobTone } from "./format";
import { renderMarkdown } from "./markdown";

const PATHS: Record<string, JSX.Element> = {
  back: <path d="M10 3.5 5.5 8l4.5 4.5" />,
  refresh: (
    <>
      <path d="M13 8a5 5 0 1 1-1.46-3.54" />
      <path d="M13 2.5v3h-3" />
    </>
  ),
  journal: (
    <>
      <path d="M4 2.5h7.5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4z" />
      <path d="M4 2.5v11M6.5 5.5h3.5M6.5 8h3.5" />
    </>
  ),
  send: (
    <>
      <path d="M8 13V3.5" />
      <path d="M4 7.5 8 3.5l4 4" />
    </>
  ),
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1.2" class="fill" />,
  check: <path d="m3.5 8.5 3 3 6-7" />,
  x: <path d="m4.5 4.5 7 7m0-7-7 7" />,
  slash: (
    <>
      <circle cx="8" cy="8" r="5" />
      <path d="m4.6 11.4 6.8-6.8" />
    </>
  ),
  chevron: <path d="m6 4 4 4-4 4" />,
  minus: <path d="M4 8h8" />,
  file: (
    <>
      <path d="M4 2.5h5l3 3v8H4z" />
      <path d="M9 2.5v3h3" />
    </>
  ),
  open: (
    <>
      <path d="M9.5 2.5h4v4" />
      <path d="M13.5 2.5 8 8" />
      <path d="M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
    </>
  ),
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
      <path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
    </>
  ),
  room: (
    <>
      <circle cx="8" cy="8.6" r="2.7" />
      <circle cx="8" cy="2.9" r="1.25" class="fill" />
      <circle cx="3.1" cy="11.6" r="1.25" class="fill" />
      <circle cx="12.9" cy="11.6" r="1.25" class="fill" />
    </>
  ),
  reply: (
    <>
      <path d="M6.5 4 3 7.5 6.5 11" />
      <path d="M3 7.5h6.5a3.5 3.5 0 0 1 3.5 3.5v1" />
    </>
  ),
  terminal: (
    <>
      <path d="m3.5 5 3 3-3 3" />
      <path d="M8.5 11.5h4" />
    </>
  ),
  question: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M6.4 6.4a1.7 1.7 0 0 1 3.2.6c0 1.1-1.6 1.4-1.6 2.4" />
      <circle cx="8" cy="11.3" r=".6" class="fill" />
    </>
  ),
  steer: (
    <>
      <path d="M3 8h8" />
      <path d="m8 4.5 3.5 3.5L8 11.5" />
    </>
  ),
  tool: <path d="M9.8 3.2a3 3 0 0 0-3.6 3.9L2.8 10.5a1.2 1.2 0 0 0 1.7 1.7l3.4-3.4a3 3 0 0 0 3.9-3.6l-1.9 1.9-1.6-.4-.4-1.6z" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4" />
      <path d="m10 10 3.5 3.5" />
    </>
  )
};

export function Icon({ name, size = 16, class: cls }: { name: keyof typeof PATHS | string; size?: number; class?: string }) {
  return (
    <svg class={`icon ${cls || ""}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      {PATHS[name] || null}
    </svg>
  );
}

function initial(name?: string | null): string {
  const ch = Array.from((name || "").trim())[0];
  return ch ? ch.toLocaleUpperCase() : "?";
}

/**
 * A worker's seal: its initial in a circle. The ring carries live state (a moving arc
 * while it works, a steady ring while it waits for you); a finished worker drops the
 * ring and wears a small badge instead.
 */
export function Seal({ name, status, tone: forced, size = "md" }: { name?: string | null; status?: string; tone?: JobTone | "idle"; size?: "sm" | "md" | "lg" }) {
  const tone = forced || (status === "queued" ? "queued" : jobTone(status));
  return (
    <span class="seal" data-tone={tone} data-size={size} aria-hidden="true">
      <span class="seal-letter">{initial(name)}</span>
      {tone === "done" || tone === "failed" || tone === "stopped" ? (
        <span class="seal-badge">
          <Icon name={tone === "done" ? "check" : tone === "failed" ? "x" : "minus"} size={8} />
        </span>
      ) : null}
    </span>
  );
}

/** A roundtable's tile: square, so rooms never read as workers. */
export function RoomSeal({ open, size = "md" }: { open: boolean; size?: "sm" | "md" | "lg" }) {
  return (
    <span class="seal is-room" data-tone={open ? "room" : "room-closed"} data-size={size} aria-hidden="true">
      <Icon name="room" size={size === "lg" ? 16 : 14} />
    </span>
  );
}

export function Markdown({ text, class: cls }: { text: string; class?: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div class={`prose ${cls || ""}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
  label
}: {
  value: T;
  onChange: (v: T) => void;
  items: Array<{ id: T; label: string; count?: number | string; flag?: string }>;
  label: string;
}) {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const idx = items.findIndex(i => i.id === value);
    const next = items[(idx + (e.key === "ArrowRight" ? 1 : items.length - 1)) % items.length];
    e.preventDefault();
    const list = e.currentTarget as HTMLElement;
    onChange(next.id);
    requestAnimationFrame(() => list.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };
  return (
    <div class="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {items.map(item => (
        <button
          key={item.id}
          type="button"
          role="tab"
          class="tab"
          aria-selected={item.id === value}
          aria-controls={`panel-${item.id}`}
          tabIndex={item.id === value ? 0 : -1}
          onClick={() => onChange(item.id)}
          title={item.flag}
        >
          {item.label}
          {item.count !== undefined && item.count !== "" ? <span class="tab-count">{item.count}</span> : null}
          {item.flag ? (
            <>
              <span class="tab-flag" aria-hidden="true" />
              <span class="sr-only">, {item.flag}</span>
            </>
          ) : null}
        </button>
      ))}
    </div>
  );
}

export function Meta({ children }: { children: ComponentChildren }) {
  const parts = (Array.isArray(children) ? children : [children]).filter(c => c !== null && c !== undefined && c !== false && c !== "");
  return (
    <div class="meta">
      {parts.map((p, i) => (
        <span key={i} class="meta-item">
          {p}
        </span>
      ))}
    </div>
  );
}

export function Empty({ title, art, children }: { title: string; art?: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div class="empty">
      {art}
      <p class="empty-title">{title}</p>
      {children ? <div class="empty-body">{children}</div> : null}
    </div>
  );
}
