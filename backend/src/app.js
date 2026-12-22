import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

import authRoutes from './auth/auth.routes.js';
import itemRoutes from './routes/items.routes.js';
import miscRoutes from './routes/miscellaneous.routes.js';
import litigationRoutes from './routes/litigation.routes.js';
import gstRoutes from './routes/gst.routes.js';
import itRoutes from './routes/it.routes.js';
import googleOAuthRoutes from './routes/googleOAuth.routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const app = express();

// Middleware
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// 1. API Routes (PRIORITY)
app.use('/api/auth', authRoutes);
app.use('/api/items', itemRoutes);
app.use('/api/gst', gstRoutes);
app.use('/api/it', itRoutes);
app.use('/api/google-oauth', googleOAuthRoutes);
app.use('/api', miscRoutes);
app.use('/api', litigationRoutes);

// 2. Health Check
app.get('/ping', (req, res) => { res.status(200).send('pong'); });
app.get('/health', (req, res) => { res.status(200).json({ status: 'ok', timestamp: new Date() }); });
app.get('/api/health', (req, res) => {
  res.status(200).json({ status: 'ok', timestamp: new Date() });
});

let setupPromise = null;
export async function setupApp() {
  if (setupPromise) return setupPromise;

  setupPromise = (async () => {
    if (process.env.NODE_ENV !== 'production') {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
      
      app.use('*', async (req, res, next) => {
        if (req.originalUrl.startsWith('/api')) return next();
        try {
          const template = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf-8');
          const html = await vite.transformIndexHtml(req.originalUrl, template);
          res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
        } catch (e) {
          vite.ssrFixStacktrace(e);
          next(e);
        }
      });
    } else {
      const distPath = path.resolve(__dirname, '../../dist');
      const publicPath = path.resolve(__dirname, '../../public');
      if (fs.existsSync(distPath)) {
        app.use(express.static(distPath));
      }
      if (fs.existsSync(publicPath)) {
        app.use(express.static(publicPath));
      }
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api/')) {
          return res.status(404).json({ error: 'API endpoint not found', path: req.path });
        }
        const indexPath = path.join(distPath, 'index.html');
        if (fs.existsSync(indexPath)) {
          return res.sendFile(indexPath);
        }
        return res.status(200).json({
          status: 'ok',
          service: 'clientify-backend',
          message: 'Clientify API server is running.',
        });
      });
    }
    
    app.use((err, req, res, next) => {
      console.error('Server Error:', err.stack);
      res.status(500).json({ 
        error: 'Internal Server Error',
        message: err.message
      });
    });
  })();

  return setupPromise;
}
