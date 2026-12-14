// @ts-check
import { defineConfig } from 'astro/config';

import tailwindcss from '@tailwindcss/vite';

import sitemap from '@astrojs/sitemap';

// https://astro.build/config
export default defineConfig({
  // Dominio de producción (Vercel). Si se conecta un dominio propio, cambiarlo aquí.
  // Se usa para las URL canónicas, el sitemap y robots.txt.
  site: 'https://fabrica-calculadoras-black.vercel.app',

  // Todas las URL terminan en "/" (una sola versión canónica por página).
  trailingSlash: 'always',

  // Generación estática (SSG): todas las páginas se prerenderizan a HTML en `astro build`.
  output: 'static',

  vite: {
    plugins: [tailwindcss()]
  },

  integrations: [
    sitemap({
      lastmod: new Date(),
    }),
  ],
});
