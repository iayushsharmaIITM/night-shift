import { runShift } from "./shift.js";
import path from "node:path";

const target = path.resolve(process.argv[2] ?? process.cwd());
const crashAfter = process.argv.find((argument) => argument.startsWith("--crash-after="))?.split("=")[1];
const result = await runShift(target, { crashAfter });
console.log(`${result.resumed ? "resumed" : "completed"} run ${result.output.id}: ${result.output.status}`);
