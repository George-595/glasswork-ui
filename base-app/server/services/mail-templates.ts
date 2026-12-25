import { THEMES } from '@glassyard/colors';
import {
  EMAIL_TEMPLATES,
  type EmailPalette,
  type EmailTemplate,
  esc,
  type RenderedEmail,
  renderEmail as renderEmailWithPalette,
} from '@glassyard/server/outbox';

/* The four emails the app sends: the templates live in @glassyard/server/outbox. What stays here is
   the app's colours: email clients ignore stylesheets and CSS variables, so the HTML is
   inline-styled with literal values, read from the enterprise-light roles in @glassyard/colors when a
   message is rendered. No colour is written in this file (check:colours stays clean). */

export type { EmailTemplate, RenderedEmail };
export { EMAIL_TEMPLATES, esc };

export interface RenderContext {
  /** The workspace name (settings), shown in the header and footer. */
  appName: string;
  /** APP_BASE_URL, no trailing slash. Resolves a notification's in-app link. */
  appBaseUrl: string;
}

/** The enterprise-light roles an email uses. Throws if a role is not a plain hex value,
    which would mean the palette changed under the template. */
export function emailPalette(): EmailPalette {
  const roles = THEMES['enterprise-light'].roles;
  const solid = (name: keyof typeof roles): string => {
    const value = roles[name];
    if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`Role "${name}" is not a solid colour.`);
    return value;
  };
  return {
    canvas: solid('canvas'),
    surface: solid('surface'),
    fg: solid('fg'),
    muted: solid('fg-muted'),
    border: solid('border'),
    primary: solid('primary'),
    onPrimary: solid('on-primary'),
    link: solid('link'),
  };
}

/** Renders one email. Throws on a missing required key or a link that is not http(s). */
export function renderEmail(
  template: EmailTemplate,
  data: Record<string, string>,
  ctx: RenderContext,
): RenderedEmail {
  return renderEmailWithPalette(template, data, { ...ctx, palette: emailPalette() });
}
