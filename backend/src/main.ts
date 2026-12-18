import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
// Ships files that libraries load at run time with the live (Vercel) build.
import './common/runtime-assets';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.setGlobalPrefix('api');

  // Live site: the frontend is served from a different address (its own
  // Vercel project), so the browser needs CORS. FRONTEND_URL is that
  // address; CORS_ORIGINS can add more, comma-separated. Local development
  // uses the Vite proxy and needs neither.
  const origins = [process.env.FRONTEND_URL, ...(process.env.CORS_ORIGINS ?? '').split(',')]
    .map(origin => (origin ?? '').trim().replace(/\/+$/, ''))
    .filter(origin => /^https?:\/\//.test(origin));

  if (origins.length > 0) {
    app.enableCors({
      origin: origins,
      exposedHeaders: ['Content-Disposition'],
      maxAge: 86400,
    });
  }

  await app.listen(process.env.PORT || 3000);

  console.log('AI Hiring Copilot Backend Started');
}

bootstrap();
