import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Kiosk inventory screens (在庫操作 / 在庫の準備): one dark palette, three signal colours.
        inv: {
          bg: '#090d14',
          s1: '#10161f',
          s2: '#161e2b',
          s3: '#1e2839',
          line: '#263145',
          line2: '#324059',
          text: '#eef2f8',
          muted: '#9aa7ba',
          faint: '#76839a',
          cyan: '#39d0f0',
          'cyan-ink': '#032a33',
          amber: '#f5b544',
          'amber-ink': '#2e1d00',
          green: '#35d895',
          'green-ink': '#03281a',
          red: '#ff6e6e',
          blue: '#4f8cff',
          violet: '#a99bff',
          'violet-dark': '#7f68d8',
          rose: '#ff8fa8',
        },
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
