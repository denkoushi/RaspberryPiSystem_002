import type { Config } from 'tailwindcss';

import { invPalette } from './src/styles/invPalette';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        inv: invPalette,
      },
      keyframes: {
        // Planning board day goal: a slow red beacon, opacity only so it stays on the compositor.
        'day-goal-beacon': {
          '0%, 40%, 100%': { opacity: '0' },
          '10%, 24%': { opacity: '1' },
        },
      },
      animation: {
        'day-goal-beacon': 'day-goal-beacon 5s ease-in-out infinite',
      },
    }
  },
  plugins: []
} satisfies Config;
