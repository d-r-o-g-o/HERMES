/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Geist Variable"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['"Geist Variable"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"Geist Mono Variable"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      fontSize: {
        xs: ['0.84375rem', { lineHeight: '1.25rem' }], // 13.5px
        sm: ['0.9375rem', { lineHeight: '1.4rem' }], // 15px
        base: ['1rem', { lineHeight: '1.55rem' }], // 16px
      },
      colors: {
        // Refined neutral graphite palette (replaces the default navy slate)
        slate: {
          50: '#f7f7f8',
          100: '#ededf0',
          200: '#d6d6dc',
          300: '#b6b6bf',
          400: '#90909b',
          500: '#6c6c77',
          600: '#4e4e58',
          700: '#34343d',
          800: '#25252c',
          900: '#141418',
          950: '#0c0c0f',
        },
      },
      boxShadow: {
        card: '0 1px 0 0 rgba(255,255,255,0.04) inset, 0 1px 2px rgba(0,0,0,0.4)',
        pop: '0 12px 40px -8px rgba(0,0,0,0.7), 0 0 0 1px rgba(255,255,255,0.06)',
        glow: '0 0 0 1px rgba(129,140,248,0.35), 0 8px 24px -6px rgba(99,102,241,0.55)',
      },
    },
  },
  plugins: [],
};
