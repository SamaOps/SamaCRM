// Builds frontend/css/tailwind.css (replaces the in-browser Tailwind CDN, which compiled
// every class on each page load and blocked the first paint).
// Rebuild after changing classes in index.html or js/*.js:  ./frontend/build/build.sh
module.exports = {
  content: ['./frontend/index.html', './frontend/js/**/*.js'],
  // Classes assembled at runtime (App.paintToggle builds `bg-${color}-50` etc.)
  safelist: [
    { pattern: /^(bg|text|border)-(red|amber|teal|emerald|indigo|rose|sky|slate)-(50|100|300|500|700|800)$/ },
  ],
  theme: { extend: {} },
  plugins: [],
};
