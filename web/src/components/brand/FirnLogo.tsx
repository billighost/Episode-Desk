import React from "react";

interface FirnLogoProps {
  size?: number;
}

export const FirnLogo: React.FC<FirnLogoProps> = ({ size = 34 }) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect
        x="2.5"
        y="2.5"
        width="43"
        height="43"
        rx="4"
        fill="#F6F3EC"
        stroke="#18201D"
        strokeWidth="2"
      />
      <path
        d="M6 6H42V24.5C34 21 26 28.5 17 26C12 24.6 8.8 25.5 6 27V6Z"
        fill="#18201D"
      />
      <rect
        x="18"
        y="11"
        width="12"
        height="7.5"
        rx="1"
        stroke="#F6F3EC"
        strokeWidth="1.5"
      />
      <circle cx="35" cy="14.5" r="2.5" fill="#1F665E" />
      <path
        d="M8 32.5C16 29.5 26 35 40 30.5"
        stroke="#1F665E"
        strokeWidth="1.6"
      />
      <path
        d="M8 37.5C18 35.2 28 39.2 40 36"
        stroke="#18201D"
        strokeWidth="1.2"
        strokeDasharray="2 2.2"
      />
    </svg>
  );
};
