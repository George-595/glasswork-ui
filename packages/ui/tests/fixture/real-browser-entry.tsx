/* The page tests/real-browser.test.ts drives: a privacy cover over a plain colour, and a theme
   button beside elements that transition their colour. At #shell, an app frame held at the screen's
   height whose column scrolls instead of the page. At #tabs, a tab list wider than a phone. At #dialog,
   a long list that opens a dialog taller than the phone; #sheet, #side, #drawer and #palette open the kit's other
   panels from the same list, and #app does it inside a whole app page.
   At #fields, every field that takes typing. */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Composer } from '../../src/ai/Composer';
import { ColourPicker } from '../../src/components/colour-picker';
import { CommandPalette } from '../../src/components/command-palette';
import { Dialog } from '../../src/components/dialog';
import { Input, Textarea } from '../../src/components/input';
import { Combobox } from '../../src/components/inputs/combobox';
import { MultiSelect, TagInput } from '../../src/components/inputs/multi-select';
import { NumberField } from '../../src/components/inputs/number-field';
import { OtpField } from '../../src/components/inputs/otp-field';
import { NativeSelect } from '../../src/components/native-select';
import { PasswordInput } from '../../src/components/password-input';
import { Sheet } from '../../src/components/sheet';
import { SnapDrawer } from '../../src/components/snap-drawer';
import { Tabs } from '../../src/components/tabs';
import { TimeField } from '../../src/components/time-field';
import { Keypad } from '../../src/controls/Keypad';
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

function LongListSheet({ side }: { side: 'bottom' | 'right' }) {
  const [item, setItem] = useState<number | null>(null);
  return (
    <div className="ui-app p-4">
      {Array.from({ length: 200 }, (_, i) => i + 1).map((n) => (
        <button key={n} type="button" className="block h-20" onClick={() => setItem(n)}>
          Item {n}
        </button>
      ))}
      <Sheet
        open={item !== null}
        onOpenChange={() => setItem(null)}
        side={side}
        title={`Edit item ${item}`}
        description="Change it"
        footer={
          <button type="button" onClick={() => setItem(null)}>
            Save
          </button>
        }
      >
        <div id="tall" style={{ height: 300 }}>
          <input aria-label="Name" />
        </div>
      </Sheet>
    </div>
  );
}

function LongListPalette() {
  const [open, setOpen] = useState(false);
  return (
    <div className="ui-app p-4">
      <div style={{ height: 6300 }} />
      <button type="button" onClick={() => setOpen(true)}>
        Item 80
      </button>
      <div style={{ height: 6000 }} />
      <CommandPalette
        open={open}
        onOpenChange={setOpen}
        commands={Array.from({ length: 30 }, (_, i) => ({
          id: `${i}`,
          label: `Go ${i}`,
          // Go 1 jumps within the page
          onSelect: () => {
            if (i === 1) window.scrollTo(0, 2000);
          },
        }))}
      />
    </div>
  );
}

function LongListDrawer() {
  return (
    <div className="ui-app p-4">
      <div style={{ height: 6300 }} />
      <SnapDrawer trigger="Item 80" title="Places" description="Near you">
        <div style={{ height: 1500 }}>Results</div>
      </SnapDrawer>
      <div style={{ height: 6000 }} />
    </div>
  );
}

/* A whole app page: its top bar sticks, and its menu opens over it on a phone. */
function LongListApp() {
  const [item, setItem] = useState<number | null>(null);
  return (
    <div className="ui-app">
      <AppShell
        brand="App"
        sidebar={Array.from({ length: 30 }, (_, i) => i + 1).map((n) => (
          <a key={n} href="#app" className="block h-12">
            Section {n}
          </a>
        ))}
        topbar={<Topbar title="Page" brand="App" />}
        background={false}
      >
        {Array.from({ length: 200 }, (_, i) => i + 1).map((n) => (
          <button key={n} type="button" className="block h-20" onClick={() => setItem(n)}>
            Item {n}
          </button>
        ))}
        <Dialog open={item !== null} onClose={() => setItem(null)} title={`Edit item ${item}`}>
          <button type="button" onClick={() => setItem(null)}>
            Save
          </button>
        </Dialog>
      </AppShell>
    </div>
  );
}

/* Every field of the kit that takes typing. */
function Fields() {
  const none = () => {};
  const options = [{ value: 'a', label: 'A' }];
  return (
    <div className="ui-app p-4">
      <Input aria-label="Input" />
      <Textarea aria-label="Textarea" />
      <NativeSelect aria-label="Native select" />
      <NumberField aria-label="Number" value={1} onValueChange={none} />
      <OtpField aria-label="Code" value="" onValueChange={none} />
      <Combobox aria-label="Combobox" options={options} value={null} onValueChange={none} />
      <MultiSelect aria-label="Multi-select" options={options} value={[]} onValueChange={none} />
      <TagInput aria-label="Tags" value={[]} onValueChange={none} />
      <PasswordInput aria-label="Password" />
      <TimeField label="Time" />
      <ColourPicker label="Colour" />
      <Keypad label="Pin" length={{ min: 4, max: 4 }} onSubmit={none} />
      <Composer label="Message" onSend={none} />
      <Composer label="Glass message" seaGlass onSend={none} />
      <CommandPalette open onOpenChange={none} commands={[]} />
    </div>
  );
}

const PAGES: Record<string, () => React.JSX.Element> = {
  '#shell': ScrolledColumn,
  '#tabs': WideTabs,
  '#dialog': LongListDialog,
  '#sheet': () => <LongListSheet side="bottom" />,
  '#side': () => <LongListSheet side="right" />,
  '#drawer': LongListDrawer,
  '#palette': LongListPalette,
  '#app': LongListApp,
  '#fields': Fields,
};
const Shown = PAGES[location.hash] ?? Page;
createRoot(document.getElementById('root') as HTMLElement).render(<Shown />);
