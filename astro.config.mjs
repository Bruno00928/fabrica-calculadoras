// @ts-check
import { defineConfig } from 'astro/config';

import tailwindcss from '@tailwindcss/vite';

import sitemap from '@astrojs/sitemap';

// https://astro.build/config
export default defineConfig({
  // Dominio de producción. TEMPORAL: reemplazar por el dominio real antes de publicar.
  // Se usa para las URL canónicas, el sitemap y robots.txt.
  site: 'https://ejemplo-calculadoras.com',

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
