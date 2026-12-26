#!/usr/bin/env node
// One run's library on this machine: a throwaway Postgres (storytree's local-postgres) and the
// storytree home that names it, in a folder of the run's own. Prints {"port"} once it answers, and
// stops when its stdin closes, so it never outlives the harness that started it. The folder stays:
// the plan the agent wrote is part of the run's result.
// node --import <tsx> library.mjs <pinned> <folder>
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { relay } from "../adapter/relay.mjs";

const [, , pinned, folder] = process.argv;
const storytree = (path) => import(pathToFileURL(join(pinned, "storytree", "packages", path)).href);
const { start } = await storytree("local-postgres/src/index.ts");
const { saveKey } = await storytree("keys/src/index.ts");

const home = join(folder, "home");
const socket = join(folder, "socket", "library.sock");
if (Buffer.byteLength(socket) > 107) throw new Error(`${socket} is too long for a Unix socket: choose a shorter library folder`);
mkdirSync(home, { recursive: true });
mkdirSync(join(folder, "socket"), { recursive: true });
rmSync(socket, { force: true });

const postgres = await start({ dataDir: join(folder, "pgdata"), owner: "storytree-bench" });
const address = new URL(postgres.url);
saveKey("postgres", decodeURIComponent(address.password), { home });
address.password = "";
const file = join(home, "settings.json");
const settings = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
writeFileSync(file, `${JSON.stringify({ ...settings, library: { location: "postgres", address: address.href } }, null, 2)}\n`);
await relay({ path: socket }, { host: "127.0.0.1", port: postgres.port });
process.stdout.write(`${JSON.stringify({ port: postgres.port })}\n`);

let stopping;
const stop = () => (stopping ??= postgres.stop().finally(() => process.exit(0)));
process.stdin.resume().on("end", stop).on("error", stop);
process.on("SIGTERM", stop).on("SIGINT", stop);
