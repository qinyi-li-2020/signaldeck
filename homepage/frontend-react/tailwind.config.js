/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: {
          950: '#0a0b0f',
          900: '#11131a',
          850: '#171a23',
          800: '#1c202b',
          700: '#222632',
        },
        stonepaper: {
          50: '#f6f4ef',
          100: '#efece4',
          200: '#e4e0d6',
          300: '#cfc9bc',
        },
      },
    },
  },
  plugins: [],
};
