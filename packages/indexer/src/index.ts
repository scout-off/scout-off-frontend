import { startServer } from './server';
import { runReindexCli } from './reindexCli';

const isReindex = process.argv[1]?.includes('reindex');

if (isReindex) {
  runReindexCli(process.argv.slice(2)).catch((err) => {
    console.error('Reindex failed:', err);
    process.exit(1);
  });
} else {
  startServer().catch((err) => {
    console.error('Indexer failed to start:', err);
    process.exit(1);
  });
}