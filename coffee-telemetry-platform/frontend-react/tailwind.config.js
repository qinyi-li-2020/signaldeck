/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        espresso: {
          950: '#0d0c0b',
          900: '#161412',
          850: '#1d1a17',
          800: '#26221e',
          700: '#35302a',
        },
        crema: {
          400: '#f59e0b',
          500: '#d97706',
        },
      },
    },
  },
  plugins: [],
};
