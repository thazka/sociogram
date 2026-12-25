// `sociogram/loaders/json-worker`: the script of the worker that reads large
// JSON files. Nothing to call: `loadJsonGraph` starts it and talks to it.

import { readJsonJob } from "./json-read.js";
import { serve } from "./worker-scope.js";

serve(readJsonJob);
