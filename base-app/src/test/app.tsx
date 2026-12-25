import { App } from '~/app/App';
import { AuthProvider } from '~/core/auth';
import { SettingsProvider } from '~/core/settings';
import { ThemeProvider } from '~/core/ui';

/** The whole app in its providers, for the App tests. `settings` adds the server's settings (maintenance
    mode). It does not load the signed-in half: most files do that first with `beforeAll(loadSignedIn)`,
    and SignedInGate.test.tsx must not. */
export function app({ settings = false }: { settings?: boolean } = {}) {
  return (
    <ThemeProvider>
      <AuthProvider>
        {settings ? (
          <SettingsProvider>
            <App />
          </SettingsProvider>
        ) : (
          <App />
        )}
      </AuthProvider>
    </ThemeProvider>
  );
}
