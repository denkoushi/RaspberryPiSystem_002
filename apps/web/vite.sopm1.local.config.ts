import base from './vite.config';
const t = 'http://127.0.0.1:8090';
export default { ...base, server: { ...base.server, port: 4183, proxy: {
  '/api': { target: t, changeOrigin: true }, '/ws': { target: t, changeOrigin: true, ws: true } } } };
