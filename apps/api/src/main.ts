import { createApp } from './app.factory';
import { loadConfig } from './config';

async function bootstrap() {
  const config = loadConfig();
  const app = await createApp(config);
  app.enableShutdownHooks();
  await app.listen(config.PORT, '0.0.0.0');
  console.log(`API escuchando en :${config.PORT}`);
}
bootstrap().catch((e) => { console.error(e.message ?? e); process.exit(1); });
