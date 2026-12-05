/**
 * CLI entrypoint for the read-only MoonWitness MCP server.
 * Manifest providers are registered by the host; this package keeps no provider-specific imports.
 */
import { MoonWitnessMcpServer } from './server.js';
import { serveMoonWitnessStdio } from './stdio.js';

async function main(): Promise<void> {
  const server = new MoonWitnessMcpServer();
  const handle = serveMoonWitnessStdio(server);
  const onSignal = (): void => {
    void handle.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  await handle.done;
}

void main();