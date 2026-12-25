import { describe, expect, it } from 'vitest';
import { emailPalette, renderEmail } from './mail-templates.ts';

/* The templates themselves are tested where they live (packages/server/src/outbox). Here: the
   app's own part, its colours. */
const CTX = { appName: 'Acme HQ', appBaseUrl: 'https://app.example.com' };
const INVITE = {
  name: 'Priya',
  inviterName: 'Ada Admin',
  link: 'https://app.example.com/accept-invite#token=abc123',
  expiresIn: '7 days',
};

describe('colours', () => {
  it('come from the enterprise-light roles in @glassyard/colors, as literal values for email clients', () => {
    const p = emailPalette();
    for (const value of Object.values(p)) expect(value).toMatch(/^#[0-9a-f]{6}$/i);
    const html = renderEmail('invite', INVITE, CTX).html;
    for (const value of [p.canvas, p.surface, p.fg, p.primary, p.onPrimary, p.link]) {
      expect(html).toContain(value);
    }
    expect(html).not.toContain('var(--');
  });
});
