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
        // Seiban shelf: the lifted seiban flashes three times when it appears, so the eye finds it.
        'seiban-float-blink': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.15' },
        },
      },
      animation: {
        'day-goal-beacon': 'day-goal-beacon 5s ease-in-out infinite',
        'seiban-float-blink': 'seiban-float-blink 0.4s ease-in-out 3',
      },
    }
  },
  plugins: []
} satisfies Config;
