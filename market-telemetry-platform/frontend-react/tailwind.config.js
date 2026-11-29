/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: {
          950: '#090b10',
          900: '#0f131a',
          850: '#151a24',
          800: '#1c2330',
          700: '#2a3345',
        },
      },
    },
  },
  plugins: [],
};
