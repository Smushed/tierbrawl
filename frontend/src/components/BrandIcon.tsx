interface BrandIconProps {
  className?: string;
  size?: number;
}

export function BrandIcon({ className, size }: BrandIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      fill="none"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="128" height="128" fill="#090B10" />
      <rect x="13" y="16" width="28" height="28" fill="#FF3B5C" />
      <polygon points="47,16 115,16 101,44 47,44" fill="#F5F7FB" />
      <rect x="13" y="50" width="28" height="28" fill="#D9FF3F" />
      <polygon points="47,50 98,50 84,78 47,78" fill="#F5F7FB" />
      <rect x="13" y="84" width="28" height="28" fill="#F5F7FB" />
      <polygon points="47,84 81,84 67,112 47,112" fill="#F5F7FB" />
    </svg>
  );
}
