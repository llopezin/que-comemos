// `pnpm eval:compare <reportA> <reportB> [...]`: prints the variant table of
// two or more Eval Run reports. Runs with tsx; calls no model.
import { run } from "./compare-command";

process.exitCode = await run(process.argv.slice(2), {
  rootDir: process.cwd(),
  stdout: process.stdout,
});
