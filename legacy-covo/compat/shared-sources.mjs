import { fileURLToPath } from 'node:url';
import { normalizePath } from 'vite';

// Both the Vite app and the browser fixtures use the live shared sources.
const shared = name => normalizePath(fileURLToPath(new URL('../../' + name, import.meta.url)));
export function sharedSources() {
  return {
    name: 'covo-shared-sources',
    config() {
      return {
        publicDir: shared('public'),
        resolve: { alias: { '/src': shared('src') } },
        server: { fs: { allow: [process.cwd(), shared('src'), shared('node_modules')] } },
      };
    },
    transform(code, id) {
      if (normalizePath(id.split('?')[0]) === shared('src/index.css')) {
        return code.replace('@import "tailwindcss";', '@import "tailwindcss";\n@source "./";');
      }
    },
    enforce: 'pre',
  };
}
