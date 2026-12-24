import type { NextFunction, Request, Response } from 'express';

/**
 * Makes every server-rendered admin page (Manual Requests, Bulk Pricing,
 * Company Wallet, User Deliveries, ...) usable on a phone without needing
 * "Desktop site" mode. Several of those pages were written without a
 * <meta name="viewport"> tag at all, so mobile browsers laid them out at a
 * ~980px virtual width and shrank them. Rather than editing 20 templates,
 * this wraps res.send() for the admin router: if the body is a full HTML
 * page it (1) adds the viewport tag when missing and (2) appends one small
 * stylesheet with mobile-only rules (media query), so desktop is untouched.
 *
 * Skipped for the AdminJS SPA shell (has #app) and for the Live Chat page,
 * which ships its own WhatsApp-style responsive layout.
 */
const MOBILE_CSS = `<style id="mobile-shell">
@media (max-width: 768px) {
  html { -webkit-text-size-adjust: 100%; }
  body { padding: 14px 12px !important; margin-left: 0 !important; margin-right: 0 !important; overflow-x: hidden; }
  h1 { font-size: 20px !important; line-height: 1.25; }
  h2 { font-size: 16px !important; }
  .wrap, main.wrap { max-width: 100% !important; }
  .top, header { flex-wrap: wrap; gap: 8px 12px; }
  .card, section { padding: 14px !important; border-radius: 12px; }
  .cards, .stats, .provider-cards { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
  .cards { display: grid !important; gap: 10px; }
  .card { min-width: 0 !important; }
  .forms, .adjust-form, .txn-head + .forms { grid-template-columns: 1fr !important; }
  .row, .custom-range, .search, .pages, .filter-bar { flex-wrap: wrap; }
  .row { flex-direction: column; }
  .search input { min-width: 0; width: 100%; }
  .resolve-form { flex-wrap: wrap; }
  .resolve-form input { min-width: 0 !important; flex: 1 1 120px; }
  dl { grid-template-columns: 1fr !important; }
  dt { margin-top: 6px; }
  .tabs { gap: 8px !important; }
  .tab, .chip { padding: 8px 12px !important; }
  table { display: block; max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
  th, td { padding: 9px 8px !important; }
  input:not([type=checkbox]):not([type=radio]):not([type=file]), select, textarea { font-size: 16px !important; min-height: 42px; }
  button, .submit { min-height: 44px; }
  form.action-form button, .adjust-form button, .submit { width: 100%; justify-self: stretch !important; }
}
</style>`;

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">';

// AdminJS's TopBar override only exists inside its React application. The
// separately rendered admin tools (partner lookup, dispatch, pricing, etc.)
// never mount that component, so add the same persisted theme control to the
// server-rendered pages here. The selectors intentionally target common page
// surfaces and the shared CSS variables used by these tools.
const ADMIN_THEME_HEAD = `<script>(function(){try{var t=localStorage.getItem('mdl-admin-theme');if(t!=='light'&&t!=='dark'&&t!=='gold')t='gold';document.documentElement.dataset.adminTheme=t;}catch(e){document.documentElement.dataset.adminTheme='gold';}})();</script>
<style id="admin-page-theme">
html[data-admin-theme="light"] { color-scheme: light; --bg:#f6f8fb !important; --card:#ffffff !important; --text:#172033 !important; --muted:#64748b !important; --border:#dbe3ee !important; }
html[data-admin-theme="gold"] { color-scheme: light; --bg:#fffaf0 !important; --card:#ffffff !important; --text:#1a1508 !important; --muted:#6b6248 !important; --border:#e9e1c8 !important; }
html[data-admin-theme="dark"] { color-scheme: dark; --bg:#0f1724 !important; --card:#172233 !important; --text:#e7edf6 !important; --muted:#a9b6c8 !important; --border:#334155 !important; }
html[data-admin-theme="light"] body { background:#f6f8fb !important; color:#172033 !important; }
html[data-admin-theme="gold"] body { background:#fffaf0 !important; color:#1a1508 !important; }
html[data-admin-theme="dark"] body { background:#0f1724 !important; color:#e7edf6 !important; }
html[data-admin-theme="light"] :is(h1,h2,h3,h4,p,label,th,td,dt,dd,.hint,.current,.label,.note) { color:#172033; }
html[data-admin-theme="gold"] :is(h1,h2,h3,h4,p,label,th,td,dt,dd,.hint,.current,.label,.note) { color:#1a1508; }
html[data-admin-theme="dark"] :is(h1,h2,h3,h4,p,label,th,td,dt,dd,.hint,.current,.label,.note) { color:#e7edf6 !important; }
html[data-admin-theme="light"] :is(main,.wrap,.container,.page,.card,.panel,.box,.stat,.service-stat,.table-wrap,section,article) { background-color:#fff !important; color:#172033; border-color:#dbe3ee; }
html[data-admin-theme="gold"] :is(main,.wrap,.container,.page,.card,.panel,.box,.stat,.service-stat,.table-wrap,section,article) { background-color:#fff !important; color:#1a1508; border-color:#e9e1c8; }
html[data-admin-theme="dark"] :is(main,.wrap,.container,.page,.card,.panel,.box,.stat,.service-stat,.table-wrap,section,article,table) { background-color:#172233 !important; color:#e7edf6 !important; border-color:#334155 !important; }
html[data-admin-theme="dark"] :is(input,select,textarea) { color:#e7edf6 !important; background:#101b2b !important; border-color:#40516a !important; }
html[data-admin-theme="dark"] :is(input,textarea)::placeholder { color:#9aa8ba !important; }
html[data-admin-theme="dark"] a { color:#9ec5ff; }
html[data-admin-theme="dark"] :is(th,td) { border-color:#334155 !important; }
.mdl-admin-page-theme { position:fixed; left:20px; bottom:20px; z-index:99999; font:13px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; }
.mdl-admin-page-theme button { font:inherit; }
.mdl-admin-page-theme-trigger { border:1px solid #d7dce5; border-radius:999px; background:#fff; color:#172033; box-shadow:0 5px 20px #0f172a24; padding:10px 14px; cursor:pointer; font-weight:700; }
.mdl-admin-page-theme-menu { position:absolute; left:0; bottom:48px; width:160px; padding:6px; border:1px solid #d7dce5; border-radius:12px; background:#fff; color:#172033; box-shadow:0 12px 28px #0f172a2b; }
.mdl-admin-page-theme-option { display:flex; align-items:center; gap:9px; width:100%; padding:9px; border:0; border-radius:8px; background:transparent; color:#172033; text-align:left; cursor:pointer; }
.mdl-admin-page-theme-option:hover { background:#eef2f8; }
.mdl-admin-page-theme-swatch { width:15px; height:15px; flex:0 0 15px; border:1px solid #0002; border-radius:50%; }
.mdl-admin-page-theme-check { margin-left:auto; }
html[data-admin-theme="dark"] .mdl-admin-page-theme-trigger, html[data-admin-theme="dark"] .mdl-admin-page-theme-menu { background:#172233; color:#eef3fb; border-color:#40516a; }
html[data-admin-theme="dark"] .mdl-admin-page-theme-option { color:#eef3fb; }
html[data-admin-theme="dark"] .mdl-admin-page-theme-option:hover { background:#253449; }
</style>`;

