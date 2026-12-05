'use client';

import { useId } from 'react';
import { cn } from '@/lib/utils';

// 「托」：厚半圆托接住一块斜放的方块。托用 --info，方块用 --accent，随深浅主题自动切换；
// 渐变起点向白色提亮约 20%，对应定稿「柔和渐变」质感。母版见 assets/logo.svg。
export function BrandLogo({ className }: { className?: string }) {
  const id = useId().replace(/:/g, '');
  const cradle = `sh-cradle-${id}`;
  const block = `sh-block-${id}`;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 256 256"
      className={cn('h-7 w-7 shrink-0', className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={cradle} x1="28" y1="110" x2="228" y2="210" gradientUnits="userSpaceOnUse">
          <stop offset="0" style={{ stopColor: 'color-mix(in oklch, var(--info) 80%, white)' }} />
          <stop offset="1" style={{ stopColor: 'var(--info)' }} />
        </linearGradient>
        <linearGradient id={block} x1="80" y1="46" x2="176" y2="142" gradientUnits="userSpaceOnUse">
          <stop offset="0" style={{ stopColor: 'color-mix(in oklch, var(--accent) 80%, white)' }} />
          <stop offset="1" style={{ stopColor: 'var(--accent)' }} />
        </linearGradient>
      </defs>
      <path fill={`url(#${cradle})`} d="M28 110A100 100 0 0 0 228 110H192A64 64 0 0 1 64 110Z" />
      <path
        fill={`url(#${block})`}
        stroke={`url(#${block})`}
        strokeWidth="14"
        strokeLinejoin="round"
        d="M103.24 52.78L169.22 69.24L152.76 135.22L86.78 118.76Z"
      />
    </svg>
  );
}
