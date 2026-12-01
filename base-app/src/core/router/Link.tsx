import type { ComponentPropsWithRef, JSX } from 'react';
import { isPlainLeftClick } from './links';
import { hrefFor, isAppHref, navigate } from './path';

/* A real anchor to a page of the app: it has its href (open in a new tab, copy the address, work
   without JavaScript), and a plain left click moves within the app instead of reloading it. */
export function Link({
  to,
  children,
  onClick,
  ...rest
}: { to: string } & Omit<ComponentPropsWithRef<'a'>, 'href'>): JSX.Element {
  const href = hrefFor(to);
  return (
    <a
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (!isPlainLeftClick(event) || !isAppHref(href)) return;
        if (rest.target && rest.target !== '_self') return;
        if (rest.download !== undefined) return;
        event.preventDefault();
        navigate(href);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}
