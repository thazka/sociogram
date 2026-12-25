// Before compiling: files whose source is gone must not end up in the package.
import { rmSync } from "node:fs";
rmSync("dist", { recursive: true, force: true });
