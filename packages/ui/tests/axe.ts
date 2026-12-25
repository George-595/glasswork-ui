/* The axe scan the component tests share: WCAG 2.2 AA over `root`, as readable text that is ''
   when nothing is wrong. Contrast is off because jsdom has no layout or cascade: the
   real-browser gate (`npm run check:a11y`) measures it. */
import axe from 'axe-core';

export async function axeReport(root: Element = document.body): Promise<string> {
  const { violations } = await axe.run(root, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    rules: { 'color-contrast': { enabled: false } },
    resultTypes: ['violations'],
  });
  return violations
    .map(
      (v) =>
        `${v.id}: ${v.help}\n${v.nodes.map((n) => `  ${n.target.join(' ')} ${n.failureSummary ?? ''}`).join('\n')}`,
    )
    .join('\n');
}
