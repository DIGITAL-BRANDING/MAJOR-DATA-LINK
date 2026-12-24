import { useEffect, useState } from 'react';
import { Check, Palette } from 'lucide-react';

type AppTheme = 'light' | 'dark' | 'gold';
const themes: Array<{ id: AppTheme; label: string; swatch: string }> = [
  { id: 'light', label: 'Light', swatch: '#f8fafc' },
  { id: 'dark', label: 'Dark', swatch: '#172033' },
  { id: 'gold', label: 'Gold', swatch: '#d4af37' }
];

function applyTheme(theme: AppTheme) {
  document.documentElement.dataset.appTheme = theme;
  localStorage.setItem('mdl-app-theme', theme);
}

export default function ThemeSwitcher() {
  const [theme, setTheme] = useState<AppTheme>('gold');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem('mdl-app-theme');
    const next: AppTheme = saved === 'light' || saved === 'dark' || saved === 'gold' ? saved : 'gold';
    setTheme(next);
    applyTheme(next);
  }, []);

  function chooseTheme(next: AppTheme) {
    setTheme(next);
    applyTheme(next);
    setOpen(false);
  }

  return <div className="relative">
    <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-haspopup="menu" aria-label={`Appearance, current theme ${theme}`} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:border-gold-400 hover:text-ink">
      <Palette size={15} /><span className="hidden sm:inline">Theme</span>
    </button>
    {open && <div role="menu" aria-label="Choose dashboard theme" className="absolute right-0 top-12 z-[80] w-44 overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
      {themes.map((option) => <button key={option.id} role="menuitemradio" aria-checked={theme === option.id} onClick={() => chooseTheme(option.id)} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-50">
        <span className="h-4 w-4 rounded-full border border-black/10" style={{ backgroundColor: option.swatch }} /><span className="flex-1">{option.label}</span>{theme === option.id && <Check size={15} className="text-gold-700" />}
      </button>)}
    </div>}
  </div>;
}
