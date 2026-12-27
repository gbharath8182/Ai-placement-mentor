#!/usr/bin/env bash
set -euo pipefail

# Install the 4 runtimes needed by AI Placement Mentor (gcc provides both C and C++).
# Runs inside the private Piston container over 127.0.0.1 so /api/v2/packages is never exposed publicly.
docker compose exec -T piston node -e '
const http = require("http");

const packages = [
  { language: "python", version: "*" },
  { language: "node", version: "*" },
  { language: "gcc", version: "*" },
  { language: "java", version: "*" },
];

function installOne(pkg) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(pkg);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: 2000,
        path: "/api/v2/packages",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
        timeout: 300000,
      },
      res => {
        let data = "";
        res.on("data", chunk => (data += chunk));
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            console.log(`Installed ${pkg.language} (${data.trim()})`);
            resolve();
          } else {
            reject(new Error(`Failed ${pkg.language}: HTTP ${res.statusCode} ${data}`));
          }
        });
      }
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

(async () => {
  for (const pkg of packages) {
    console.log(`Installing ${pkg.language}...`);
    await installOne(pkg);
  }
  console.log("Done. Installed runtimes:");
  http.get("http://127.0.0.1:2000/api/v2/runtimes", res => {
    let data = "";
    res.on("data", chunk => (data += chunk));
    res.on("end", () => console.log(data));
  });
})().catch(err => {
  console.error(err.message);
  process.exit(1);
});
'
