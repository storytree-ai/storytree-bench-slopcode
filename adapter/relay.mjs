#!/usr/bin/env node
// Carries connections between a TCP port on 127.0.0.1 and a Unix socket. The run's library listens on
// the host's loopback, which rootless Docker hides from a container; a socket in a mounted folder
// crosses. As a command, the container's end: relay.mjs <port> <socket>.
import { createConnection, createServer } from "node:net";
import { fileURLToPath } from "node:url";

export function relay(from, to) {
  const server = createServer((near) => {
    const far = createConnection(to);
    near.on("error", () => far.destroy());
    far.on("error", () => near.destroy());
    near.pipe(far).pipe(near);
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(from, () => done(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , port, path] = process.argv;
  await relay({ host: "127.0.0.1", port: Number(port) }, { path });
}
