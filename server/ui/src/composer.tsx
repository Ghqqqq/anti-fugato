// Bottom composer shared by worker and roundtable views.
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "./ui";

export interface ComposerProps {
  /** Keeps a separate draft per worker / room. */
  draftKey: string;
  placeholder: string;
  hint?: ComponentChildren;
  sendLabel: string;
  busy: boolean;
  disabled?: boolean;
  onSend: (text: string) => Promise<boolean>;
  onStop?: () => void;
  stopLabel?: string;
  leading?: ComponentChildren;
  focusSignal?: number;
}

const drafts = new Map<string, string>();

export function Composer(props: ComposerProps) {
  const { draftKey, placeholder, hint, sendLabel, busy, disabled, onSend, onStop, stopLabel, leading, focusSignal } = props;
  const [text, setText] = useState(() => drafts.get(draftKey) || "");
  const ref = useRef<HTMLTextAreaElement>(null);
  const keyRef = useRef(draftKey);
  const textRef = useRef(text);
  textRef.current = text;

  useEffect(() => {
    keyRef.current = draftKey;
    setText(drafts.get(draftKey) || "");
  }, [draftKey]);

  useEffect(() => {
    if (focusSignal) ref.current?.focus();
  }, [focusSignal]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(180, el.scrollHeight)}px`;
  }, [text]);

  const update = (value: string) => {
    setText(value);
    if (value) drafts.set(draftKey, value);
    else drafts.delete(draftKey);
  };

  const submit = async () => {
    const value = text.trim();
    if (!value || busy || disabled) return;
    const sentKey = draftKey;
    const ok = await onSend(value);
    if (!ok) return;
    // The view may have switched drafts (or the user kept typing) while sending:
    // only clear what was actually sent.
    if (drafts.get(sentKey)?.trim() === value) drafts.delete(sentKey);
    if (keyRef.current === sentKey && textRef.current.trim() === value) update("");
  };

  return (
    <form
      class="composer"
      onSubmit={e => {
        e.preventDefault();
        void submit();
      }}
    >
      {leading ? <div class="composer-leading">{leading}</div> : null}
      <div class="composer-box">
        <textarea
          ref={ref}
          class="composer-input"
          rows={1}
          value={text}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={placeholder}
          onInput={e => update((e.currentTarget as HTMLTextAreaElement).value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <div class="composer-actions">
          {onStop ? (
            <button type="button" class="btn btn-quiet btn-sm" onClick={onStop} disabled={busy} title="Interrupt the current turn">
              <Icon name="stop" size={14} />
              {stopLabel || "Stop"}
            </button>
          ) : null}
          <button type="submit" class="btn btn-primary btn-sm" disabled={busy || disabled || !text.trim()}>
            {sendLabel}
            <Icon name="send" size={14} />
          </button>
        </div>
      </div>
      {hint ? <div class="composer-hint">{hint}</div> : null}
    </form>
  );
}
