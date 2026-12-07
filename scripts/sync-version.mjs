// Copies package.json's version into orca-plugin.json after `changeset version`, so the tag that
// `changeset tag` makes (vX.Y.Z) names the version Orca reads from the manifest.
import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const text = readFileSync("orca-plugin.json", "utf8");
const next = text.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`);
if (next === text && !text.includes(`"version": "${version}"`)) throw new Error("orca-plugin.json has no version field");
writeFileSync("orca-plugin.json", next);
console.log(`orca-plugin.json version ${version}`);
