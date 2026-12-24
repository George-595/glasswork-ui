/* The page tests/real-browser.test.ts drives: a privacy cover over a plain colour, and a theme
   button beside elements that transition their colour. */
import { createRoot } from 'react-dom/client';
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

createRoot(document.getElementById('root') as HTMLElement).render(<Page />);
