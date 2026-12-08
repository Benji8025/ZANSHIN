import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import fastifyCookie from '@fastify/cookie';
import { randomUUID } from 'node:crypto';
import { AppModule } from './app.module';
import { AppConfig } from './config';
import { AppExceptionFilter } from './common/pg-exception.filter';
import { STUDY_FILE_ROUTE } from './psychiatry/psychiatry.controller';
import { PSYCHOMETRIC_FILE_ROUTE } from './evaluation/evaluation.controller';
import { INVOICE_REGISTER_ROUTE } from './invoicing/invoicing.controller';

export async function createApp(config: AppConfig): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({ trustProxy: true, bodyLimit: 1_000_000, genReqId: () => randomUUID() });
  // Cuerpo pequeño en todas las rutas salvo la subida de resultados de estudios (10 MB en base64).
  adapter.getInstance().addHook('onRoute', (route) => {
    if ((route.url === STUDY_FILE_ROUTE || route.url === PSYCHOMETRIC_FILE_ROUTE) && route.method === 'POST') route.bodyLimit = 14_500_000;
    if (route.url === INVOICE_REGISTER_ROUTE && route.method === 'POST') route.bodyLimit = 9_500_000;   // XML + PDF del SAT
  });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule.forRoot(config), adapter, {
    logger: process.env.NODE_ENV === 'test' ? false : ['error', 'warn', 'log'],
    rawBody: true,   // la firma de los webhooks de WhatsApp se calcula sobre el cuerpo exacto
  });
  await app.register(fastifyCookie);
  app.useGlobalFilters(new AppExceptionFilter());
  app.enableCors({ origin: config.WEB_ORIGIN, credentials: true });

  const fastify = app.getHttpAdapter().getInstance();
  fastify.addHook('onRequest', async (req, reply) => {
    // CSRF: además de SameSite=Strict, rechazar escrituras desde otro origen.
    const origin = req.headers.origin;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && origin !== config.WEB_ORIGIN) {
      return reply.code(403).send({ statusCode: 403, message: 'Origen no permitido' });
    }
  });
  fastify.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');          // nada de datos sensibles en caché
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
  });
  return app;
}
