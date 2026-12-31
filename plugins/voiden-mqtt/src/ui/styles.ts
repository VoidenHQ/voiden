// Scoped styles (vmq- prefix). Colours come from the host theme's CSS
// variables, so the blocks follow light/dark mode and installed themes.
// A plugin bundle's Tailwind classes aren't in the host stylesheet, hence
// plain CSS injected once.

const accent = 'rgb(var(--common-accent, 255 204 102))';
const primary = 'var(--button-primary-bg, #3fa3d9)';
const mix = (color: string, pct: number) => `color-mix(in srgb, ${color} ${pct}%, transparent)`;
const success = 'var(--status-success, #87d96c)';
const error = 'var(--status-error, #f27983)';
const warning = 'var(--status-warning, #e5c07b)';
const line = 'var(--ui-line, #2a2f3a)';
const muted = 'var(--syntax-comment, #8a9199)';
const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

const STYLES = `
.vmq-block{border:1px solid ${line};border-radius:6px;margin:8px 0;background:var(--editor-bg);color:var(--editor-fg, var(--ui-fg));font-size:13px;overflow:hidden}
.vmq-block *{box-sizing:border-box}
.vmq-row{display:flex;align-items:center;gap:8px;padding:6px 10px}
.vmq-row + .vmq-row{border-top:1px solid ${line}}
.vmq-muted{color:${muted}}
.vmq-small{font-size:12px}
.vmq-mono{font-family:${mono}}
.vmq-input,.vmq-select{flex:1;min-width:0;background:transparent;border:1px solid ${line};border-radius:4px;padding:5px 8px;color:inherit;font-family:${mono};font-size:12.5px;outline:none}
.vmq-input:focus,.vmq-select:focus{border-color:${primary}}
.vmq-input:disabled{opacity:.7}
.vmq-input-sm{flex:0 0 auto;width:80px}
.vmq-select{flex:0 0 auto;width:auto;background:var(--editor-bg);height:28px}
.vmq-textarea{flex:1;min-width:0;resize:vertical;min-height:60px;background:transparent;border:1px solid ${line};border-radius:4px;padding:5px 8px;color:inherit;font-family:${mono};font-size:12.5px;outline:none}
.vmq-textarea:focus{border-color:${primary}}
.vmq-badge{flex:none;font-size:10.5px;font-weight:600;letter-spacing:.03em;padding:2px 6px;border-radius:4px;background:${mix(accent, 18)};color:${accent};font-family:${mono}}
.vmq-badge.vmq-unknown{background:${mix(muted, 18)};color:${muted}}
.vmq-btn{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:4px;border:1px solid ${line};background:var(--ui-surface, transparent);color:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.vmq-btn:hover:not(:disabled){background:var(--ui-hover, ${mix(muted, 15)})}
.vmq-btn:disabled{opacity:.5;cursor:default}
.vmq-btn-primary{background:${primary};border-color:${primary};color:var(--button-primary-fg, #fff)}
.vmq-btn-primary:hover:not(:disabled){background:var(--button-primary-hover, ${primary});filter:brightness(1.05)}
.vmq-btn svg{width:13px;height:13px}
.vmq-run{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;border:1px solid ${line};background:transparent;color:${success};cursor:pointer}
.vmq-run:hover{background:var(--ui-hover, ${mix(muted, 12)})}
.vmq-run:disabled{opacity:.5;cursor:default}
.vmq-status{padding:6px 10px;font-size:12px;border-top:1px solid ${line};display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.vmq-ok{color:${success}}
.vmq-err{color:${error};white-space:pre-wrap;word-break:break-word;font-family:${mono}}
.vmq-warn{color:${warning}}
.vmq-hint{padding:6px 10px;font-size:12px}
.vmq-hint code{font-family:${mono};font-size:11.5px;padding:1px 4px;border-radius:3px;background:${mix(muted, 15)}}
.vmq-head{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid ${line}}
.vmq-head .vmq-spacer{flex:1}
.vmq-pill{white-space:nowrap;flex:none;font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:${mix(success, 18)};color:${success}}
.vmq-pill-off{background:${mix(error, 18)};color:${error}}
.vmq-pill-wait{background:${mix(warning, 18)};color:${warning}}
.vmq-log{max-height:55vh;overflow:auto;font-family:${mono};font-size:12px}
.vmq-msg{display:flex;gap:8px;padding:4px 10px;border-bottom:1px solid ${mix(line, 60)}}
.vmq-msg:last-child{border-bottom:none}
.vmq-msg-dir{flex:none;width:42px;text-align:center;font-size:10px;font-weight:600;padding-top:2px}
.vmq-msg-out .vmq-msg-dir{color:${primary}}
.vmq-msg-in .vmq-msg-dir{color:${success}}
.vmq-msg-meta{display:flex;gap:6px;align-items:baseline;margin-bottom:1px}
.vmq-msg-topic{font-weight:600;color:inherit}
.vmq-msg-time{color:${muted};font-size:10.5px}
.vmq-msg-tags{color:${muted};font-size:10.5px}
.vmq-msg-body{flex:1;min-width:0}
.vmq-msg-payload{margin:0;white-space:pre-wrap;word-break:break-word;font-family:${mono};font-size:12px;color:inherit}
.vmq-msg-payload em{font-style:italic}
.vmq-compose{display:flex;gap:6px;align-items:flex-start;padding:6px 10px;border-top:1px solid ${line}}
.vmq-compose .vmq-input{height:28px}
.vmq-tabs{display:flex;align-items:center;gap:4px;padding:6px 8px;border-bottom:1px solid ${line}}
.vmq-tabs .vmq-spacer{flex:1}
.vmq-tab{height:24px;padding:0 10px;border:0;border-radius:4px;background:transparent;color:${muted};font-size:12px;cursor:pointer}
.vmq-tab:hover{color:inherit;background:var(--ui-hover, ${mix(muted, 12)})}
.vmq-tab-active{color:inherit;background:${mix(primary, 18)}}
.vmq-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:${muted}}
`;

const STYLE_ID = 'voiden-mqtt-styles';

export function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = STYLES;
  document.head.appendChild(el);
}

export function removeStyles() {
  if (typeof document === 'undefined') return;
  document.getElementById(STYLE_ID)?.remove();
}
