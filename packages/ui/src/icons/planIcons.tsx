import { Icon, type IconProps } from './Icon';

const PLAN_ICONS = {
  cube: <path d="m12 2 9 5v10l-9 5-9-5V7zm0 10 9-5M3 7l9 5v10" />,
  move: <path d="M12 2v20M2 12h20m-13-7 3-3 3 3m-6 14 3 3 3-3M5 9l-3 3 3 3m14-6 3 3-3 3" />,
  pen: <path d="m3 21 1-6L17 2l5 5L9 20zm12-17 5 5" />,
  'camera-plus': (
    <>
      <path d="M14 5h-2l-2-2H6L4 5H2v15h20v-9m-3-9v6m-3-3h6" />
      <circle cx="11" cy="12" r="4" />
    </>
  ),
};

export type PlanIconName = keyof typeof PLAN_ICONS | 'layers' | 'zoom-in' | 'zoom-out';

export function PlanIcon({
  name,
  size = 16,
  label,
  className,
  ...props
}: Omit<IconProps, 'name'> & { name: PlanIconName }) {
  if (name === 'layers' || name === 'zoom-in' || name === 'zoom-out') {
    return <Icon name={name} size={size} label={label} className={className} {...props} />;
  }
  const a11y = label
    ? { role: 'img' as const, 'aria-label': label }
    : { 'aria-hidden': true as const, focusable: 'false' as const };
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: labelled by aria-label or decorative
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ? `ui-icon ${className}` : 'ui-icon'}
      {...a11y}
      {...props}
    >
      {PLAN_ICONS[name]}
    </svg>
  );
}
