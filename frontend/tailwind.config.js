/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    screens: {
      sm: '640px',
      md: '768px',
      auth: '960px',
      lg: '1024px',
      xl: '1280px',
    },
    extend: {
      fontFamily: {
        sans: ['"Inter Variable"', 'Inter', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        mono: ['"JetBrains Mono Variable"', '"JetBrains Mono"', '"Fira Code"', 'monospace'],
      },
      fontSize: {
        '2xs': ['0.6875rem', { lineHeight: '1rem' }], // 11 / 16
        xs: ['0.75rem', { lineHeight: '1.125rem' }], // 12 / 18
        sm: ['0.8125rem', { lineHeight: '1.25rem' }], // 13 / 20
        base: ['0.875rem', { lineHeight: '1.25rem' }], // 14 / 20
        lg: ['1rem', { lineHeight: '1.25rem' }], // 16 / 20
        xl: ['1.25rem', { lineHeight: '1.75rem' }], // 20 / 28
        '2xl': ['1.5rem', { lineHeight: '2rem' }], // 24 / 32
      },
      // Keep in step with the CSS variables in src/index.css.
      colors: {
        canvas: '#0F1419',
        surface: '#161B22',
        elevated: '#1C222B',
        modal: '#181E26',
        line: { DEFAULT: '#262E38', strong: '#3B4654' },
        brand: { DEFAULT: '#2D8B8B', hover: '#36A3A3', tint: 'rgba(45, 139, 139, 0.14)' },
        ink: { DEFAULT: '#F0F4F8', sub: '#94A3B8', mute: '#64748B' },
        ok: '#2EA043',
        warn: '#D29922',
        danger: '#F85149',
      },
      borderRadius: { md: '6px', lg: '8px', xl: '12px' },
      boxShadow: { overlay: '0 12px 32px rgba(0, 0, 0, 0.45)' },
    },
  },
  plugins: [],
};
