import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { surveyCity } from "./city.js";
import { shiftPaths } from "./shift.js";

const root = process.cwd();
const port = Number(process.env.PORT ?? 4173);
const paths = shiftPaths(root);

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname === "/api/city") return json(response, await surveyCity(root));
    if (url.pathname === "/api/shift") return json(response, await readJson(paths.stateFile, { completed: [], repairs: [] }));
    if (url.pathname === "/api/report") return text(response, await readFile(paths.reportFile, "utf8").catch(() => "No morning report yet. Run npm run shift."));
    if (url.pathname === "/api/log") return text(response, await readFile(paths.logFile, "utf8").catch(() => ""));
    const requested = path.normalize(url.pathname === "/" ? "/public/index.html" : `/public${url.pathname}`);
    const file = path.join(root, requested);
    if (!file.startsWith(path.join(root, "public"))) return text(response, "Not found", 404);
    response.writeHead(200, { "content-type": contentType(file), "cache-control": "no-cache" });
    createReadStream(file).pipe(response);
  } catch (error) {
    text(response, error instanceof Error ? error.message : "server error", 500);
  }
});

server.listen(port, "127.0.0.1", () => console.log(`CODEWORLD  http://127.0.0.1:${port}`));

function json(response: import("node:http").ServerResponse, value: unknown): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}
function text(response: import("node:http").ServerResponse, value: string, status = 200): void {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  response.end(value);
}
async function readJson(file: string, fallback: unknown): Promise<unknown> {
  return JSON.parse(await readFile(file, "utf8").catch(() => JSON.stringify(fallback)));
}
function contentType(file: string): string {
  if (file.endsWith(".css")) return "text/css";
  if (file.endsWith(".js")) return "text/javascript";
  return "text/html; charset=utf-8";
}
