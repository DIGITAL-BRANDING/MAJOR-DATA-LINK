import React, { useEffect, useState } from 'react';

type AdminTheme = 'light' | 'dark' | 'gold';
const themes: Array<{ id: AdminTheme; label: string; sample: string }> = [
  { id: 'light', label: 'Light', sample: '#f8fafc' },
  { id: 'dark', label: 'Dark', sample: '#172033' },
  { id: 'gold', label: 'Gold', sample: '#d4af37' }
];

function applyTheme(theme: AdminTheme) {
  document.documentElement.dataset.adminTheme = theme;
  document.body.dataset.adminTheme = theme;
  window.localStorage.setItem('mdl-admin-theme', theme);
}

export default function AdminThemeSwitcher() {
  const [theme, setTheme] = useState<AdminTheme>('gold');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const saved = window.localStorage.getItem('mdl-admin-theme');
    const next: AdminTheme = saved === 'light' || saved === 'dark' || saved === 'gold' ? saved : 'gold';
    setTheme(next);
    applyTheme(next);
  }, []);

  return <>
    <style>{`
      html[data-admin-theme="light"], body[data-admin-theme="light"] { color-scheme: light; background: #f6f8fb; }
      body[data-admin-theme="light"] #app { background: #f6f8fb; color: #172033; }
      body[data-admin-theme="light"] #app aside, body[data-admin-theme="light"] #app nav { background-color: #fff; }
      body[data-admin-theme="light"] #app [style*="#0b2f73"] { background: linear-gradient(135deg,#2563eb,#1d4ed8) !important; }
      html[data-admin-theme="gold"], body[data-admin-theme="gold"] { color-scheme: light; background: #fffaf0; }
      body[data-admin-theme="gold"] #app { background: #fffaf0; color: #1a1508; }
      html[data-admin-theme="dark"], body[data-admin-theme="dark"] { color-scheme: dark; background: #0f1724; }
      body[data-admin-theme="dark"] #app { background: #0f1724; color: #e7edf6; }
      body[data-admin-theme="dark"] #app aside, body[data-admin-theme="dark"] #app nav { background-color: #111d2d; border-color: #334155; }
      body[data-admin-theme="dark"] #app section, body[data-admin-theme="dark"] #app article, body[data-admin-theme="dark"] #app table { background-color: #172233; color: #e7edf6; }
      body[data-admin-theme="dark"] #app [style*="background: white"], body[data-admin-theme="dark"] #app [style*="background-color: white"] { background: #172233 !important; }
      body[data-admin-theme="dark"] #app [style*="#0b2f73"] { background: linear-gradient(135deg,#172b4d,#203d6b) !important; }
      body[data-admin-theme="dark"] #app h1, body[data-admin-theme="dark"] #app h2, body[data-admin-theme="dark"] #app h3,
      body[data-admin-theme="dark"] #app p, body[data-admin-theme="dark"] #app label, body[data-admin-theme="dark"] #app td,
      body[data-admin-theme="dark"] #app th { color: #e7edf6; }
      body[data-admin-theme="dark"] #app input, body[data-admin-theme="dark"] #app select, body[data-admin-theme="dark"] #app textarea { color: #e7edf6; background: #101b2b; border-color: #40516a; }
      body[data-admin-theme="dark"] #app input::placeholder, body[data-admin-theme="dark"] #app textarea::placeholder { color: #9aa8ba; }
      body[data-admin-theme="dark"] #app a { color: #9ec5ff; }
      body[data-admin-theme="dark"] #app td, body[data-admin-theme="dark"] #app th { border-color: #334155; }
      .mdl-admin-theme { position: fixed; left: 20px; bottom: 20px; z-index: 9999; font-family: -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; }
      .mdl-admin-theme-trigger { border: 1px solid #d7dce5; border-radius: 999px; background: #fff; color: #172033; box-shadow: 0 5px 20px #0f172a24; padding: 10px 14px; cursor: pointer; font-size: 13px; font-weight: 700; }
      body[data-admin-theme="dark"] .mdl-admin-theme-trigger { background:#172233; color:#eef3fb; border-color:#40516a; }
      .mdl-admin-theme-menu { position:absolute; left:0; bottom:48px; width:160px; padding:6px; border:1px solid #d7dce5; border-radius:12px; background:#fff; box-shadow:0 12px 28px #0f172a2b; }
      body[data-admin-theme="dark"] .mdl-admin-theme-menu { background:#172233; border-color:#40516a; }
      .mdl-admin-theme-option { display:flex; align-items:center; gap:9px; width:100%; padding:9px; border:0; border-radius:8px; background:transparent; color:#172033; text-align:left; cursor:pointer; font-size:13px; }
      body[data-admin-theme="dark"] .mdl-admin-theme-option { color:#eef3fb; }
      .mdl-admin-theme-option:hover { background:#eef2f8; }
      body[data-admin-theme="dark"] .mdl-admin-theme-option:hover { background:#253449; }
      .mdl-admin-theme-swatch { width:15px; height:15px; flex:0 0 15px; border:1px solid #0002; border-radius:50%; }
      .mdl-admin-theme-check { margin-left:auto; }
    `}</style>
    <div className="mdl-admin-theme">
      {open && <div className="mdl-admin-theme-menu" role="menu" aria-label="Choose admin theme">
        {themes.map((option) => <button key={option.id} className="mdl-admin-theme-option" role="menuitemradio" aria-checked={theme === option.id} onClick={() => { setTheme(option.id); applyTheme(option.id); setOpen(false); }}>
          <span className="mdl-admin-theme-swatch" style={{ background: option.sample }} />{option.label}{theme === option.id && <span className="mdl-admin-theme-check">✓</span>}
        </button>)}
      </div>}
      <button className="mdl-admin-theme-trigger" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-haspopup="menu">◐ Theme</button>
    </div>
  </>;
}