const ADMIN_THEME_CONTROL = `<div class="mdl-admin-page-theme" id="mdl-admin-page-theme">
  <div class="mdl-admin-page-theme-menu" role="menu" aria-label="Choose admin theme" hidden>
    <button class="mdl-admin-page-theme-option" type="button" role="menuitemradio" data-theme="light"><span class="mdl-admin-page-theme-swatch" style="background:#f8fafc"></span>Light<span class="mdl-admin-page-theme-check"></span></button>
    <button class="mdl-admin-page-theme-option" type="button" role="menuitemradio" data-theme="dark"><span class="mdl-admin-page-theme-swatch" style="background:#172033"></span>Dark<span class="mdl-admin-page-theme-check"></span></button>
    <button class="mdl-admin-page-theme-option" type="button" role="menuitemradio" data-theme="gold"><span class="mdl-admin-page-theme-swatch" style="background:#d4af37"></span>Gold<span class="mdl-admin-page-theme-check"></span></button>
  </div>
  <button class="mdl-admin-page-theme-trigger" type="button" aria-expanded="false" aria-haspopup="menu">◐ Theme</button>
</div>
<script>(function(){var root=document.getElementById('mdl-admin-page-theme');if(!root)return;var menu=root.querySelector('.mdl-admin-page-theme-menu');var trigger=root.querySelector('.mdl-admin-page-theme-trigger');function current(){var t=document.documentElement.dataset.adminTheme;return t==='light'||t==='dark'||t==='gold'?t:'gold';}function paint(){var t=current();root.querySelectorAll('[data-theme]').forEach(function(b){var selected=b.dataset.theme===t;b.setAttribute('aria-checked',String(selected));b.querySelector('.mdl-admin-page-theme-check').textContent=selected?'✓':'';});}paint();trigger.addEventListener('click',function(){menu.hidden=!menu.hidden;trigger.setAttribute('aria-expanded',String(!menu.hidden));});root.querySelectorAll('[data-theme]').forEach(function(b){b.addEventListener('click',function(){var t=b.dataset.theme;if(t!=='light'&&t!=='dark'&&t!=='gold')return;document.documentElement.dataset.adminTheme=t;document.body.dataset.adminTheme=t;try{localStorage.setItem('mdl-admin-theme',t);}catch(e){}paint();menu.hidden=true;trigger.setAttribute('aria-expanded','false');});});document.addEventListener('click',function(e){if(!root.contains(e.target)){menu.hidden=true;trigger.setAttribute('aria-expanded','false');}});})();</script>`;

export function mobileShell(_req: Request, res: Response, next: NextFunction) {
  const originalSend = res.send.bind(res);
  res.send = ((body?: unknown) => {
    if (
      typeof body === 'string' &&
      /<html[\s>]/i.test(body) &&
      /<\/head>/i.test(body) &&
      !body.includes('id="app"') &&
      !body.includes('id="mobile-shell"') &&
      !body.includes('Live Chat — K-Tech')
    ) {
      let html = body;
      if (!/name=["']viewport["']/i.test(html)) {
        html = /<head[^>]*>/i.test(html)
          ? html.replace(/<head[^>]*>/i, (m) => `${m}${VIEWPORT}`)
          : html;
      }
      html = html.replace(/<\/head>/i, `${ADMIN_THEME_HEAD}${MOBILE_CSS}</head>`);
      html = html.replace(/<\/body>/i, `${ADMIN_THEME_CONTROL}</body>`);
      return originalSend(html);
    }
    return originalSend(body as never);
  }) as typeof res.send;
  next();
}
