import 'reflect-metadata';
import { existsSync } from 'fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { config } from './config';
import { allowConnection } from './common/https';
import { runMigrations } from './db/migrate';

async function bootstrap() {
  const log = new Logger('Kanaga');
  // Fail fast if secrets are missing.
  void config.sealKey;

  if (config.autoMigrate) await runMigrations((m) => log.log(m));

  if (!config.forceHttps) log.warn('FORCE_HTTPS is off: counters may use plain http://, which is not encrypted. See docs/HTTPS.md.');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.useBodyParser('json', { limit: '3mb' }); // seller photo + ID photo + signature, attendance selfie
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new AllExceptionsFilter());
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.use((req: any, res: any, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self), payment=(), usb=()');
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
      "font-src 'self'", "img-src 'self' data: blob:", "connect-src 'self'",
      "frame-src 'self' blob:", "media-src 'self' blob: mediastream:", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
    ].join('; '));
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    if (!allowConnection(req, res)) return;
    if (String(req.url || '').startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });

  if (existsSync(config.clientDir)) {
    app.useStaticAssets(config.clientDir, { index: 'index.html', maxAge: '1h' });
  } else {
    log.warn(`Client build not found at ${config.clientDir}. Run "npm run build" in the client folder.`);
  }

  app.enableShutdownHooks();
  await app.listen(config.port, '0.0.0.0');
  log.log(`Kanaga Jewellers billing is running on http://localhost:${config.port}`);
}

bootstrap().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e.message || e);
  process.exit(1);
});
