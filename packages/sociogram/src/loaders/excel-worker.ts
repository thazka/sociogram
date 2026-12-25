// `sociogram/loaders/excel-worker`: the script of the worker that reads
// workbooks. Nothing to call: `loadExcelGraph` starts it and talks to it.

import { readExcelJob } from "./excel-read.js";
import { serve } from "./worker-scope.js";

serve(readExcelJob);
