// The package's worker, able to unpack zstd, gzip and the like as well.
import { compressors } from 'hyparquet-compressors';
import { useCompressors } from 'sociogram/loaders/parquet-worker';

useCompressors(compressors);
