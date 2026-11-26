type Props = {
  size?: number;
};

export function LogoMark({ size = 28 }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="32" height="32" rx="9" fill="#2c99d5" />
      <path
        d="M12.5 8v16"
        stroke="#f8fafc"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path
        d="M12.5 16l6.5-7.5M12.5 16l6.5 7.5"
        stroke="#f8fafc"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
