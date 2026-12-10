import { resolve } from 'node:path';
import { createApp } from './web.js';
import { createAipayRouter } from './alipay-aipay.js';

const [, , command, ...args] = process.argv;
const projectRoot = process.cwd();

if (command === 'aipay-serve') {
  const usage = createApp([resolve(projectRoot, 'skills')]);
  const router = await usage;
  const aipay = createAipayRouter({ projectRoot });
  const port = Number(args[0] ?? process.env.PORT ?? 4319);
  const { createServer } = await import('node:http');
  const { getRequestListener } = await import('@hono/node-server');
  const listener = getRequestListener(async (request, env) => {
    const aipayResponse = await aipay.fetch(request);
    if (aipayResponse.status !== 404) return aipayResponse;
    return router.fetch(request, env);
  });
  createServer(listener).listen(port, '127.0.0.1', () => {
    console.log(`skillhub aipay service: http://127.0.0.1:${port}/api/aipay/resource`);
  });
} else {
  console.error('usage: skillhub aipay-serve [port]');
  process.exitCode = 2;
}
