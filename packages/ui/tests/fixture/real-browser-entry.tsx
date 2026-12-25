/* The page tests/real-browser.test.ts drives: a privacy cover over a plain colour, and a theme
   button beside elements that transition their colour. At #shell, an app frame held at the screen's
   height whose column scrolls instead of the page. At #tabs, a tab list wider than a phone. At #dialog,
   a long list that opens a dialog taller than the phone. */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Dialog } from '../../src/components/dialog';
import { Tabs } from '../../src/components/tabs';
import { AppShell, Topbar } from '../../src/shell/AppShell';
import { ThemeToggle } from '../../src/shell/ThemeToggle';
import { FrostReveal } from '../../src/special/FrostReveal';
import { useTheme } from '../../src/theme/useTheme';

function Page() {
  const { theme, toggleTheme } = useTheme();
  return (
    <div className="ui-app p-4">
      <FrostReveal label="Picture">
        <div id="secret" style={{ height: 240 }} />
      </FrostReveal>
      <ThemeToggle theme={theme} onToggle={toggleTheme} />
      {['a', 'b', 'c'].map((key) => (
        <div key={key} className="border bg-surface-solid text-fg transition-colors duration-300">
          text
        </div>
      ))}
    </div>
  );
}

function ScrolledColumn() {
  return (
    <div className="ui-app">
      <style>
        {'.ui-shell{height:100dvh;overflow:hidden}.ui-shell-column{height:100dvh;overflow-y:auto}'}
      </style>
      <AppShell
        brand="App"
        sidebar={<a href="#shell">Home</a>}
        topbar={<Topbar title="Page" brand="App" />}
        breadcrumbs={[{ label: 'App', href: '#shell' }, { label: 'Page' }]}
        background={false}
      >
        <div style={{ height: 3000 }} />
      </AppShell>
    </div>
  );
}

function WideTabs() {
  return (
    <div className="ui-app p-4">
      <Tabs
        label="People"
        tabs={['Household and guests', 'Known people', 'Strangers', 'Emergency contacts'].map(
          (label) => ({ id: label, label, content: label }),
        )}
      />
    </div>
  );
}

function LongListDialog() {
  const [item, setItem] = useState<number | null>(null);
  return (
    <div className="ui-app p-4">
      {Array.from({ length: 200 }, (_, i) => i + 1).map((n) => (
        <button key={n} type="button" className="block h-20" onClick={() => setItem(n)}>
          Item {n}
        </button>
      ))}
      <Dialog open={item !== null} onClose={() => setItem(null)} title={`Edit item ${item}`}>
        <div id="tall" style={{ height: 1500 }}>
          <input aria-label="Name" />
        </div>
      </Dialog>
    </div>
  );
}

const PAGES: Record<string, () => React.JSX.Element> = {
  '#shell': ScrolledColumn,
  '#tabs': WideTabs,
  '#dialog': LongListDialog,
};
const Shown = PAGES[location.hash] ?? Page;
createRoot(document.getElementById('root') as HTMLElement).render(<Shown />);
