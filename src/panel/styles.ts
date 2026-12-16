// Panel stylesheet. Uses Orca's theme variables (--orca-*) with dark fallbacks.

export const STYLES = `
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--orca-background, #111318);
    color: var(--orca-foreground, #e5e7eb);
    font-family: var(--orca-font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: 13px;
    line-height: 1.45;
  }
  .container {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    max-width: 640px;
  }
  .main-tabs {
    display: flex;
    gap: 6px;
    border-bottom: 1px solid var(--orca-border, #2a2f3a);
    padding-bottom: 8px;
  }
  .main-tab {
    flex: 1;
    text-align: center;
    padding: 6px 10px;
    font-size: 12.5px;
    font-weight: 600;
    background: transparent;
    border: 1px solid transparent;
    color: var(--orca-muted-foreground, #9ca3af);
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    cursor: pointer;
  }
  .main-tab.active {
    background: var(--orca-accent, #262c38);
    color: var(--orca-accent-foreground, var(--orca-foreground, #ffffff));
    border-color: var(--orca-border, #2a2f3a);
  }
  .status-strip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    padding: 8px 10px;
    background: var(--orca-card, #181b22);
    border: 1px solid var(--orca-border, #2a2f3a);
    border-radius: var(--orca-radius, 8px);
  }
  .card {
    background: var(--orca-card, #181b22);
    color: var(--orca-card-foreground, inherit);
    border: 1px solid var(--orca-border, #2a2f3a);
    border-radius: var(--orca-radius, 8px);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .card-title {
    font-size: 13px;
    font-weight: 600;
    margin: 0;
  }
  .muted {
    color: var(--orca-muted-foreground, #9ca3af);
    font-size: 12px;
  }
  .mono {
    font-family: var(--orca-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size: 11.5px;
    word-break: break-all;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    border: 1px solid transparent;
    white-space: nowrap;
  }
  .badge-success { background: rgba(34, 197, 94, 0.16); color: #4ade80; border-color: rgba(34, 197, 94, 0.35); }
  .badge-warning { background: rgba(245, 158, 11, 0.16); color: #fbbf24; border-color: rgba(245, 158, 11, 0.35); }
  .badge-danger  { background: rgba(239, 68, 68, 0.16); color: #f87171; border-color: rgba(239, 68, 68, 0.35); }
  .badge-neutral { background: var(--orca-muted, rgba(148, 163, 184, 0.14)); color: var(--orca-muted-foreground, #9ca3af); }
  .badge-accent  { background: rgba(59, 130, 246, 0.16); color: #60a5fa; border-color: rgba(59, 130, 246, 0.35); }

  .kv-grid {
    display: grid;
    grid-template-columns: minmax(92px, max-content) 1fr;
    gap: 6px 10px;
    align-items: baseline;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .row-between {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  button {
    cursor: pointer;
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    padding: 6px 10px;
    font-size: 12px;
    font-weight: 500;
    border: 1px solid var(--orca-border, #2a2f3a);
    background: var(--orca-secondary, #232834);
    color: var(--orca-secondary-foreground, var(--orca-foreground, #e5e7eb));
    transition: opacity 0.12s ease;
  }
  button:hover:not(:disabled) { opacity: 0.9; }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  button.primary {
    background: var(--orca-primary, #3b82f6);
    color: var(--orca-primary-foreground, #ffffff);
    border-color: transparent;
  }
  button.warning {
    background: rgba(245, 158, 11, 0.2);
    color: #fbbf24;
    border-color: rgba(245, 158, 11, 0.45);
  }
  button.danger {
    background: var(--orca-destructive, #dc2626);
    color: var(--orca-destructive-foreground, #ffffff);
    border-color: transparent;
  }
  button.link-btn {
    background: transparent;
    border: none;
    padding: 0;
    color: #60a5fa;
    text-decoration: underline;
    font-size: 12px;
  }
  .tabs {
    display: flex;
    gap: 4px;
    border-bottom: 1px solid var(--orca-border, #2a2f3a);
    padding-bottom: 8px;
  }
  .tab {
    background: transparent;
    border-color: transparent;
    color: var(--orca-muted-foreground, #9ca3af);
    padding: 4px 10px;
  }
  .tab.active {
    background: var(--orca-accent, #262c38);
    color: var(--orca-accent-foreground, var(--orca-foreground, #ffffff));
    border-color: var(--orca-border, #2a2f3a);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .field label {
    font-size: 12px;
    font-weight: 500;
  }
  .field-error {
    font-size: 11.5px;
    color: #f87171;
  }
  input.invalid {
    border-color: rgba(239, 68, 68, 0.7);
  }
  .num-input {
    max-width: 120px;
  }
  input, select {
    width: 100%;
    padding: 6px 8px;
    font-size: 12.5px;
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    border: 1px solid var(--orca-input, var(--orca-border, #333946));
    background: var(--orca-background, #111318);
    color: var(--orca-foreground, #e5e7eb);
    font-family: inherit;
  }
  input:focus, select:focus {
    outline: 2px solid var(--orca-ring, #3b82f6);
    outline-offset: 1px;
  }
  .qr-box {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 12px;
    border-radius: var(--orca-radius, 8px);
    background: var(--orca-muted, rgba(148, 163, 184, 0.08));
  }
  .qr-img-wrap {
    background: #ffffff;
    padding: 10px;
    border-radius: 8px;
    display: inline-flex;
  }
  .qr-img {
    width: 210px;
    height: 210px;
    display: block;
    image-rendering: pixelated;
  }
  .banner {
    padding: 8px 10px;
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    font-size: 12px;
    border: 1px solid var(--orca-border, #2a2f3a);
    background: var(--orca-muted, rgba(148, 163, 184, 0.08));
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .banner.error {
    border-color: rgba(239, 68, 68, 0.45);
    background: rgba(239, 68, 68, 0.12);
    color: #fca5a5;
  }
  .banner.warning {
    border-color: rgba(245, 158, 11, 0.45);
    background: rgba(245, 158, 11, 0.12);
    color: #fcd34d;
  }
  .banner.success {
    border-color: rgba(34, 197, 94, 0.45);
    background: rgba(34, 197, 94, 0.12);
    color: #86efac;
  }
  .confirm-box {
    border: 1px solid rgba(239, 68, 68, 0.5);
    background: rgba(239, 68, 68, 0.1);
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .history-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .history-item {
    border: 1px solid var(--orca-border, #2a2f3a);
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .switch-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    font-size: 12px;
  }
  .switch-label input { width: auto; }

  /* Setup guide */
  .guide { display: flex; flex-direction: column; gap: 12px; }
  .guide-stack { display: flex; flex-direction: column; gap: 10px; }
  .guide-header { display: flex; flex-direction: column; gap: 10px; }
  .guide-heading { font-size: 15px; font-weight: 650; margin: 0; }
  .guide-title { font-size: 14px; font-weight: 650; margin: 0; }
  .guide-card { gap: 12px; padding: 14px; }
  .lead { margin: 0; font-size: 13px; }
  .subhead { font-weight: 600; font-size: 12.5px; }
  .guide-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; }
  .guide-list li { line-height: 1.45; }
  .scope-list { margin: 4px 0 0; padding-left: 16px; display: flex; flex-direction: column; gap: 2px; }
  code, .code-block {
    font-family: var(--orca-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size: 11.5px;
  }
  code {
    padding: 0 4px;
    border-radius: 4px;
    background: var(--orca-muted, rgba(148, 163, 184, 0.14));
  }
  .code-block {
    margin: 0;
    padding: 8px 10px;
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    background: var(--orca-muted, rgba(148, 163, 184, 0.1));
    white-space: pre-wrap;
    word-break: break-all;
    user-select: text;
  }
  .diff { padding: 6px 0; overflow-x: auto; white-space: normal; }
  .diff-line { white-space: pre-wrap; word-break: break-all; padding: 0 10px; }
  .diff-add { background: rgba(34, 197, 94, 0.16); }
  .diff-del { background: rgba(239, 68, 68, 0.16); }
  .diff-skip { padding: 2px 10px; opacity: 0.6; font-style: italic; }
  .guide-details {
    border: 1px solid var(--orca-border, #2a2f3a);
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .guide-details[open] { gap: 8px; }
  .guide-details > summary { cursor: pointer; font-weight: 600; font-size: 12.5px; }
  .guide-details > :not(summary) { margin-top: 8px; }
  .stepper {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 4px;
  }
  .step {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    position: relative;
    color: var(--orca-muted-foreground, #9ca3af);
    font-size: 10.5px;
    text-align: center;
  }
  .step:not(:last-child)::after {
    content: '';
    position: absolute;
    top: 10px;
    left: calc(50% + 13px);
    right: calc(-50% + 9px);
    height: 1px;
    background: var(--orca-border, #2a2f3a);
  }
  .step.done:not(:last-child)::after { background: rgba(34, 197, 94, 0.55); }
  .step-dot {
    width: 20px;
    height: 20px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 650;
    border: 1px solid var(--orca-border, #2a2f3a);
    background: var(--orca-card, #181b22);
  }
  .step.done .step-dot { background: rgba(34, 197, 94, 0.16); color: #4ade80; border-color: rgba(34, 197, 94, 0.45); }
  .step.current .step-dot {
    background: var(--orca-primary, #3b82f6);
    color: var(--orca-primary-foreground, #ffffff);
    border-color: transparent;
  }
  .step.current { color: var(--orca-foreground, #e5e7eb); font-weight: 600; }
  .step-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  .check-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .check-row, .skill-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 10px;
    border: 1px solid var(--orca-border, #2a2f3a);
    border-radius: calc(var(--orca-radius, 8px) - 2px);
  }
  .check-icon {
    flex: none;
    width: 18px;
    height: 18px;
    margin-top: 1px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    color: var(--orca-muted-foreground, #9ca3af);
    border: 1px solid var(--orca-border, #2a2f3a);
  }
  .check-ok .check-icon, .check-confirmed .check-icon { color: #4ade80; border-color: rgba(34, 197, 94, 0.45); background: rgba(34, 197, 94, 0.12); }
  .check-fail .check-icon { color: #f87171; border-color: rgba(239, 68, 68, 0.45); background: rgba(239, 68, 68, 0.12); }
  .check-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .check-label { font-weight: 600; font-size: 12.5px; }
  .check-side { flex: none; display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
  .check-kind { font-size: 11px; }
  .guide-footer { display: flex; flex-direction: column; gap: 6px; }
  .guide-nav { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .guide-nav button.primary { min-width: 96px; }
  button.link-btn.subtle { color: var(--orca-muted-foreground, #9ca3af); }
  .mono-soft { word-break: break-all; }
`
