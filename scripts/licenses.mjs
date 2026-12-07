import fs from "node:fs/promises";
import path from "node:path";
import electronPath from "electron";

// Electron downloads its distribution on first use; license copying must wait for it.
await fs.access(electronPath);

const destination = path.join("renderer", "licenses");
await fs.mkdir(destination, { recursive: true });

const rendererPackages = ["react", "react-dom", "scheduler", "lucide-react"];
for (const name of rendererPackages) {
  await fs.copyFile(
    path.join("node_modules", name, "LICENSE"),
    path.join(destination, `${name}.txt`),
  );
}

const electronDistribution = path.join("node_modules", "electron", "dist");
await fs.copyFile(
  path.join(electronDistribution, "LICENSE"),
  path.join(destination, "electron.txt"),
);
await fs.copyFile(
  path.join(electronDistribution, "LICENSES.chromium.html"),
  path.join(destination, "LICENSES.chromium.html"),
);
